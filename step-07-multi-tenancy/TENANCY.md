# Tenancy decision record

Stockroom's customers are companies (tenants). This server serves all of them, and no company may ever see, change or even detect another company's data. This record compares the ways to keep them apart, records the choice and lists every place the server touches company data.

## The three isolation models

| | Shared schema + row-level security | Schema per tenant | Database (or Neon project) per tenant |
| --- | --- | --- | --- |
| **How** | One set of tables; every row carries `org_id`; Postgres policies show each transaction only its company's rows | One Postgres schema per company (`company_a.orders`, …) in one database | Each company gets its own database, or its own Neon project |
| **Isolation** | Logical: one policy bug or one query run by a role that bypasses RLS can expose every company. Mitigated by forced RLS, a connector role without BYPASSRLS, and tests | Stronger: a wrong `search_path` is the main risk, and grants per schema help | Strongest: there is nothing of another company in the database to leak. Separate credentials per company are possible |
| **Cost** | Lowest: one database, one connection pool, scales to thousands of small companies | Low to medium: one database, but the catalog grows with every company | Highest: a database (and, as a project, a compute) per company. Neon scales idle computes to zero, which softens it |
| **Migrations** | Run once | Run once per schema; a failure half way leaves companies on different versions | Run once per database, by a script across all of them; same risk of drift, plus more to run |
| **Noisy neighbours** | One busy company slows everyone: shared compute and pool | Same compute, so the same problem | Separate computes (as projects): one company can't slow another |
| **Backups and restore** | Whole-database backups; restoring one company means extracting its rows | Restore one schema at a time, with care | Per company: restore, branch or delete one company's database on its own (Neon branching works per project) |
| **Compliance** | Hard to promise "your data is stored separately" or a region per company | Somewhat easier | Easy: a database, or project and region, per company; simple to hand over or delete on exit |

## The decision

- **Most companies: shared schema with row-level security** (the shared tier). It's cheapest and simplest to run, it's already built and tested in step 6, and small distributors don't need more. Every table carries `org_id` in its keys, RLS is forced, and the Worker connects as `stockroom_connector`, which has no BYPASSRLS.
- **An enterprise tier: a dedicated Neon database per company** (the dedicated tier), for the bigger prospects who ask for separate storage, their own backups, or no noisy neighbours. It's a separate database (`stockroom_enterprise`) on this step's branch, reached through its own Hyperdrive config, with the same migrations and the same row-level security inside. In production it would be a separate Neon project per enterprise company; one database is enough to build and test the router.
- **Not schema per tenant:** it sits between the other two without fully giving the benefits of either. Isolation is still inside one database and one compute, while migrations and the catalog grow with every company. For many small companies, shared tables with RLS are simpler; for the few big ones, a separate database is the stronger promise.

**How the tier is chosen:** the shared database's `tenants` table. A company with no row is shared-tier. A row with `tier = 'dedicated'` names the Hyperdrive binding of the company's database (`HYPERDRIVE_ENTERPRISE`). The Worker's role may read its own company's row but never change it: an operator moves companies with `npm run db:set-tier`, which moves no data.

## One tenant context per request

`src/tenant.ts` resolves `{ orgId, userId, role, tier, databaseBinding, requestId }` once, in the Worker, before any tool runs, and the MCP server for that request is built with it.

| Field | Where it comes from |
| --- | --- |
| `userId` | The verified access token's `sub` |
| `orgId` | The verified access token's `urn:stockroom:org`, which the user chose when they connected. A token speaks for one company for its whole life, and no tool changes that |
| `role` | The auth database's `member` table, **read on every request**: a removed member gets 403 on their next call, and a demoted admin loses admin rights on their next call, even with an unexpired token (book lesson 18.14) |
| `tier`, `databaseBinding` | The shared database's `tenants` row, read on every request. A binding the Worker doesn't have is an error, never a fallback to the shared database |
| `requestId` | Cloudflare's `cf-ray` header, or a random ID |

Membership decides which company's data a call may touch; the role decides what the call may do there. **No tool, resource or prompt takes a company or user ID as input** (a test lists every tool's input fields and fails on any that looks like one).

