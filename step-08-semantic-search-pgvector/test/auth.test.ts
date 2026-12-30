import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { connectNewUser, mcpRequest, rpc } from "./helpers.ts";

describe("discovery", () => {
	it("publishes the protected-resource metadata for /mcp", async () => {
		const response = await exports.default.fetch("http://localhost:5173/.well-known/oauth-protected-resource/mcp");
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			resource: "http://localhost:5173/mcp",
			authorization_servers: ["http://localhost:5173/api/auth"],
		});
	});

	it("advertises Client ID Metadata Documents, with registration as the fallback", async () => {
		const response = await exports.default.fetch("http://localhost:5173/.well-known/oauth-authorization-server/api/auth");
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.client_id_metadata_document_supported).toBe(true);
		expect(metadata.registration_endpoint).toBe("http://localhost:5173/api/auth/oauth2/register");
		expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
		expect(metadata.grant_types_supported).not.toContain("client_credentials");
	});
});

describe("/mcp requires a valid token", () => {
	it("answers 401 with the discovery link when there is no token", async () => {
		const response = await mcpRequest(undefined, "tools/list", {});

		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain(
			'resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/mcp"',
		);
	});

	it("answers 401 for a token whose signature was changed", async () => {
		const { token } = await connectNewUser("tampered@example.test");
		const [header, payload, signature] = token.split(".");
		const forged = `${header}.${payload}.${signature!.slice(0, -2)}${signature!.endsWith("AA") ? "BB" : "AA"}`;

		const response = await mcpRequest(forged, "tools/list", {});

		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
	});

	it("serves a signed-in user's token", async () => {
		const { token } = await connectNewUser("signed-in@example.test");

		const body = await rpc(token, "tools/list", {});
		const names = (body.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);

		expect(names).toContain("answer_business_question");
	});

	it("refuses a valid token once the user is removed from its company", async () => {
		const { token, userId, orgId } = await connectNewUser("removed@example.test");
		expect((await mcpRequest(token, "tools/list", {})).status).toBe(200);

		// The token is still valid for an hour, but membership is checked in D1
		// on every request, so the removal counts straight away.
		await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(userId, orgId).run();
		const response = await mcpRequest(token, "tools/list", {});

		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: { message: string } };
		expect(body.error.message).toContain("no longer a member");
	});
});
