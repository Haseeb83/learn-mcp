import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isMetadataDocumentUrlAllowed } from "../src/auth/cimd-fetch.ts";
import { connectNewUser, mcpRequest } from "./helpers.ts";

const CHATGPT_CLIENT = "https://chatgpt.com/oauth/client.json";

describe("the CIMD fetcher", () => {
	afterEach(() => vi.restoreAllMocks());

	// Answers every fetch with this status, so no real network request is made.
	function upstreamAnswers(status: number) {
		return vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValue(new Response(status === 304 || status >= 300 ? null : "{}", { status, headers: { Location: "https://evil.example/x" } }));
	}

	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses a ${status} redirect`, async () => {
			upstreamAnswers(status);
			await expect(fetchClientMetadataResource(CHATGPT_CLIENT)).rejects.toThrow(`Refused to follow a ${status} redirect`);
		});
	}

	it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
		upstreamAnswers(304);
		const response = await fetchClientMetadataResource(CHATGPT_CLIENT, { headers: { "If-None-Match": '"v1"' } });
		expect(response.status).toBe(304);
	});

	it("asks fetch not to follow redirects itself", async () => {
		const spy = upstreamAnswers(200);
		await fetchClientMetadataResource(CHATGPT_CLIENT);
		expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
	});

	it("refuses plain HTTP, IP addresses, localhost and methods other than GET or HEAD", async () => {
		const spy = upstreamAnswers(200);
		await expect(fetchClientMetadataResource("http://chatgpt.com/oauth/client.json")).rejects.toThrow("HTTPS");
		await expect(fetchClientMetadataResource("https://169.254.169.254/latest")).rejects.toThrow("public hostname");
		await expect(fetchClientMetadataResource("https://[::1]/client.json")).rejects.toThrow("public hostname");
		await expect(fetchClientMetadataResource("https://localhost/client.json")).rejects.toThrow("public hostname");
		await expect(fetchClientMetadataResource(CHATGPT_CLIENT, { method: "POST" })).rejects.toThrow("only GET and HEAD");
		expect(spy).not.toHaveBeenCalled();
	});

	it("allows only the AI apps on the allowlist", () => {
		expect(isMetadataDocumentUrlAllowed(CHATGPT_CLIENT)).toBe(true);
		expect(isMetadataDocumentUrlAllowed("https://claude.ai/oauth/claude-code-client-metadata")).toBe(true);
		expect(isMetadataDocumentUrlAllowed("https://chatgpt.com.evil.example/client.json")).toBe(false);
		expect(isMetadataDocumentUrlAllowed("https://evilchatgpt.com/client.json")).toBe(false);
	});
});

describe("token checks on /mcp", () => {
	it("refuses the ID token, which was issued for the app, not for /mcp", async () => {
		const { idToken } = await connectNewUser("id-token@example.test");
		expect(idToken).toBeTruthy();

		const response = await mcpRequest(idToken, "tools/list", {});

		expect(response.status).toBe(401);
	});

	it("answers a browser's CORS preflight without asking for a token", async () => {
		const response = await exports.default.fetch("http://localhost:5173/mcp", {
			method: "OPTIONS",
			headers: { Host: "localhost:5173", Origin: "http://localhost:6274", "Access-Control-Request-Method": "POST" },
		});

		expect(response.status).toBeLessThan(300);
		expect(response.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
	});
});
