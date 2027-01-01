import { existsSync } from "node:fs";
import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public origin: the token issuer, and /mcp on it is the token
// audience. `npm run dev` runs in "development" mode and the tests in "test";
// every other mode, deploying included, gets the deployed address.
const DEPLOYED_URL = "https://learn-mcp-step-11.haseb842.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// Local connection strings for Hyperdrive come from the git-ignored .dev.vars
// (npm run dev) or from vitest.config.ts (the tests). They connect as the
// least-privilege stockroom_connector role, never as the owner.
if (existsSync(".dev.vars")) process.loadEnvFile(".dev.vars");

export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-11",
		// Created on 2026-12-30 (UTC), but the local workerd runtime only supports dates
		// up to 2026-12-22, so this is the newest date it accepts. Never a future date.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04,
		// and the pg driver needs it.
		compatibilityDate: "2026-12-22",
		entrypoint,
		exports: {
			default: exports.worker(),
			// One UserState Durable Object per signed-in user (src/user-state.ts): a
			// draft order and a rate-limit count. SQLite-backed storage, the default
			// for new classes. The Worker reaches its own class through `exports`
			// from cloudflare:workers, so it needs no separate binding.
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// Better Auth's database (learn-mcp-step-11-auth): users, sessions, companies,
			// members, invitations and OAuth clients and tokens. Auth data only.
			// Locally, cf dev and the tests use a simulated database instead.
			DB: bindings.d1({ name: "learn-mcp-step-11-auth", id: "2e0bedad-bdf6-4f06-843b-659bf872fc64" }),
			// This step's own namespace (learn-mcp-step-11-cache): per-company settings,
			// every key built by tenantKey() as org:<orgId>:... Locally simulated.
			CACHE: bindings.kv({ id: "e83ab2b07d99428ba65d5d89edde0b3c" }),
			// Workers AI, for bge-m3 embeddings (1,024 numbers per text). It runs on
			// Cloudflare even from npm run dev. The tests never call it: they use the
			// deterministic test embedder instead (src/embed.ts, EMBEDDER=test).
			AI: bindings.ai(),
			// Which embedder the Worker uses: "workers-ai" (bge-m3) normally, "test" only in the tests.
			EMBEDDER: bindings.text(mode === "test" ? "test" : "workers-ai"),
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs sessions and the sign-in flow. Set with `cf workers secrets update`
			// for the deployed Worker and in the git-ignored .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The shared database (the neondb database on the step-11 branch), for
			// every shared-tier company, kept apart by row-level security. Also holds
			// the tenants table the router reads. As stockroom_connector, caching off.
			// The IDs are filled in by the deploy script once the configs exist
			// (creating them needs the role's password, so I run that myself).
			HYPERDRIVE: bindings.hyperdrive({
				id: "00000000000000000000000000000000",
				dev: { connectionString: mode === "test" ? process.env.TEST_CONNECTOR_URL : process.env.DEV_CONNECTOR_URL },
			}),
			// The enterprise tier: a dedicated Neon database (stockroom_enterprise on the
			// step-11 branch) for companies whose tenants row names this binding.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "00000000000000000000000000000001",
				dev: {
					connectionString: mode === "test" ? process.env.TEST_CONNECTOR_URL_ENTERPRISE : process.env.DEV_CONNECTOR_URL_ENTERPRISE,
				},
			}),
		},
	},
}));
