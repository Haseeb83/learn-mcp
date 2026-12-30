import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// config: true reads cloudflare.config.ts, so tests run in the Workers runtime
// with the same settings as the deployed Worker.
export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			miniflare: {
				bindings: {
					// The auth tables, applied to the test database by test/apply-migrations.ts.
					TEST_MIGRATIONS: await readD1Migrations("migrations"),
					// A fixed value used only by the tests, so they don't need .dev.vars.
					BETTER_AUTH_SECRET: "test-only-secret-never-used-outside-vitest-0123456789",
				},
			},
		})),
	],
	test: {
		setupFiles: ["./test/apply-migrations.ts"],
		// The first run after an install also compiles the server inside workerd,
		// which can push a test past Vitest's default 5 seconds.
		testTimeout: 20_000,
	},
});
