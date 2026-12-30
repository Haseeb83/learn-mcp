import { z } from "zod";

// Query results as the tools return them: rows of plain values, which JSON and
// the model both read easily.
export const Cell = z.union([z.string(), z.number(), z.null()]);
export const Row = z.record(z.string(), Cell);
export type Row = z.infer<typeof Row>;

// A short text table for the model, capped so a result never floods its context.
export function formatRows(rows: Row[], max = 25): string {
	if (rows.length === 0) return "(no rows)";
	const columns = Object.keys(rows[0]!);
	const lines = rows.slice(0, max).map((row) => `- ${columns.map((column) => `${column}: ${row[column] ?? "—"}`).join(", ")}`);
	const more = rows.length > max ? `\n…and ${rows.length - max} more row(s) in the structured result.` : "";
	return lines.join("\n") + more;
}
