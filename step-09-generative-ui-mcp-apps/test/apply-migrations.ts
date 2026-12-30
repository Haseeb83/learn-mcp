import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Each test file starts with an empty D1 database: create Better Auth's tables
// from the same migrations the deployed database uses.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
