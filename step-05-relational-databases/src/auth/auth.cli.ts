// Only for Better Auth's CLI (npm run auth:generate), which writes the SQL for
// the tables our plugins need. The CLI runs in Node and can't reach D1, so it
// reads the same config built on an empty in-memory SQLite database instead.
// Never imported by the Worker.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth.ts";

export const auth = createAuth({
	baseURL: "http://localhost:5173",
	secret: "schema-generation-only-this-is-not-a-real-secret",
	database: new DatabaseSync(":memory:"),
});
