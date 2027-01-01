# Step 11 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-11.haseb842.workers.dev/mcp)

The step 10 server, now with **per-user state in a Durable Object**:
- a draft order that a rep builds over several messages and then submits;
- an exact limit of 20 changes a minute per person, checked at the start of every write tool;
- an alarm that clears drafts left untouched for a day.

## Durable Objects in plain words

- **Naming:** a Durable Object is one named object with its own storage. Every request for the same name, from any copy of the Worker anywhere, reaches **the same object**. Here there's one `UserState` per user per company, named `org:<orgId>:user:<userId>`.
- **Storage:** each object has its own private storage (SQLite-backed), which survives between requests, restarts and deploys.
- **Consistency:** an object handles its requests **one at a time**, and a read always sees the last write. So two simultaneous calls can't both take the last rate-limit slot, and a draft never shows a stale version. Workers KV can be up to a minute behind, so it couldn't promise either.
- **Alarms:** an object can set an alarm for a future time. The runtime wakes the object up and calls its `alarm()` then, even if no request arrives.
- **When idle:** with no requests, the object is evicted from memory, but its storage stays. The next request or the alarm brings it back.

**The `/mcp` handler stays stateless** (`createMcpHandler`, a new server per request). The old `McpAgent` pattern made each **MCP session** a Durable Object holding the whole conversation's state, so a client's requests all had to reach that one object and the session was the unit of state. Here the protocol layer keeps nothing; state lives **per user**, and only for what truly needs it (a draft and a counter). Any request, on any copy, reaches the right user's object by name.

## What was built

| Part | What it does |
| --- | --- |
| `src/user-state.ts` | The `UserState` class: `getDraft`, `addToDraft` (merges quantities, at most 20 products, moves the 24-hour alarm), `clearDraft`, `takeRateLimit` (an exact sliding window of 20 calls per 60 seconds), and `alarm()` (clears the draft only if it really wasn't touched for 24 hours) |
| `cloudflare.config.ts` | `exports: { UserState: exports.durableObject({ storage: "sqlite" }) }`. The Worker reaches its own class through `exports` from `cloudflare:workers`, so no separate binding is needed |
| `userState(tenant)` | The helper that gets the caller's object by `tenantObjectName(tenant)`: built from the **verified** company and user IDs, never from tool input |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | Build, show, throw away and submit the draft. `add_to_draft` checks names against the company's customers and products first. `submit_draft` uses the same `placeOrder` as `create_order` (checked again, one transaction, today's prices) and clears the draft **only after** the order is saved |
| `src/rate-limit.ts` | `checkRateLimit(tenant)`, called first in every write tool: `create_order`, the four draft tools that change things, `update_company_settings`, `invite_member`, `remove_member`, `add_policy_document` and `update_company_playbook`. Past the limit it returns a recoverable error: *"Too many changes… Wait N second(s), then try again."* Read tools aren't limited |

**Why the name can't come from tool input:** the name *is* the access control. Whoever knows a name reaches that object, so a name built from a tool argument would let a user read or clear someone else's draft, or spend someone else's rate limit. Built only from the verified token's company and user, a user can reach only their own object. Because the company is part of the name, the same person in two companies has two separate drafts (tested).

## Tests

`test/durable-objects.test.ts`:
- **Naming:** the same user ID in two companies never shares an object, at both the object level and through the tools.
- **Drafts:** a draft built over three calls (with quantities merged) submits to Neon and clears. A failed submit keeps the draft. Unknown names are refused.
- **The alarm:** it keeps a recently touched draft, and clears one left for 25 hours.
- **The rate limit:**
  - **25 truly simultaneous calls** to one object: exactly 20 are allowed, and the other 5 get a retry time.
  - A minute later, calls are allowed again.
  - Through the tools, 23 parallel `clear_draft` calls: 20 succeed, and the rest get the recoverable error.
  - Reads aren't limited, and another user isn't affected.

The cross-tenant suite from step 7 still runs and passes. Full suite on 2027-01-01: 14 files, 191 tests, all passing.

## Resources

D1 `learn-mcp-step-11-auth`, KV `learn-mcp-step-11-cache`, Neon branch `step-11` (from `step-10`, no new migrations: this step's state is in Durable Objects), and the `UserState` Durable Object namespace, created on first deploy.

**No separate dev branch:** Neon's free plan allows 10 branches, and `main`, `test` and one per step from 05 to 12 use all 10. `npm run dev` points at `step-11` itself, and the tests use `test`, which they wipe on every run.

## Prompts to try (instruction 7)

1. *"Start an order: 5 bags of Basmati Rice 5kg."* Then, in a new message: *"Add 2 tins of ghee."* Then: *"It's for Karachi Foods."* Then: *"What's on my order?"*, and finally *"Submit it."*
2. **The rate limit:** *"Clear my draft 25 times in a row."* Some clients run "parallel" calls one after another while the limit refills, so ask for more than 20 to pass it at that pace. The unit test proves the limit with truly simultaneous calls.
3. **The namespace:** `npx cf durable-objects namespaces list` (Claude runs it) shows `learn-mcp-step-11_UserState` after the first deploy.

## Decisions

- **Exact sliding window, not a fixed one:** a fixed "per clock minute" window would allow 40 calls across a minute boundary.
- **The draft stores names, not IDs:** `submit_draft` resolves them again in the same transaction as the order, so a product renamed or removed since gets a clear error, and the draft is kept.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2027-01-01).

## Clients tested

- [ ] ChatGPT: a draft order built over several messages and submitted, and the rate-limit error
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
