import { env } from "cloudflare:workers";
import pg from "pg";

async function withClient<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
	const client = new pg.Client({ connectionString });
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		return await work(client);
	} finally {
		await client.end();
	}
}

// Copies the demo company's sales into a test user's company, as
// `npm run db:seed` does for a real account. Returns the number of orders copied.
export async function seedCompany(orgId: string): Promise<number> {
	return withClient(env.TEST_OWNER_URL, async (client) => {
		const { rows } = await client.query<{ copied: number }>("select copy_demo_data($1) as copied", [orgId]);
		return rows[0]!.copied;
	});
}

// A query as the owner, who bypasses row-level security on Neon: it sees every company.
export async function asOwner<T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
	return withClient(env.TEST_OWNER_URL, async (client) => (await client.query<T>(sql, params)).rows);
}

// Statements as stockroom_connector in one transaction, with app.tenant_id set
// to `orgId` (or not set at all when null), exactly as forTenant() does. Rolled
// back at the end, so a test can try writes without leaving anything behind.
// Each statement's result is returned, or its Postgres error code ("42501" for
// a row-level security or permission refusal).
export async function asConnector(orgId: string | null, statements: [string, unknown[]?][]): Promise<(pg.QueryResult | { error: string })[]> {
	return withClient(env.TEST_CONNECTOR_URL, async (client) => {
		const results: (pg.QueryResult | { error: string })[] = [];
		await client.query("begin");
		try {
			if (orgId !== null) await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
			for (const [sql, params] of statements) {
				await client.query("savepoint attempt");
				try {
					results.push(await client.query(sql, params));
					await client.query("release savepoint attempt");
				} catch (error) {
					results.push({ error: (error as { code?: string }).code ?? "unknown" });
					await client.query("rollback to savepoint attempt");
				}
			}
		} finally {
			await client.query("rollback");
		}
		return results;
	});
}
