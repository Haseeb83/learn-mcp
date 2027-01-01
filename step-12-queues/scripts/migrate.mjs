// Applies the numbered SQL files in db/migrations/ to a Neon database, in order,
// each one once. Applied files are recorded in public.schema_migrations, so
// running it again only applies new files.
//
//   npm run db:migrate              uses DATABASE_URL from .dev.vars (this step's branch)
//   node scripts/migrate.mjs NAME   uses the connection string in the variable NAME
//
// Each file runs in its own transaction: if any statement fails, the whole file
// is rolled back and nothing after it runs, so a database is never left half migrated.

import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = new URL("../db/migrations/", import.meta.url);

export async function migrate(connectionString, log = console.log) {
	const client = new pg.Client({ connectionString });
	// A dropped connection is logged instead of crashing the process.
	client.on("error", (error) => log(`Postgres connection error: ${error.message}`));
	await client.connect();
	try {
		await client.query(`create table if not exists public.schema_migrations (
			name text primary key,
			applied_at timestamptz not null default now()
		)`);
		const { rows } = await client.query("select name from public.schema_migrations");
		const applied = new Set(rows.map((row) => row.name));
		const files = (await readdir(MIGRATIONS_DIR)).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort();
		for (const file of files) {
			if (applied.has(file)) continue;
			const sql = await readFile(new URL(file, MIGRATIONS_DIR), "utf8");
			try {
				await client.query("begin");
				await client.query(sql);
				await client.query("insert into public.schema_migrations (name) values ($1)", [file]);
				await client.query("commit");
				log(`applied ${file}`);
			} catch (error) {
				await client.query("rollback");
				throw new Error(`${file} failed and was rolled back: ${error.message}`);
			}
		}
		log(`${files.length} migration(s), all applied`);
	} finally {
		await client.end();
	}
}

// Run from the command line (not when imported by the test setup).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	const variable = process.argv[2] ?? "DATABASE_URL";
	const connectionString = process.env[variable];
	if (!connectionString) {
		console.error(`${variable} is not set. Put it in .dev.vars (see .dev.vars.example).`);
		process.exit(1);
	}
	migrate(connectionString).catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
