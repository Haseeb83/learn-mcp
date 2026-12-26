import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// config: true reads cloudflare.config.ts, so tests run in the Workers runtime
// with the same settings as the deployed Worker.
export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
});
