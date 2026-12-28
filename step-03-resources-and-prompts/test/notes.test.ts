import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};

let nextId = 1;

type RpcResponse = { id: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

// Sends one MCP request the way a client would under the 2026-07-28 spec: no
// session, and the protocol version and client capabilities in every request's
// _meta. `name` goes in the Mcp-Name header for methods that target one item.
async function rpc(method: string, params: Record<string, unknown>, name?: string): Promise<RpcResponse> {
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
			"Mcp-Method": method,
			...(name ? { "Mcp-Name": name } : {}),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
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
	const body = (await response.json()) as RpcResponse;
	expect(body.id).toBe(id);
	return body;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc("tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function createNote(title: string, body = "Test note body.", tags: string[] = []) {
	const result = await callTool("create_note", { title, body, tags });
	expect(result.isError).toBeFalsy();
	return result.structuredContent as { id: string; title: string; tags: string[]; createdAt: string };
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

describe("tags", () => {
	it("saves tags in lowercase without repeats, and filters list_notes by tag", async () => {
		const tagged = await createNote("Tagged", "Body", ["Karachi-Foods", "karachi-foods", "follow-up"]);
		const other = await createNote("Untagged");
		expect(tagged.tags).toEqual(["karachi-foods", "follow-up"]);

		// Follow every page, since a tag filter can leave a page short.
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const args: Record<string, unknown> = { limit: 50, tag: "karachi-foods" };
			if (cursor) args.cursor = cursor;
			const page = (await callTool("list_notes", args)).structuredContent as {
				notes: { id: string; tags: string[] }[];
				nextCursor?: string;
			};
			for (const note of page.notes) {
				expect(note.tags).toContain("karachi-foods");
				seen.push(note.id);
			}
			cursor = page.nextCursor;
		} while (cursor);

		expect(seen).toContain(tagged.id);
		expect(seen).not.toContain(other.id);
	});

	it("rejects a tag that is not one word", async () => {
		const result = await callTool("create_note", { title: "Bad tag", body: "Body", tags: ["two words"] });
		expect(result.isError).toBe(true);
	});
});

describe("note resources", () => {
	it("lists notes as note:// resources", async () => {
		const note = await createNote("Listed as a resource", "Body", ["vip"]);

		const body = await rpc("resources/list", {});
		const resources = (body.result as { resources: { uri: string; title: string; mimeType: string }[] }).resources;

		expect(resources).toContainEqual(
			expect.objectContaining({ uri: `note://${note.id}`, title: "Listed as a resource", mimeType: "text/markdown" }),
		);
	});

	it("advertises the note://{id} template", async () => {
		const body = await rpc("resources/templates/list", {});
		const templates = (body.result as { resourceTemplates: { uriTemplate: string }[] }).resourceTemplates;
		expect(templates.map((template) => template.uriTemplate)).toContain("note://{id}");
	});

	it("reads a note's text from its resource", async () => {
		const note = await createNote("Lahore Traders", "Asked for 5% off bulk orders.", ["lahore-traders"]);
		const uri = `note://${note.id}`;

		const body = await rpc("resources/read", { uri }, uri);
		const contents = (body.result as { contents: { uri: string; text: string }[] }).contents;

		expect(contents[0]?.uri).toBe(uri);
		expect(contents[0]?.text).toContain("# Lahore Traders");
		expect(contents[0]?.text).toContain("Tags: lahore-traders");
		expect(contents[0]?.text).toContain("Asked for 5% off bulk orders.");
	});

	it("answers resource-not-found for an unknown or malformed note", async () => {
		for (const uri of ["note://00000000000-00000000", "note://not-a-note"]) {
			const body = await rpc("resources/read", { uri }, uri);
			expect(body.error).toBeDefined();
			expect(body.error?.message).toContain("No note at");
		}
	});
});

describe("summarize_notes prompt", () => {
	it("is listed with an optional tag argument", async () => {
		const body = await rpc("prompts/list", {});
		const prompts = (body.result as { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] })
			.prompts;
		const prompt = prompts.find((p) => p.name === "summarize_notes");

		expect(prompt).toBeDefined();
		expect(prompt?.arguments).toContainEqual(expect.objectContaining({ name: "tag" }));
		expect(prompt?.arguments?.find((a) => a.name === "tag")?.required).toBeFalsy();
	});

	it("builds a message that uses the notes tools, with and without a tag", async () => {
		const all = await rpc("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
		const tagged = await rpc(
			"prompts/get",
			{ name: "summarize_notes", arguments: { tag: "karachi-foods" } },
			"summarize_notes",
		);

		const textOf = (body: RpcResponse) =>
			(body.result as { messages: { content: { text: string } }[] }).messages[0]?.content.text ?? "";
		expect(textOf(all)).toContain("all my saved notes");
		expect(textOf(all)).toContain("list_notes");
		expect(textOf(tagged)).toContain('tag "karachi-foods"');
		expect(textOf(tagged)).toContain("get_note");
	});
});

it("answers 404 outside /mcp", async () => {
	const response = await exports.default.fetch("http://localhost/");
	expect(response.status).toBe(404);
});
