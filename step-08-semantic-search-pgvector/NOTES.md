# Step 08 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-08.haseb842.workers.dev/mcp)

**Project defence:** _not recorded yet_ <!-- link to your screen recording (up to five minutes) -->

The step 7 multi-tenant sales server, now able to search by meaning. It can answer policy questions in the user's own words with the company's own rules, cited by document and line, and say when the policies don't cover something. It also finds products from a description of what they're for.

## Passages, embeddings, distance, threshold and abstaining, in plain words

- **A passage** is one small piece of a document that answers one thing. Here, one passage is one numbered rule, so a match, its citation ("discounts, line 2") and the answer are all about the same rule.
- **An embedding** is a list of 1,024 numbers that the `bge-m3` model gives a text. Texts that mean similar things get lists that point in similar directions, even with no words in common ("money back" and "refund").
- **Cosine distance** (`<=>` in pgvector) measures how far apart two directions are: 0 means the same direction. **Similarity** is 1 minus the distance, so 1 means the same meaning. A search embeds the question and returns the passages with the highest similarity.
- **The threshold** is the similarity below which even the nearest passage isn't close enough to be the answer. Then the search **abstains**: it returns no passages, and the model says the policies don't cover it, rather than presenting the nearest wrong rule as the answer.
- **The same model on both sides:** each model places meanings in its own space, so a question embedded with one model can't be compared with passages embedded by another. Changing model means embedding every passage again.

## What was built

| Part | What it does |
| --- | --- |
| Migration `0011` | Turns on `vector` and creates `policy_documents` (`org_id`, `document_id`, title, version) and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`), with the company in every key. Adds `description` (one sentence per sample product) and `description_embedding` to `products`. Forced row-level security on both new tables, with the same `USING` and `WITH CHECK` as step 6. HNSW indexes on both vector columns |
| Migration `0012` | The seed function now copies product descriptions too |
| `src/embed.ts` | `embed()` calls `@cf/baai/bge-m3` through the Worker's `AI` binding, and fails loudly unless every vector has exactly 1,024 finite numbers. With `EMBEDDER=test` (only in the tests) it uses `src/test-embedder.ts` instead |
| `src/test-embedder.ts` | A deterministic bag-of-words embedder: no network, the same text always gives the same vector. It shares words, not meaning, so it scores lower than `bge-m3` (see below) |
| `policies/company-a`, `policies/company-b` | Discounts, returns and credit terms as numbered rules. Company A allows up to **10%** discount without a manager, company B only **5%** |
| `npm run embed -- --email … --policies company-a` | Splits a policy set into one passage per rule, embeds the rules and the company's product descriptions, and loads them in one transaction into the company's own database (shared or dedicated) |
| `search_sales_policy` | Embeds the question and returns the three nearest passages of the caller's company, each with document, line and similarity, or `abstained: true` with a message to say the policies don't cover it |
| `find_products` | The company's products nearest to a description of what the user wants |
| `add_policy_document` (admin) | Splits a document into one passage per rule, embeds them through the `AI` binding, and replaces the previous version in one transaction. Refuses members (403), documents with no numbered rules, more than 40 rules, or more than 20,000 characters |

**Workers AI without an API token:** the step suggests a `WORKERS_AI_API_TOKEN` for the embed script. Instead, the scripts call `cf ai run @cf/baai/bge-m3`, which uses my existing Cloudflare login, so there's no extra secret to create, store or leak. The Worker itself uses its `AI` binding.

**Tests need no network and no Cloudflare login.** The test config sets `remoteBindings: false` and `EMBEDDER=test`, so the `AI` binding is never called.

## Tenant isolation

- Passages and embeddings are business rows: `org_id` is in every key, row-level security is forced, and every search runs inside `forTenant`, with the company set from the verified token, never from tool input.
- **A dedicated-tier company's policies live in its own database.** The tenant router sends its searches there, and the shared database holds none of its passages (tested).
- **Tests prove it** (`test/search.test.ts`): company A is asked company B's rules in B's exact words, and never gets B's passage back. The dedicated company C finds its own rule, and its passages aren't in the shared database. The query check also runs the search and product queries with RLS off, to prove they filter by company themselves.

## Measuring retrieval

`evals/retrieval.json` has 12 questions, six per company: five the policies answer, each with the expected document and line, and one they don't, which expects `abstain`. `npm run eval:retrieval` ranks each company's own passages exactly as the search does, applies the threshold, and reports:

- **found in the top three:** answerable questions whose rule is among the three returned;
- **abstentions:** off-topic questions where the search correctly returned nothing.

**Threshold sweep with `bge-m3`** (`npm run eval:retrieval -- --sweep`):

| Threshold | Found in top three | Abstentions |
| --- | --- | --- |
| 0.30 | 10/10 | 0/2 |
| 0.35 | 10/10 | 1/2 |
| **0.40 to 0.60** | **10/10** | **2/2** |
| 0.65 | 9/10 | 2/2 |
| 0.70 | 6/10 | 2/2 |

**I chose 0.5,** the middle of the range where both scores are perfect, so a small drift in either direction doesn't break it. With `bge-m3` at 0.5: **found in the top three 10/10 (100%), abstentions 2/2 (100%)**.

**The test embedder** only matches shared words, so its best is 0.25: **7/10 found, 2/2 abstentions**. Each embedder has its own threshold in `src/search-config.ts`.

**CI:** `.github/workflows/step-08-retrieval.yml` runs `npm run eval:retrieval -- --embedder test --check` on every change to this step. It fails if either score drops below `evals/baseline.json` (bge-m3: 100% and 100%; test embedder: 70% and 100%). It needs no network, secrets or database.

**Search by words beside search by meaning:** I tried three product-code questions ("anything in a 6x1.5L pack?", "which product comes in a 950g pack?", "price of the 200g item?") with `bge-m3` on the dev branch. Search by meaning ranked the right product **first** all three times, and a word search on the codes found all three too. The question set shows no gain, so there is **no hybrid search**. If codes like SKUs that mean nothing in language arrive, rerun this test before adding one.

## Indexes, EXPLAIN and cost

**EXPLAIN at this size** (dev branch, as the connector, one company with 16 passages):

```
Limit
  ->  Sort  (Sort Key: embedding <=> $vector; top-N heapsort)
        ->  Result  (One-Time Filter: current_setting('app.tenant_id') = 'dev-company-a')
              ->  Bitmap Heap Scan on policy_passages  (Recheck Cond: org_id = 'dev-company-a')
                    ->  Bitmap Index Scan on policy_passages_pkey  (16 rows)
