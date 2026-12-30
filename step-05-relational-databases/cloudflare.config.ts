import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin: the token issuer, and /mcp on it is the token
// audience. `npm run dev` runs in "development" mode and the tests in "test";
// every other mode, deploying included, gets the deployed address.
const DEPLOYED_URL = "https://learn-mcp-step-05.haseb842.workers.dev";
const LOCAL_URL = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-05",
		// Created on 2026-12-30 (UTC), but the local workerd runtime only supports dates
		// up to 2026-12-22, so this is the newest date it accepts. Never a future date.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04,
		// and the pg driver needs it.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// Better Auth's database (learn-mcp-step-05-auth): users, sessions, companies,
			// members and OAuth clients and tokens. Auth data only; business data is in Neon.
			// Locally, cf dev and the tests use a simulated database instead.
			DB: bindings.d1({ name: "learn-mcp-step-05-auth", id: "f37fc8f5-d344-4f56-b2e5-cbb9df0061dd" }),
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs sessions and the sign-in flow. Set with `cf workers secrets update`
			// for the deployed Worker and in the git-ignored .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon connection string for this step's branch (step-05 when deployed,
			// step-05-dev locally, the test branch in the tests). A secret, because it
			// holds the database password. Step 6 replaces it with Hyperdrive.
			DATABASE_URL: bindings.secret(),
		},
	},
}));
