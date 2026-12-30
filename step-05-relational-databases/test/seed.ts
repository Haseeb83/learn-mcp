import { env } from "cloudflare:workers";
import pg from "pg";

// Copies the demo company's sales into a test user's company, as
// `npm run db:seed` does for a real account. Returns the number of orders copied.
export async function seedCompany(orgId: string): Promise<number> {
	const client = new pg.Client({ connectionString: env.DATABASE_URL });
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		const { rows } = await client.query<{ copied: number }>("select copy_demo_data($1) as copied", [orgId]);
		return rows[0]!.copied;
	} finally {
		await client.end();
	}
}