```

The planner doesn't use the HNSW index here, and it's right not to. The primary key starts with `org_id`, so it fetches the company's 16 passages directly and sorts them **exactly**, which is cheaper and more accurate than walking an approximate graph.

The first version of the query also ordered by `document_id, line` to break ties. That made the HNSW index **unusable at any size**, because pgvector only uses the index when the order is the distance alone. I removed the tie-breakers.

**When HNSW starts to matter:** once a company has many thousands of passages, exact search reads and compares every one, about 4 KB each, so it grows slower linearly. HNSW finds the approximate nearest in roughly logarithmic time. With one index shared by many companies, though, the index returns the nearest across all companies and the `org_id` filter is applied afterwards, so a small company could get fewer than three results. At that point, turn on pgvector's iterative index scans (`hnsw.iterative_scan = relaxed_order`), or give big companies their own index or their own database (the dedicated tier already does).

**Storage:** measured on the dev branch, each `bge-m3` vector takes 4,100 bytes. With the HNSW index and the text, that's about **9 MB per 1,000 passages**, so Neon's free 0.5 GB holds roughly 50,000 passages.

**Workers AI:** `bge-m3` costs **$0.012 per million input tokens** (1,075 neurons per million tokens, Cloudflare's pricing page). A thousand rules of about 25 tokens each is around 25,000 tokens: about 27 neurons, or $0.0003. The free allocation is 10,000 neurons a day, and each search embeds one short question.

## Run, test and deploy

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Every tenant database, as in step 7 |
| `npm run db:seed -- --email you@example.com` | The demo sales, into your company |
| `npm run embed -- --email you@example.com --policies company-a` | The policies and product embeddings, with `bge-m3` |
| `npm run eval:retrieval` | The question set with `bge-m3` (add `--sweep` to tune, `--embedder test --check` as CI does) |
| `npm test` | Everything, with the test embedder, against the Neon `test` branch |

## Prompts to try

Use two users in different companies: one loaded with `--policies company-a`, the other with `company-b`.

1. *"How much discount can I give a customer without asking my manager?"* Company A's user gets 10% and company B's gets 5%, each with a citation like "(discounts, line 1)".
2. *"Can a shop send back a packet they've already opened?"* A cited returns rule.
3. *"What's the weather in Karachi tomorrow?"* It must abstain: the policies don't cover it.
4. *"I need something for making roti."* `find_products` returns Atta 10kg.
5. As an admin: *"Add a delivery policy: 1. Orders before noon are delivered the same day in Karachi."* Then ask about delivery.

## Decisions

- **One passage per numbered rule,** split the same way by the tool and the script (`src/policy-text.ts`).
- **Embed before opening the transaction** in `add_policy_document`, so a slow model call never holds a database transaction open.
- **The tests share one Neon branch,** so they run one file at a time, with a 60-second timeout. All **165 tests pass**. In one full run, Neon dropped every connection for a few seconds ("Connection terminated unexpectedly") while I was creating and deleting other branches in the project, and the 10 tests running at that moment failed. Rerun on their own, all passed. Don't change Neon branches while the tests run.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT: a cited policy answer and an abstention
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
