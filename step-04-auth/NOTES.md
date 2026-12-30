# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.haseb842.workers.dev/mcp

The step 3 notes server, now behind sign-in with Better Auth and D1. Every user belongs to a company with a role, and sees only their own notes. Notes live in this step's own KV namespace, `learn-mcp-step-04-notes`.

## Run, test and deploy

Run these from `step-04-auth/`. Claude runs the `cf` commands, and I approve them.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the Worker locally, with a simulated KV namespace |
| `npm test` | Runs the Vitest tests in the Workers runtime |
| `npm run typecheck` | Generates Worker types and type-checks with `tsc` |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-04` with `cf deploy` |

**The first deploy needed its secret.** `cf` won't create a new Worker until its required secrets are set, and `cf workers secrets update` only works once the Worker exists. So I put the secret in my terminal's environment and ran `npx cf deploy --secrets-file .dev.vars.deploy`. That git-ignored file only names `BETTER_AUTH_SECRET` and holds no value; the environment overrides the empty one. To change the secret later, run `npx cf workers secrets update BETTER_AUTH_SECRET --type secret_text`.

## Decisions

- **The auth server lives in the same Worker.** Better Auth 1.7.32 with `jwt()`, `organization()`, `mcp()` (the OAuth server, so no `oauthProvider()`) and `cimd()`. Its data is in D1 (`learn-mcp-step-04-auth`, 15 tables from `migrations/0001_better_auth_schema.sql`).
- **The auth instance is built per request**, because the book's field guide found a cached one made later requests hang on Workers.
- **People sign in with email and password** on our own `/sign-in` page. There is no email sender, so addresses aren't verified yet.
- **Apps identify themselves with a Client ID Metadata Document first.** ChatGPT's is `https://chatgpt.com/oauth/client.json`. Dynamic Client Registration stays on as the fallback for apps without one. Our own fetcher (`src/auth/cimd-fetch.ts`) only fetches over HTTPS from an allowlist of AI app hosts, and refuses redirects but lets 304 through.
- **Every user belongs to a company.** The first sign-in creates a personal company with the user as **admin**. This happens when the session starts, because Better Auth starts the sign-up session before the "user created" hook runs.
- **The company is chosen when connecting.** With more than one company, the user picks one at `/select-company`. The choice is stored with the consent and written into the access token as `urn:stockroom:org`.
- **`/mcp` needs a valid access token.** `requireMcpAuth` checks the signature, issuer, expiry and audience, which must be this server's `/mcp`. Without a valid token it answers **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`, which is how a client finds where to sign in.
- **The caller is resolved on every request** (`src/auth/identity.ts`): the user from the token's `sub`, the company from `urn:stockroom:org`, and the role **looked up in D1's `member` table**. If the user is no longer a member, the answer is **403**, even though the token is still valid. Tools get this identity from the server, never from their arguments.
- **Notes are per user, per company.** Every KV key is `org:<orgId>:user:<userId>:note:<noteId>`, built only from the verified identity. Listing reads only the caller's prefix, and reading or deleting builds the key from it. So another user's note ID finds nothing, even inside the same company. The `note://` resources use the same store, and their results are never shared between callers (`cacheScope: "private"`).
- **`list_company_members` is admin-only**, checked in the handler on every call from the role read in D1 for that request. Members get `403 Forbidden: only company admins…` as a tool error. A demoted admin loses access on their next call.
- **The tests can fail.** I broke the key prefix on purpose and 5 isolation tests failed. Then I removed the role check and the 2 role tests failed. Both were put back.
- **The list-changed notice is still shared** by every listener on the same copy of the Worker. It carries no data ("re-list"), so another user hearing it learns only that someone changed a note. Step 11's Durable Objects can scope it per user.
- **Step 02's deliberately bad `get` tool was removed here.** It was never registered, and its write-up, `TOOL-DESIGN.md`, lives in step 02.
- **`BETTER_AUTH_URL` comes from the config mode**: localhost for `npm run dev` and the tests, the workers.dev URL for everything else. `.dev.vars` didn't override a text binding under `cf dev`.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-28).

## Security review (instruction 8)

| Area | What I checked | Result |
| --- | --- | --- |
| Token validation | `requireMcpAuth` checks signature (EdDSA, keys from our own JWKS), issuer, expiry, audience (`…/mcp`) and `azp` | OK. Tested: no token, changed signature and the **ID token** (issued for the app, not `/mcp`) all get 401 |
| Membership | Role and membership read from D1 on every request | OK. Tested: removal gives 403, and demotion takes effect on the next call |
| Redirect URIs | CIMD clients: the redirect URIs come from the app's own document on its own site. DCR clients: self-declared, PKCE (S256) required, registration rate-limited | **Fixed:** the consent page now says who identified the app ("Identified by chatgpt.com") or warns that a self-registered app's name isn't verified, and shows where you'll be sent back to |
| CIMD fetcher | HTTPS only, public hostnames only, GET and HEAD only, allowlist of AI app hosts, `redirect: "manual"` | OK. Tested: 301, 302, 303, 307 and 308 refused, 304 allowed. A Worker can't pin DNS like Better Auth's Node fetcher, so the allowlist is the main guard |
| Rate limits | Better Auth limits sign-in, sign-up, registration and token requests per IP when deployed | **Fixed:** they were counted in each Worker copy's memory. Now counted in D1 (migration `0002_rate_limit_table.sql`) |
| Secrets | `BETTER_AUTH_SECRET` is a Worker secret. Locally it's in git-ignored `.dev.vars`; the tests use their own test-only value | OK. Better Auth refuses to start without it |
| CORS | `/mcp` sends `Access-Control-Allow-Origin: *`, but it uses bearer tokens, never cookies, and the handler still rejects browser Origins other than localhost and its own host. Sign-in pages: Better Auth checks Origin on every POST; strict CSP, `frame-ancestors 'none'` | OK. **Fixed:** the browser preflight (`OPTIONS /mcp`) got 401 and now gets the CORS headers, with no data |
| Sign-up | Anyone can create an account, and emails aren't verified (there's no email sender) | Accepted for now. A new account only gets its own empty company. Matters once invitations by email arrive (step 7) |

## Optional: single sign-on (instruction 9)

Not built. It needs a test identity provider account (Okta or Microsoft Entra ID), which I don't have yet.

## Clients tested

- [x] ChatGPT (custom MCP server, Authentication: OAuth): signed up and connected. ChatGPT registered through its Client ID Metadata Document (`oauthClient.clientDiscoveryId = cimd`, `private_key_jwt`), and the consent is stored for my personal company. The first try failed with "The MCP server denied access" because the connector was saved without OAuth.
- [x] ChatGPT: saved a note tagged karachi-foods and listed my own notes (`chatgpt.png`)
- [ ] Claude (custom connector): signed in and used my own notes
- [x] `chatgpt.png` saved
- [ ] `claude.png` saved

## Project defence

Video: <!-- link to your screen recording (up to five minutes) -->

## Practice questions

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... answer without AI, then mark them -->

## Reflection

<!-- Three lines in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
