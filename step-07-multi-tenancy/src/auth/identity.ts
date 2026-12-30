import type { AuthInfo } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant.ts";
import { ORG_CLAIM } from "./auth.ts";

export type Role = "admin" | "member";

// The verified access token's claims, as requireMcpAuth hands them over.
export type Claims = { [claim: string]: unknown; sub?: string; exp?: number };

// Who is calling, as every tool sees it. Built by the server from the verified
// access token and the member table, never from anything the model sends.
export type Identity = {
	userId: string;
	// The company (tenant) the user chose when they connected.
	orgId: string;
	// Their role in that company right now.
	role: Role;
};

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; reason: string };

// Resolves the caller for one request. The role is read from D1 every time, not
// trusted from the token, so removing someone from a company or demoting them
// takes effect on their very next call.
export async function resolveIdentity(db: D1Database, claims: Claims): Promise<IdentityResult> {
	const userId = claims.sub;
	const orgId = claims[ORG_CLAIM];
	if (typeof userId !== "string" || typeof orgId !== "string") {
		return { ok: false, reason: "This connection has no company. Remove the connector and connect again." };
	}
	const member = await db
		.prepare(`select role from "member" where "userId" = ? and "organizationId" = ? limit 1`)
		.bind(userId, orgId)
		.first<{ role: string }>();
	if (!member) {
		return {
			ok: false,
			reason: "You are no longer a member of the company this connection was made for. Connect again and choose a company you belong to.",
		};
	}
	return { ok: true, identity: { userId, orgId, role: toRole(member.role) } };
}

// Better Auth stores roles as a comma-separated list. Only admin (or owner, its
// default name for a company's creator) gets admin rights; anything else is a member.
function toRole(stored: string): Role {
	const roles = stored.split(",").map((role) => role.trim());
	return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

// The tenant context travels from the Worker to the per-request MCP server
// inside the SDK's AuthInfo, which the handler passes to the server factory.
export function toAuthInfo(token: string, claims: Claims, tenant: TenantContext): AuthInfo {
	const clientId = typeof claims.azp === "string" ? claims.azp : String(claims.client_id ?? "");
	const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
	return { token, clientId, scopes, expiresAt: claims.exp, extra: { tenant } };
}

export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
	const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
	// Only reachable if /mcp were served without the auth check: fail closed.
	if (!tenant) throw new Error("No verified tenant context for this request.");
	return tenant;
}
