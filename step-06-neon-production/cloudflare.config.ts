import { existsSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin: the token issuer, and /mcp on it is the token
// audience. `npm run dev` runs in "development" mode and the tests in "test";
// every other mode, deploying included, gets the deployed address.
const DEPLOYED_URL = "https://learn-mcp-step-06.haseb842.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// Local connection strings for Hyperdrive come from the git-ignored .dev.vars
// (npm run dev) or from vitest.config.ts (the tests). Both connect as the
// least-privilege stockroom_connector role, never as the owner.
if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-06",
		// Created on 2026-12-30 (UTC), but the local workerd runtime only supports dates
		// up to 2026-12-22, so this is the newest date it accepts. Never a future date.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04,
		// and the pg driver needs it.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// Better Auth's database (learn-mcp-step-06-auth): users, sessions, companies,
			// members and OAuth clients and tokens. Auth data only; business data is in Neon.
			// Locally, cf dev and the tests use a simulated database instead.
			DB: bindings.d1({ name: "learn-mcp-step-06-auth", id: "8b994bfe-1bbd-4e5a-af56-7d9fe67b0f3e" }),
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs sessions and the sign-in flow. Set with `cf workers secrets update`
			// for the deployed Worker and in the git-ignored .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Neon through Hyperdrive, which keeps a pool of connections open near the
			// database, so each request skips the slow connection setup. Its config
			// connects as stockroom_connector to the step-06 branch, with query caching
			// off. The ID is filled in by the deploy script once the config exists
			// (creating it needs the role's password, so I run that myself).
			HYPERDRIVE: bindings.hyperdrive({
				id: "00000000000000000000000000000000",
				dev: {
					connectionString: mode === "test" ? process.env.TEST_CONNECTOR_URL : process.env.DEV_CONNECTOR_URL,
				},
			}),
		},
	},
}));
