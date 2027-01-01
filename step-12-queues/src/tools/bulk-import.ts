import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import { type ImportMessage, type ImportRow, ROWS_PER_MESSAGE } from "../imports.ts";
import { checkRateLimit } from "../rate-limit.ts";
import { type TenantContext, tenantEnvelope } from "../tenant.ts";
import { DELETE_IMPORT_SQL, IMPORT_FAILURES_SQL, IMPORT_STATUS_SQL, INSERT_IMPORT_SQL } from "./order-queries.ts";
import { toolError } from "./tool-result.ts";

export const MAX_IMPORT_ROWS = 1000;
const MAX_CSV_CHARS = 200_000;
const REQUIRED_COLUMNS = ["customer", "product", "quantity"] as const;
const OPTIONAL_COLUMNS = ["ordered_on"] as const;

// A small CSV reader: commas, double-quoted fields (with "" for a quote inside
// one) and \n or \r\n line ends. Enough for a spreadsheet's "Save as CSV".
export function parseCsv(text: string): string[][] {
	const records: string[][] = [];
	let record: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i]!;
		if (quoted) {
			if (char === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (char === '"') quoted = false;
			else field += char;
		} else if (char === '"' && field === "") quoted = true;
		else if (char === ",") {
			record.push(field);
			field = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") i++;
			record.push(field);
			records.push(record);
			record = [];
			field = "";
		} else field += char;
	}
	if (field !== "" || record.length) {
		record.push(field);
		records.push(record);
	}
	// Blank lines (often one at the end) aren't rows.
	return records.filter((r) => r.some((value) => value.trim() !== ""));
}

const RowShape = z.object({
	customer: z.string().trim().min(1, "customer is empty").max(200, "customer is longer than 200 characters"),
	product: z.string().trim().min(1, "product is empty").max(200, "product is longer than 200 characters"),
	// Numbers only: "12" becomes 12, while "lots" (or a blank) gets a clear message.
	quantity: z.preprocess(
		(value) => (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value) ? Number(value) : value),
		z.number("quantity must be a whole number").int("quantity must be a whole number").min(1, "quantity must be 1 to 1,000").max(1000, "quantity must be 1 to 1,000"),
	),
	// A blank date means today, like leaving the column out.
	ordered_on: z.preprocess(
		(value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
		z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "ordered_on must be YYYY-MM-DD").optional(),
	),
});

