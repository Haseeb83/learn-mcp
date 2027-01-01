import { env } from "cloudflare:workers";
import pg from "pg";
import type { Identity } from "./auth/identity.ts";

// One tenant context per request (book lessons 18.9 to 18.14). Resolved once in
// the Worker, before any tool runs, and handed to every tool, resource and
// prompt. Nothing a client or the model sends can change it:
// * the company (orgId) comes only from the verified access token: the user
//   chose it when they connected, and a token speaks for that one company for
//   its whole life;
// * membership and role are read from the auth database on every request, so a
//   removed member or a demoted admin loses access on their next call;
// * the tier comes from the shared database's tenants table.
// Membership decides which company's data a call may touch; the role decides
// what the call may do there.

export type Tier = "shared" | "dedicated";

// The Hyperdrive bindings a company's database can be reached through.
export type DatabaseBinding = "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
const DATABASE_BINDINGS: readonly DatabaseBinding[] = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"];

export type TenantContext = Identity & {
	tier: Tier;
	databaseBinding: DatabaseBinding;
	// Ties together every log line, queue message and job this request causes.
	requestId: string;
};

// Reads the company's tier from the shared database, as the company itself
// (row-level security shows a company only its own tenants row). No row means
// the shared tier.
export async function resolveTenant(identity: Identity, requestId: string): Promise<TenantContext> {
	const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	let row: { tier: Tier; database_binding: string } | undefined;
	try {
		await client.query("begin read only");
		await client.query("select set_config('app.tenant_id', $1, true)", [identity.orgId]);
		row = (await client.query<{ tier: Tier; database_binding: string }>("select tier, database_binding from tenants where org_id = $1", [identity.orgId])).rows[0];
		await client.query("commit");
	} finally {
		await client.end().catch(() => {});
	}
	const binding = row?.database_binding ?? "HYPERDRIVE";
	// Fail closed: a tenants row naming a binding this Worker doesn't have is a
	// configuration error, never a reason to fall back to the shared database.
	if (!DATABASE_BINDINGS.includes(binding as DatabaseBinding)) {
		throw new Error(`Company ${identity.orgId} is set to use ${binding}, which this Worker doesn't have.`);
	}
	return { ...identity, tier: row?.tier ?? "shared", databaseBinding: binding as DatabaseBinding, requestId };
}

// The connection string for the company's own database.
export function connectionStringFor(tenant: Pick<TenantContext, "databaseBinding">): string {
	return env[tenant.databaseBinding].connectionString;
}

// A KV key that starts with the company: org:<orgId>:<parts...>. Every KV key
// that holds company data is built here, so no key can be shared by two companies.
export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: string[]): string {
	if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
	for (const part of [tenant.orgId, ...parts]) {
		// A ":" in a part could make one company's key look like another's.
		if (!part || part.includes(":")) throw new Error(`Invalid key part: "${part}"`);
	}
	return ["org", tenant.orgId, ...parts].join(":");
}

// A Durable Object name (step 11): org:<orgId>:user:<userId> for one person's
// state, or org:<orgId> for company-wide state. Always from the verified
// context, never from tool input.
export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
	return scope === "user" ? tenantKey(tenant, "user", tenant.userId) : tenantKey(tenant, "company");
}

// What every queue message, Workflow run, task and event carries (steps 12 to
// 15), so the code that handles it later can re-check that this user still may
// act for this company before it touches data.
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function tenantEnvelope(tenant: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
	return { orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId };
}
