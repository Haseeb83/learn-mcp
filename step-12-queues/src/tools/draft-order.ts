import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import { checkRateLimit } from "../rate-limit.ts";
import type { TenantContext } from "../tenant.ts";
import { type Draft, MAX_DRAFT_LINES, userState } from "../user-state.ts";
import { describeOrder, placeOrder } from "./create-order.ts";
import { IsoDate, Name } from "./inputs.ts";
import { FIND_CUSTOMER_SQL, FIND_PRODUCTS_SQL } from "./order-queries.ts";
import { toolError } from "./tool-result.ts";

// A draft order built over several messages ("add 5 bags of rice… and 2 tins
// of ghee… make it for Karachi Foods… submit it"). It lives in the user's own
// UserState Durable Object, so it survives between messages and requests, is
// exact (no stale reads), and is private to this user in this company.

const DraftOutput = z.object({
	customer: z.string().nullable(),
	lines: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
	updatedAt: z.string().nullable(),
});

const EMPTY = { customer: null, lines: [], updatedAt: null };

function describeDraft(draft: Draft | null): string {
	if (!draft || draft.lines.length === 0 && !draft.customer) return "The draft order is empty.";
	const lines = draft.lines.map((line) => `- ${line.quantity} x ${line.product}`).join("\n") || "- (no products yet)";
	return `Draft order for ${draft.customer ?? "(no customer yet)"}, last changed ${draft.updatedAt}:\n${lines}`;
}

export function registerDraftOrder(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"add_to_draft",
		{
			title: "Add to the draft order",
			description:
				"Add products (and optionally set the customer) to the user's draft order, which is kept between messages until it is submitted or cleared. Adding a product already on the draft adds to its quantity. Use exact names; the tool checks them against the company's customers and products. Use it when the user builds an order bit by bit; to record a complete order in one go, use create_order. Counts toward the limit of 20 changes a minute per person.",
			inputSchema: z.object({
				customer: Name.optional().describe("The customer's exact name or email, to set or change the draft's customer."),
				items: z
					.array(z.object({ product: Name.describe("The product's exact name."), quantity: z.number().int().min(1).max(1000).describe("How many, 1 to 1,000.") }))
					.max(MAX_DRAFT_LINES)
					.default([])
					.describe(`Products to add, up to ${MAX_DRAFT_LINES}.`),
			}),
			outputSchema: DraftOutput,
			// Changes the draft but adds rather than removes; the same call twice adds twice.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ customer, items }) => {
			if (!customer && items.length === 0) return toolError("Give a customer, or at least one product, to add to the draft.");
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			// Check the names now, so the draft only ever holds real, exact names.
			let checked: { customer: string | null; lines: { product: string; quantity: number }[] };
			try {
				checked = await forTenant(
					tenant,
					async (db) => {
						let name: string | null = null;
						if (customer) {
							const found = (await db.query<{ name: string }>(FIND_CUSTOMER_SQL, [tenant.orgId, customer])).rows;
							if (found.length !== 1) throw new RangeError(`No single customer called "${customer}" in your company. Use list_orders to find the exact name.`);
							name = found[0]!.name;
						}
						const products = (await db.query<{ name: string }>(FIND_PRODUCTS_SQL, [tenant.orgId, items.map((item) => item.product.toLowerCase())])).rows;
						const byName = new Map(products.map((product) => [product.name.toLowerCase(), product.name]));
						const missing = items.filter((item) => !byName.has(item.product.toLowerCase())).map((item) => `"${item.product}"`);
						if (missing.length) throw new RangeError(`No product called ${missing.join(", ")} in your company. Use find_products to find the exact name.`);
						return { customer: name, lines: items.map((item) => ({ product: byName.get(item.product.toLowerCase())!, quantity: item.quantity })) };
					},
					{ readOnly: true },
				);
			} catch (error) {
				if (error instanceof RangeError) return toolError(`${error.message} Nothing was added.`);
				logDbError("add_to_draft", error);
				return toolError("The draft wasn't changed: the sales database didn't answer. Try again in a moment.");
			}
			try {
				const draft = await userState(tenant).addToDraft(checked.customer, checked.lines);
				return { content: [{ type: "text", text: describeDraft(draft) }], structuredContent: draft };
			} catch (error) {
				// The only expected failure is the draft's size limit.
				return toolError(`${(error as Error).message} Submit or clear the draft first. Nothing was added.`);
			}
		},
	);

	server.registerTool(
		"view_draft",
		{
			title: "Show the draft order",
			description: "Show the user's draft order: its customer and products so far. Use it before submitting, or when the user asks what's on their order.",
			inputSchema: z.object({}),
			outputSchema: DraftOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			const draft = await userState(tenant).getDraft();
			return { content: [{ type: "text", text: describeDraft(draft) }], structuredContent: draft ?? EMPTY };
		},
	);

	server.registerTool(
		"clear_draft",
		{
			title: "Clear the draft order",
			description: "Throw away the user's draft order. Confirm with the user first: it can't be undone. Counts toward the limit of 20 changes a minute per person.",
			inputSchema: z.object({}),
			outputSchema: z.object({ cleared: z.literal(true) }),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			await userState(tenant).clearDraft();
			return { content: [{ type: "text", text: "The draft order was cleared." }], structuredContent: { cleared: true as const } };
		},
	);

	server.registerTool(
		"submit_draft",
		{
			title: "Submit the draft order",
			description:
				"Record the user's draft order as a real order, exactly as create_order would: checked again, charged at today's list prices, saved in one transaction. The draft is cleared only once the order is saved; if anything is wrong, it stays so the user can fix it. Confirm with the user first. Counts toward the limit of 20 changes a minute per person.",
			inputSchema: z.object({ ordered_on: IsoDate.optional().describe("The order date, YYYY-MM-DD. Defaults to today.") }),
			outputSchema: z.object({
				order_ref: z.string(),
				customer: z.string(),
				ordered_on: z.string(),
				lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() })),
				total: z.number(),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ ordered_on }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			const state = userState(tenant);
			const draft = await state.getDraft();
			if (!draft || draft.lines.length === 0) return toolError("The draft order has no products yet. Add some with add_to_draft first.");
			if (!draft.customer) return toolError("The draft order has no customer yet. Set one with add_to_draft (customer) first.");
			const result = await placeOrder(tenant, { customer: draft.customer, items: draft.lines, ordered_on });
			// On any failure the draft is kept, so nothing the user built is lost.
			if ("error" in result) return toolError(`${result.error} The draft was kept.`);
			await state.clearDraft();
			return { content: [{ type: "text", text: `${describeOrder(result.order)}\nThe draft was cleared.` }], structuredContent: result.order };
		},
	);
}