// Checks the whole file before anything is queued, so a file with a wrong
// header or a bad quantity is refused at once with every problem listed,
// instead of half-importing. Names are checked later, by the consumer.
export function readImportCsv(csv: string): { rows: ImportRow[] } | { error: string } {
	if (csv.length > MAX_CSV_CHARS) return { error: `The CSV is longer than ${MAX_CSV_CHARS.toLocaleString("en")} characters. Split it into smaller files.` };
	const [header, ...records] = parseCsv(csv);
	if (!header) return { error: "The CSV is empty. It needs a header row: customer,product,quantity (and optionally ordered_on)." };
	const columns = header.map((name) => name.trim().toLowerCase());
	const missing = REQUIRED_COLUMNS.filter((name) => !columns.includes(name));
	const unknown = columns.filter((name) => !(REQUIRED_COLUMNS as readonly string[]).includes(name) && !(OPTIONAL_COLUMNS as readonly string[]).includes(name));
	if (missing.length || unknown.length || new Set(columns).size !== columns.length) {
		return {
			error: `The header row must name the columns customer, product and quantity, and optionally ordered_on, each once.${missing.length ? ` Missing: ${missing.join(", ")}.` : ""}${unknown.length ? ` Not recognised: ${unknown.join(", ")}.` : ""}`,
		};
	}
	if (records.length === 0) return { error: "The CSV has a header but no rows." };
	if (records.length > MAX_IMPORT_ROWS) return { error: `The CSV has ${records.length} rows; at most ${MAX_IMPORT_ROWS} can be imported at once. Split it.` };

	const rows: ImportRow[] = [];
	const problems: string[] = [];
	records.forEach((record, index) => {
		const row = index + 1;
		if (record.length !== columns.length) {
			problems.push(`row ${row}: has ${record.length} values, the header has ${columns.length}`);
			return;
		}
		const parsed = RowShape.safeParse(Object.fromEntries(columns.map((name, i) => [name, record[i]])));
		if (!parsed.success) problems.push(`row ${row}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
		else rows.push({ row, ...parsed.data });
	});
	if (problems.length) {
		const shown = problems.slice(0, 10).join("\n");
		return { error: `Nothing was imported: ${problems.length} row(s) need fixing first (row 1 is the first row after the header):\n${shown}${problems.length > 10 ? "\n…" : ""}` };
	}
	return { rows };
}

const ImportStatus = z.object({
	import_id: z.string(),
	status: z.enum(["running", "finished", "refused"]),
	total_rows: z.number().int(),
	rows_imported: z.number().int(),
	rows_failed: z.number().int(),
	rows_waiting: z.number().int(),
	started_at: z.string(),
	refused_reason: z.string().nullable(),
	failures: z.array(z.object({ row: z.number().int(), reason: z.string() })),
});

export function registerBulkImport(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"bulk_import_orders",
		{
			title: "Import orders from a CSV",
			description:
				"Import many orders at once from CSV text: a header row of customer,product,quantity (and optionally ordered_on, YYYY-MM-DD), then one order per row, at most 1,000 rows. Only company admins may. The file is checked first; if any row is malformed, nothing is imported and the problems are listed. Otherwise the import runs in the background and this returns an import_id at once: use get_import_status to follow it and to see rows that couldn't be imported (an unknown customer or product, say). Confirm with the user first: importing the same file twice records its orders twice.",
			inputSchema: z.object({
				csv: z.string().min(1).max(MAX_CSV_CHARS).describe("The CSV text, header row first, for example \"customer,product,quantity\\nKarachi Foods,Tea 950g,12\"."),
			}),
			outputSchema: z.object({ import_id: z.string(), total_rows: z.number().int(), batches: z.number().int(), status: z.literal("running") }),
			// Adds orders; the same file twice adds them twice.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ csv }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			if (tenant.role !== "admin") {
				return toolError(`403 Forbidden: only company admins can import orders, and your role in this company is ${tenant.role}. Ask an admin, or record orders one at a time with create_order.`);
			}
			const read = readImportCsv(csv);
			if ("error" in read) return toolError(read.error);

			const importId = `imp_${[...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
			const envelope = tenantEnvelope(tenant);
			const messages: { body: ImportMessage }[] = [];
			for (let start = 0; start < read.rows.length; start += ROWS_PER_MESSAGE) {
				messages.push({ body: { envelope, importId, rows: read.rows.slice(start, start + ROWS_PER_MESSAGE) } });
			}
			try {
				// Recorded before the rows are sent, so the consumer always finds it.
				await forTenant(tenant, (db) => db.query(INSERT_IMPORT_SQL, [tenant.orgId, importId, tenant.userId, read.rows.length]));
			} catch (error) {
				logDbError("bulk_import_orders", error);
				return toolError("Nothing was imported: the sales database didn't answer. Try again in a moment.");
			}
			try {
				await env.ORDER_IMPORTS.sendBatch(messages);
			} catch (error) {
				console.error("bulk_import_orders: queue send failed:", (error as Error).message);
				// None of its rows were written, so the import is taken back: it never
				// shows as running for ever.
				await forTenant(tenant, (db) => db.query(DELETE_IMPORT_SQL, [tenant.orgId, importId])).catch((deleteError) =>
					logDbError("bulk_import_orders", deleteError),
				);
				return toolError("Nothing was imported: the import queue didn't accept the rows. Try again in a moment.");
			}
			return {
				content: [
					{
						type: "text",
						text: `Import ${importId} started: ${read.rows.length} row(s) in ${messages.length} batch(es), running in the background. Check it with get_import_status.`,
					},
				],
				structuredContent: { import_id: importId, total_rows: read.rows.length, batches: messages.length, status: "running" as const },
			};
		},
	);

	server.registerTool(
		"get_import_status",
		{
			title: "Check an order import",
			description:
				"Show how one of the user's CSV imports is going: running, finished or refused (the person who started it lost the right to import), how many rows were imported, failed or are still waiting, and the first failed rows with reasons. Leave import_id out for the user's most recent import.",
			inputSchema: z.object({
				import_id: z
					.string()
					.regex(/^imp_[0-9a-f]{24}$/, "An import id looks like imp_ followed by 24 letters and digits, as bulk_import_orders returned it.")
					.optional()
					.describe("The import_id bulk_import_orders returned. Optional."),
			}),
			outputSchema: ImportStatus,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ import_id }) => {
			try {
				const result = await forTenant(
					tenant,
					async (db) => {
						const found = (
							await db.query<{
								import_id: string;
								total_rows: number;
								status: string;
								refused_reason: string | null;
								started_at: string;
								rows_imported: number;
								rows_failed: number;
							}>(IMPORT_STATUS_SQL, [tenant.orgId, tenant.userId, import_id ?? null])
						).rows[0];
						if (!found) return null;
						const failures = (await db.query<{ row_number: number; reason: string }>(IMPORT_FAILURES_SQL, [tenant.orgId, found.import_id])).rows;
						return { found, failures };
					},
					{ readOnly: true },
				);
				if (!result) {
					return toolError(import_id ? `No import ${import_id} started by you in this company.` : "You haven't started an import in this company yet.");
				}
				const { found, failures } = result;
				const done = found.rows_imported + found.rows_failed;
				const status = found.status === "refused" ? "refused" : done >= found.total_rows ? "finished" : "running";
				const output = {
					import_id: found.import_id,
					status,
					total_rows: found.total_rows,
					rows_imported: found.rows_imported,
					rows_failed: found.rows_failed,
					rows_waiting: found.total_rows - done,
					started_at: found.started_at,
					refused_reason: found.refused_reason,
					failures: failures.map((failure) => ({ row: failure.row_number, reason: failure.reason })),
				} satisfies z.infer<typeof ImportStatus>;
				const failed = output.failures.map((failure) => `- row ${failure.row}: ${failure.reason}`).join("\n");
				return {
					content: [
						{
							type: "text",
							text: `Import ${output.import_id} is ${status}: ${output.rows_imported} imported, ${output.rows_failed} failed, ${output.rows_waiting} waiting, of ${output.total_rows}.${output.refused_reason ? ` ${output.refused_reason}` : ""}${failed ? `\nFailed rows:\n${failed}` : ""}`,
						},
					],
					structuredContent: output,
				};
			} catch (error) {
				logDbError("get_import_status", error);
				return toolError("The import's status couldn't be read. Try again in a moment.");
			}
		},
	);
}
