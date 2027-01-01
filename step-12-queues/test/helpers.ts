import { exports } from "cloudflare:workers";
import { expect } from "vitest";

// In test mode BETTER_AUTH_URL is the local address, so tokens are issued for
// http://localhost:5173/mcp and the requests must go there.
const BASE = "http://localhost:5173";
const REDIRECT_URI = "http://127.0.0.1:9999/callback";
const PASSWORD = "test-password-123";

// idToken is the OpenID Connect ID token issued beside the access token: it
// identifies the user to the app and must never be accepted by /mcp.
export type Connection = { token: string; idToken: string; userId: string; orgId: string };

function call(path: string, init: RequestInit = {}): Promise<Response> {
	return exports.default.fetch(new Request(new URL(path, BASE), init));
}

// Follows Better Auth's answer: a 302 for a browser navigation, or JSON
// { redirect, url } for a script, as the sign-in pages receive.
async function nextUrl(response: Response): Promise<URL> {
	const location = response.headers.get("Location") ?? ((await response.json()) as { url?: string }).url;
	expect(location, `no redirect from ${response.url} (${response.status})`).toBeTruthy();
	return new URL(location!, BASE);
}

function json(body: unknown, cookie = ""): RequestInit {
	return {
		method: "POST",
		headers: { "Content-Type": "application/json", Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) },
		body: JSON.stringify(body),
	};
}

// The browser's cookies after a response: the earlier ones, updated by any it sets.
function sessionCookie(response: Response, previous = ""): string {
	const jar = new Map(previous.split("; ").filter(Boolean).map((pair) => [pair.split("=")[0], pair] as const));
	for (const cookie of response.headers.getSetCookie()) {
		const pair = cookie.split(";")[0]!;
		jar.set(pair.split("=")[0], pair);
	}
	return [...jar.values()].join("; ");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
	const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
	return { verifier, challenge: toBase64Url(digest) };
}

// Plays an AI app connecting the server for a new user: registers a client,
// sends the user to sign in (creating their account), accepts consent and
// trades the code for an access token. The user gets a personal company as admin.
export function connectNewUser(email: string): Promise<Connection> {
	return connect(email, { newAccount: true });
}

// The same for someone who already has an account. With several companies they
// are asked to choose one, and the token is for the company passed here.
export function connectExistingUser(email: string, chooseOrgId: string): Promise<Connection> {
	return connect(email, { newAccount: false, chooseOrgId });
}

async function connect(email: string, options: { newAccount: boolean; chooseOrgId?: string }): Promise<Connection> {
	const registered = await call("/api/auth/oauth2/register", json({
		client_name: "Test client",
		redirect_uris: [REDIRECT_URI],
		token_endpoint_auth_method: "none",
	}));
	expect(registered.status).toBe(201);
	const { client_id: clientId } = (await registered.json()) as { client_id: string };

	const { verifier, challenge } = await pkce();
	const authorize = new URL("/api/auth/oauth2/authorize", BASE);
	authorize.search = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: REDIRECT_URI,
		scope: "openid profile email offline_access",
		state: "test",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: `${BASE}/mcp`,
	}).toString();
	const signIn = await nextUrl(await call(authorize.href, { redirect: "manual" }));
	expect(signIn.pathname).toBe("/sign-in");

	// Signing up or in from the sign-in page, with the signed query, continues the flow.
	const signedIn = await call(
		options.newAccount ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email",
		json({ name: email.split("@")[0], email, password: PASSWORD, oauth_query: signIn.search.slice(1) }),
	);
	expect(signedIn.ok).toBe(true);
	let cookie = sessionCookie(signedIn);
	let consent = await nextUrl(signedIn);

	// With more than one company, the /select-company page picks one and continues.
	if (consent.pathname === "/select-company") {
		expect(options.chooseOrgId, "the user has several companies: say which to choose").toBeTruthy();
		const chosen = await call("/api/auth/organization/set-active", json({ organizationId: options.chooseOrgId }, cookie));
		expect(chosen.ok).toBe(true);
		cookie = sessionCookie(chosen, cookie);
		consent = await nextUrl(await call("/api/auth/oauth2/continue", json({ postLogin: true, oauth_query: consent.search.slice(1) }, cookie)));
	}
	expect(consent.pathname).toBe("/consent");

	const accepted = await call("/api/auth/oauth2/consent", json({ accept: true, oauth_query: consent.search.slice(1) }, cookie));
	const callback = await nextUrl(accepted);
	const code = callback.searchParams.get("code");
	expect(code).toBeTruthy();

	const exchanged = await call("/api/auth/oauth2/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: code!,
			redirect_uri: REDIRECT_URI,
			client_id: clientId,
			code_verifier: verifier,
			resource: `${BASE}/mcp`,
		}),
	});
	expect(exchanged.status).toBe(200);
	const { access_token: token, id_token: idToken } = (await exchanged.json()) as { access_token: string; id_token: string };
	const claims = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, string>;
	return { token, idToken, userId: claims.sub!, orgId: claims["urn:stockroom:org"]! };
}

export type RpcResponse = { id: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

let nextId = 1;

// Sends one MCP request the way a client would under the 2026-07-28 spec: no
// session, the protocol version and client capabilities in every request's
// _meta, and the access token as a bearer token. `name` goes in the Mcp-Name
// header for methods that target one item.
export async function mcpRequest(
	token: string | undefined,
	method: string,
	params: Record<string, unknown>,
	name?: string,
): Promise<Response> {
	return call("/mcp", {
		method: "POST",
		headers: {
			// The handler checks Host on local URLs (DNS-rebinding protection), and a
			// request built in a test has none, so send it as a real client would.
			Host: "localhost:5173",
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": method,
			...(name ? { "Mcp-Name": name } : {}),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: nextId++,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
				},
			},
		}),
	});
}

export async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string): Promise<RpcResponse> {
	const response = await mcpRequest(token, method, params, name);
	expect(response.status).toBe(200);
	return (await response.json()) as RpcResponse;
}

// A browser session outside the connect flow, as the sign-in and invitation
// pages use: signs up (or in) and returns the session cookie.
export async function browserSession(email: string, { newAccount = false } = {}): Promise<string> {
	const response = await call(
		newAccount ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email",
		json({ name: email.split("@")[0], email, password: PASSWORD }),
	);
	expect(response.ok, `${email} couldn't sign ${newAccount ? "up" : "in"}`).toBe(true);
	return sessionCookie(response);
}

// A request to the Worker as that browser.
export function browserRequest(path: string, cookie: string, body?: unknown): Promise<Response> {
	return call(path, body === undefined ? { headers: { Cookie: cookie }, redirect: "manual" } : json(body, cookie));
}
