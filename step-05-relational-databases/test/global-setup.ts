import pg from "pg";
import { migrate } from "../scripts/migrate.mjs";

// Runs once in Node before the tests. The tests own the Neon branch in
// TEST_DATABASE_URL: this wipes it and applies every migration from scratch,
// so each run checks the real SQL on a real Postgres, never a mock, and the
// migrations are proven to run cleanly on an empty database.
export default async function setup(): Promise<void> {
	const connectionString = process.env.TEST_DATABASE_URL;
	if (!connectionString) throw new Error("TEST_DATABASE_URL is not set: add a test branch's connection string to .dev.vars.");
	const client = new pg.Client({ connectionString });
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		await client.query("drop schema if exists staging cascade");
		await client.query("drop schema if exists public cascade");
		await client.query("create schema public");
	} finally {
		await client.end();
	}
	await migrate(connectionString, () => {});
}
