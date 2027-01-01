import { beforeAll, describe, expect, it } from "vitest";
import { type Connection, connectNewUser, rpc } from "./helpers.ts";
import { asOwner, seedCompany } from "./seed.ts";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};
type Order = { order_ref: string; ordered_on: string; customer: string; city: string; lines: number; total: number };

let me: Connection;

beforeAll(async () => {
	me = await connectNewUser("orders@example.test");
	await seedCompany(me.orgId);
});

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(me.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function listAll(filters: Record<string, unknown>, limit = 50): Promise<Order[]> {
	const all: Order[] = [];
	let cursor: string | undefined;
	do {
		const result = await callTool("list_orders", { ...filters, limit, ...(cursor ? { cursor } : {}) });
		expect(result.isError).toBeFalsy();
		const page = result.structuredContent as { orders: Order[]; nextCursor?: string };
		expect(page.orders.length).toBeLessThanOrEqual(limit);
		all.push(...page.orders);
		cursor = page.nextCursor;
	} while (cursor);
	return all;
}

describe("list_orders", () => {
	it("pages through every order once, newest first", async () => {
		const orders = await listAll({});

		expect(orders).toHaveLength(241);
		expect(new Set(orders.map((order) => order.order_ref)).size).toBe(241);
		const dates = orders.map((order) => order.ordered_on);
		expect(dates).toEqual([...dates].sort().reverse());
	});

	it("filters by customer, product and date range", async () => {
		const margalla = await listAll({ customer: "margalla grocers" });
		expect(margalla.length).toBeGreaterThan(0);
		expect(new Set(margalla.map((order) => order.customer))).toEqual(new Set(["Margalla Grocers"]));

		const salt = await listAll({ product: "Salt 800g" });
		expect(salt.map((order) => order.order_ref)).toEqual(["SO-2026-0241"]);

		const march = await listAll({ from: "2026-03-01", to: "2026-03-31" });
		expect(march.length).toBeGreaterThan(0);
		for (const order of march) expect(order.ordered_on.startsWith("2026-03")).toBe(true);
	});

	it("refuses a cursor it didn't make", async () => {
		const result = await callTool("list_orders", { cursor: "not-a-cursor" });
		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("without a cursor");
	});
});

describe("get_sales_summary", () => {
	it("groups by month, with totals that match the groups", async () => {
		const result = await callTool("get_sales_summary", { by: "month" });
		const { totals, groups } = result.structuredContent as { totals: { orders: number; revenue: number }; groups: { revenue: number }[] };

		expect(totals.orders).toBe(241);
		expect(groups).toHaveLength(12);
		const sum = Math.round(groups.reduce((total, group) => total + group.revenue, 0) * 100) / 100;
		expect(sum).toBe(totals.revenue);
	});

	it("limits a date range and the number of groups", async () => {
		const result = await callTool("get_sales_summary", { by: "customer", from: "2026-01-01", to: "2026-03-31", limit: 3 });
		const { totals, groups } = result.structuredContent as { totals: { orders: number }; groups: unknown[] };

		expect(groups).toHaveLength(3);
		expect(totals.orders).toBeLessThan(241);
		expect(totals.orders).toBeGreaterThan(0);
	});
});

describe("create_order", () => {
	it("saves the order and its lines together, at today's list price", async () => {
		const result = await callTool("create_order", {
			customer: "Karachi Foods",
			items: [
				{ product: "Cooking Oil 5L", quantity: 2 },
				{ product: "basmati rice 5kg", quantity: 1 },
			],
			ordered_on: "2026-12-31",
		});

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toMatchObject({
			order_ref: "SO-2026-0242",
			customer: "Karachi Foods",
			ordered_on: "2026-12-31",
			// Cooking Oil's list price is 3,150 now, though half its past sales were at 2,900.
			lines: [
				{ product: "Cooking Oil 5L", quantity: 2, unit_price: 3150, line_total: 6300 },
				{ product: "Basmati Rice 5kg", quantity: 1, unit_price: 2450, line_total: 2450 },
			],
			total: 8750,
		});

		const [newest] = (await callTool("list_orders", { limit: 1 })).structuredContent!.orders as Order[];
		expect(newest).toMatchObject({ order_ref: "SO-2026-0242", customer: "Karachi Foods", lines: 2, total: 8750 });
		const [row] = await asOwner<{ created_by: string }>("select created_by from orders where org_id = $1 and order_ref = 'SO-2026-0242'", [me.orgId]);
		expect(row!.created_by).toBe(me.userId);
	});

	it("numbers orders one after another", async () => {
		const result = await callTool("create_order", { customer: "Quetta Fresh", items: [{ product: "Salt 800g", quantity: 5 }], ordered_on: "2026-12-31" });
		expect((result.structuredContent as { order_ref: string }).order_ref).toBe("SO-2026-0243");
	});

	it("says which customer or product it can't find, and saves nothing", async () => {
		const before = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [me.orgId]))[0]!.n;

		const noCustomer = await callTool("create_order", { customer: "Nobody Ltd", items: [{ product: "Tea 950g", quantity: 1 }] });
		expect(noCustomer.isError).toBe(true);
		expect(noCustomer.content[0]?.text).toContain('No customer called "Nobody Ltd" in your company');

		const noProduct = await callTool("create_order", {
			customer: "Karachi Foods",
			items: [
				{ product: "Tea 950g", quantity: 1 },
				{ product: "Gold Bars", quantity: 1 },
			],
		});
		expect(noProduct.isError).toBe(true);
		expect(noProduct.content[0]?.text).toContain('"Gold Bars"');

		const after = (await asOwner<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [me.orgId]))[0]!.n;
		expect(after).toBe(before);
	});

	it("rejects invalid input before it reaches the database", async () => {
		for (const args of [
			{ customer: "Karachi Foods", items: [] },
			{ customer: "Karachi Foods", items: [{ product: "Tea 950g", quantity: 0 }] },
			{ customer: "Karachi Foods", items: [{ product: "Tea 950g", quantity: 1 }, { product: "tea 950g", quantity: 2 }] },
			{ customer: "Karachi Foods", items: [{ product: "Tea 950g", quantity: 1 }], ordered_on: "2026-02-30" },
		]) {
			expect((await callTool("create_order", args)).isError, JSON.stringify(args)).toBe(true);
		}
	});
});
