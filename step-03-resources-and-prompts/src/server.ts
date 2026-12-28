import { McpServer } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListNotes } from "./tools/list-notes.ts";

export type ServerOptions = {
	// Called after a tool adds or removes a note, so clients can be told that
	// the list of note:// resources changed.
	onNotesChanged: () => void;
};

// Called by the handler on every request. Building the server here, not at
// module level, is what keeps the Worker stateless (book lesson 17.4).
export function createServer({ onNotesChanged }: ServerOptions): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
	// Tools: the model decides when to call them.
	registerListNotes(server);
	registerGetNote(server);
	registerCreateNote(server, onNotesChanged);
	registerDeleteNote(server, onNotesChanged);
	// Resources: the app or the user decides when to attach them.
	registerNoteResources(server);
	// Prompts: the user picks them.
	registerSummarizeNotes(server);
	return server;
}
