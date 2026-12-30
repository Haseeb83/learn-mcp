import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity.ts";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListNotes } from "./tools/list-notes.ts";

export type ServerOptions = {
	// The verified caller: user, company and current role, resolved by the
	// Worker from the access token and D1. Tools never take these as input.
	identity: Identity;
	// Called after a tool adds or removes a note, so clients can be told that
	// the list of note:// resources changed.
	onNotesChanged: () => void;
};

// Called by the handler on every request. Building the server here, not at
// module level, is what keeps the Worker stateless (book lesson 17.4), and
// means each server only ever serves one caller.
export function createServer({ identity, onNotesChanged }: ServerOptions): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
	// Tools: the model decides when to call them.
	// Each one is given the caller, so it only ever touches the caller's own notes.
	registerListNotes(server, identity);
	registerGetNote(server, identity);
	registerCreateNote(server, identity, onNotesChanged);
	registerDeleteNote(server, identity, onNotesChanged);
	// Admin-only: checks the caller's role on every call.
	registerListCompanyMembers(server, identity);
	// Resources: the app or the user decides when to attach them.
	registerNoteResources(server, identity);
	// Prompts: the user picks them.
	registerSummarizeNotes(server);
	return server;
}
