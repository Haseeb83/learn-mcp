import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { listNotes } from "../notes-store.ts";
import { formatTags, NoteSummary, Tag, toolError } from "./note-schemas.ts";

const ListNotesInput = z.object({
	limit: z.number().int().min(1).max(50).default(10).describe("How many notes to look at, from 1 to 50. Defaults to 10."),
	cursor: z
		.string()
		.min(1)
		.max(1000)
		.optional()
		.describe("The nextCursor from a previous list_notes result, to get the next page. Leave it out for the first page."),
	tag: Tag.optional().describe('Only return notes with this tag, for example "karachi-foods". Leave it out for all notes.'),
});

const ListNotesOutput = z.object({
	notes: z.array(NoteSummary),
	nextCursor: z.string().optional().describe("Pass this back as cursor to get more notes. Missing when there are no more."),
});

// Lists only the caller's own notes, in the company they connected.
export function registerListNotes(server: McpServer, identity: Identity): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List saved notes, newest first, with each note's ID, title, tags and date but not its full text, optionally only those with one tag. Use it to browse notes or to find a note's ID; then use get_note to read one in full. Returns a page of notes and a cursor for the next page; with a tag, a page can hold fewer than `limit` notes, so follow nextCursor for more.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ limit, cursor, tag }) => {
			let page;
			try {
				page = await listNotes(identity, limit, cursor, tag);
			} catch {
				// KV rejects a cursor it didn't issue.
				return toolError("That cursor isn't valid. Call list_notes without a cursor to start from the first page.");
			}
			const more = page.nextCursor ? "\nMore notes may be available: call list_notes with the nextCursor." : "";
			if (page.notes.length === 0) {
				const none = tag ? `No notes tagged ${tag} on this page.` : "No notes found. Use create_note to save one.";
				return { content: [{ type: "text", text: none + more }], structuredContent: page };
			}
			const lines = page.notes.map(
				(note) => `- ${note.title}${formatTags(note.tags)} (ID ${note.id}, saved ${note.createdAt})`,
			);
			return {
				content: [{ type: "text", text: `${page.notes.length} note(s):\n${lines.join("\n")}${more}` }],
				structuredContent: page,
			};
		},
	);
}
