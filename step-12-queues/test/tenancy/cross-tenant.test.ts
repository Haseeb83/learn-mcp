import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../../src/auth/auth.ts";
import {
	browserRequest,
	browserSession,
	type Connection,
	connectExistingUser,
	connectNewUser,
	mcpRequest,
	rpc,
} from "../helpers.ts";
import { asConnector, asOwner, makeDedicated, seedCompany } from "../seed.ts";

// The cross-tenant suite. Company A is on the shared tier (the shared
// database, kept apart by row-level security). Company B is on the dedicated
// tier, in its own database, and its customers are renamed "… (B)" so a leak
// shows up as text. Acting as company A, every way into company B's data is
// tried, and every one must fail.

let a: Connection; // admin of company A (shared)
let b: Connection; // admin of company B (dedicated)

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

beforeAll(async () => {
	a = await connectNewUser("admin@company-a.test");
	b = await connectNewUser("admin@company-b.test");
	await seedCompany(a.orgId, "shared");
	await makeDedicated(b.orgId);
	await seedCompany(b.orgId, "enterprise");
	await asOwner("update customers set name = name || ' (B)' where org_id = $1", [b.orgId], "enterprise");
	// An order only company B has: A's numbers stop at SO-2026-0241.
	const created = await callTool(b, "create_order", { customer: "Karachi Foods (B)", items: [{ product: "Tea 950g", quantity: 1 }], ordered_on: "2026-12-31" });
	expect((created.structuredContent as { order_ref: string }).order_ref).toBe("SO-2026-0242");
});

describe("the tenant router", () => {
	it("keeps company B's data in its dedicated database only", async () => {
		const [shared] = await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [b.orgId], "shared");
		const [dedicated] = await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [b.orgId], "enterprise");
		expect(shared!.n).toBe(0);
		expect(dedicated!.n).toBe(242);
	});

	it("sends each company's tools to its own database, without the tools knowing", async () => {
		const forB = JSON.stringify((await callTool(b, "list_orders", { limit: 5 })).structuredContent);
		const forA = JSON.stringify((await callTool(a, "list_orders", { limit: 5 })).structuredContent);
		expect(forB).toContain("(B)");
		expect(forA).not.toContain("(B)");
	});
});

describe("acting as company A, nothing of company B's can be reached", () => {
	it("a guessed order reference: the same answer as an order that doesn't exist", async () => {
		const guessed = await callTool(a, "get_order", { order_ref: "SO-2026-0242" });
		const missing = await callTool(a, "get_order", { order_ref: "SO-2026-9999" });
		expect(guessed.isError).toBe(true);
		expect(guessed.content[0]!.text.replace("0242", "N")).toBe(missing.content[0]!.text.replace("9999", "N"));
		// Company B reads its own.
		expect((await callTool(b, "get_order", { order_ref: "SO-2026-0242" })).isError).toBeFalsy();
	});

	it("a guessed resource URI, and the resource list", async () => {
		const read = await rpc(a.token, "resources/read", { uri: "order://SO-2026-0242" }, "order://SO-2026-0242");
		expect(read.error?.message).toContain("No order SO-2026-0242 in your company");
		const list = await rpc(a.token, "resources/list", {});
		expect(JSON.stringify(list.result)).not.toContain("(B)");
	});

	it("a KV key: company B's cached settings never reach company A", async () => {
		const changed = await callTool(b, "update_company_settings", { currency: "USD", sales_threshold: 5000 });
		expect(changed.isError).toBeFalsy();
		await callTool(b, "get_company_settings"); // caches B's settings under org:<B>:settings
		expect(await env.CACHE.get(`org:${b.orgId}:settings`)).toContain("USD");

		const forA = (await callTool(a, "get_company_settings")).structuredContent as { currency: string };
		expect(forA.currency).toBe("PKR");
		const keys = (await env.CACHE.list({ prefix: `org:${a.orgId}:` })).keys.map((key) => key.name);
		expect(keys).toEqual([`org:${a.orgId}:settings`]);
	});

	it("a query with its WHERE clause removed: row-level security still shows only company A", async () => {
		const [shared] = await asConnector(a.orgId, [["select distinct org_id from customers"]], "shared");
		expect((shared as { rows: { org_id: string }[] }).rows.map((row) => row.org_id)).toEqual([a.orgId]);
		// Company A's company setting can't open company B's dedicated database's rows either.
		const [dedicated] = await asConnector(a.orgId, [["select count(*)::int as n from customers"]], "enterprise");
		expect((dedicated as { rows: { n: number }[] }).rows[0]!.n).toBe(0);
	});

	it("a tool argument that names company B is ignored: no tool takes a company or user ID", async () => {
		const sneaky = await callTool(a, "list_orders", { limit: 5, org_id: b.orgId, orgId: b.orgId, user_id: b.userId });
		expect(JSON.stringify(sneaky.structuredContent)).not.toContain("(B)");

		const tools = (await rpc(a.token, "tools/list", {})).result as { tools: { name: string; inputSchema: { properties?: object } }[] };
		for (const tool of tools.tools) {
			const fields = Object.keys(tool.inputSchema.properties ?? {});
			expect(fields.filter((field) => /org|company|tenant|user/i.test(field)), tool.name).toEqual([]);
		}
	});

	it("switching to a company the user doesn't belong to is refused", async () => {
		const cookie = await browserSession("admin@company-a.test");
		const response = await browserRequest("/api/auth/organization/set-active", cookie, { organizationId: b.orgId });
		expect(response.ok).toBe(false);
		// The token still speaks for company A only.
		expect(JSON.stringify((await callTool(a, "list_orders", { limit: 5 })).structuredContent)).not.toContain("(B)");
	});
});

