// Copies the demo company's year of sales into a real company, so a signed-in
// account has data to ask about. Safe to run twice: a company that already has
// customers is left alone. It writes to the database the company lives in: the
// shared one, or its dedicated one if scripts/set-tier.mjs moved it there.
//
//   npm run db:seed -- --email you@example.com   the company of that user on the
//                                                deployed server (looked up in D1)
//   npm run db:seed -- --org <orgId>             a company by its ID
//
// Sign in from Claude or ChatGPT first: that is what creates your company.

import { parseArgs } from "node:util";
import pg from "pg";
import { orgOfEmail, ownerUrlFor } from "./lib.mjs";

const { values } = parseArgs({ options: { email: { type: "string" }, org: { type: "string" } } });
const orgId = values.org ?? (values.email ? orgOfEmail(values.email) : undefined);
if (!orgId) {
	console.error("Say whose company: --email you@example.com or --org <orgId>.");
	process.exit(1);
}

const client = new pg.Client({ connectionString: await ownerUrlFor(orgId) });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	const { rows } = await client.query("select copy_demo_data($1) as copied", [orgId]);
	const copied = rows[0].copied;
	console.log(copied ? `Copied ${copied} demo orders into company ${orgId}.` : `Company ${orgId} already has sales data; nothing copied.`);
} finally {
	await client.end();
}
