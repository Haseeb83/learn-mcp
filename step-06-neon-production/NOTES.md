# Step 06 notes

**Live MCP URL:** https://learn-mcp-step-06.haseb842.workers.dev/mcp (**retired on 2027-01-02**)

> Deployed and tested in ChatGPT on 2027-01-02 (see `chatgpt.png`). The Cloudflare free plan allows 10 Hyperdrive configs, and steps 06 to 12 need 13, so this step's Hyperdrive config was deleted after testing to make room for steps 08 and 09. The Worker is still deployed but can no longer reach its database. The code, tests and tag are unchanged, and it can be brought back with `node deploy/deploy-steps.mjs 06` once a config is free.

The step 5 sales server, ready for paying customers:
- Neon is reached through **Hyperdrive**, as a **least-privilege role**.
- **Row-level security** keeps each company's rows apart inside the database itself.
- There are new tools to page through orders, summarize sales and record an order.

## Neon and Hyperdrive

| | |
| --- | --- |
| `step-06` | This step's production branch, made from `step-05`. The deployed Worker reads it through Hyperdrive |
| `step-06-dev` | A branch of `step-06`. `npm run dev` and `npm run db:migrate` used it. **Deleted** once the step was finished, to stay within Neon's free plan of 10 branches; recreate it from `step-06` to work on this step again |
| `test` | Owned by the tests. `npm test` wipes it, migrates it and sets the connector's password on every run |
| Hyperdrive config | `learn-mcp-step-06`, connecting to `step-06` as `stockroom_connector`, with **query caching off**. The deploy script creates it, because the request holds the role's password |

**Two roles:**

| Role | Used by | Can |
| --- | --- | --- |
| `neondb_owner` | Migrations and the scripts in `scripts/` | Everything. On Neon it has **BYPASSRLS**, so it sees every company. It must never be the Worker's role |
| `stockroom_connector` | The Worker, through Hyperdrive | Read and write the five business tables and read `staging.flat_sales`. No schema changes, no `TRUNCATE`, no `BYPASSRLS`, member of no role |

The connector is created in SQL (migration `0006`), not in the Neon console: a role made in the console or API joins `neon_superuser` and gets BYPASSRLS. Its password is never in a migration: `scripts/connector-password.mjs` sets a random one per branch and writes it only where it's needed (`.dev.vars` locally, `hyperdrive.json` for deploying).

**What pooling changes:** without Hyperdrive, each tool call opened a new TLS connection to Neon in Singapore and logged in, which is several round trips before the first query. Hyperdrive keeps connections open near the database, and the Worker's `pg.Client` connects to Hyperdrive locally. So a connection is cheap, and Neon sees a few pooled connections instead of one per request.

**Why query caching is off:** Hyperdrive can cache the results of read queries. The cache key is the SQL and its parameters. It doesn't include `app.tenant_id`, which is set by an earlier statement in the same transaction. Two companies running the same query with the same parameters could be handed each other's cached rows (book lesson 19.9). With caching off, every query reaches Postgres, where row-level security applies.

## Run, test and deploy

Run these from `step-06-neon-production/`. Claude runs them and I approve them.

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies the migrations in `db/migrations/` to `DATABASE_URL`, as the owner |
| `node --env-file=.dev.vars scripts/connector-password.mjs --dev-vars` | Gives the connector a new password on the dev branch and puts its connection string in `.dev.vars` for `npm run dev` |
| `npm run db:seed -- --email you@example.com` | Copies the demo sales into your company |
| `npm test` | Runs the 131 tests against the Neon `test` branch |
| `npm run dev` | The Worker locally: Hyperdrive connects straight to `step-06-dev` as the connector |
| `npm run deploy` | Deploys `learn-mcp-step-06` (after the deploy script fills in the Hyperdrive ID) |

## The tools

| Tool | What it does |
| --- | --- |
| `list_orders` | Orders newest first, a page at a time (cursor = the last row's date and ID), filtered by date range, customer or product |
| `get_sales_summary` | Orders, units and revenue by month, product or customer, for a date range, with the range's totals |
| `create_order` | Records an order for an existing customer with existing products. It runs in **one transaction**: the order and all its lines are saved, or nothing is. Each line copies the product's current `list_price` into `unit_price` (step 5's copy on purpose). The order number is `SO-<year>-<next>`, taken under a per-company advisory lock so two orders can't get the same number. `created_by` records the signed-in user |
| `answer_business_question`, `compare_designs`, `describe_schema` | From step 5, now through `forTenant` |
| `list_company_members` | From step 4, admin-only |

