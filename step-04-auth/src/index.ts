import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { authForRequest, mcpResourceUrl } from "./auth/auth.ts";
import { identityFrom, resolveIdentity, toAuthInfo } from "./auth/identity.ts";
import { handleAuthPage } from "./auth/pages.ts";
import { createServer } from "./server.ts";

// Created once, when the Worker starts. The handler holds no request data:
// for every request it calls the factory to build a fresh McpServer for that
// request's verified caller, so concurrent requests never share state.
//
// After a note is created or deleted, the server tells clients the resource
// list changed through the handler's notify controls. They publish on an
// in-memory channel, so only clients with a subscriptions/listen stream open
// on this same copy of the Worker hear it. The notice carries no data, only
// "re-list", so another user hearing it learns nothing about the notes.
// Step 11 moves shared state to Durable Objects.
const mcpHandler = createMcpHandler(({ authInfo }) =>
	createServer({
		identity: identityFrom(authInfo),
		onNotesChanged: () => mcpHandler.notify.resourcesChanged(),
	}),
);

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
					return mcpHandler.fetch(verifiedRequest, { authInfo: toAuthInfo(token, claims, result.identity) });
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
} satisfies ExportedHandler<Env>;

// A valid token, but the person may not use it: for example they were removed
// from the company it was issued for. A JSON-RPC error, so the client can show it.
function forbidden(message: string): Response {
	return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message } }, { status: 403 });
}
