import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { consumeDeadImports, consumeImports, type ImportMessage, type ImportRow, processImportMessage } from "../src/imports.ts";
import { IMPORT_DEAD_LETTER_QUEUE, IMPORT_QUEUE } from "../src/queue-names.ts";
import { parseCsv, readImportCsv } from "../src/tools/bulk-import.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";
import { asOwner, seedCompany } from "./seed.ts";

// Bulk CSV imports through the queue: checked up front, written in the
// background, idempotent on redelivery, and stopped if the person who started
// the import loses the right to import while it runs.

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

const newImportId = () => `imp_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;

// An import recorded directly, as bulk_import_orders records it, so a test can
// hand the consumer its messages one at a time.
async function recordImport(orgId: string, userId: string, totalRows: number): Promise<string> {
	const importId = newImportId();
	await asOwner("insert into imports (org_id, import_id, started_by, total_rows) values ($1, $2, $3, $4)", [orgId, importId, userId, totalRows]);
	return importId;
}

const message = (who: Connection, importId: string, rows: ImportRow[]): ImportMessage => ({
	envelope: { orgId: who.orgId, userId: who.userId, requestId: `test-${importId}` },
	importId,
	rows,
});

const row = (n: number, product = "Tea 950g", customer = "Karachi Foods"): ImportRow => ({ row: n, customer, product, quantity: 2, ordered_on: "2026-12-15" });

async function outcomes(orgId: string, importId: string) {
	return asOwner<{ row_number: number; outcome: string; order_ref: string | null; reason: string | null }>(
		"select row_number, outcome, order_ref, reason from import_rows where org_id = $1 and import_id = $2 order by row_number",
		[orgId, importId],
	);
}

async function importedOrders(orgId: string, importId: string): Promise<number> {
	const [counted] = await asOwner<{ n: number }>(
		"select count(*)::int as n from orders o join import_rows r on r.org_id = o.org_id and r.order_ref = o.order_ref where r.org_id = $1 and r.import_id = $2",
		[orgId, importId],
	);
	return counted!.n;
}

let admin: Connection;

beforeAll(async () => {
	admin = await connectNewUser("admin@imports.test");
	await seedCompany(admin.orgId);
});

describe("checking the CSV before anything is queued", () => {
	it("reads quoted fields, CRLF line ends and blank lines", () => {
		expect(parseCsv('customer,product,quantity\r\n"Foods, ""Best"" Ltd",Tea 950g,3\r\n\r\n')).toEqual([
			["customer", "product", "quantity"],
			['Foods, "Best" Ltd', "Tea 950g", "3"],
		]);
	});

	it("refuses a wrong header, and lists every malformed row", () => {
		expect(readImportCsv("client,product,qty\nA,B,1")).toMatchObject({ error: expect.stringContaining("Missing: customer, quantity") });
		const bad = readImportCsv("customer,product,quantity,ordered_on\nKarachi Foods,Tea 950g,0,\nKarachi Foods,,2,15/12/2026\nKarachi Foods,Tea 950g");
		expect("error" in bad && bad.error).toMatch(/3 row\(s\) need fixing[\s\S]*row 1: quantity must be 1 to 1,000[\s\S]*row 2: product is empty; ordered_on must be YYYY-MM-DD[\s\S]*row 3: has 2 values/);
	});

	it("refuses more than 1,000 rows", () => {
		const csv = ["customer,product,quantity", ...Array.from({ length: 1001 }, () => "A,B,1")].join("\n");
		expect(readImportCsv(csv)).toMatchObject({ error: expect.stringContaining("at most 1000") });
	});

	it("lets only admins import, and queues nothing for a malformed file", async () => {
		const member = await connectNewUser("member@imports.test");
		await authForRequest(env).api.addMember({ body: { userId: member.userId, organizationId: admin.orgId, role: "member" } });
		const asMember = await connectExistingUser("member@imports.test", admin.orgId);
		const refused = await callTool(asMember, "bulk_import_orders", { csv: "customer,product,quantity\nKarachi Foods,Tea 950g,1" });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]!.text).toContain("only company admins");

		const malformed = await callTool(admin, "bulk_import_orders", { csv: "customer,product,quantity\nKarachi Foods,Tea 950g,lots" });
		expect(malformed.isError).toBe(true);
		const [counted] = await asOwner<{ n: number }>("select count(*)::int as n from imports where org_id = $1", [admin.orgId]);
		expect(counted!.n).toBe(0);
	});
});

describe("an import through the queue", () => {
	it("imports the good rows in the background and reports the bad ones", async () => {
		const csv = [
			"customer,product,quantity,ordered_on",
			"Karachi Foods,Tea 950g,12,2026-12-20",
			"Quetta Fresh,Basmati Rice 5kg,3,",
			"Karachi Foods,Gold Bars,1,2026-12-20",
			"karachi foods,ghee 1kg,4,2026-12-21",
		].join("\n");
		const started = await callTool(admin, "bulk_import_orders", { csv });
		expect(started.isError).toBeFalsy();
		const importId = (started.structuredContent as { import_id: string }).import_id;

		// The local queue delivers to this Worker's queue() handler within a second or two.
		let status: Record<string, unknown> | undefined;
		for (let attempt = 0; attempt < 30; attempt++) {
			status = (await callTool(admin, "get_import_status", { import_id: importId })).structuredContent;
			if (status?.status !== "running") break;
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		expect(status).toMatchObject({ status: "finished", total_rows: 4, rows_imported: 3, rows_failed: 1, rows_waiting: 0 });
		expect(status!.failures).toEqual([{ row: 3, reason: expect.stringContaining('No product called "Gold Bars"') }]);
		expect(await importedOrders(admin.orgId, importId)).toBe(3);

		// Without an id, the latest import.
		expect((await callTool(admin, "get_import_status", {})).structuredContent).toMatchObject({ import_id: importId });
	});

	it("gives the same result when a message is delivered twice", async () => {
		const importId = await recordImport(admin.orgId, admin.userId, 3);
		const once = message(admin, importId, [row(1), row(2, "Ghee 1kg"), row(3, "Gold Bars")]);
		expect(await processImportMessage(once)).toBe("written");
		expect(await processImportMessage(once)).toBe("written");
		// And two copies at the very same moment.
		await Promise.all([processImportMessage(once), processImportMessage(once)]);

		expect((await outcomes(admin.orgId, importId)).map((r) => r.outcome)).toEqual(["imported", "imported", "failed"]);
		expect(await importedOrders(admin.orgId, importId)).toBe(2);
	});
});

describe("authority at run time", () => {
	let owner: Connection;
	let importer: Connection;

	beforeAll(async () => {
		owner = await connectNewUser("owner@authority.test");
		await seedCompany(owner.orgId);
	});

	async function addImporter(email: string): Promise<Connection> {
		const person = await connectNewUser(email);
		await authForRequest(env).api.addMember({ body: { userId: person.userId, organizationId: owner.orgId, role: "admin" } });
		return connectExistingUser(email, owner.orgId);
	}

	it("stops an import when its starter is removed from the company mid-run", async () => {
		importer = await addImporter("removed@authority.test");
		const importId = await recordImport(owner.orgId, importer.userId, 4);
		expect(await processImportMessage(message(importer, importId, [row(1), row(2)]))).toBe("written");

		await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(importer.userId, owner.orgId).run();
		expect(await processImportMessage(message(importer, importId, [row(3), row(4)]))).toBe("refused");

		// The first batch stays; the second wrote nothing.
		expect((await outcomes(owner.orgId, importId)).map((r) => r.row_number)).toEqual([1, 2]);
		const [stopped] = await asOwner<{ status: string; refused_reason: string }>("select status, refused_reason from imports where org_id = $1 and import_id = $2", [
			owner.orgId,
			importId,
		]);
		expect(stopped).toMatchObject({ status: "refused", refused_reason: expect.stringContaining("no longer a member") });
	});

	it("stops an import when its starter is demoted, and writes nothing after", async () => {
		importer = await addImporter("demoted@authority.test");
		const importId = await recordImport(owner.orgId, importer.userId, 2);

		await env.DB.prepare(`update "member" set "role" = 'member' where "userId" = ? and "organizationId" = ?`).bind(importer.userId, owner.orgId).run();
		expect(await processImportMessage(message(importer, importId, [row(1), row(2)]))).toBe("refused");
		expect(await outcomes(owner.orgId, importId)).toEqual([]);
		expect(await importedOrders(owner.orgId, importId)).toBe(0);

		// Made admin again, a retried message still writes nothing: the import stays refused.
		await env.DB.prepare(`update "member" set "role" = 'admin' where "userId" = ? and "organizationId" = ?`).bind(importer.userId, owner.orgId).run();
		expect(await processImportMessage(message(importer, importId, [row(1), row(2)]))).toBe("skipped");
		expect(await outcomes(owner.orgId, importId)).toEqual([]);
	});
});

describe("tenant isolation", () => {
	it("never writes into another company's import, and hides its status", async () => {
		const other = await connectNewUser("other-admin@imports.test");
		await seedCompany(other.orgId);
		const importId = await recordImport(admin.orgId, admin.userId, 1);

		// A message naming company A's import, but sent for company B: under B's
		// row-level security the import doesn't exist, so nothing is written.
		expect(await processImportMessage(message(other, importId, [row(1)]))).toBe("skipped");
		expect(await outcomes(admin.orgId, importId)).toEqual([]);

		const peek = await callTool(other, "get_import_status", { import_id: importId });
		expect(peek.isError).toBe(true);
		expect(peek.content[0]!.text).toContain(`No import ${importId} started by you`);
	});

	it("writes nothing for a message whose user didn't start the import, even an admin of the same company", async () => {
		const colleague = await connectNewUser("colleague@imports.test");
		await authForRequest(env).api.addMember({ body: { userId: colleague.userId, organizationId: admin.orgId, role: "admin" } });
		const asColleague = await connectExistingUser("colleague@imports.test", admin.orgId);
		const importId = await recordImport(admin.orgId, admin.userId, 1);

		expect(await processImportMessage(message(asColleague, importId, [row(1)]))).toBe("skipped");
		expect(await outcomes(admin.orgId, importId)).toEqual([]);
	});
});

describe("the consumer", () => {
	it("drops a malformed message instead of retrying it, and writes nothing", async () => {
		const batch = createMessageBatch<unknown>(IMPORT_QUEUE, [
			{ id: "bad-1", timestamp: new Date(), attempts: 1, body: { importId: "imp_nope", rows: "all of them" } },
		]);
		const ctx = createExecutionContext();
		await consumeImports(batch);
		const result = await getQueueResult(batch, ctx);
		expect(result.explicitAcks).toEqual(["bad-1"]);
		expect(result.retryMessages).toEqual([]);
	});
});

describe("the dead-letter queue", () => {
	it("marks a message's unwritten rows failed, so the import can finish", async () => {
		const importId = await recordImport(admin.orgId, admin.userId, 3);
		await processImportMessage(message(admin, importId, [row(1)]));
		const batch = createMessageBatch<ImportMessage>(IMPORT_DEAD_LETTER_QUEUE, [
			{ id: "dead-1", timestamp: new Date(), attempts: 4, body: message(admin, importId, [row(1), row(2), row(3)]) },
		]);
		await consumeDeadImports(batch);

		const rows = await outcomes(admin.orgId, importId);
		expect(rows.map((r) => r.outcome)).toEqual(["imported", "failed", "failed"]);
		expect(rows[1]!.reason).toContain("after several tries");
		const status = (await callTool(admin, "get_import_status", { import_id: importId })).structuredContent;
		expect(status).toMatchObject({ status: "finished", rows_imported: 1, rows_failed: 2 });
	});
});
