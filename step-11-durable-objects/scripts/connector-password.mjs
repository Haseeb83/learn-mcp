// Gives the Worker's database role (stockroom_connector, created by migration
// 0006) a new random password on the branch in DATABASE_URL, and writes the
// connector's connection string where it's needed. The password is never printed.
//
//   node --env-file=.dev.vars scripts/connector-password.mjs --dev-vars
//       for npm run dev: writes DEV_CONNECTOR_URL into .dev.vars
//   node scripts/connector-password.mjs --hyperdrive-json <name>
//       for deploying: writes hyperdrive.json (git-ignored), the request that
//       creates a Hyperdrive config with query caching off. Delete it after use.
//
// A new password replaces the old one, so anything still using the old one
// (an existing Hyperdrive config, for example) stops working until updated.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import pg from "pg";

const ROLE = "stockroom_connector";
const { values } = parseArgs({ options: { "dev-vars": { type: "boolean" }, "hyperdrive-json": { type: "string" } } });
if (!values["dev-vars"] && !values["hyperdrive-json"]) {
	console.error("Say where the connector's connection string goes: --dev-vars or --hyperdrive-json <name>.");
	process.exit(1);
}

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) throw new Error("DATABASE_URL (the branch owner's connection string) is not set.");

// 32 random bytes in base64url: letters, digits, - and _ only, so it is safe
// to put in the SQL below, and long enough for Neon's password rules.
const password = randomBytes(32).toString("base64url");
const client = new pg.Client({ connectionString: ownerUrl });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	// ALTER ROLE takes no query parameters, hence the checked literal.
	if (!/^[A-Za-z0-9_-]+$/.test(password)) throw new Error("unexpected password characters");
	await client.query(`alter role ${ROLE} with password '${password}'`);
} finally {
	await client.end();
}

const connectorUrl = new URL(ownerUrl);
connectorUrl.username = ROLE;
connectorUrl.password = password;

if (values["dev-vars"]) {
	const lines = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("DEV_CONNECTOR_URL")) : [];
	lines.push(`DEV_CONNECTOR_URL=${connectorUrl.href}`);
	// The role belongs to the branch, so the same password opens each dedicated
	// database on it: DEDICATED_DATABASE_URL_X gets a DEV_CONNECTOR_URL_X.
	for (const [name, url] of Object.entries(process.env)) {
		if (!name.startsWith("DEDICATED_DATABASE_URL_") || !url) continue;
		const dedicated = new URL(connectorUrl);
		dedicated.pathname = new URL(url).pathname;
		lines.push(`DEV_CONNECTOR_URL_${name.slice("DEDICATED_DATABASE_URL_".length)}=${dedicated.href}`);
	}
	writeFileSync(".dev.vars", `${lines.join("\n")}\n`);
	console.log(`Set a new password for ${ROLE} and wrote DEV_CONNECTOR_URL to .dev.vars.`);
}

if (values["hyperdrive-json"]) {
	// The request body for: npx cf hyperdrive create --body (Get-Content hyperdrive.json -Raw)
	const body = {
		name: values["hyperdrive-json"],
		origin: {
			scheme: "postgres",
			host: connectorUrl.hostname.replace("-pooler", ""),
			port: 5432,
			database: connectorUrl.pathname.slice(1),
			user: ROLE,
			password,
		},
		// Off, because a cache that doesn't see app.tenant_id could hand one
		// company's cached result to another (book lesson 19.9).
		caching: { disabled: true },
	};
	writeFileSync("hyperdrive.json", JSON.stringify(body, null, 2));
	console.log(`Set a new password for ${ROLE} and wrote hyperdrive.json for ${values["hyperdrive-json"]}. Delete it once the config is created.`);
}
