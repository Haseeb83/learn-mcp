import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin: the token issuer, and /mcp on it is the token
// audience. `npm run dev` runs in "development" mode and the tests in "test";
// every other mode, deploying included, gets the deployed address.
const DEPLOYED_URL = "https://learn-mcp-step-04.haseb842.workers.dev";
const LOCAL_URL = "http://localhost:5173";

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-04",
		// Created on 2026-12-28 (UTC), but the local workerd runtime only supports dates
		// up to 2026-12-22, so this is the newest date it accepts. Never a future date.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// This step's own namespace (learn-mcp-step-04-notes), shared with no other step.
			// Locally, cf dev and the tests use a simulated namespace instead.
			NOTES: bindings.kv({ id: "b3f5171f07504cdbac6082eeb5cf2c48" }),
			// Better Auth's database (learn-mcp-step-04-auth): users, sessions, companies,
			// members and OAuth clients and tokens. Auth data only, never notes or business data.
			// Locally, cf dev and the tests use a simulated database instead.
			DB: bindings.d1({ name: "learn-mcp-step-04-auth", id: "685365a0-fbf9-4e3e-8b30-89ace3190e2c" }),
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs sessions and the sign-in flow. Set with `cf workers secrets update`
			// for the deployed Worker and in the git-ignored .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
