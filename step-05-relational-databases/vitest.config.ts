import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// TEST_DATABASE_URL (a Neon branch the tests own) comes from the git-ignored
// .dev.vars locally, or from the environment in CI.
if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error("TEST_DATABASE_URL is not set: add a test branch's connection string to .dev.vars.");

// config: true reads cloudflare.config.ts, so tests run in the Workers runtime
// with the same settings as the deployed Worker.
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
					// The Worker under test reads the test branch, never the dev or deployed one.
					DATABASE_URL: testDatabaseUrl,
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
		// Wipes the test branch and applies the Neon migrations, once per run.
		globalSetup: ["./test/global-setup.ts"],
		setupFiles: ["./test/apply-migrations.ts"],
		// Each test talks to Neon over the network, and the first run after an
		// install also compiles the server inside workerd.
		testTimeout: 30_000,
		hookTimeout: 60_000,
	},
});
