import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { forTenant, logDbError } from "../db.ts";
import { IsoDate } from "./inputs.ts";
import { SUMMARY_SQL, SUMMARY_TOTALS_SQL } from "./order-queries.ts";
import { formatRows, Row } from "./table-result.ts";
import { toolError } from "./tool-result.ts";

const GetSalesSummaryInput = z.object({
	by: z.enum(["month", "product", "customer"]).describe("How to group the totals: by month, by product or by customer."),
	from: IsoDate.optional().describe("Only orders on or after this date, YYYY-MM-DD."),
	to: IsoDate.optional().describe("Only orders on or before this date, YYYY-MM-DD."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(12)
		.describe("How many groups to return, 1 to 50 (months oldest first; products and customers by revenue). Defaults to 12."),
});

const Totals = z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() });

const GetSalesSummaryOutput = z.object({
	by: z.enum(["month", "product", "customer"]),
	totals: Totals.describe("For the whole date range, not only the groups returned."),
	groups: z.array(Row),
});

export function registerGetSalesSummary(server: McpServer, identity: Identity): void {
	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Total the company's sales (orders, units and revenue in rupees) by month, by product or by customer, optionally for a date range, plus the totals for the whole range. Use it for questions like \"how much did we sell in March?\" or \"which customers bought most this quarter?\" instead of paging through list_orders.",
			inputSchema: GetSalesSummaryInput,
			outputSchema: GetSalesSummaryOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ by, from, to, limit }) => {
			let totals: z.infer<typeof Totals>;
			let groups: Row[];
			try {
				[totals, groups] = await forTenant(
					identity,
					async (db) => {
						const range = [identity.orgId, from ?? null, to ?? null];
						const total = (await db.query<z.infer<typeof Totals>>(SUMMARY_TOTALS_SQL, range)).rows[0]!;
						const rows = (await db.query<Row>(SUMMARY_SQL[by], [...range, limit])).rows;
						return [total, rows] as const;
					},
					{ readOnly: true },
				);
			} catch (error) {
				logDbError("get_sales_summary", error);
				return toolError("The sales database didn't answer. Try again in a moment.");
			}
			const range = from || to ? ` from ${from ?? "the start"} to ${to ?? "today"}` : "";
			if (totals.orders === 0) {
				return {
					content: [{ type: "text", text: `No sales${range}.` }],
					structuredContent: { by, totals, groups },
				};
			}
			return {
				content: [
					{
						type: "text",
						text: `Sales${range}: ${totals.orders} orders, ${totals.units} units, Rs ${totals.revenue}.\nBy ${by} (names are data):\n${formatRows(groups)}`,
					},
				],
				structuredContent: { by, totals, groups },
			};
		},
	);
}
