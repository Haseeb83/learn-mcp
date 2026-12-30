import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource, isMetadataDocumentUrlAllowed } from "./cimd-fetch.ts";

// The access-token claim that carries the company (organization) the user chose
// when they connected. A namespaced name, so it can't clash with a standard claim.
export const ORG_CLAIM = "urn:stockroom:org";

export type AuthSettings = {
	// The Worker's public origin, such as https://learn-mcp-step-07.<account>.workers.dev.
	baseURL: string;
	// Signs session cookies and the OAuth flow's signed queries. Never committed.
	secret: string;
	// D1 in the Worker; an in-memory SQLite database when the CLI generates the schema.
	database: Parameters<typeof betterAuth>[0]["database"];
};

// The MCP endpoint is the protected resource: every access token is issued for
// this URL (its audience), and /mcp refuses tokens issued for anything else.
export function mcpResourceUrl(baseURL: string): string {
	return new URL("/mcp", baseURL).href;
}

// The parts of the finished instance that its own hooks call. Typed by hand,
// because TypeScript can't infer the instance's type from code inside it.
type AuthSelf = {
	api: {
		createOrganization(input: { body: { name: string; slug: string; userId: string } }): Promise<{ id: string }>;
	};
	$context: Promise<{ adapter: { findMany<T>(query: { model: string; where: { field: string; value: string }[]; limit?: number }): Promise<T[]> } }>;
};

// Built for every request, never once per Worker: the book's field guide found
// that a cached instance made later requests hang on Workers.
export function createAuth({ baseURL, secret, database }: AuthSettings) {
	let self: AuthSelf | undefined;
	const use = (): AuthSelf => {
		if (!self) throw new Error("The auth instance isn't ready yet.");
		return self;
	};
	// The IDs of every company the user is a member of, from the member table.
	const companyIdsOf = async (userId: string): Promise<string[]> => {
		const { adapter } = await use().$context;
		const memberships = await adapter.findMany<{ organizationId: string }>({
			model: "member",
			where: [{ field: "userId", value: userId }],
		});
		return memberships.map((membership) => membership.organizationId);
	};
	const auth = betterAuth({
		baseURL,
		secret,
		database,
		// The JWT plugin's /token endpoint hands out session JWTs signed with the
		// same key as access tokens, so it's turned off (required by mcp()).
		disabledPaths: ["/token"],
		// People sign in with an email and password on our own /sign-in page.
		// There is no email sender yet, so addresses aren't verified.
		emailAndPassword: { enabled: true },
		advanced: {
			// Cloudflare puts the caller's real IP here; used for rate limits.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},
		// Limits on sign-in, sign-up, client registration and token requests per IP
		// (on only when deployed). Counted in D1, not in memory: Cloudflare runs many
		// copies of the Worker, and per-copy counters would let an attacker spread
		// password guesses across them.
		rateLimit: { storage: "database" },
		databaseHooks: {
			session: {
				create: {
					// Every session starts in one of the user's companies, so the connect
					// flow only asks them to choose when they have several. Every user
					// belongs to a company: on their first sign-in (sign-up creates a
					// session straight away) they get a personal one, as its admin.
					// This runs here rather than when the user is created, because
					// Better Auth starts the sign-up session before that hook runs.
					before: async (session) => {
						const { adapter } = await use().$context;
						let [activeOrganizationId] = await companyIdsOf(session.userId);
						if (!activeOrganizationId) {
							const [user] = await adapter.findMany<{ name: string; email: string }>({
								model: "user",
								where: [{ field: "id", value: session.userId }],
								limit: 1,
							});
							const company = await use().api.createOrganization({
								body: {
									name: `${user?.name || user?.email || "My"}'s company`,
									slug: `personal-${session.userId.toLowerCase()}`,
									userId: session.userId,
								},
							});
							activeOrganizationId = company.id;
						}
						return { data: { ...session, activeOrganizationId } };
					},
				},
			},
		},
		plugins: [
			// Signs access tokens and publishes the public keys at /api/auth/jwks.
			// The session-JWT header is off because mcp() requires it.
			jwt({ disableSettingJwtHeader: true }),
			// Companies (tenants), their members and roles. Only member and admin
			// are used: whoever creates a company is its admin, everyone else a member.
			organization({
				creatorRole: "admin",
				// This server sends no email, so it can't prove an invitee owns the address.
				// Only a user whose email is verified may accept an invitation sent to it.
				requireEmailVerificationOnInvitation: true,
			}),
			// The OAuth 2.1 authorization server for MCP. It issues tokens bound to
			// the /mcp resource and serves the discovery metadata clients read
			// after a 401. It is built on oauthProvider(), so that isn't added too.
			mcp({
				resource: mcpResourceUrl(baseURL),
				loginPage: "/sign-in",
				consentPage: "/consent",
				// Only the browser sign-in flow and refreshing it. No client_credentials:
				// every token must belong to a signed-in person.
				grantTypes: ["authorization_code", "refresh_token"],
				// Dynamic Client Registration is the fallback the 2026-07-28 spec still
				// allows for apps that can't use a Client ID Metadata Document. Public
				// clients only (no secret), each limited to the /mcp resource.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				// Desktop and CLI apps (loopback or custom-scheme redirects) register
				// as native apps; claude.ai and chatgpt.com as web apps.
				clientRegistrationDefaultApplicationType: "infer",
				// Seed the /mcp resource once per Worker copy, not on every request,
				// because the auth instance is rebuilt for every request.
				resourceSeedScope: "process",
				// After sign-in, ask which company to connect when the user has more
				// than one. The choice is stored with the consent and the tokens.
				postLogin: {
					page: "/select-company",
					// Looks up memberships by the session's user, not through the request's
					// headers: straight after sign-in, the request doesn't carry the new
					// session cookie yet.
					shouldRedirect: async ({ session, isContinuation }) => {
						const companyIds = await companyIdsOf(session.userId);
						// A continue request doesn't prove a choice was made: check it.
						if (!companyIds.includes(session.activeOrganizationId as string)) return true;
						return !isContinuation && companyIds.length > 1;
					},
					consentReferenceId: ({ session }) => {
						const orgId = session.activeOrganizationId;
						if (typeof orgId !== "string" || !orgId) {
							throw new APIError("BAD_REQUEST", { message: "Choose a company before connecting." });
						}
						return orgId;
					},
				},
				// Put the chosen company into the access token. /mcp reads it from the
				// verified token, never from a tool argument, and re-checks the
				// membership in D1 on every request.
				customAccessTokenClaims: ({ referenceId }) => {
					if (!referenceId) {
						throw new APIError("BAD_REQUEST", { message: "This connection has no company." });
					}
					return { [ORG_CLAIM]: referenceId };
				},
			}),
			// Client ID Metadata Documents, the 2026-07-28 spec's preferred way for an
			// app to identify itself: its client_id is a URL to its own description,
			// which this server fetches and checks (ChatGPT uses
			// https://chatgpt.com/oauth/client.json).
			cimd({
				fetchClientMetadataResource,
				isMetadataDocumentUrlAllowed,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	});
	self = auth;
	return auth;
}

export type Auth = ReturnType<typeof createAuth>;

// The Worker's auth instance for one request.
export function authForRequest(env: Env): Auth {
	return createAuth({ baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET, database: env.DB });
}
