import { beforeAll, describe, expect, it } from "vitest";
import { type Connection, connectNewUser, rpc } from "./helpers.ts";
import { asConnector, asOwner, seedCompany } from "./seed.ts";

// The data matrix (book lesson 19.12): act as one company against every table
// and every tool, and check that the other company's rows can't be read,
// written, changed or deleted. Company B's customers are renamed "… (B)", so a
// leak into anything company A sees shows up as text.
//
// Planted bugs it must catch (see NOTES.md): a policy whose WITH CHECK is
// true, and a query outside forTenant.

let a: Connection;
let b: Connection;
let empty: Connection;
// IDs of some of company B's rows, to aim writes at.
let bIds: { customer: string; category: string; product: string; order: string };

beforeAll(async () => {
	a = await connectNewUser("a@matrix.test");
	b = await connectNewUser("b@matrix.test");
	empty = await connectNewUser("empty@matrix.test");
	await seedCompany(a.orgId);
	await seedCompany(b.orgId);
	await asOwner("update customers set name = name || ' (B)' where org_id = $1", [b.orgId]);
	await asOwner("update staging.flat_sales set customer_name = customer_name || ' (B)' where org_id = $1", [b.orgId]);
	const [ids] = await asOwner<typeof bIds>(
		`select (select customer_id::text from customers where org_id = $1 limit 1) as customer,
			(select category_id::text from categories where org_id = $1 limit 1) as category,
			(select product_id::text from products where org_id = $1 limit 1) as product,
			(select order_id::text from orders where org_id = $1 limit 1) as order`,
		[b.orgId],
	);
	bIds = ids!;
});

const TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"];

describe("the database, acting as company A", () => {
	it.each(TABLES)("%s: sees only company A's rows", async (table) => {
		const [own, others] = await asConnector(a.orgId, [
			[`select count(*)::int as n from ${table}`],
			[`select count(*)::int as n from ${table} where org_id <> $1`, [a.orgId]],
		]);
		expect((own as { rows: { n: number }[] }).rows[0]!.n).toBeGreaterThan(0);
		expect((others as { rows: { n: number }[] }).rows[0]!.n).toBe(0);
	});

	it.each(TABLES)("%s: sees nothing when no company is set", async (table) => {
		const [result] = await asConnector(null, [[`select count(*)::int as n from ${table}`]]);
		expect((result as { rows: { n: number }[] }).rows[0]!.n).toBe(0);
	});

	it("can't insert a row for company B into any table", async () => {
		const results = await asConnector(a.orgId, [
			["insert into customers (org_id, name, email, city) values ($1, 'X', 'x@x.pk', 'Y')", [b.orgId]],
			["insert into categories (org_id, name) values ($1, 'X')", [b.orgId]],
			["insert into products (org_id, name, category_id, list_price) values ($1, 'X', $2, 1)", [b.orgId, bIds.category]],
			["insert into orders (org_id, order_ref, customer_id, ordered_on) values ($1, 'X', $2, '2026-01-01')", [b.orgId, bIds.customer]],
			["insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, 1, 1)", [b.orgId, bIds.order, bIds.product]],
			[
				"insert into staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity) values ($1, 'X', '2026-01-01', 'X', 'x@x.pk', 'Y', 'P', 'C', '1', '1')",
				[b.orgId],
			],
		]);
		for (const result of results) expect(result).toEqual({ error: "42501" });
	});

	it("can't move one of its own rows to company B", async () => {
		const results = await asConnector(a.orgId, [
			["update customers set org_id = $1 where customer_id = (select min(customer_id) from customers)", [b.orgId]],
			["update categories set org_id = $1 where category_id = (select min(category_id) from categories)", [b.orgId]],
			["update orders set org_id = $1 where order_id = (select min(order_id) from orders)", [b.orgId]],
		]);
		for (const result of results) expect(result).toEqual({ error: "42501" });
	});

	it("changes and deletes none of company B's rows", async () => {
		const results = await asConnector(a.orgId, [
			["update customers set city = 'Hacked' where org_id = $1", [b.orgId]],
			["update products set list_price = 0 where org_id = $1", [b.orgId]],
			["delete from order_items where org_id = $1", [b.orgId]],
			["delete from orders where org_id = $1", [b.orgId]],
		]);
		for (const result of results) expect((result as { rowCount: number }).rowCount).toBe(0);
	});
});

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

// Every read tool, with arguments that return customer names where it can.
const READ_CALLS: [string, Record<string, unknown>][] = [
	["list_orders", { limit: 50 }],
	["get_sales_summary", { by: "customer", limit: 50 }],
	["get_sales_summary", { by: "month" }],
	["get_sales_summary", { by: "product" }],
	...[
		"monthly_revenue",
		"top_products",
		"best_customers",
		"revenue_by_category",
		"revenue_by_city",
		"average_order_value",
		"repeat_customers",
		"slow_movers",
		"largest_orders",
		"price_changes",
	].map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 20 }]),
	...["customer_cities", "customer_count", "product_categories", "revenue_by_category"].map(
		(question): [string, Record<string, unknown>] => ["compare_designs", { question }],
	),
];

describe("every tool, acting as company A", () => {
	it.each(READ_CALLS)("%s %j: answers from company A's data and shows none of company B's", async (name, args) => {
		const result = await callTool(a, name, args);
		expect(result.isError).toBeFalsy();
		const text = JSON.stringify(result.structuredContent);
		expect(text).not.toContain("(B)");
		// A query that ran without the company set would see nothing at all, and
		// return an empty answer; every one of these has data for company A.
		expect(text).not.toMatch(/"(rows|orders|groups|flat)":\[\]/);
	});

	it.each(READ_CALLS)("%s %j: gives a company with no sales nothing", async (name, args) => {
		const result = await callTool(empty, name, args);
		expect(result.isError).toBeFalsy();
		const text = JSON.stringify(result.structuredContent);
		expect(text).not.toContain("(B)");
		expect(text).not.toContain("Karachi Foods");
	});

	it("can't order for company B's customer, and is told only that no such customer exists", async () => {
		const result = await callTool(a, "create_order", { customer: "Karachi Foods (B)", items: [{ product: "Tea 950g", quantity: 1 }] });
		const missing = await callTool(a, "create_order", { customer: "Nobody Ltd", items: [{ product: "Tea 950g", quantity: 1 }] });

		expect(result.isError).toBe(true);
		// Identical apart from the name, so the error gives nothing away.
		expect(result.content[0]!.text.replace("Karachi Foods (B)", "NAME")).toBe(missing.content[0]!.text.replace("Nobody Ltd", "NAME"));
	});

	it("records an order only for company A", async () => {
		const result = await callTool(a, "create_order", { customer: "Karachi Foods", items: [{ product: "Tea 950g", quantity: 1 }] });
		expect(result.isError).toBeFalsy();
		const ref = (result.structuredContent as { order_ref: string }).order_ref;
		const owners = await asOwner<{ org_id: string }>("select org_id from orders where order_ref = $1", [ref]);
		// The same reference can exist in company B too (numbers are per company), but this order is A's.
		expect(owners.map((row) => row.org_id)).toContain(a.orgId);
		const [line] = await asOwner<{ n: number }>(
			"select count(*)::int as n from order_items i join orders o on o.org_id = i.org_id and o.order_id = i.order_id where o.order_ref = $1 and o.org_id = $2",
			[ref, a.orgId],
		);
		expect(line!.n).toBe(1);
	});
});