Helpers for later steps: `tenantKey(ctx, ...parts)` builds KV keys (`org:<orgId>:...`, refusing a `:` in any part), `tenantObjectName(ctx)` names Durable Objects (`org:<orgId>:user:<userId>`, or `org:<orgId>:company`), and `TenantEnvelope` (`{ orgId, userId, requestId }`) is what queue messages, Workflow runs, tasks and events will carry.

## Every place the server touches company data

| Place | Data | How it gets the tenant |
| --- | --- | --- |
| `list_orders`, `get_order`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`, `describe_schema` | Sales in Neon | `forTenant(ctx)`: the company's own database by tier, `app.tenant_id` set for one transaction, RLS underneath, and `org_id = $1` in every query (checked by the query check) |
| `order://{order_ref}` resource (list and read) | Sales in Neon | `forTenant(ctx)`, `cacheScope: "private"` |
| `get_company_settings`, `update_company_settings` | Settings in Neon (`company_settings`, RLS) and a cached copy in KV | `forTenant(ctx)` for Neon; `tenantKey(ctx, "settings")` for KV. Updates clear the cached copy |
| `list_my_companies` | Memberships in D1 | The caller's own `userId` from the token |
| `list_company_members`, `invite_member`, `remove_member` | Members and invitations in D1 | `orgId` from the token, in every query; admin role checked in the handler |
| Tenant router (`resolveTenant`) | The `tenants` table in the shared database | The company set for its one read-only transaction |
| Logs | Errors | `logDbError` logs Postgres's error code and message only, never the `detail` with row values. No tool logs rows |
| Prompts | None in this step | (none) |

## Invitations, and their limit

`invite_member` (admin-only) creates an invitation in D1 and returns a link to `/accept-invitation`. The invitee signs in or signs up with the invited email and accepts. Better Auth's organization plugin does the accepting and checks again that the email matches.

**The limit:** this server sends no email, so it can't prove that whoever signs up as `new.hire@company-a.pk` owns that address. Anyone could create an account with someone else's email. So an invitation can be accepted **only by a signed-in user whose email is verified** (`requireEmailVerificationOnInvitation: true`), and the server never marks an email verified itself. Until email sending exists, an operator confirms the person's address another way (for example, on a call) and runs `npm run auth:verify-email -- --email them@example.com`. Without that, an invitation link is useless, which is the safe failure. Adding verification emails (step 16 or later) removes the manual step.

## Single sign-on per company (optional instruction 6)

Not built: it needs a test identity provider account (Okta or Microsoft Entra ID).

## Test results

`npm test` runs everything against the Neon `test` branch: its shared database and its `stockroom_enterprise` database, both wiped and migrated on every run. **153 tests pass**, 19 of them in `test/tenancy/`.

In the cross-tenant suite (`test/tenancy/cross-tenant.test.ts`), company A is on the shared tier and company B on the dedicated tier, with its customers renamed "… (B)" so any leak shows. Acting as company A:

| Attempt | Result |
| --- | --- |
| A guessed order reference (`SO-2026-0242`, which only B has) | Refused, with the same answer as a reference that doesn't exist |
| A guessed resource URI (`order://SO-2026-0242`) and the resource list | Not found; nothing of B's in the list |
| A KV key: B's cached settings (`org:<B>:settings`) | A reads its own defaults; A's keys are only `org:<A>:…` |
| A query with its `WHERE` clause removed, as the connector | RLS still shows only A's rows in the shared database, and nothing at all in B's dedicated database |
| A tool argument naming company B (`org_id`, `orgId`, `user_id`) | Ignored; no tool's input has a company or user field (checked for every tool) |
| Switching to a company the user doesn't belong to | Refused by Better Auth; the token still speaks only for A |
| Access after removal | A removed member's still-valid token gets 403 on the very next call |
| A demoted admin | Refused (403-style) by every admin tool on their next call |
| Removing someone from another company | The same answer as for a stranger; B's admin keeps access |
| An invitation | Refused for another signed-in user, and for the invitee while unverified; accepted once the email is verified |

The tenant router is checked too: company B's 242 orders are in the dedicated database and none in the shared one, and each company's tools reach its own database without knowing which one.

The step 6 checks still pass on this step: the data matrix, the query check (now also covering `get_order`, the `order://` list and the settings query) and the role checks.
