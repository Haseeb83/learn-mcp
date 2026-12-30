// Shared by the operator scripts (seed, set-tier, verify-email).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

// This step's auth database ID, from cloudflare.config.ts.
export function authDatabaseId() {
	const config = readFileSync(new URL("../cloudflare.config.ts", import.meta.url), "utf8");
	const id = config.match(/bindings\.d1\(\{[^}]*id: "([^"]+)"/)?.[1];
	if (!id) throw new Error("Couldn't find the D1 database ID in cloudflare.config.ts.");
	return id;
}

// Runs one fixed SQL statement on the deployed auth database (D1) and returns its rows.
// cf's own entry file runs under Node with no shell in between, so the SQL
// (quotes, spaces and all) reaches cf as one argument on Windows too.
export function queryAuthDatabase(sql) {
	const cf = fileURLToPath(new URL("../node_modules/cf/bin/cf", import.meta.url));
	const output = execFileSync(process.execPath, [cf, "d1", "query", authDatabaseId(), "--sql", sql], { encoding: "utf8" });
	return JSON.parse(output.slice(output.indexOf("[")))[0]?.results ?? [];
}

// An email as a SQL string literal: quotes doubled, so it can't end the string.
export function sqlString(text) {
	return `'${String(text).replace(/'/g, "''")}'`;
}

// The company of a user on the deployed server: their first membership.
export function orgOfEmail(email) {
	const [row] = queryAuthDatabase(
		`select m."organizationId" as org from "member" m join "user" u on u.id = m."userId" where u.email = ${sqlString(email)} order by m."createdAt" limit 1`,
	);
	if (!row?.org) throw new Error(`No user ${email} on the deployed server yet. Sign in from Claude or ChatGPT first.`);
	return row.org;
}

// The owner's connection string for the database a company lives in: the shared
// one, or the dedicated one its tenants row names (HYPERDRIVE_ENTERPRISE uses
// DEDICATED_DATABASE_URL_ENTERPRISE).
export async function ownerUrlFor(orgId) {
	const shared = process.env.DATABASE_URL;
	if (!shared) throw new Error("DATABASE_URL (the shared database's owner) is not set.");
	const client = new pg.Client({ connectionString: shared });
	client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
	await client.connect();
	try {
		await client.query("begin");
		await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
		const { rows } = await client.query("select database_binding from tenants where org_id = $1", [orgId]);
		await client.query("commit");
		const binding = rows[0]?.database_binding;
		if (!binding || binding === "HYPERDRIVE") return shared;
		const variable = `DEDICATED_DATABASE_URL_${binding.slice("HYPERDRIVE_".length)}`;
		const url = process.env[variable];
		if (!url) throw new Error(`${orgId} is on ${binding}, but ${variable} is not set.`);
		return url;
	} finally {
		await client.end();
	}
}