Validation: strict Zod schemas. Dates are checked to be real days, quantities must be 1 to 1,000, there are 1 to 20 lines, and each product can be listed only once. An unknown customer or product is a recoverable error that names it and says which tool finds the right name.

## Row-level security

Migration `0007` turns on `ENABLE` and `FORCE` row-level security on every business table, with one policy for all roles:

```sql
using (org_id = current_setting('app.tenant_id', true))
with check (org_id = current_setting('app.tenant_id', true))
```

- With no company set, `current_setting(..., true)` is null, `org_id = null` is never true, and a query sees nothing.
- `WITH CHECK` stops a company from writing a row that belongs to another.
- `FORCE` applies the policies to the tables' owner as well. On Neon the owner has BYPASSRLS anyway, so the seed function (migration `0009`) sets the company itself. It reads the demo company, then switches to the target company to write, so it would also work for an owner without BYPASSRLS.

**`forTenant(identity, work)`** (`src/db.ts`) is the only way the tools reach the database:
1. It opens a transaction (read-only for the read tools).
2. It runs `select set_config('app.tenant_id', $1, true)`, with the company from the verified token as a parameter.
3. It runs the tool's queries and commits.

`true` makes the setting end with the transaction, so a pooled connection never carries one company's setting into the next request.

**Closing the gaps of lesson 19.10:**
- **Same "not found":** `create_order` gives the same message whether a customer doesn't exist or belongs to another company (tested).
- **Nothing that skips the policies:** the connector can't run any SECURITY DEFINER function or the seed function. There is no view that isn't `security_invoker`, and no materialized view (tested in the catalog).
- **No `TRUNCATE`:** row-level security doesn't apply to it, so neither role has it, the owner included (tested).
- **No rows in logs:** `logDbError` logs only Postgres's error code and message, never the `detail`, which can repeat row values.

## Which check catches which bug

I planted three bugs, one at a time, and ran the data matrix (`test/matrix.test.ts`) and the query check (`test/query-check.test.ts`):

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| **1. A policy with `WITH CHECK (true)`** (every table) | **Caught**: *"can't insert a row for company B into any table"* failed | Passed: it only reads |
| **2. A query outside `forTenant`** (`list_orders` on a plain connection, no company set) | **Caught**: *"list_orders answers from company A's data"* failed, because with no company set RLS returned nothing | Passed: the query itself is right |
| **3. A query with no `org_id` filter** (`best_customers` with `where $1::text is not null`) | **Passed (can't catch it):** RLS still hid company B's rows, so the tool answered correctly by luck | **Caught**: as the owner, who bypasses RLS, the query returned both companies' customers, and the results differed |

Each bug was removed after its run. All 131 tests pass on the real code.

- **Bug 1:** only the insert test failed. *"Can't move one of its own rows to company B"* still passed. For an `UPDATE`, the new row must also pass the policy's `USING` expression, which applies to reads, so moving a row to another company stays blocked even with `WITH CHECK (true)`. Inserting a new row has no `USING` check, and that's where the bug shows.
- **The two checks protect different things.** The matrix tests the database's guard. The query check tests that the code doesn't depend on it. You need both: bug 3 is invisible until someone runs the query with RLS off, for example in a migration script, a report run as the owner, or after a policy is dropped.

## Prompts to try (instruction 7)

Sign in, then have Claude seed your company: `npm run db:seed -- --email <your email>`.

1. *"Show me my 10 most recent orders."* Then *"Show me the next page."*
2. *"List Margalla Grocers' orders from March 2026."*
3. *"Summarize my sales by month for the first half of 2026."*
4. *"Which customers bought the most in the last quarter of 2026?"*
5. *"Record an order for Karachi Foods: 3 Basmati Rice 5kg and 2 Cooking Oil 5L."* The model should confirm first, then report an order number and a total.

**Confirming the requests went through Hyperdrive:** in the Cloudflare dashboard, open **Hyperdrive → learn-mcp-step-06 → Metrics**: queries and connections appear there when the tools run. In Neon's **Monitoring**, the connections come from `stockroom_connector`, never `neondb_owner`.

## Decisions

- **The Worker never connects as the owner.** On Neon the owner bypasses row-level security, so the role decides whether the policies apply at all.
- **Every query also filters by `org_id` itself.** RLS is the net, not the plan. The query check proves each filter is there.
- **Tests share one Neon branch,** so test files run one at a time.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT (custom MCP server): paged through orders and created an order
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
