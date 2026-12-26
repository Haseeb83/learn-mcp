import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};

let nextId = 1;

// Sends one tools/call the way an MCP client would under the 2026-07-28 spec:
// no session, and the protocol version and client capabilities in every request's _meta.
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const id = nextId++;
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
			"Mcp-Name": name,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: {
				name,
				arguments: args,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
				},
			},
		}),
	});
	expect(response.status).toBe(200);
	const body = (await response.json()) as { id: number; result: ToolResult };
	expect(body.id).toBe(id);
	return body.result;
}

async function createNote(title: string, body = "Test note body.") {
	const result = await callTool("create_note", { title, body });
	expect(result.isError).toBeFalsy();
	return result.structuredContent as { id: string; title: string; createdAt: string };
}

describe("notes tools", () => {
	it("keeps 20 concurrent create_note calls separate", async () => {
		const titles = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

		// All 20 requests are in flight at once, so any state shared between
		// requests would show up as a note with someone else's title.
		const notes = await Promise.all(titles.map((title) => createNote(title)));

		notes.forEach((note, i) => expect(note.title).toBe(titles[i]));
		expect(new Set(notes.map((note) => note.id)).size).toBe(20);
	});

	it("saves a note and reads it back in full", async () => {
		const created = await createNote("Karachi Foods", "Called Ali. Send the price list by Friday.");

		const result = await callTool("get_note", { id: created.id });

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({
			id: created.id,
			title: "Karachi Foods",
			body: "Called Ali. Send the price list by Friday.",
		});
	});

	it("pages through list_notes with a cursor, without full text", async () => {
		const created = await Promise.all(["Page A", "Page B", "Page C"].map((title) => createNote(title)));

		const seen = new Set<string>();
		let cursor: string | undefined;
		do {
			const result = await callTool("list_notes", cursor ? { limit: 2, cursor } : { limit: 2 });
			const page = result.structuredContent as { notes: Record<string, unknown>[]; nextCursor?: string };
			expect(page.notes.length).toBeLessThanOrEqual(2);
			for (const note of page.notes) {
				expect(note).not.toHaveProperty("body");
				seen.add(note.id as string);
			}
			cursor = page.nextCursor;
		} while (cursor);

		for (const note of created) {
			expect(seen.has(note.id)).toBe(true);
		}
	});

	it("deletes a note, then says it is gone", async () => {
		const created = await createNote("To delete");

		const deleted = await callTool("delete_note", { id: created.id });
		expect(deleted.structuredContent).toEqual({ id: created.id, deleted: true });

		const again = await callTool("get_note", { id: created.id });
		expect(again.isError).toBe(true);
		expect(again.content[0]?.text).toContain("list_notes");
	});

	it("returns a recoverable error for an unknown note", async () => {
		const result = await callTool("get_note", { id: "00000000000-00000000" });

		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("Call list_notes");
	});

	it("rejects a badly formed ID before the tool runs", async () => {
		const result = await callTool("delete_note", { id: "note 1" });

		expect(result.isError).toBe(true);
	});

	it("rejects an empty title", async () => {
		const result = await callTool("create_note", { title: "   ", body: "Body" });

		expect(result.isError).toBe(true);
	});
});

it("answers 404 outside /mcp", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(404);
});
