import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { createNote } from "../notes-store.ts";
import { formatTags, NoteSummary, Tag } from "./note-schemas.ts";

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
	tags: z
		.array(Tag)
		.max(5)
		.default([])
		.describe('Up to 5 tags, such as the customer and the topic, for example ["karachi-foods", "follow-up"].'),
});

// Saves the note as the caller's, in the company they connected.
export function registerCreateNote(server: McpServer, identity: Identity, onNotesChanged: () => void): void {
	server.registerTool(
		"create_note",
		{
			title: "Save a note",
			description:
				"Save a new note, such as a call summary or a follow-up for a customer account, with optional tags. Returns the new note's ID. There is no edit tool: to change a note, save a new one and delete the old one.",
			inputSchema: CreateNoteInput,
			outputSchema: NoteSummary,
			// Writes data, but adds rather than overwrites, so it is not destructive.
			// Not idempotent: calling it twice saves two notes.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ title, body, tags }) => {
			// A Set drops repeated tags, such as ["vip", "VIP"] once both are lowercased.
			const note = await createNote(identity, title, body, [...new Set(tags)]);
			// The list of note:// resources just changed.
			onNotesChanged();
			const summary = { id: note.id, title: note.title, tags: note.tags, createdAt: note.createdAt };
			return {
				content: [{ type: "text", text: `Saved note "${note.title}"${formatTags(note.tags)} with ID ${note.id}.` }],
				structuredContent: summary,
			};
		},
	);
}
