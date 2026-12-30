import { env } from "cloudflare:workers";
import pg from "pg";

// The business database: Neon Postgres, reached with node-postgres (pg), the
// driver Neon recommends with Hyperdrive (step 6). Until then each call opens
// its own connection and closes it when done: a Worker keeps nothing between
// requests (book lesson 17.4), so there is no pool to share.

export type Db = Pick<pg.Client, "query">;

// Runs `work` in a read-only transaction. Every tool in this step only reads,
// so even a mistake in a query can't change data: Postgres refuses any write
// inside a read-only transaction.
export async function readOnly<T>(work: (db: Db) => Promise<T>): Promise<T> {
	const client = new pg.Client({ connectionString: env.DATABASE_URL });
	// Without a listener, a dropped connection is an unhandled error that takes
	// the whole request down. With one, it is logged and the query fails cleanly.
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		await client.query("begin read only");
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
