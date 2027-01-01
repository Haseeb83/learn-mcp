import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { authForRequest } from "../auth/auth.ts";
import { checkRateLimit } from "../rate-limit.ts";
import type { TenantContext } from "../tenant.ts";
import { toolError } from "./tool-result.ts";

// Companies and their members live in the auth database (D1), managed by Better
// Auth's organization plugin. Its endpoints expect a signed-in browser session,
// not the connector's OAuth token, so these tools write through Better Auth's
// database adapter instead, always for the caller's own company (from the
// verified token) and checking the caller's current admin role themselves.

const INVITATION_DAYS = 7;

const Email = z.string().trim().toLowerCase().email().max(200);

function forbidden(tenant: TenantContext, action: string) {
	return toolError(
		`403 Forbidden: only company admins can ${action}, and your role in this company is ${tenant.role}. Ask an admin of your company.`,
	);
}

export function registerCompanyMembers(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List the companies the signed-in user belongs to, their role in each, and which one this connection is working in. A connection works in one company for its whole life: to work in another, the user disconnects and reconnects, choosing it at sign-in. No tool switches company.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
			}),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			// Only the caller's own memberships, by their user ID from the token.
			const { results } = await env.DB.prepare(
				`select o.id, o.name, m.role from "member" m join "organization" o on o.id = m."organizationId"
				where m."userId" = ? order by o.name`,
			)
				.bind(tenant.userId)
				.all<{ id: string; name: string; role: string }>();
			const companies = results.map((row) => ({ name: row.name, role: row.role, current: row.id === tenant.orgId }));
			const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? ": this connection" : ""}`);
			return {
				content: [
					{
						type: "text",
						text: `You belong to ${companies.length} company(ies):\n${lines.join("\n")}\nTo work in another one, disconnect this connector and connect again, choosing that company when you sign in.`,
					},
				],
				structuredContent: { companies },
			};
		},
	);

	server.registerTool(
		"invite_member",
		{
			title: "Invite someone to the company",
			description:
				"Invite a person to the company by email, as a member or an admin. Only company admins may. Returns a link to give the person: they sign in with that email and accept. This server sends no email, and the person's email must be verified before they can accept.",
			inputSchema: z.object({
				email: Email.describe("The person's email address."),
				role: z.enum(["member", "admin"]).default("member").describe("member (the default) or admin."),
			}),
			outputSchema: z.object({ email: z.string(), role: z.string(), acceptUrl: z.string(), expiresAt: z.string() }),
			// Creates an invitation; inviting the same person again returns the same one.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ email, role }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			if (tenant.role !== "admin") return forbidden(tenant, "invite people");
			const already = await env.DB.prepare(
				`select 1 from "member" m join "user" u on u.id = m."userId" where m."organizationId" = ? and lower(u.email) = ?`,
			)
				.bind(tenant.orgId, email)
				.first();
			if (already) return toolError(`${email} is already a member of your company.`);

			const { adapter } = await authForRequest(env).$context;
			const pending = await adapter.findMany<{ id: string; role: string; expiresAt: Date }>({
				model: "invitation",
				where: [
					{ field: "organizationId", value: tenant.orgId },
					{ field: "email", value: email },
					{ field: "status", value: "pending" },
				],
			});
			let invitation = pending.find((i) => new Date(i.expiresAt).getTime() > Date.now() && i.role === role);
			if (!invitation) {
				invitation = await adapter.create<Record<string, unknown>, { id: string; role: string; expiresAt: Date }>({
					model: "invitation",
					data: {
						organizationId: tenant.orgId,
						email,
						role,
						status: "pending",
						expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000),
						inviterId: tenant.userId,
						createdAt: new Date(),
					},
				});
			}
			const acceptUrl = new URL(`/accept-invitation?id=${encodeURIComponent(invitation.id)}`, env.BETTER_AUTH_URL).href;
			const expiresAt = new Date(invitation.expiresAt).toISOString();
			return {
				content: [
					{
						type: "text",
						text: `Invited ${email} as ${role}. Give them this link (it works until ${expiresAt}): ${acceptUrl}\nThey sign in or sign up with ${email} and accept. This server sends no email, so their address must be verified first (an operator runs npm run auth:verify-email).`,
					},
				],
				structuredContent: { email, role, acceptUrl, expiresAt },
			};
		},
	);

	server.registerTool(
		"remove_member",
		{
			title: "Remove someone from the company",
			description:
				"Remove a person from the company by email. They lose access to the company's data on their very next request, even if their connection's token hasn't expired. Only company admins may, and an admin can't remove themselves. Confirm with the user first.",
			inputSchema: z.object({ email: Email.describe("The email of the member to remove.") }),
			outputSchema: z.object({ email: z.string(), removed: z.literal(true) }),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ email }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			if (tenant.role !== "admin") return forbidden(tenant, "remove people");
			// Only members of the caller's own company can be found, so the answer
			// for someone in another company is the same as for a stranger.
			const member = await env.DB.prepare(
				`select m.id, m."userId" as user_id from "member" m join "user" u on u.id = m."userId" where m."organizationId" = ? and lower(u.email) = ?`,
			)
				.bind(tenant.orgId, email)
				.first<{ id: string; user_id: string }>();
			if (!member) return toolError(`No member with the email ${email} in your company. Use list_company_members to see who is in it.`);
			if (member.user_id === tenant.userId) {
				return toolError("You can't remove yourself. Ask another admin of your company to remove you.");
			}
			const { adapter } = await authForRequest(env).$context;
			await adapter.delete({ model: "member", where: [{ field: "id", value: member.id }] });
			return {
				content: [{ type: "text", text: `Removed ${email} from your company. They lose access on their next request.` }],
				structuredContent: { email, removed: true as const },
			};
		},
	);
}
