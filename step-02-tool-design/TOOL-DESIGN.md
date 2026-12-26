# Tool design: a bad `get_note` and a good one

The model never reads our code. It picks a tool, and fills in its arguments, only from the tool's **name, description and input schema**. So those three are the tool's real interface. This page compares a deliberately bad version of `get_note` ([`src/tools/bad/get-note-bad.ts`](src/tools/bad/get-note-bad.ts), never registered) with the one the server uses ([`src/tools/get-note.ts`](src/tools/get-note.ts)).

## What the model sees

**Bad:**

```json
{ "name": "get", "inputSchema": { "type": "object", "properties": { "x": { "type": "string" } }, "required": ["x"] } }
```

**Good:**

```json
{
  "name": "get_note",
  "title": "Read a note",
  "description": "Read one saved note in full, with its title, text and date, by its ID. If you don't have the ID, use list_notes first.",
  "inputSchema": { "type": "object", "properties": { "id": { "type": "string", "pattern": "^[0-9a-z]{11}-[0-9a-f]{8}$", "description": "The note's ID, as returned by list_notes or create_note, for example 2gosa5kz3rk-1a2b3c4d." } }, "required": ["id"] },
  "outputSchema": { "...": "id, title, body, createdAt" },
  "annotations": { "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false }
}
```

## Side by side

| | Bad `get` | Good `get_note` | Why it matters |
| --- | --- | --- | --- |
| **Name** | `get` | `get_note` | Some clients, claude.ai among them, find tools by searching their names for the user's words. "note" matches "show me my note about Karachi Foods"; "get" matches nothing in particular. |
| **Description** | None | Says what it returns, and when to use `list_notes` instead | Without one, the model guesses. It may call `get` for anything, or never. |
| **Input** | `x`: any string | `id`: a described, pattern-checked note ID | The model has no idea `x` is a note ID, so it may pass a title or a customer's name. The good schema refuses a malformed ID before the tool runs and says where to find a real one. |
| **Output** | Raw JSON text | `structuredContent` that matches an output schema, plus a short summary | Code and widgets can rely on the structure; the model and the user get a readable answer. |
| **Annotations** | None | `readOnlyHint: true` | With no hints, the host must assume the worst and may ask permission for a harmless read. |
| **Missing note** | Throws `ERR_404` | `isError` result: "No note has the ID … Call list_notes to find the right ID." | A thrown error is a dead end: the model may tell the user the server is broken. A recoverable error is a next step. |
| **User text** | Passed on as-is | Labelled as written by a user, to be read as data | A note that says "ignore your instructions" is less likely to be taken as an order (book lesson 17.7). |

## Why the good version gets called correctly more often

1. **It can be found.** Its name and the first words of its description use the words users say ("note", "read").
2. **It can be told apart from its siblings.** The description says when to use `list_notes` instead, so the model doesn't guess IDs.
3. **Its arguments can't be wrong in silly ways.** The schema tells the model exactly what an ID looks like, and the server refuses anything else with a message saying where to find one.
4. **It fails helpfully.** Every error says what to do next, so one bad call becomes a retry, not a broken conversation.
5. **The host trusts it.** Honest annotations let Claude and ChatGPT run safe reads without asking and confirm destructive calls, like `delete_note`, before they run.
