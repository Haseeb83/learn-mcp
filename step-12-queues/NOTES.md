# Step 12 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-12.haseb842.workers.dev/mcp)

The step 11 server, now with **bulk order imports in the background** through Cloudflare Queues:
- `bulk_import_orders` checks a CSV, records the import, and queues its rows in batches of 50.
- The same Worker's queue consumer writes the rows to Neon.
- `get_import_status` reports progress and failed rows with reasons.

## Queues in plain words (instruction 2)

- **Producer:** code that puts messages on a queue. Here, `bulk_import_orders`, through the `ORDER_IMPORTS` binding (`sendBatch`).
- **Consumer:** code the queue calls with the messages. Here, this Worker's `queue()` handler. The same Worker that serves `/mcp`, with the same bindings and tenant helpers.
- **Batching:** the queue hands the consumer several messages at once: up to `maxBatchSize`, or whatever arrived within `maxBatchTimeout` seconds. Fewer, larger calls.
- **At-least-once delivery:** every message is delivered, but possibly **more than once**, for example after a timeout or a crash mid-batch. So the consumer must be **idempotent**: running a message twice must give the same result as running it once.
- **Retries:** the consumer `ack()`s a message when it's done, or `retry()`s it to have it delivered again later (here after 30 seconds).
- **Dead-letter queue (DLQ):** where a message goes after failing every retry (`maxRetries`), instead of being lost. A DLQ needs a consumer too. Without one, its messages wait four days and are then deleted.

## What was built

| Part | What it does |
| --- | --- |
| Queues | `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`, created with `npx cf queues create --queue-name …`. The step number in the names means a later step that copies this config can't take this step's messages (a queue has one consumer) |
| `cloudflare.config.ts` | `ORDER_IMPORTS: bindings.queue(...)` (producer) and two `triggers.queue(...)` entries (consumers), the names shared from `src/queue-names.ts` |
| Migration `0014_imports.sql` | `imports` (one row per import: starter, row count, `running` or `refused` and why) and `import_rows` (one outcome per CSV row: `imported` with its order reference, or `failed` with the reason). Primary key `(org_id, import_id, row_number)`. Row-level security forced on both |
| `bulk_import_orders` | **Admin only.** Checks the header (`customer,product,quantity`, optional `ordered_on`), at most 1,000 rows and 200,000 characters, and every row's shape. If anything is wrong, **nothing** is queued and every problem is listed. Otherwise it records the import, sends batches of 50 rows, each wrapped in the **tenant envelope** (`orgId`, `userId`, `requestId`), and returns the import ID at once. Counts toward the rate limit. If the queue refuses the rows, the import record is taken back, so it never shows "running" for ever |
| The consumer (`src/imports.ts`) | For each message it (1) validates it; (2) **re-checks in D1** that the starter is still a member of the company, and still an admin; (3) gets the company's database through the step 7 tenant router; (4) writes the rows in one transaction, under row-level security |
| `get_import_status` | The caller's own imports only (the latest, or one by ID): `running`, `finished` or `refused`, with counts and the first 10 failed rows and reasons. Status is worked out from `import_rows`, never from counters a redelivered message could count twice |
| DLQ consumer | Marks every still-unwritten row of a dead message `failed` ("couldn't save this row after several tries"), so the import finishes and the person sees what to import again |

### Consumer settings (instruction 3)

| Setting | Value | Why |
| --- | --- | --- |
| `maxBatchSize` | 10 messages | Up to 500 rows per call, which fits easily in one Worker invocation |
| `maxBatchTimeout` | 5 s (1 s in tests) | Don't wait long to fill a batch: a person is waiting for the import |
| `maxRetries` | 3 | Enough to ride out a brief Neon or Hyperdrive outage, without looping on a real bug |
| `retryDelay` / `retry({ delaySeconds: 30 })` | 30 s | Give the database time to recover between tries |
| `deadLetterQueue` | `…-order-imports-dlq` | After the last retry, park the message and record its rows as failed, instead of losing it |

### Idempotency: how a retried message never creates a duplicate order

Each row is claimed first, inside the **same transaction** as its order:

```sql
insert into import_rows (org_id, import_id, row_number, outcome) values (…, 'imported')
on conflict (org_id, import_id, row_number) do nothing returning row_number
```

- **No row returned:** the row already has an outcome from an earlier delivery, so it's skipped.
- **Two copies of one message at the same moment:** the second waits on the primary key until the first commits, then gets nothing.
- **Inside the transaction:** each row has a savepoint. A row that can't be imported rolls back only its own order, and is recorded as `failed` with the reason.

### Which errors retry and which don't (instruction 5)

| Failure | Retry? | What happens |
| --- | --- | --- |
| Unknown customer or product, or an ambiguous name | No | It would fail the same way again. The row is recorded as `failed` with the reason, and the rest of the batch is written |
| The starter was removed, or demoted from admin | No | The import is marked `refused`, with the reason. Rows already imported stay, and no more are written, even if they are made admin again |
| A malformed message | No | It can't get better. Logged and dropped (`ack`) |
| Another company's import, or a user who didn't start it | No | Skipped: row-level security hides the import, or the starter doesn't match |
| Neon, Hyperdrive or D1 didn't answer | **Yes** | Nothing from the message was committed, so the whole message is retried. After 3 tries it goes to the DLQ |

