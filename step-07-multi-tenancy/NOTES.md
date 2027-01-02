# Step 07 notes

**Live MCP URL:** https://learn-mcp-step-07.haseb842.workers.dev/mcp (**retired on 2027-01-02**)

> Deployed and tested in ChatGPT on 2027-01-02 (see `chatgpt.png`). The Cloudflare free plan allows 10 Hyperdrive configs, and steps 06 to 12 need 13, so this step's Hyperdrive configs were deleted after testing to make room for steps 08 and 09. The Worker is still deployed but can no longer reach its database. The code, tests and tag are unchanged, and it can be brought back with `node deploy/deploy-steps.mjs 07` once a config is free.

The step 6 sales server, made multi-tenant by design:
- one tenant context per request;
- a tenant router that sends shared-tier companies to the shared database and an enterprise company to its own database;
- company settings and member management;
- a cross-tenant test suite.

The comparison of isolation models, the decision, every place the server touches company data and the test results are in **[TENANCY.md](TENANCY.md)**.

## Resources

| | |
| --- | --- |
| D1 `learn-mcp-step-07-auth` | Users, companies, members, invitations, OAuth |
| KV `learn-mcp-step-07-cache` | Cached company settings, every key `org:<orgId>:…` |
| Neon `step-07` (from `step-06`) | `neondb`: the shared database, with the `tenants` table. `stockroom_enterprise`: the dedicated database for the enterprise tier. Both have the same migrations |
| Neon `step-07-dev` | The same two databases, for `npm run dev`. **Deleted** once the step was finished, to stay within Neon's free plan of 10 branches; recreate it from `step-07` (with its `stockroom_enterprise` database) to work on this step again |
| Hyperdrive `HYPERDRIVE` | The shared database, as `stockroom_connector`, caching off |
| Hyperdrive `HYPERDRIVE_ENTERPRISE` | The dedicated database, as `stockroom_connector`, caching off |

To stay within Neon's free plan of 10 branches, I deleted `step-05-dev` when this step began. Step 05 is finished, and its own `step-05` branch is kept.

## Run, test and deploy

Run these from `step-07-multi-tenancy/`. Claude runs them and I approve them.

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies the migrations to **every tenant database**: the shared one, and each `DEDICATED_DATABASE_URL_*` |
| `npm run db:set-tier -- --email you@example.com --tier dedicated` | Moves a company to the enterprise tier (or back with `--tier shared`). It moves no data, so do it before the company has data |
| `npm run db:seed -- --email you@example.com` | Copies the demo sales into your company, in whichever database it lives in |
| `npm run auth:verify-email -- --email them@example.com` | Marks an email verified, so its owner can accept an invitation (TENANCY.md explains why this is manual) |
| `npm test` | All tests, including `test/tenancy/`, against the Neon `test` branch's two databases |
| `npm run dev` | The Worker locally, on `step-07-dev` |

## New tools and pages

| Tool | Who | What it does |
| --- | --- | --- |
| `get_order` | Everyone | One order in full by reference. A reference that exists only in another company gets the same answer as one that doesn't exist |
| `order://{order_ref}` resource | Everyone | The same order, to attach; lists the 50 newest |
| `list_my_companies` | Everyone | The user's companies and roles, which one this connection is in, and how to reconnect to another |
| `get_company_settings` | Everyone | Currency, fiscal year start month, large-order threshold. Cached in KV under `org:<orgId>:settings` |
| `update_company_settings` | Admins | Writes Neon, then clears the KV copy |
| `invite_member` | Admins | Creates an invitation and returns the link to `/accept-invitation` |
| `remove_member` | Admins | Removes someone, who loses access on their next request. An admin can't remove themselves |

## Prompts to try (instruction 8)

Use two accounts in different companies, for example yourself and a second email:

1. As each user: *"List my latest orders."* Each sees only their own company's orders.
2. As a member (not an admin): *"Change our currency to USD."* It's refused with a 403-style message. Then as an admin it's saved.
3. As user A: *"Show me order SO-2026-0242."* when only company B has that order. The answer is "no such order in your company".
4. As a user in two companies: *"Which companies am I in?"* Then disconnect, reconnect, pick the other company on the sign-in screen, and ask again. Do this on the **deployed** server, because a company picker that works locally can loop once deployed.
5. As an admin: *"Invite sara@example.com as a member."* Open the link as Sara (after `npm run auth:verify-email`), accept, and reconnect as Sara.

**Confirming which database a company's queries reached:**
- **Hyperdrive metrics:** in the Cloudflare dashboard, **Hyperdrive → each config → Metrics** shows the queries per config. The shared config gets the shared companies' queries plus every request's tier lookup; the enterprise config gets only the dedicated company's.
- **Neon:** open each database in the Neon console's **SQL Editor** and count the rows with `select org_id, count(*) from orders group by org_id`.

## Decisions

The tenancy decisions are in [TENANCY.md](TENANCY.md). Others:

- **Each request reads its tier from the shared database.** It's one extra query on a pooled Hyperdrive connection. A KV cache could save it, but would make a tier change slow to take effect; not worth it yet.
- **The tests run longer**, because locally each tool call opens fresh connections to Neon (no Hyperdrive pool), so the test timeout is 60 seconds.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT: two users in different companies, each seeing only their own data, and a cross-company request refused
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
