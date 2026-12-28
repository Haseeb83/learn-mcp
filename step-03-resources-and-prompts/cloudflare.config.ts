import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		// Created on 2026-12-26 (UTC), but the local workerd runtime only supports dates
		// up to 2026-12-22, so this is the newest date it accepts. Never a future date.
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// This step's own namespace (learn-mcp-step-03-notes), shared with no other step.
			// Locally, cf dev and the tests use a simulated namespace instead.
			NOTES: bindings.kv({ id: "ad23315ad3c846869128c7ff05308000" }),
		},
	},
});
