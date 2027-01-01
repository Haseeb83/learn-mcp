import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// When an app connects with a Client ID Metadata Document, its client_id is a URL
// and this server fetches it. That makes the server fetch a URL a stranger chose,
// so the fetch is kept narrow (book lesson 18.5 and Better Auth's CIMD docs).
//
// Better Auth's own fetcher (@better-auth/cimd/node) pins the DNS answer, which
// needs Node's network stack. A Worker can't do that, so this one relies on:
// - an allowlist of the AI apps we expect (isMetadataDocumentUrlAllowed below),
// - HTTPS to a hostname only, never an IP address or localhost,
// - GET and HEAD only, and never following a redirect.
// Better Auth adds its own five-second timeout, 5 KB size limit and JSON check.

// The hosts whose apps may connect with a metadata document. To support another
// app, add its host here.
const ALLOWED_CLIENT_HOSTS = ["chatgpt.com", "openai.com", "claude.ai", "claude.com", "anthropic.com"];

export function isMetadataDocumentUrlAllowed(clientIdUrl: string): boolean {
	const { hostname } = new URL(clientIdUrl);
	return ALLOWED_CLIENT_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

// 304 Not Modified is not a redirect: Better Auth revalidates a cached document
// with If-None-Match and expects 304 when it hasn't changed.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	const request = new Request(input, init);
	const url = new URL(request.url);
	if (url.protocol !== "https:") {
		throw new TypeError(`Refused to fetch ${url.origin}: client metadata must be served over HTTPS.`);
	}
	if (url.hostname === "localhost" || isIpAddress(url.hostname)) {
		throw new TypeError(`Refused to fetch ${url.origin}: client metadata must be on a public hostname.`);
	}
	if (request.method !== "GET" && request.method !== "HEAD") {
		throw new TypeError(`Refused a ${request.method} request: only GET and HEAD are allowed.`);
	}
	// "manual" hands a redirect back instead of following it. ("error", which
	// Better Auth would use, throws "Invalid redirect value" on Workers.)
	const response = await fetch(request, { redirect: "manual" });
	if (REDIRECT_STATUSES.has(response.status)) {
		throw new TypeError(`Refused to follow a ${response.status} redirect from ${url.href}.`);
	}
	return response;
};

function isIpAddress(hostname: string): boolean {
	// IPv6 hosts appear in brackets in a URL; IPv4 is four dotted numbers.
	return hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
}
