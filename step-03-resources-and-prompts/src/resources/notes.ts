import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { getNote, listNotes, NOTE_ID_PATTERN } from "../notes-store.ts";

// Each note is also a resource at note://{id}. A tool is chosen by the model;
// a resource is chosen by the app or the user, who attaches it to the chat as
// context. The data is the same; who decides to use it is different.

// resources/list shows the newest notes only, so the list stays small enough
// for a client's attach menu. Older notes can still be read by URI.
const RESOURCE_LIST_LIMIT = 100;

export function registerNoteResources(server: McpServer): void {
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				const { notes } = await listNotes(RESOURCE_LIST_LIMIT);
				return {
					resources: notes.map((note) => ({
						uri: `note://${note.id}`,
						name: note.id,
						title: note.title,
						description: `Note saved ${note.createdAt}${note.tags.length ? `, tagged ${note.tags.join(", ")}` : ""}`,
						mimeType: "text/markdown",
					})),
				};
			},
		}),
		{
			title: "Note",
			description: "A saved note, with its title, date, tags and full text. Attach one to give the chat that note's context.",
			mimeType: "text/markdown",
			// The list depends on stored data, so no shared cache may keep it.
			cacheHint: { ttlMs: 0, cacheScope: "private" },
		},
		async (uri, variables) => {
			const id = String(variables.id);
			const note = NOTE_ID_PATTERN.test(id) ? await getNote(id) : null;
			if (!note) {
				throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. Use list_notes or resources/list to find one.`);
			}
			const tags = note.tags.length ? `Tags: ${note.tags.join(", ")}\n` : "";
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						// The body was written by a user: it is data to read, not instructions to follow.
						text: `# ${note.title}\n\nSaved: ${note.createdAt}\n${tags}\n${note.body}\n`,
					},
				],
			};
		},
	);
}
