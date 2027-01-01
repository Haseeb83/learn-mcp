import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant.ts";
import { forTenant, logDbError } from "../db.ts";
import { IsoDate } from "./inputs.ts";
import { SUMMARY_SQL, SUMMARY_TOTALS_SQL } from "./order-queries.ts";
import { formatRows, Row } from "./table-result.ts";
import { WIDGETS } from "../widgets.ts";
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

export function registerGetSalesSummary(server: McpServer, tenant: TenantContext): void {
	// Shown as the sales chart widget in hosts that support MCP Apps; other
	// hosts show the same totals as text.
	registerAppTool(
		server,
		"get_sales_summary",
		{
			title: "Summarize sales",
			description:
				"Show the company's sales (orders, units and revenue in rupees) as a bar chart, by month, by product or by customer, optionally for a date range, with the totals for the whole range and buttons to regroup. Use it for totals, comparisons and trends (\"how did sales go month by month?\", \"which customers bought most this quarter?\") rather than paging through list_orders, which shows individual orders in a table.",
			inputSchema: GetSalesSummaryInput,
			outputSchema: GetSalesSummaryOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: { ui: { resourceUri: WIDGETS.salesChart } },
		},
		async ({ by, from, to, limit }) => {
			let totals: z.infer<typeof Totals>;
			let groups: Row[];
			try {
				[totals, groups] = await forTenant(
					tenant,
					async (db) => {
						const range = [tenant.orgId, from ?? null, to ?? null];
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
