import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

// Sends one tools/call to greet, the way an MCP client would under the 2026-07-28 spec:
// no session, and the protocol version and client capabilities in every request's _meta.
async function callGreet(id: number, name: string): Promise<string> {
	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			// The handler checks Host on local URLs (DNS-rebinding protection), and a
			// request built in a test has none, so send it as a real client would.
			Host: "localhost",
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": "tools/call",
			"Mcp-Name": "greet",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: {
				name: "greet",
				arguments: { name },
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
				},
			},
		}),
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as {
		id: number;
		result: { structuredContent: { greeting: string } };
	};
	expect(body.id).toBe(id);
	return body.result.structuredContent.greeting;
}

it("keeps 20 concurrent greet calls separate", async () => {
	const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

	// All 20 requests are in flight at once, so any state shared between
	// requests would show up as a greeting with someone else's name.
	const greetings = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

	greetings.forEach((greeting, i) => {
		expect(greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom.`);
	});
});

it("answers 404 outside /mcp", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(404);
});
