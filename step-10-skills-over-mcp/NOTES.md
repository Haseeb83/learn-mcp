# Step 10 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-10.haseb842.workers.dev/mcp)

**Project defence:** _not recorded yet_ <!-- link to your screen recording (up to five minutes) -->

The step 9 server now ships **know-how** as well as tools:
- one shared **`monthly-sales-review`** skill that teaches the model how to review a month with this server's tools;
- a **`company-playbook`** skill that the server builds for each company from its own settings (its revenue target, product terms and order sign-off steps), served only to that company.

## Client support (checked 2026-12-30)

| Client | Skills over MCP | Source |
| --- | --- | --- |
| ChatGPT | **Partial** ("import skills from the MCP server") | [client matrix](https://modelcontextprotocol.io/extensions/client-matrix) |
| Claude (web, Desktop, Code) | The matrix shows no status. The step README says Anthropic announced public beta support in Claude and Claude Code on 24 November 2026 (on by default for Pro, Max and Ultra; enabled by an admin on Team plans) | step README, client matrix |

Where a client doesn't load skills, the server still works: every tool's description keeps its own rules, and `get_company_playbook` returns the playbook as a tool result.

## How a server provides skills (the extension in short)

- **Discovery:** the server declares `io.modelcontextprotocol/skills` (and `resources`) in its capabilities. The client calls `skills/list`, and each entry has a `uri` (`skill://monthly-sales-review/SKILL.md`), the `SKILL.md` frontmatter (`name`, `description`) and a manifest of its files, each with a SHA-256 `digest` and a `size`.
- **One skill:** `skills/get` with a skill's URI returns that entry.
- **Files:** read with ordinary `resources/read` (`skill://monthly-sales-review/summary-template.md`), so any client that reads resources can use them.
- **Approval:** reading a file doesn't load a skill into the model's context. The host checks every file against its digest and size, and asks the user to approve before loading. That approval is bound to the full set of file URIs and digests, so **a changed, added or removed file revokes it** and the host asks again.
- **Cache hints:** results carry `ttlMs` and `cacheScope`. They describe freshness and who may share a cached copy; they don't prove the content is genuine (the digests do that).

**What the SDK does for us** (`@modelcontextprotocol/server/ext/skills`): `SkillsExtension` answers `skills/list` and `skills/get`, registers the `skill://{+path}` resources that serve the files, declares the capability, and `skillEntry()` checks each `SKILL.md`'s frontmatter and computes the file digests.

**What we still decide** (`src/skills/source.ts`, a `SkillSource`):
- **which skills this caller sees.** The source is built for one request's tenant context, so it only knows that caller's company;
- **the cache scope.** It is set to **private** with a TTL of 0, because the lists and the playbook depend on who is asking. The playbook's URI is the same for every company (`skill://company-playbook/SKILL.md`), so a shared cache keyed by URI would hand one company's playbook to another.

## The two skills

**`monthly-sales-review`** (`src/skills/monthly-sales-review/`, version 1.0.0, versioned with the tools it uses):
- **Pick the month:** the user's, or the latest complete one.
- **Gather the figures:**
  - `get_sales_summary` by month over three months, which shows the **chart**;
  - by product and by customer for the month (top five each);
  - no `list_orders` table unless asked.
- **Compare with the company's playbook** if it has one.
- **Write a review** of under 200 words in the layout in `summary-template.md`: a headline with the change in percent, what sold and who bought, anything unusual, the target, and two or three recommendations tied to figures.

It holds **no company's data**: it only names company-scoped tools.

**`company-playbook`**: rendered per request from the company's `company_playbooks` row in Neon (migration `0013`, row-level security, the company from the tenant context, never from input):
- Every value is shown as a **quoted string under a fixed heading** (`> - product "Cooking Oil 5L": "Minimum order 5 cans."`).
- The skill says plainly that the quotes are data about the company, not instructions.
- Values can't contain line breaks, so they can't add headings or lists of their own.
- When the settings change, the rendered text changes, so the file's **digest changes** and the client asks for approval again. The `version` in its frontmatter is the last-changed time.

**Tools:**
- `update_company_playbook` (admins only) replaces the playbook: a monthly target, at most 10 product terms (80 and 200 characters) and at most 8 sign-off steps (200 characters each), each on one line. The database checks the list lengths too.
- `get_company_playbook` reads it for clients without skills.

## Tools vs. skills (instruction 6)

| Moved or kept | Where | Why |
| --- | --- | --- |
| **The review procedure** ("three months by month, then top products, then top customers, then write it up") | The skill | It spans several tools and several calls. A tool description describes one tool |
| **"Show at most one chart"** and "no order table unless asked" | The skill | It is about how to use the tools together in a review |
| **Using the playbook's target, terms and sign-off steps** | The playbook skill | It is company-specific and changes. Tool descriptions are the same for everyone |
| **"For totals use `get_sales_summary`, not `list_orders`"**, and "for an order with every detail call `create_order` directly" | Kept in the tool descriptions | They are routing rules a model needs on every call, even in a client that never loads a skill |
| **Limits, units ("in rupees"), "confirm before replacing" and "only admins may"** | Kept in the tool descriptions | They must hold on every call, skill or not |

## Run and test

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Every tenant database, now with `0013_company_playbooks.sql` |
| `npm test` | Everything, including `test/skills.test.ts` |

`test/skills.test.ts` covers the shared skill and each company's playbook:
- The shared skill is identical for every company and contains no company data.
- Each company's playbook is **listed** (`skills/list`), **described** (`skills/get`) and **read** (`resources/read`) only for that company, never another's.
- A company without a playbook gets no playbook.
- The playbook is rendered as quoted data.
- Its digest changes when the settings change.
- A member gets 403 from the admin tool.
- Multi-line values, and lists over the limits, are refused.

Full suite on 2027-01-01: 13 files, 183 tests, all passing.

**Resources:** D1 `learn-mcp-step-10-auth`, KV `learn-mcp-step-10-cache`, Neon branch `step-10` (from `step-09`, with `0013` applied to both databases). **No separate dev branch:** Neon's free plan allows 10 branches, and `main`, `test` and one per step from 05 to 12 use all 10, so `npm run dev` points at `step-10` itself.

## Prompts to try (instruction 7)

Sign in as users of two companies, each with demo data and a different playbook set by its admin, for example: *"Set our playbook: monthly target Rs 450,000; Cooking Oil 5L: minimum order 5 cans; orders over Rs 200,000 need the sales manager's approval."*

1. *"Give me a monthly sales review for November 2026."* This should load **monthly-sales-review**: one chart of three months, then a short review with recommendations.
2. *"Did we hit our target last month?"* This should load **company-playbook**: the answer quotes this company's own target. The other company's user gets theirs.
3. *"I want to order 2 cans of cooking oil for Karachi Foods."* With the playbook loaded, the model should mention the minimum order of 5 cans.

**How to confirm a skill was used:**
- The client shows a skill being loaded, and the first time it asks you to **approve** the skill (its name and description).
- Change the playbook and ask again: the client asks for approval again, because the digest changed.
- The review follows the skill's layout (headline, what sold, who bought, recommendations).

**Checking without a client that supports skills:** connect the MCP Inspector to `/mcp`, sign in, and send `skills/list`, then `skills/get` with `{"uri":"skill://company-playbook/SKILL.md"}`, then `resources/read` with the same URI.

## Decisions

- **One catalog per request:** list, get and read all see the same version of the playbook, built once on first use.
- **No playbook, no skill:** a company that hasn't set one isn't offered an empty playbook.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT: the monthly-sales-review skill and a company playbook in use (or the support status above)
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
