import pg from "pg";
import { migrate } from "../scripts/migrate.mjs";

// Runs once in Node before the tests. The tests own the Neon branch in
// TEST_DATABASE_URL: this wipes it and applies every migration from scratch,
// so each run checks the real SQL on a real Postgres, never a mock, and the
// migrations are proven to run cleanly on an empty database. Then it gives
// stockroom_connector the test password vitest.config.ts derived.
export default async function setup(): Promise<void> {
	const connectionString = process.env.TEST_DATABASE_URL;
	const enterpriseConnectionString = process.env.TEST_DATABASE_URL_ENTERPRISE;
	const connectorPassword = process.env.TEST_CONNECTOR_PASSWORD;
	if (!connectionString || !enterpriseConnectionString || !connectorPassword) throw new Error("vitest.config.ts didn't set the test database variables.");
	const reset = async (sql: string[], url = connectionString) => {
		const client = new pg.Client({ connectionString: url });
		client.on("error", (error) => console.error("Postgres connection error:", error.message));
		await client.connect();
		try {
			for (const statement of sql) await client.query(statement);
		} finally {
			await client.end();
		}
	};
	// Every tenant database gets the same migrations: the shared one and the dedicated one.
	for (const url of [connectionString, enterpriseConnectionString]) {
		await reset(["drop schema if exists staging cascade", "drop schema if exists public cascade", "create schema public"], url);
		await migrate(url, () => {});
	}
	// base64url only, so it is safe to put in the statement (ALTER ROLE takes no parameters).
	if (!/^[A-Za-z0-9_-]+$/.test(connectorPassword)) throw new Error("unexpected test password characters");
	await reset([`alter role stockroom_connector with password '${connectorPassword}'`]);
}
