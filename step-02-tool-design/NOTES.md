# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.haseb842.workers.dev/mcp

A notes toolset for Stockroom's sales reps (`list_notes`, `get_note`, `create_note`, `delete_note`), stored in this step's own Workers KV namespace, `learn-mcp-step-02-notes`, bound as `NOTES`. All users share one set of notes until step 4 adds sign-in.

## Run, test and deploy

Run these from `step-02-tool-design/`. Claude runs the `cf` commands, and I approve them.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the pinned dependencies |
| `npm run dev` | Starts the Worker locally at `http://localhost:5173/mcp`, with a simulated KV namespace |
| `npm test` | Runs the Vitest tests in the Workers runtime |
| `npm run typecheck` | Generates Worker types and type-checks with `tsc` |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-02` with `cf deploy` |

## The tools

| Tool | Annotations | Notes |
| --- | --- | --- |
| `list_notes` | read-only | Newest first, paged with a cursor, no full text |
| `get_note` | read-only | Full text, labelled as user-written data |
| `create_note` | writes, not destructive | Returns the new note's ID |
| `delete_note` | destructive | Clients confirm before calling it |

Errors are recoverable: an unknown ID says to call `list_notes`. The bad-versus-good comparison is in [TOOL-DESIGN.md](TOOL-DESIGN.md).

## Decisions

- `compatibilityDate` is 2026-12-22, not the creation date (2026-12-26): the local workerd runtime supports dates only up to 2026-12-22.
- The Vitest timeout is 20 seconds, because the first run after an install can take longer than the default 5.

## Clients tested

- [x] ChatGPT (custom MCP server, named "Stockroom Notes"): the model picked the right tool without being told its name
- [ ] Claude (custom connector): not tested yet
- [x] `chatgpt.png` (`create_note` twice), `chatgpt-2.png` (`list_notes`), `chatgpt-3.png` (`delete_note`), `chatgpt-4.png` (`list_notes` after the delete)
- [ ] `claude.png` saved

What I noticed: asked "What exactly did Ali want?" in the same chat that saved the note, ChatGPT answered from the conversation instead of calling `get_note`. In a new chat it has to look the note up.

## Practice questions

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... answer without AI, then mark them -->

## Reflection

<!-- Three lines in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
