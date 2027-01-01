import { env } from "cloudflare:workers";
import { z } from "zod";
import { ORG_CLAIM } from "./auth/auth.ts";
import { resolveIdentity } from "./auth/identity.ts";
import { type Db, forTenant, logDbError } from "./db.ts";
import { resolveTenant, type TenantContext, type TenantEnvelope } from "./tenant.ts";
import { InvalidOrder, insertOrder } from "./tools/create-order.ts";
import { CLAIM_ROW_SQL, LOCK_IMPORT_SQL, RECORD_FAILED_ROW_SQL, SET_ROW_ORDER_SQL, REFUSE_IMPORT_SQL } from "./tools/order-queries.ts";

// Bulk order imports, in the background: a thousand orders are too much work
// for one tool call. bulk_import_orders checks the CSV, records the import
// and sends its rows to the queue in batches; this consumer writes them.
//
// Delivery is at least once: a message can arrive twice, or be retried after
// some of its rows were written. So every row is claimed in import_rows in the
// same transaction as its order, and a row that already has an outcome is
// skipped. Running a message twice gives the same result as running it once.

// Rows per queue message: small enough that one message's transaction stays
// short, large enough that 1,000 rows are 20 messages.
export const ROWS_PER_MESSAGE = 50;

const ImportRowShape = z.object({
	row: z.number().int().min(1).max(1000),
	customer: z.string().min(1).max(200),
	product: z.string().min(1).max(200),
	quantity: z.number().int().min(1).max(1000),
	ordered_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ImportRow = z.infer<typeof ImportRowShape>;

// Every message carries the tenant envelope: who started the import, for which
// company, from which request. Never a connection string or a role.
const ImportMessageShape = z.object({
	envelope: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
	importId: z.string().regex(/^imp_[0-9a-f]{24}$/),
	rows: z.array(ImportRowShape).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = { envelope: TenantEnvelope; importId: string; rows: ImportRow[] };

export type ImportOutcome = "written" | "refused" | "skipped";

// The import queue's consumer. Which failures retry, and which don't:
// * a row that can't be imported (unknown customer or product): never retried,
//   it would fail the same way again. It is recorded as failed, with the reason;
// * the starter lost the right to import: never retried, the import is refused;
// * a message that isn't a valid import message: never retried, it can't get
//   better. Logged and dropped (only this Worker sends to the queue);
// * the database or the auth database didn't answer: retried, because it may
//   answer next time. Nothing from the message was committed, so trying the
//   whole message again is safe. After the last retry it goes to the dead-letter queue.
export async function consumeImports(batch: MessageBatch<unknown>): Promise<void> {
	for (const message of batch.messages) {
		const parsed = ImportMessageShape.safeParse(message.body);
		if (!parsed.success) {
			// Field paths only, never values, so no company's rows reach the logs.
			const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(body)").join(", ");
			console.error(`import message ${message.id} dropped: not a valid import message (${fields}).`);
			message.ack();
			continue;
		}
		try {
			await processImportMessage(parsed.data);
			message.ack();
		} catch (error) {
			logDbError(`import ${parsed.data.importId}`, error);
			message.retry({ delaySeconds: 30 });
		}
	}
}

// One message: re-check the starter's right to import, then write its rows.
export async function processImportMessage({ envelope, importId, rows }: ImportMessage): Promise<ImportOutcome> {
	// Authority at run time: the import may run minutes after it was started,
	// and the person may have been removed or demoted since. So the membership
	// and role are read again now, from the auth database, before every batch of
	// writes, never trusted from when the import began.
	const identity = await resolveIdentity(env.DB, { sub: envelope.userId, [ORG_CLAIM]: envelope.orgId });
	// The company's database (shared or dedicated) comes from the tenant router,
	// whatever the outcome, so a refused import can be recorded where it lives.
	const tenant = await resolveTenant(
		{ userId: envelope.userId, orgId: envelope.orgId, role: identity.ok ? identity.identity.role : "member" },
		envelope.requestId,
	);
	const refused = !identity.ok
		? "Refused: the person who started this import is no longer a member of the company. Rows already imported stay; the rest were not imported."
		: identity.identity.role !== "admin"
			? "Refused: the person who started this import is no longer a company admin. Rows already imported stay; the rest were not imported."
			: null;
	if (refused) {
		await forTenant(tenant, (db) => db.query(REFUSE_IMPORT_SQL, [tenant.orgId, importId, refused]));
		console.log(JSON.stringify({ event: "import_refused", orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId, importId, reason: refused }));
		return "refused";
	}
	return forTenant(tenant, (db) => writeRows(db, tenant, importId, rows));
}

async function writeRows(db: Db, tenant: TenantContext, importId: string, rows: ImportRow[]): Promise<ImportOutcome> {
	// Held until commit, so the import can't be refused halfway through a batch.
	// Row-level security already hides other companies' imports; this also checks
	// that the envelope's user is the one who started this import.
	const found = (await db.query<{ status: string; started_by: string }>(LOCK_IMPORT_SQL, [tenant.orgId, importId])).rows[0];
	if (!found || found.started_by !== tenant.userId || found.status !== "running") return "skipped";
	for (const row of rows) {
		// A savepoint per row: a row that can't be imported (an unknown customer,
		// say) undoes only its own order, and is recorded as failed with the reason.
		await db.query("savepoint import_row");
		const claimed = (await db.query(CLAIM_ROW_SQL, [tenant.orgId, importId, row.row])).rows.length > 0;
		if (!claimed) {
			// Already has an outcome: this message was delivered before.
			await db.query("release savepoint import_row");
			continue;
		}
		try {
			const order = await insertOrder(db, tenant, {
				customer: row.customer,
				items: [{ product: row.product, quantity: row.quantity }],
				ordered_on: row.ordered_on,
			});
			await db.query(SET_ROW_ORDER_SQL, [tenant.orgId, importId, row.row, order.order_ref]);
			await db.query("release savepoint import_row");
		} catch (error) {
			if (!(error instanceof InvalidOrder)) throw error;
			await db.query("rollback to savepoint import_row");
			await db.query(RECORD_FAILED_ROW_SQL, [tenant.orgId, importId, row.row, error.message]);
		}
	}
	return "written";
}

// The dead-letter queue's consumer: a message that failed every retry. Its
// rows are marked failed, so the import finishes and the person sees which
// rows to import again, instead of an import that says "running" for ever.
// Bookkeeping only: it writes no orders, so it needs no one's authority.
export async function consumeDeadImports(batch: MessageBatch<ImportMessage>): Promise<void> {
	for (const message of batch.messages) {
		const { envelope, importId, rows } = message.body;
		try {
			const tenant = await resolveTenant({ userId: envelope.userId, orgId: envelope.orgId, role: "member" }, envelope.requestId);
			await forTenant(tenant, async (db) => {
				for (const row of rows) {
					await db.query(RECORD_FAILED_ROW_SQL, [
						tenant.orgId,
						importId,
						row.row,
						"Not imported: the server couldn't save this row after several tries. Import it again.",
					]);
				}
			});
			console.log(JSON.stringify({ event: "import_rows_dead_lettered", orgId: envelope.orgId, requestId: envelope.requestId, importId, rows: rows.length }));
			message.ack();
		} catch (error) {
			logDbError(`dead-lettered import ${importId}`, error);
			message.retry({ delaySeconds: 60 });
		}
	}
}
