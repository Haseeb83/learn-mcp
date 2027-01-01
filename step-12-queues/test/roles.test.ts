import { describe, expect, it } from "vitest";
import { asConnector, asOwner } from "./seed.ts";

// The gaps row-level security doesn't cover by itself (book lesson 19.10),
// checked in the catalog of the real test database.

const BUSINESS_TABLES = [
	"customers",
	"categories",
	"products",
	"orders",
	"order_items",
	"staging.flat_sales",
	"tenants",
	"company_settings",
	"policy_documents",
	"policy_passages",
	"company_playbooks",
	"imports",
	"import_rows",
];

describe("the connector role", () => {
	it("doesn't bypass row-level security, and isn't a superuser", async () => {
		const [role] = await asOwner<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
			"select rolbypassrls, rolsuper, rolcreaterole, rolcreatedb from pg_roles where rolname = 'stockroom_connector'",
		);
		expect(role).toEqual({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
	});

	it("isn't a member of any role, so it inherits nothing (such as neon_superuser)", async () => {
		const memberships = await asOwner("select roleid::regrole::text as role from pg_auth_members where member = 'stockroom_connector'::regrole");
		expect(memberships).toEqual([]);
	});

	it("can read and write business rows but not change the schema", async () => {
		const results = await asConnector("anyone", [["create table public.sneaky (x int)"], ["alter table customers add column note text"], ["drop table order_items"]]);
		for (const result of results) expect(result).toEqual({ error: "42501" });
	});
});

describe("row-level security", () => {
	it("is enabled and forced on every business table", async () => {
		const tables = await asOwner<{ table: string; enabled: boolean; forced: boolean; policies: number }>(
			`select c.oid::regclass::text as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
				(select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
			from pg_class c where c.oid::regclass::text = any($1)`,
			[BUSINESS_TABLES],
		);
		expect(tables).toHaveLength(BUSINESS_TABLES.length);
		for (const table of tables) expect(table, table.table).toMatchObject({ enabled: true, forced: true, policies: 1 });
	});

	it("has a WITH CHECK that tests the company, the same as USING, on every policy", async () => {
		const policies = await asOwner<{ table: string; using: string; check: string; roles: string[] }>(
			`select polrelid::regclass::text as table, pg_get_expr(polqual, polrelid) as using,
				pg_get_expr(polwithcheck, polrelid) as check, polroles::regrole[]::text[] as roles
			from pg_policy`,
		);
		for (const policy of policies) {
			expect(policy.using, policy.table).toContain("current_setting('app.tenant_id'::text, true)");
			expect(policy.check, policy.table).toBe(policy.using);
			// 0 means PUBLIC: every role, not only the connector.
			expect(policy.roles, policy.table).toEqual(["-"]);
		}
	});
});

describe("what row-level security doesn't cover", () => {
	it("lets nobody TRUNCATE a business table, the owner included", async () => {
		const grants = await asOwner<{ table: string; role: string }>(
			`select t.name as table, r.rolname as role
			from unnest($1::text[]) as t (name)
			cross join pg_roles r
			where r.rolname in ('stockroom_connector', current_user) and has_table_privilege(r.oid, t.name, 'TRUNCATE')`,
			[BUSINESS_TABLES],
		);
		expect(grants).toEqual([]);
	});

	it("gives the connector no SECURITY DEFINER function, and can't run the seed function", async () => {
		const definers = await asOwner(
			`select p.oid::regprocedure::text as function from pg_proc p
			where p.prosecdef and p.pronamespace in ('public'::regnamespace, 'staging'::regnamespace)
				and has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')`,
		);
		expect(definers).toEqual([]);
		const [seed] = await asConnector("anyone", [["select copy_demo_data('anyone')"]]);
		expect(seed).toEqual({ error: "42501" });
	});

	it("has no views or materialized views the connector can read past the policies", async () => {
		const views = await asOwner(
			`select c.oid::regclass::text as view, c.relkind from pg_class c
			where c.relkind in ('v', 'm') and c.relnamespace in ('public'::regnamespace, 'staging'::regnamespace)
				and has_table_privilege('stockroom_connector', c.oid, 'SELECT')
				and (c.relkind = 'm' or not coalesce('security_invoker=true' = any(c.reloptions), false))`,
		);
		expect(views).toEqual([]);
	});

	it("keeps the migrations table and the normalization steps owner-only", async () => {
		const results = await asConnector("anyone", [
			["select * from public.schema_migrations"],
			["select * from staging.sales_1nf"],
			["select * from staging.orders_2nf"],
		]);
		for (const result of results) expect(result).toEqual({ error: "42501" });
	});
});
