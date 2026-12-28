# Step 03 notes

**Live MCP URL:** https://learn-mcp-step-03.haseb842.workers.dev/mcp

The step 2 notes server, now offering the same notes three ways: as **tools** the model calls, as **resources** (`note://{id}`) the app or user attaches, and through one **prompt**, `summarize_notes`, that the user picks. Notes now have optional tags. Data lives in this step's own KV namespace, `learn-mcp-step-03-notes`.

## Run, test and deploy

Run these from `step-03-resources-and-prompts/`. Claude runs the `cf` commands, and I approve them.

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the Worker locally, with a simulated KV namespace (the port is printed, usually 5173) |
| `npm test` | Runs the 16 Vitest tests in the Workers runtime |
| `npm run typecheck` | Generates Worker types and type-checks with `tsc` |
| `npm run deploy` | Deploys the Worker `learn-mcp-step-03` with `cf deploy` |

### Watching the list-changed notification

With `npm run dev` running, hold a listen stream open in one terminal:

```bash
curl -N -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" http://localhost:5173/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}}}'
```

Then create a note in a second terminal:

```bash
curl -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" http://localhost:5173/mcp \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Demo","body":"Watch the stream."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"}}}}'
```

The first terminal receives `notifications/subscriptions/acknowledged` when it opens, then `notifications/resources/list_changed` as soon as the note is saved.

**Why only on the same copy:** the handler's notify controls publish on an in-memory channel inside one copy of the Worker. Locally there is only one copy, so the demo works. Online, the create can reach a different copy from the one holding the listen stream, and that client won't hear it. That is fine here: the notice is only a hint to re-list, clients re-list anyway, and nothing breaks if it is missed. A channel every copy shares needs a Durable Object (step 11).

## Why MCP prompts are rarely used today, and how skills differ

A prompt is a message template the **user** must find and pick, usually from a slash menu, before the conversation starts. That is where it falls short:

- **Clients show them differently, or not at all.** Some put them in a slash menu, some in an attach menu, and some don't show them. A feature users can't find doesn't get used.
- **The user has to know it exists and remember to pick it.** The model can't reach for a prompt in the middle of a task when it would help.
- **It is the whole message up front.** A long template fills the context whether or not every part is needed.

A **skill served over MCP** (step 10) packages the same know-how, such as "how to summarize a customer's notes", differently:

| | Prompt | Skill over MCP |
| --- | --- | --- |
| **Who picks it** | The user, from a menu | The model, when the task matches the skill's short description |
| **When it loads** | All at once, when picked | A one-line description is always visible; the full instructions load only when the model needs them |
| **Across clients** | Depends on each client's menu | Served as `skill://` resources and read with ordinary `resources/read`, so any client that reads resources can use it, and the model starts it without the user doing anything |

So `summarize_notes` stays small here, to learn the primitive. In step 10, reusable procedures move to skills.

## Tool, resource or prompt?

The rule: the **model** chooses tools, the **app or user** chooses resources, and the **user** chooses prompts.

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model decides when to browse or search, and passes arguments it chooses (`limit`, `cursor`, `tag`) |
| `get_note` | Tool | The model fetches a note it needs in the middle of a task, by an ID it found |
| `create_note` | Tool | It changes data, and only tools may have side effects |
| `delete_note` | Tool | It changes data, and is marked destructive so the client asks first |
| `note://{id}` | Resource | A note is read-only data with a fixed address that a rep may want to attach on purpose ("use this note") rather than wait for the model to look it up |
| `summarize_notes` | Prompt | A repeated, user-started task ("summarize this week's notes") with one simple argument |

**Should anything move?**

- **`get_note` and `note://{id}` overlap on purpose.** The same data serves two controllers: the model (the tool) and the user (the resource). Keep both, because many clients don't let the model read resources yet.
- **`summarize_notes` should become a skill in step 10.** It is a procedure ("list, read each, group by customer"), which is what skills are for.
- **No tool should become a resource.** All four take arguments the model chooses, or change data.

## Decisions

- **Tags were added to notes**, because the prompt summarizes by tag and step 2 notes had none. `create_note` takes up to 5 one-word tags (lowercased, repeats removed), and `list_notes` can filter by one. With a tag, a page can hold fewer than `limit` notes, but following `nextCursor` never skips one.
- **`resources/list` shows the newest 100 notes**, to keep a client's attach menu short. Older notes can still be read by URI.
- **Resource results are never shared between callers** (`cacheScope: "private"`, `ttlMs: 0`), because they come from stored data.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-26).

## Clients tested

- [ ] ChatGPT (custom MCP server)
- [ ] Claude (custom connector)
- [ ] `chatgpt.png` saved
- [ ] `claude.png` saved

## Practice questions

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... answer without AI, then mark them -->

## Reflection

<!-- Three lines in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
