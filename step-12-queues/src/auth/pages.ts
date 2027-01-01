import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth.ts";

// The three pages of the connect flow. Better Auth redirects the browser to them
// with a signed query (sig, ba_param, ...) describing the OAuth request; each
// page sends that query back as oauth_query so Better Auth can continue the flow.
//
//   /sign-in         email and password, or create an account
//   /select-company  only when the user belongs to more than one company
//   /consent         "Allow <app> to use your notes in <company>?"
//
// And one more, outside the connect flow:
//
//   /accept-invitation  a signed-in person accepts an invitation to a company
//
// Plain HTML and a few lines of script: React arrives in step 9.

export async function handleAuthPage(request: Request, auth: Auth): Promise<Response | undefined> {
	const { pathname } = new URL(request.url);
	if (request.method !== "GET") return undefined;
	if (pathname === "/sign-in") return signInPage();
	if (pathname === "/select-company") return selectCompanyPage(request, auth);
	if (pathname === "/consent") return consentPage(request, auth);
	if (pathname === "/accept-invitation") return acceptInvitationPage(request, auth);
	return undefined;
}

function signInPage(): Response {
	return page(
		"Sign in",
		`<h1>Sign in to Stockroom Notes</h1>
		<p class="muted">Sign in to connect your notes to your AI app.</p>
		<form id="form">
			<label id="name-row" hidden>Your name <input name="fullname" autocomplete="name" maxlength="80"></label>
			<label>Email <input name="email" type="email" autocomplete="email" required></label>
			<label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
			<button type="submit" id="submit">Sign in</button>
		</form>
		<p><a href="#" id="toggle">New here? Create an account</a></p>
		<p id="message" role="alert"></p>`,
		`const form = document.getElementById("form");
		const toggle = document.getElementById("toggle");
		let signingUp = false;
		toggle.addEventListener("click", (event) => {
			event.preventDefault();
			signingUp = !signingUp;
			document.getElementById("name-row").hidden = !signingUp;
			form.fullname.required = signingUp;
			form.password.autocomplete = signingUp ? "new-password" : "current-password";
			document.getElementById("submit").textContent = signingUp ? "Create account" : "Sign in";
			toggle.textContent = signingUp ? "Already have an account? Sign in" : "New here? Create an account";
		});
		form.addEventListener("submit", async (event) => {
			event.preventDefault();
			const body = { email: form.email.value, password: form.password.value };
			if (signingUp) body.name = form.fullname.value;
			// Back to the page that sent us here (an invitation), but only a path on
			// this site, so the link can't be used to send people elsewhere.
			const next = new URLSearchParams(location.search).get("next");
			const back = next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\\\") ? next : undefined;
			await post(signingUp ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", body, "You're signed in. You can close this tab.", back);
		});`,
	);
}

async function selectCompanyPage(request: Request, auth: Auth): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) return redirectToSignIn(request);
	const companies = await auth.api.listOrganizations({ headers: request.headers });
	const options = companies
		.map(
			(company, i) =>
				`<label class="choice"><input type="radio" name="company" value="${escapeHtml(company.id)}"${i === 0 ? " checked" : ""}> ${escapeHtml(company.name)}</label>`,
		)
		.join("");
	return page(
		"Choose a company",
		`<h1>Which company?</h1>
		<p class="muted">Your AI app will see only this company's notes. To switch later, connect again.</p>
		<form id="form">${options || "<p>You don't belong to any company yet.</p>"}
			<button type="submit"${companies.length ? "" : " disabled"}>Continue</button>
		</form>
		<p id="message" role="alert"></p>`,
		`const form = document.getElementById("form");
		form.addEventListener("submit", async (event) => {
			event.preventDefault();
			const organizationId = form.querySelector("input[name=company]:checked")?.value;
			const chosen = await fetch("/api/auth/organization/set-active", {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId }),
			});
			if (!chosen.ok) return show("Couldn't choose that company. Try again.");
			await post("/api/auth/oauth2/continue", { postLogin: true }, "Done. You can close this tab.");
		});`,
	);
}

