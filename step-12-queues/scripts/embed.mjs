// Loads a set of sales policies into a company, one passage per rule with its
// bge-m3 embedding, and embeds the company's product descriptions for
// find_products. It writes to the database the company lives in (shared or
// dedicated), as the owner, with the company set: one transaction, so a search
// never sees half a load.
//
//   npm run embed -- --email you@example.com --policies company-a
//   npm run embed -- --org <orgId> --policies company-b
//   add --embedder test to use the test embedder instead of Workers AI
//
// The policies are the .md files in policies/<name>/: each file is one document
// (discounts.md is "discounts"), one numbered rule per line. Embedding uses
// `cf ai run` with your Cloudflare login, so no API token is needed.

import { readdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import pg from "pg";
import { splitPolicy } from "../src/policy-text.ts";
import { embedTexts } from "./embedders.mjs";
import { orgOfEmail, ownerUrlFor } from "./lib.mjs";

const { values } = parseArgs({
	options: {
		email: { type: "string" },
		org: { type: "string" },
		policies: { type: "string" },
		embedder: { type: "string", default: "workers-ai" },
	},
});
const orgId = values.org ?? (values.email ? orgOfEmail(values.email) : undefined);
if (!orgId || !values.policies) {
	console.error("Usage: --email you@example.com (or --org <orgId>) --policies company-a [--embedder test]");
	process.exit(1);
}

const folder = new URL(`../policies/${values.policies}/`, import.meta.url);
const documents = readdirSync(folder)
	.filter((file) => file.endsWith(".md"))
	.sort()
	.map((file) => ({ id: file.slice(0, -3), ...splitPolicy(readFileSync(new URL(file, folder), "utf8"), file.slice(0, -3)) }));

const client = new pg.Client({ connectionString: await ownerUrlFor(orgId) });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	await client.query("begin");
	await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
	const products = (await client.query("select product_id, description from products where org_id = $1 and description is not null order by product_id", [orgId])).rows;

	// Everything is embedded in one go: every rule, then every product description.
	const passages = documents.flatMap((doc) => doc.passages.map((passage) => ({ doc, ...passage })));
	const vectors = embedTexts([...passages.map((p) => p.content), ...products.map((p) => p.description)], values.embedder);
	const toVector = (vector) => `[${vector.join(",")}]`;

	for (const doc of documents) {
		const previous = (await client.query("select version from policy_documents where org_id = $1 and document_id = $2", [orgId, doc.id])).rows[0]?.version ?? 0;
		await client.query("delete from policy_documents where org_id = $1 and document_id = $2", [orgId, doc.id]);
		await client.query("insert into policy_documents (org_id, document_id, title, version) values ($1, $2, $3, $4)", [orgId, doc.id, doc.title, previous + 1]);
	}
	for (const [i, passage] of passages.entries()) {
		await client.query("insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)", [
			orgId,
			passage.doc.id,
			passage.line,
			passage.content,
			toVector(vectors[i]),
		]);
	}
	for (const [i, product] of products.entries()) {
		await client.query("update products set description_embedding = $3::vector where org_id = $1 and product_id = $2", [
			orgId,
			product.product_id,
			toVector(vectors[passages.length + i]),
		]);
	}
	await client.query("commit");
	console.log(
		`Loaded ${documents.length} documents (${passages.length} rules) from policies/${values.policies} and embedded ${products.length} product descriptions for company ${orgId}, with ${values.embedder}.`,
	);
} catch (error) {
	await client.query("rollback").catch(() => {});
	throw error;
} finally {
	await client.end();
}
