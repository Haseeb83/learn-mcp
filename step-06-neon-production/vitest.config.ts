import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// TEST_DATABASE_URL (the owner's connection string for a Neon branch the tests
// own) comes from the git-ignored .dev.vars locally, or from the environment in CI.
if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
const ownerUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl) throw new Error("TEST_DATABASE_URL is not set: add a test branch's connection string to .dev.vars.");

// The Worker under test connects as stockroom_connector, like the deployed one.
// Its password on the test branch is derived from the owner's, so it is the
// same however often this file is loaded, and never written anywhere.
// test/global-setup.ts sets it on the branch.
const connectorUrl = new URL(ownerUrl);
connectorUrl.username = "stockroom_connector";
connectorUrl.password = createHmac("sha256", decodeURIComponent(new URL(ownerUrl).password)).update("stockroom_connector test").digest("base64url");
process.env.TEST_CONNECTOR_PASSWORD = decodeURIComponent(connectorUrl.password);
// cloudflare.config.ts points the HYPERDRIVE binding here in "test" mode.
process.env.TEST_CONNECTOR_URL = connectorUrl.href;

export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					// The auth tables, applied to the test D1 database by test/apply-migrations.ts.
					TEST_MIGRATIONS: await readD1Migrations("migrations"),
					// A fixed value used only by the tests.
					BETTER_AUTH_SECRET: "test-only-secret-never-used-outside-vitest-0123456789",
					// For tests that check the database directly: as the owner (who
					// bypasses row-level security on Neon) and as the connector.
					TEST_OWNER_URL: ownerUrl,
					TEST_CONNECTOR_URL: connectorUrl.href,
				},
			},
		})),
	],
	test: {
		// pg is CommonJS, which the Workers test runtime can't load file by file
		// ("Module not found: ./client"). Pre-bundling turns it into one ES module,
		// as Vite does for the deployed Worker.
		deps: {
			optimizer: {
				ssr: {
					enabled: true,
					include: ["pg"],
					// Node built-ins (net, tls, events...) come from the Workers runtime's
					// Node.js compatibility, so they stay outside the bundle.
					rolldownOptions: { external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`), "cloudflare:sockets"] },
				},
			},
		},
		// Wipes the test branch, applies the Neon migrations and sets the
		// connector's password, once per run.
		globalSetup: ["./test/global-setup.ts"],
		setupFiles: ["./test/apply-migrations.ts"],
		// Each test talks to Neon over the network, and the first run after an
		// install also compiles the server inside workerd.
		testTimeout: 30_000,
		hookTimeout: 60_000,
		// The files share one Neon branch; one at a time keeps counts predictable.
		fileParallelism: false,
	},
});