async function consentPage(request: Request, auth: Auth): Promise<Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) return redirectToSignIn(request);

	// Only trust the request details Better Auth signed, not the raw URL.
	const query = await verifiedOAuthQuery(request, auth);
	const clientId = query?.get("client_id");
	if (!query || !clientId) {
		return page("Link expired", `<h1>This link has expired</h1><p>Go back to your AI app and connect again.</p>`, "", 400);
	}
	const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });
	const companies = await auth.api.listOrganizations({ headers: request.headers });
	const company = companies.find((c) => c.id === session.session.activeOrganizationId);
	const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
	const redirectHost = safeHost(query.get("redirect_uri"));

	// Anyone can register an app through Dynamic Client Registration and call it
	// "ChatGPT". An app identified by a metadata document is vouched for by the
	// website that serves it, so show that site, and warn about the others.
	const verifiedBy = clientId.startsWith("https://") ? safeHost(clientId) : undefined;
	const origin = verifiedBy
		? `<p class="muted">Identified by <strong>${escapeHtml(verifiedBy)}</strong>.</p>`
		: `<p class="warning">This app registered itself, so its name isn't verified. Only allow it if you started this connection yourself.</p>`;

	// The app's name and URL come from its own registration or metadata document,
	// so they are escaped like any other untrusted text.
	return page(
		"Allow access?",
		`<h1>Allow ${escapeHtml(client.client_name ?? "this app")} to use your notes?</h1>
		${origin}
		${redirectHost ? `<p class="muted">After you choose, you'll go back to <strong>${escapeHtml(redirectHost)}</strong>.</p>` : ""}
		<p>Signed in as <strong>${escapeHtml(session.user.email)}</strong>, connecting
		<strong>${escapeHtml(company?.name ?? "your company")}</strong>.</p>
		<p>It will be able to list, read, create and delete your notes in that company.</p>
		<details><summary>Requested permissions</summary><ul>${scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul></details>
		<div class="buttons">
			<button id="allow">Allow</button>
			<button id="deny" class="secondary">Deny</button>
		</div>
		<p id="message" role="alert"></p>`,
		`document.getElementById("allow").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: true }));
		document.getElementById("deny").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: false }));`,
	);
}

// An admin's invite_member tool returns a link to this page. The person signs
// in (or signs up) with the invited email, and accepts. Better Auth's own
// endpoint does the accepting and checks the rules again: the signed-in user's
// email must match the invitation and be verified (this server sends no email,
// so an operator verifies it; see TENANCY.md).
async function acceptInvitationPage(request: Request, auth: Auth): Promise<Response> {
	const url = new URL(request.url);
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return Response.redirect(new URL(`/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, request.url).href, 302);
	}
	const invalid = (text: string) => page("Invitation", `<h1>Invitation</h1><p>${escapeHtml(text)}</p>`, "", 400);

	const id = url.searchParams.get("id") ?? "";
	const { adapter } = await auth.$context;
	const invitation = id
		? await adapter.findOne<{ id: string; organizationId: string; email: string; role: string; status: string; expiresAt: Date }>({
				model: "invitation",
				where: [{ field: "id", value: id }],
			})
		: null;
	if (!invitation || invitation.status !== "pending" || new Date(invitation.expiresAt).getTime() < Date.now()) {
		return invalid("This invitation isn't valid any more. Ask the admin who invited you for a new link.");
	}
	if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) {
		return invalid(`This invitation is for another email address. Sign out, then sign in with the address it was sent to.`);
	}
	if (!session.user.emailVerified) {
		return invalid(
			"Your email address isn't verified yet, and an invitation can only be accepted from a verified address. Ask the admin who invited you to have it verified, then open this link again.",
		);
	}
	const company = await adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: invitation.organizationId }] });

	return page(
		"Join a company",
		`<h1>Join ${escapeHtml(company?.name ?? "this company")}?</h1>
		<p>You're signed in as <strong>${escapeHtml(session.user.email)}</strong>, and you've been invited as <strong>${escapeHtml(invitation.role)}</strong>.</p>
		<div class="buttons" data-invitation="${escapeHtml(invitation.id)}">
			<button id="accept">Accept</button>
		</div>
		<p id="message" role="alert"></p>`,
		`document.getElementById("accept").addEventListener("click", async (event) => {
			event.target.disabled = true;
			const invitationId = document.querySelector("[data-invitation]").dataset.invitation;
			const response = await fetch("/api/auth/organization/accept-invitation", {
				method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ invitationId }),
			});
			if (!response.ok) {
				event.target.disabled = false;
				const data = await response.json().catch(() => ({}));
				return show(data.message || "The invitation couldn't be accepted.");
			}
			show("You've joined. In your AI app, disconnect and connect again, and choose this company when you sign in.");
		});`,
	);
}