**Authority at run time:** the membership and role are read from D1 again **before every message's writes**, never trusted from when the import started. An import can take minutes, and the person may be removed or demoted in the meantime.

## Tests

`test/imports.test.ts`, plus the earlier suites:

- **The CSV:** quoted fields, CRLF and blank lines are read correctly. A wrong header, malformed rows (every problem listed) and more than 1,000 rows are refused. A member gets 403. Nothing is recorded for a bad file.
- **Through the real (local) queue:** a 4-row file with one unknown product. It finishes with 3 imported and 1 failed (row 3, with the reason), and 3 orders exist.
- **Redelivery:** the same message three times, including two at the very same moment, still gives 2 orders and 1 failed row.
- **Removed mid-import:** the first batch is written, the user is removed, and the second batch is refused. Its rows are not written, and the import is `refused` with the reason.
- **Demoted mid-import:** the import is refused and nothing is written. Made admin again, a retry still writes nothing.
- **Tenant isolation:**
  - A message for company B naming company A's import writes nothing.
  - B can't see A's import status.
  - A message whose user isn't the starter (even an admin of the same company) writes nothing.
- **The consumer:** a malformed message is acknowledged, not retried.
- **The DLQ:** a dead message's unwritten rows become `failed`, an already-imported row stays, and the import shows `finished`.
- **Row-level security:** the catalog check now includes `imports` and `import_rows`, and the owner-vs-connector query check covers both status queries.

**Results on 2027-01-01:**
- Full suite: 15 files and 205 tests. 204 passed, and one import test failed when Neon dropped the connection ("Connection terminated unexpectedly").
- `test/imports.test.ts` on its own, straight after: 12 of 12 passed.

**A bug the tests caught:** the first run showed the consumer dropping every real message as "not a valid import message". Its date check had lost the backslashes in `\d{4}`, so it refused every row that had a date. Now the drop log names the failing fields (never their values), and that's how the bug was found.

## Try it (instruction 7)

A sample file with three deliberately bad rows. Row 3 (a wrong quantity) makes the whole file refused up front, so fix it first, then import again to see rows 4 and 5 fail in the background:

```csv
customer,product,quantity,ordered_on
Karachi Foods,Tea 950g,12,2026-12-20
Quetta Fresh,Basmati Rice 5kg,3,
Karachi Foods,Ghee 1kg,lots,2026-12-21
Lahore Mart Nowhere,Salt 800g,2,2026-12-21
Karachi Foods,Gold Bars,1,2026-12-21
Karachi Foods,Cooking Oil 5L,5,2026-12-22
```

1. *"Import these orders"* (paste the CSV). It should be refused: row 3's quantity. Then: *"Change row 3's quantity to 4 and import again."*
2. *"How is my import going?"* Ask again until it says finished: 4 imported, 2 failed (the unknown customer and the unknown product), with reasons.
3. **The queues:** `npx cf queues metrics get learn-mcp-step-12-order-imports` and `… learn-mcp-step-12-order-imports-dlq` (Claude runs them) show each queue's backlog.

## Looking ahead: file uploads

Today the CSV travels as text **inside the tool call**. It passes through the model's context, so it has to stay small (200,000 characters).

With the File Uploads extension, `bulk_import_orders` would instead:
1. Return an **upload target**: a short-lived pre-signed URL to Cloudflare R2, under a key built by the tenant helper, `org:<orgId>:imports:<importId>.csv`.
2. The client sends the file there directly over HTTPS, and the bytes never pass through the model.
3. The tool (or an R2 event notification) then queues the import, reading the file from R2 rather than from the tool input.

The rest (the envelope, the authority re-check, idempotent rows, the DLQ) stays the same, and the size limit could rise to what a Worker can stream from R2.

## Resources

- D1 `learn-mcp-step-12-auth`, with the auth migrations applied locally and remotely.
- KV `learn-mcp-step-12-cache`.
- The two queues above.
- Neon branch `step-12` (from `step-11`), with `0014` applied to both databases.

**No separate dev branch:** Neon's free plan allows 10 branches, and `main`, `test` and one per step from 05 to 12 use all 10. `npm run dev` points at `step-12`.

## Decisions

- **One CSV row is one order with one product.** It's simple to check, and a row's outcome is its own. An order with several lines would need an order key column, and its rows would have to succeed or fail together.
- **Admins only:** an import writes up to 1,000 orders at once, which is a consequential action.
- **The whole file is checked before anything is queued:** half an import is harder to fix than a clear list of problems.
- **The import is recorded before its rows are sent,** so the consumer always finds it.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports.

## Clients tested

- [ ] ChatGPT: import the sample file, check its status until finished, with failed rows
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
