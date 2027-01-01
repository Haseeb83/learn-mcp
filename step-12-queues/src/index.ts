import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { authForRequest, mcpResourceUrl } from "./auth/auth.ts";
import { resolveIdentity, tenantFrom, toAuthInfo } from "./auth/identity.ts";
import { handleAuthPage } from "./auth/pages.ts";
import { consumeDeadImports, consumeImports, type ImportMessage } from "./imports.ts";
import { IMPORT_DEAD_LETTER_QUEUE } from "./queue-names.ts";
import { createServer } from "./server.ts";
import { resolveTenant } from "./tenant.ts";

// The Durable Object class, exported from the Worker's entry module so the
// runtime can create instances of it (cloudflare.config.ts declares it).
export { UserState } from "./user-state.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls the factory to build a fresh McpServer for that
// request's verified caller, so concurrent requests never share state.
const mcpHandler = createMcpHandler(({ authInfo }) => createServer({ tenant: tenantFrom(authInfo) }));

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		// The sign-in server, rebuilt for this request.
		const auth = authForRequest(env);

		if (url.pathname === "/mcp") {
			// A browser's CORS preflight carries no token and gets no data, only the
			// allowed headers, so it skips the token check (otherwise browser-based
			// MCP clients could never send their real, authorized request).
			if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
			// Checks the bearer token's signature, issuer, expiry and audience (it
			// must have been issued for this /mcp). Without a valid token the client
			// gets a 401 whose WWW-Authenticate header points to the
			// protected-resource metadata, which is how it finds where to sign in.
			const protectedMcp = requireMcpAuth(
				auth,
				async (verifiedRequest, claims) => {
					const result = await resolveIdentity(env.DB, claims);
					if (!result.ok) return forbidden(result.reason);
					const token = verifiedRequest.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
					// One tenant context for the whole request: who, which company, what
					// role and which database. Every tool gets this and nothing else.
					const tenant = await resolveTenant(result.identity, request.headers.get("cf-ray") ?? crypto.randomUUID());
					return mcpHandler.fetch(verifiedRequest, { authInfo: toAuthInfo(token, claims, tenant) });
				},
				{ resource: mcpResourceUrl(env.BETTER_AUTH_URL) },
			);
			return protectedMcp(request);
		}

		// Better Auth's API (sign-in, OAuth authorize and token, JWKS) and the
		// discovery documents clients read after a 401.
		if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}
		const page = await handleAuthPage(request, auth);
		if (page) return page;

		return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},

	// Messages from this Worker's queues (cloudflare.config.ts). Same Worker as
	// /mcp, same bindings and tenant helpers; the tool only queues the work.
	async queue(batch: MessageBatch<ImportMessage>): Promise<void> {
		// Dead-lettered messages were validated by the import consumer before they failed.
		if (batch.queue === IMPORT_DEAD_LETTER_QUEUE) return consumeDeadImports(batch);
		return consumeImports(batch);
	},
} satisfies ExportedHandler<Env, ImportMessage>;

// A valid token, but the person may not use it: for example they were removed
// from the company it was issued for. A JSON-RPC error, so the client can show it.
function forbidden(message: string): Response {
	return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message } }, { status: 403 });
}
