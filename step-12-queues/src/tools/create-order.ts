import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Db, forTenant, logDbError } from "../db.ts";
import { checkRateLimit } from "../rate-limit.ts";
import type { TenantContext } from "../tenant.ts";
import { IsoDate, Name } from "./inputs.ts";
import {
	FIND_CUSTOMER_SQL,
	FIND_PRODUCTS_SQL,
	INSERT_ORDER_ITEMS_SQL,
	INSERT_ORDER_SQL,
	LOCK_ORDER_NUMBERS_SQL,
	NEXT_ORDER_REF_SQL,
} from "./order-queries.ts";
import { toolError } from "./tool-result.ts";

export const CreateOrderInput = z.object({
	customer: Name.describe("The customer's exact name or email, as list_orders or answer_business_question shows it, for example \"Karachi Foods\"."),
	items: z
		.array(
			z.object({
				product: Name.describe("The product's exact name, for example \"Basmati Rice 5kg\"."),
				quantity: z.number().int().min(1).max(1000).describe("How many, 1 to 1,000."),
			}),
		)
		.min(1)
		.max(20)
		.refine((items) => new Set(items.map((item) => item.product.toLowerCase())).size === items.length, {
			message: "List each product once, with its total quantity.",
		})
		.describe("The products on the order, 1 to 20, each listed once."),
	ordered_on: IsoDate.optional().describe("The order date, YYYY-MM-DD. Defaults to today."),
});

const OrderLine = z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() });
export const CreateOrderOutput = z.object({
	order_ref: z.string(),
	customer: z.string(),
	ordered_on: z.string(),
	lines: z.array(OrderLine),
	total: z.number(),
});

export type OrderInput = z.infer<typeof CreateOrderInput>;
export type PlacedOrder = z.infer<typeof CreateOrderOutput>;

// Thrown inside the transaction to roll it back and tell the model what to fix.
export class InvalidOrder extends Error {}

const rupees = (value: number) => Math.round(value * 100) / 100;

// Records an order in one transaction: either the order and all its lines are
// saved, or nothing is. Shared by create_order and submit_draft, so a draft is
// checked and saved exactly like an order given in one go.
export async function placeOrder(tenant: TenantContext, input: OrderInput): Promise<{ order: PlacedOrder } | { error: string }> {
	try {
		return { order: await forTenant(tenant, (db) => insertOrder(db, tenant, input)) };
	} catch (error) {
		if (error instanceof InvalidOrder) return { error: error.message };
		logDbError("create_order", error);
		return { error: "The order wasn't saved: the sales database didn't answer. Nothing was recorded; try again in a moment." };
	}
}

// Records one order inside a transaction the caller already opened with
// forTenant, and throws InvalidOrder for anything the caller should report
// rather than retry. The bulk import uses it directly, so each imported order
// and the note that its CSV row was imported are saved together.
export async function insertOrder(db: Db, tenant: Pick<TenantContext, "orgId" | "userId">, { customer, items, ordered_on }: OrderInput): Promise<PlacedOrder> {
	const date = ordered_on ?? new Date().toISOString().slice(0, 10);
	const customers = (await db.query<{ customer_id: string; name: string }>(FIND_CUSTOMER_SQL, [tenant.orgId, customer])).rows;
	// The same answer whether the customer doesn't exist or belongs to
	// another company (row-level security hides those), so it gives
	// nothing away about other companies.
	if (customers.length === 0) {
		throw new InvalidOrder(
			`No customer called "${customer}" in your company. Use list_orders or answer_business_question (best_customers) to find the exact name, then try again.`,
		);
	}
	if (customers.length > 1) {
		throw new InvalidOrder(`"${customer}" matches more than one customer. Use the customer's email instead.`);
	}
	const found = customers[0]!;

	const wanted = items.map((item) => item.product.toLowerCase());
	const products = (await db.query<{ product_id: string; name: string; list_price: number }>(FIND_PRODUCTS_SQL, [tenant.orgId, wanted])).rows;
	const byName = new Map(products.map((product) => [product.name.toLowerCase(), product]));
	const missing = items.filter((item) => !byName.has(item.product.toLowerCase())).map((item) => `"${item.product}"`);
	if (missing.length) {
		throw new InvalidOrder(
			`No product called ${missing.join(", ")} in your company. Use get_sales_summary with by "product" to see the exact product names, then try again.`,
		);
	}

	await db.query(LOCK_ORDER_NUMBERS_SQL, [tenant.orgId]);
	const orderRef = (await db.query<{ order_ref: string }>(NEXT_ORDER_REF_SQL, [tenant.orgId, date])).rows[0]!.order_ref;
	const orderId = (await db.query<{ order_id: string }>(INSERT_ORDER_SQL, [tenant.orgId, orderRef, found.customer_id, date, tenant.userId])).rows[0]!
		.order_id;

	const lines = items.map((item) => {
		const product = byName.get(item.product.toLowerCase())!;
		return { product: product.name, product_id: product.product_id, quantity: item.quantity, unit_price: product.list_price };
	});
	await db.query(INSERT_ORDER_ITEMS_SQL, [
		tenant.orgId,
		orderId,
		lines.map((line) => line.product_id),
		lines.map((line) => line.quantity),
		lines.map((line) => line.unit_price),
	]);
	const order = {
		order_ref: orderRef,
		customer: found.name,
		ordered_on: date,
		lines: lines.map(({ product, quantity, unit_price }) => ({ product, quantity, unit_price, line_total: rupees(quantity * unit_price) })),
	};
	return { ...order, total: rupees(order.lines.reduce((sum, line) => sum + line.line_total, 0)) };
}

export function describeOrder(order: PlacedOrder): string {
	const summary = order.lines.map((line) => `- ${line.quantity} x ${line.product} at Rs ${line.unit_price} = Rs ${line.line_total}`).join("\n");
	return `Recorded order ${order.order_ref} for ${order.customer} on ${order.ordered_on}, total Rs ${order.total}:\n${summary}`;
}

export function registerCreateOrder(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"create_order",
		{
			title: "Record an order",
			description:
				"Record a new order for an existing customer of the company, with one or more existing products and quantities, in one go. Each line is charged at the product's current list price, which is copied onto the order so later price changes don't alter it. Returns the new order's reference (such as SO-2026-0242) and total. Use exact customer and product names; if one isn't found, the error says how to find it. Confirm the order with the user before calling it: calling it twice records two orders. To build an order over several messages, use add_to_draft and submit_draft instead. Counts toward the limit of 20 changes a minute per person.",
			inputSchema: CreateOrderInput,
			outputSchema: CreateOrderOutput,
			// Adds a row rather than changing or removing one, so not destructive.
			// Not idempotent: the same call twice records two orders.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async (input) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			const result = await placeOrder(tenant, input);
			if ("error" in result) return toolError(result.error);
			return { content: [{ type: "text", text: describeOrder(result.order) }], structuredContent: result.order };
		},
	);
}
