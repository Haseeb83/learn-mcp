import aCredit from "../policies/company-a/credit-terms.md?raw";
import aDiscounts from "../policies/company-a/discounts.md?raw";
import aReturns from "../policies/company-a/returns.md?raw";
import bCredit from "../policies/company-b/credit-terms.md?raw";
import bDiscounts from "../policies/company-b/discounts.md?raw";
import bReturns from "../policies/company-b/returns.md?raw";
import { splitPolicy } from "../src/policy-text.ts";
import { testEmbedding } from "../src/test-embedder.ts";
import { env } from "cloudflare:workers";
import pg from "pg";

// Which test database: the shared one, or the dedicated (enterprise) one.
export type Database = "shared" | "enterprise";

const OWNER = (database: Database) => (database === "shared" ? env.TEST_OWNER_URL : env.TEST_OWNER_URL_ENTERPRISE);
const CONNECTOR = (database: Database) => (database === "shared" ? env.TEST_CONNECTOR_URL : env.TEST_CONNECTOR_URL_ENTERPRISE);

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
export async function seedCompany(orgId: string, database: Database = "shared"): Promise<number> {
	return withClient(OWNER(database), async (client) => {
		const { rows } = await client.query<{ copied: number }>("select copy_demo_data($1) as copied", [orgId]);
		return rows[0]!.copied;
	});
}

// Puts a company on the dedicated tier, as scripts/set-tier.mjs does: a row in
// the shared database's tenants table naming the enterprise binding.
export async function makeDedicated(orgId: string): Promise<void> {
	await asOwner("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [orgId]);
}

// A query as the owner, who bypasses row-level security on Neon: it sees every company.
export async function asOwner<T extends pg.QueryResultRow = Record<string, unknown>>(
	sql: string,
	params: unknown[] = [],
	database: Database = "shared",
): Promise<T[]> {
	return withClient(OWNER(database), async (client) => (await client.query<T>(sql, params)).rows);
}

// Statements as stockroom_connector in one transaction, with app.tenant_id set
// to `orgId` (or not set at all when null), exactly as forTenant() does. Rolled
// back at the end, so a test can try writes without leaving anything behind.
// Each statement's result is returned, or its Postgres error code ("42501" for
// a row-level security or permission refusal).
export async function asConnector(
	orgId: string | null,
	statements: [string, unknown[]?][],
	database: Database = "shared",
): Promise<(pg.QueryResult | { error: string })[]> {
	return withClient(CONNECTOR(database), async (client) => {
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

// The policy sets in policies/, as text (Vite's ?raw), so tests need no file system.

const POLICY_SETS = {
	"company-a": { discounts: aDiscounts, returns: aReturns, "credit-terms": aCredit },
	"company-b": { discounts: bDiscounts, returns: bReturns, "credit-terms": bCredit },
};

const asVector = (vector: number[]) => `[${vector.join(",")}]`;

// Loads a policy set and product embeddings into a company with the test
// embedder, as `npm run embed -- --embedder test` does.
export async function loadPolicies(orgId: string, set: keyof typeof POLICY_SETS, database: Database = "shared"): Promise<void> {
	await withClient(OWNER(database), async (client) => {
		await client.query("begin");
		await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
		for (const [documentId, text] of Object.entries(POLICY_SETS[set])) {
			const policy = splitPolicy(text, documentId);
			await client.query("delete from policy_documents where org_id = $1 and document_id = $2", [orgId, documentId]);
			await client.query("insert into policy_documents (org_id, document_id, title) values ($1, $2, $3)", [orgId, documentId, policy.title]);
			for (const passage of policy.passages) {
				await client.query("insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)", [
					orgId,
					documentId,
					passage.line,
					passage.content,
					asVector(testEmbedding(passage.content)),
				]);
			}
		}
		const products = (await client.query<{ product_id: string; description: string }>("select product_id, description from products where org_id = $1", [orgId])).rows;
		for (const product of products) {
			await client.query("update products set description_embedding = $3::vector where org_id = $1 and product_id = $2", [
				orgId,
				product.product_id,
				asVector(testEmbedding(product.description)),
			]);
		}
		await client.query("commit");
	});
}
