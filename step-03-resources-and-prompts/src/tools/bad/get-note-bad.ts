import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote } from "../../notes-store.ts";

// ⚠️ A DELIBERATELY BAD version of get_note, kept only for the comparison in
// TOOL-DESIGN.md. It is never registered in server.ts, so no client can call it.
// Compare it with ../get-note.ts. Every comment below names one of its mistakes.

export function registerBadGetNote(server: McpServer): void {
	server.registerTool(
		// Mistake 1: a vague name. "get" what? It matches every user request and none.
		"get",
		{
			// Mistake 2: no title and no description, so the model must guess what it does.
			// Mistake 3: a loose schema: "x" says nothing, and any string is accepted.
			inputSchema: z.object({ x: z.string() }),
			// Mistake 4: no outputSchema and no annotations, so the host can't tell
			// whether the tool is safe to run without asking.
		},
		async ({ x }) => {
			const note = await getNote(x);
			// Mistake 5: an opaque failure. A thrown error gives the model nothing to act on.
			if (!note) throw new Error("ERR_404");
			// Mistake 6: raw JSON as text, with no structured content, no summary,
			// and the user's text passed on with no label marking it as data.
			return { content: [{ type: "text", text: JSON.stringify(note) }] };
		},
	);
}