async function verifiedOAuthQuery(request: Request, auth: Auth): Promise<URLSearchParams | null> {
	const params = new URL(request.url).searchParams;
	const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
	const query = new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
	const { secret } = await auth.$context;
	if (!(await verifyOAuthQueryParams(query, secret))) return null;
	return new URLSearchParams(query);
}

function redirectToSignIn(request: Request): Response {
	// Keep the signed query, so signing in continues the same connect flow.
	return Response.redirect(new URL(`/sign-in${new URL(request.url).search}`, request.url).href, 302);
}

// Shared by every page: keeps only the signed part of this page's query (as
// Better Auth's own browser client does), posts it as oauth_query, and follows
// the redirect Better Auth answers with.
const PAGE_SCRIPT = `
function signedQuery() {
	const params = new URLSearchParams(location.search);
	if (!params.has("sig")) return undefined;
	const names = new Set(params.getAll("ba_param"));
	const kept = new URLSearchParams();
	for (const [key, value] of params) if (key === "sig" || key === "ba_param" || names.has(key)) kept.append(key, value);
	return kept.toString();
}
function show(text) { document.getElementById("message").textContent = text; }
async function post(path, body, doneText, afterUrl) {
	const oauthQuery = signedQuery();
	if (oauthQuery) body.oauth_query = oauthQuery;
	const response = await fetch(path, {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) return show(data.message || data.error_description || "Something went wrong. Try again.");
	if (data.url) location.href = data.url;
	else if (afterUrl) location.href = afterUrl;
	else show(doneText || "Done.");
}`;

function page(title: string, body: string, script: string, status = 200): Response {
	const nonce = crypto.randomUUID();
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Stockroom Notes</title>
<style nonce="${nonce}">
	:root { color-scheme: light dark; --accent: #2f6fde; }
	body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
	h1 { font-size: 1.4rem; }
	label { display: block; margin: 0 0 0.9rem; }
	label input:not([type="radio"]) { display: block; width: 100%; box-sizing: border-box; padding: 0.5rem; margin-top: 0.25rem; font: inherit; }
	.choice { padding: 0.5rem; border: 1px solid #8884; border-radius: 6px; }
	button { font: inherit; padding: 0.55rem 1.1rem; border: 0; border-radius: 6px; background: var(--accent); color: #fff; cursor: pointer; }
	button.secondary { background: transparent; color: inherit; border: 1px solid #8888; }
	.buttons { display: flex; gap: 0.6rem; margin-top: 1rem; }
	.muted { opacity: 0.75; }
	.warning { border-left: 4px solid #c0392b; padding-left: 0.6rem; }
	#message { color: #c0392b; min-height: 1.5em; }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">${PAGE_SCRIPT}
${script}</script>
</body>
</html>`;
	return new Response(html, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			// Only this page's own script and styles run, it talks only to this
			// server, and no other site can frame it (so the consent buttons
			// can't be clickjacked).
			"Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
			"Referrer-Policy": "no-referrer",
			"Cache-Control": "no-store",
		},
	});
}

function safeHost(url: string | null | undefined): string | undefined {
	try {
		return url ? new URL(url).host : undefined;
	} catch {
		return undefined;
	}
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
