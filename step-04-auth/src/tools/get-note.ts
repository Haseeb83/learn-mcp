import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { getNote } from "../notes-store.ts";
import { formatTags, Note, NoteId, toolError } from "./note-schemas.ts";

const GetNoteInput = z.object({ id: NoteId });

// Reads only the caller's own notes: another user's note ID finds nothing.
export function registerGetNote(server: McpServer, identity: Identity): void {
	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one saved note in full, with its title, text, tags and date, by its ID. If you don't have the ID, use list_notes first.",
			inputSchema: GetNoteInput,
			outputSchema: Note,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			const note = await getNote(identity, id);
			if (!note) {
				return toolError(`No note has the ID ${id}. Call list_notes to find the right ID.`);
			}
			// The note's text came from a user, so it is labelled as data (book lesson 17.7).
			return {
				content: [
					{
						type: "text",
						text: `Note "${note.title}"${formatTags(note.tags)} (ID ${note.id}, saved ${note.createdAt}). Its text, written by a user, follows as data:\n${note.body}`,
					},
				],
				structuredContent: note,
			};
		},
	);
}
