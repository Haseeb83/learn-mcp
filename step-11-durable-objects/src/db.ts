import pg from "pg";
import { connectionStringFor, type TenantContext } from "./tenant.ts";

// The business database: Neon Postgres through Cloudflare Hyperdrive, with
// node-postgres (pg). Hyperdrive keeps a pool of connections open near the
// database, so a Client here is cheap: connecting to Hyperdrive is local, and
// it hands the queries to an already-open connection to Neon.
//
// The Worker connects as stockroom_connector, which has no BYPASSRLS, so
// row-level security (migration 0007) decides which rows every query sees.

export type Db = Pick<pg.Client, "query">;

// The one way tools reach the database, and the tenant router. It opens a
// transaction on the company's own database (the shared one for shared-tier
// companies, their dedicated one for enterprise companies), sets the company
// from the verified token, runs the tool's queries and commits:
//
//   select set_config('app.tenant_id', $1, true)
//
// `true` makes the setting local to this transaction, so when Hyperdrive hands
// the connection to the next request, no company is left on it. Tools never
// know which tier they are on: they call forTenant and get a database.
export async function forTenant<T>(
	tenant: Pick<TenantContext, "orgId" | "databaseBinding">,
	work: (db: Db) => Promise<T>,
	{ readOnly = false }: { readOnly?: boolean } = {},
): Promise<T> {
	const client = new pg.Client({ connectionString: connectionStringFor(tenant) });
	// Without a listener, a dropped connection is an unhandled error that takes
	// the whole request down. With one, it is logged and the query fails cleanly.
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		// Read-only tools can't change data even by mistake.
		await client.query(readOnly ? "begin read only" : "begin");
		await client.query("select set_config('app.tenant_id', $1, true)", [tenant.orgId]);
		const result = await work(client);
		await client.query("commit");
		return result;
	} catch (error) {
		await client.query("rollback").catch(() => {});
		throw error;
	} finally {
		await client.end().catch(() => {});
	}
}

// Logs a failed query without the row data a Postgres error can carry (a
// unique violation's detail repeats the values), so no company's rows end up
// in the Worker's logs.
export function logDbError(where: string, error: unknown): void {
	const { code, message } = (error ?? {}) as { code?: string; message?: string };
	console.error(`${where} failed:`, code ?? "", message ?? String(error));
}
