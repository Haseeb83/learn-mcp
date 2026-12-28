import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote } from "../notes-store.ts";
import { NoteId, toolError } from "./note-schemas.ts";

const DeleteNoteInput = z.object({ id: NoteId });

const DeleteNoteOutput = z.object({
	id: z.string(),
	deleted: z.literal(true),
});

export function registerDeleteNote(server: McpServer, onNotesChanged: () => void): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one saved note by its ID. This can't be undone. If you don't have the ID, use list_notes first.",
			inputSchema: DeleteNoteInput,
			outputSchema: DeleteNoteOutput,
			// destructiveHint tells Claude and ChatGPT to ask the user before calling it.
			// Idempotent: deleting the same note twice leaves the same result.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			const deleted = await deleteNote(id);
			if (!deleted) {
				return toolError(`No note has the ID ${id}, so nothing was deleted. Call list_notes to find the right ID.`);
			}
			// The list of note:// resources just changed.
			onNotesChanged();
			return {
				content: [{ type: "text", text: `Deleted the note with ID ${id}.` }],
				structuredContent: { id, deleted: true as const },
			};
		},
	);
}
