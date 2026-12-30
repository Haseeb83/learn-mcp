// Copies the demo company's year of sales into a real company, so a signed-in
// account has data to ask about. Safe to run twice: a company that already has
// customers is left alone.
//
//   npm run db:seed -- --email you@example.com   the company of that user on the
//                                                deployed server (looked up in D1)
//   npm run db:seed -- --org <orgId>             a company by its ID
//
// It writes to the database in DATABASE_URL (from .dev.vars, or the environment).
// Sign in from Claude or ChatGPT first: that is what creates your company.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";

const { values } = parseArgs({ options: { email: { type: "string" }, org: { type: "string" } } });

function orgOfEmail(email) {
	// The auth database's ID, from cloudflare.config.ts, so the lookup reads this step's D1.
	const config = readFileSync(new URL("../cloudflare.config.ts", import.meta.url), "utf8");
	const databaseId = config.match(/bindings\.d1\(\{[^}]*id: "([^"]+)"/)?.[1];
	if (!databaseId) throw new Error("Couldn't find the D1 database ID in cloudflare.config.ts.");
	// Fixed SQL; the email only ever travels as a quoted literal with quotes doubled.
	const sql = `select m."organizationId" as org from "member" m join "user" u on u.id = m."userId" where u.email = '${email.replace(/'/g, "''")}' order by m."createdAt" limit 1`;
	// cf's own entry file runs under Node with no shell in between, so the SQL
	// (quotes, spaces and all) reaches cf as one argument on Windows too.
	const cf = fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url));
	const output = execFileSync(process.execPath, [cf, "d1", "query", databaseId, "--sql", sql], { encoding: "utf8" });
	const json = JSON.parse(output.slice(output.indexOf("[")));
	const org = json[0]?.results?.[0]?.org;
	if (!org) throw new Error(`No user ${email} on the deployed server yet. Sign in from Claude or ChatGPT first.`);
	return org;
}

const orgId = values.org ?? (values.email ? orgOfEmail(values.email) : undefined);
if (!orgId) {
	console.error("Say whose company: --email you@example.com or --org <orgId>.");
	process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	const { rows } = await client.query("select copy_demo_data($1) as copied", [orgId]);
	const copied = rows[0].copied;
	console.log(copied ? `Copied ${copied} demo orders into company ${orgId}.` : `Company ${orgId} already has sales data; nothing copied.`);
} finally {
	await client.end();
}
