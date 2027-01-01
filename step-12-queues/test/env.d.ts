/// <reference types="vite/client" />
// Bindings that only the tests have (see vitest.config.ts).
declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
		// The test branch as its owner, who bypasses row-level security on Neon.
		TEST_OWNER_URL: string;
		// The test branch as stockroom_connector, the Worker's role.
		TEST_CONNECTOR_URL: string;
		// The same, for the dedicated (enterprise) database.
		TEST_OWNER_URL_ENTERPRISE: string;
		TEST_CONNECTOR_URL_ENTERPRISE: string;
	}
}
