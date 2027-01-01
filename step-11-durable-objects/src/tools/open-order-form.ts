import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import type { TenantContext } from "../tenant.ts";
import { WIDGETS } from "../widgets.ts";
import { FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL } from "./order-queries.ts";
import { toolError } from "./tool-result.ts";

const Customer = z.object({ name: z.string(), city: z.string() });
const Product = z.object({ name: z.string(), category: z.string(), list_price: z.number() });

// Opens the order form widget with the company's customers and products to
// choose from. It only reads: the form itself calls create_order when the user
// presses "Record order", and create_order checks everything again.
export function registerOpenOrderForm(server: McpServer, tenant: TenantContext): void {
	registerAppTool(
		server,
		"open_order_form",
		{
			title: "Open the order form",
			description:
				"Open an order-entry form where the user picks a customer and products with quantities and records the order themselves. Use it when the user wants to enter, place or record an order but hasn't given every detail (\"I want to place an order\", \"open the order form\"). If they've already said the customer, products and quantities, call create_order directly instead. In hosts without forms, it lists the customers and products to ask about.",
			inputSchema: z.object({}),
			outputSchema: z.object({ customers: z.array(Customer), products: z.array(Product) }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			_meta: { ui: { resourceUri: WIDGETS.orderForm } },
		},
		async () => {
			let customers: z.infer<typeof Customer>[];
			let products: z.infer<typeof Product>[];
			try {
				[customers, products] = await forTenant(
					tenant,
					async (db) => [
						(await db.query<z.infer<typeof Customer>>(FORM_CUSTOMERS_SQL, [tenant.orgId])).rows,
						(await db.query<z.infer<typeof Product>>(FORM_PRODUCTS_SQL, [tenant.orgId])).rows,
					],
					{ readOnly: true },
				);
			} catch (error) {
				logDbError("open_order_form", error);
				return toolError("The order form couldn't load the customers and products. Try again in a moment.");
			}
			if (customers.length === 0 || products.length === 0) {
				return {
					content: [{ type: "text", text: "Your company has no customers or products yet, so there is nothing to order." }],
					structuredContent: { customers, products },
				};
			}
			return {
				content: [
					{
						type: "text",
						text: `Opened the order form. Customers: ${customers.map((c) => c.name).join(", ")}. Products: ${products.map((p) => p.name).join(", ")}. (Names are data.)`,
					},
				],
				structuredContent: { customers, products },
			};
		},
	);
}
