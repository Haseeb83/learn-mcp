import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listNotes } from "../notes-store.ts";
import { NoteSummary, toolError } from "./note-schemas.ts";

const ListNotesInput = z.object({
	limit: z.number().int().min(1).max(50).default(10).describe("How many notes to return, from 1 to 50. Defaults to 10."),
	cursor: z
		.string()
		.min(1)
		.max(1000)
		.optional()
		.describe("The nextCursor from a previous list_notes result, to get the next page. Leave it out for the first page."),
});

const ListNotesOutput = z.object({
	notes: z.array(NoteSummary),
	nextCursor: z.string().optional().describe("Pass this back as cursor to get more notes. Missing when there are no more."),
});

export function registerListNotes(server: McpServer): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List saved notes, newest first, with each note's ID, title and date but not its full text. Use it to browse notes or to find a note's ID; then use get_note to read one in full. Returns up to `limit` notes and a cursor for the next page.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, cursor }) => {
			let page;
			try {
				page = await listNotes(limit, cursor);
			} catch {
				// KV rejects a cursor it didn't issue.
				return toolError("That cursor isn't valid. Call list_notes without a cursor to start from the first page.");
			}
			if (page.notes.length === 0) {
				return {
					content: [{ type: "text", text: "No notes found. Use create_note to save one." }],
					structuredContent: page,
				};
			}
			const lines = page.notes.map((note) => `- ${note.title} (ID ${note.id}, saved ${note.createdAt})`);
			const more = page.nextCursor ? "\nMore notes are available: call list_notes with the nextCursor." : "";
			return {
				content: [{ type: "text", text: `${page.notes.length} note(s):\n${lines.join("\n")}${more}` }],
				structuredContent: page,
			};
		},
	);
}