describe("membership and role, checked on every request", () => {
	it("a removed member loses access on their next call, though the token hasn't expired", async () => {
		const first = await connectNewUser("member@company-a.test");
		await authForRequest(env).api.addMember({ body: { userId: first.userId, organizationId: a.orgId, role: "member" } });
		const member = await connectExistingUser("member@company-a.test", a.orgId);
		expect((await mcpRequest(member.token, "tools/list", {})).status).toBe(200);

		const removed = await callTool(a, "remove_member", { email: "member@company-a.test" });
		expect(removed.isError).toBeFalsy();
		expect((await mcpRequest(member.token, "tools/list", {})).status).toBe(403);
	});

	it("a member can't change settings or members; a demoted admin loses admin rights at once", async () => {
		const first = await connectNewUser("second-admin@company-a.test");
		await authForRequest(env).api.addMember({ body: { userId: first.userId, organizationId: a.orgId, role: "admin" } });
		const admin = await connectExistingUser("second-admin@company-a.test", a.orgId);
		expect((await callTool(admin, "update_company_settings", { fiscal_year_start_month: 1 })).isError).toBeFalsy();

		await env.DB.prepare(`update "member" set role = 'member' where "userId" = ? and "organizationId" = ?`).bind(admin.userId, a.orgId).run();
		for (const [name, args] of [
			["update_company_settings", { fiscal_year_start_month: 7 }],
			["invite_member", { email: "x@company-a.test" }],
			["remove_member", { email: "admin@company-a.test" }],
		] as const) {
			const result = await callTool(admin, name, args);
			expect(result.isError, name).toBe(true);
			expect(result.content[0]!.text, name).toContain("403 Forbidden");
		}
	});

	it("an admin can't remove someone from another company, and gets the same answer as for a stranger", async () => {
		const other = await callTool(a, "remove_member", { email: "admin@company-b.test" });
		const stranger = await callTool(a, "remove_member", { email: "nobody@nowhere.test" });
		expect(other.isError).toBe(true);
		expect(other.content[0]!.text.replace("admin@company-b.test", "E")).toBe(stranger.content[0]!.text.replace("nobody@nowhere.test", "E"));
		expect((await mcpRequest(b.token, "tools/list", {})).status).toBe(200);
	});
});

describe("invitations", () => {
	it("can be accepted only by the invited email, once it is verified", async () => {
		const invited = await callTool(a, "invite_member", { email: "new.hire@company-a.test", role: "member" });
		expect(invited.isError).toBeFalsy();
		const link = new URL((invited.structuredContent as { acceptUrl: string }).acceptUrl);
		const invitationId = link.searchParams.get("id")!;

		// Someone else, signed in, can't use the link.
		const outsider = await browserSession("outsider@elsewhere.test", { newAccount: true });
		expect(await (await browserRequest(link.pathname + link.search, outsider)).text()).toContain("for another email address");
		expect((await browserRequest("/api/auth/organization/accept-invitation", outsider, { invitationId })).ok).toBe(false);

		// The invited person, with an unverified email, can't either.
		const invitee = await browserSession("new.hire@company-a.test", { newAccount: true });
		// The page escapes the apostrophe in "isn't", so match the words after it.
		expect(await (await browserRequest(link.pathname + link.search, invitee)).text()).toContain("verified yet");
		expect((await browserRequest("/api/auth/organization/accept-invitation", invitee, { invitationId })).ok).toBe(false);

		// Once an operator has verified the address (npm run auth:verify-email), they can.
		await env.DB.prepare(`update "user" set "emailVerified" = 1 where email = ?`).bind("new.hire@company-a.test").run();
		const page = await (await browserRequest(link.pathname + link.search, invitee)).text();
		expect(page).toContain("Join");
		expect((await browserRequest("/api/auth/organization/accept-invitation", invitee, { invitationId })).ok).toBe(true);

		const members = (await callTool(a, "list_company_members")).structuredContent as { members: { email: string; role: string }[] };
		expect(members.members).toContainEqual(expect.objectContaining({ email: "new.hire@company-a.test", role: "member" }));
	});

	it("a member can't invite anyone", async () => {
		const first = await connectNewUser("plain@company-a.test");
		await authForRequest(env).api.addMember({ body: { userId: first.userId, organizationId: a.orgId, role: "member" } });
		const member = await connectExistingUser("plain@company-a.test", a.orgId);
		const result = await callTool(member, "invite_member", { email: "friend@company-a.test" });
		expect(result.isError).toBe(true);
		expect(result.content[0]!.text).toContain("403 Forbidden");
	});
});
