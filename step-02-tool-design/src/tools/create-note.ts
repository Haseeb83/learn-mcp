import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "../notes-store.ts";
import { NoteSummary } from "./note-schemas.ts";

const CreateNoteInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe('A short title, for example "Karachi Foods: wants price list".'),
	body: z
		.string()
		.trim()
		.min(1)
		.max(2000)
		.describe('The note\'s full text, up to 2,000 characters, for example "Called Ali. Send the price list by Friday."'),
});

export function registerCreateNote(server: McpServer): void {
	server.registerTool(
		"create_note",
		{
			title: "Save a note",
			description:
				"Save a new note, such as a call summary or a follow-up for a customer account. Returns the new note's ID. There is no edit tool: to change a note, save a new one and delete the old one.",
			inputSchema: CreateNoteInput,
			outputSchema: NoteSummary,
			// Writes data, but adds rather than overwrites, so it is not destructive.
			// Not idempotent: calling it twice saves two notes.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ title, body }) => {
			const note = await createNote(title, body);
			const summary = { id: note.id, title: note.title, createdAt: note.createdAt };
			return {
				content: [{ type: "text", text: `Saved note "${note.title}" with ID ${note.id}.` }],
				structuredContent: summary,
			};
		},
	);
}
