import { beforeAll, describe, expect, it } from "vitest";
import { type Connection, connectNewUser, rpc } from "./helpers.ts";
import { seedCompany } from "./seed.ts";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};
type Rows = Record<string, string | number | null>[];

let me: Connection;

beforeAll(async () => {
	me = await connectNewUser("sales@example.test");
	expect(await seedCompany(me.orgId)).toBe(241);
});

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(me.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function answer(question: string, limit?: number): Promise<Rows> {
	const result = await callTool("answer_business_question", limit ? { question, limit } : { question });
	expect(result.isError).toBeFalsy();
	return (result.structuredContent as { rows: Rows }).rows;
}

describe("seeding", () => {
	it("copies the demo data only once per company", async () => {
		expect(await seedCompany(me.orgId)).toBe(0);
	});
});

describe("describe_schema", () => {
	it("describes the five normalized tables, with the company in every key", async () => {
		const result = await callTool("describe_schema", {});
		const { tables } = result.structuredContent as {
			tables: { name: string; primaryKey?: string; foreignKeys: string[]; columns: { name: string }[] }[];
		};

		expect(tables.map((table) => table.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
		for (const table of tables) {
			expect(table.primaryKey).toMatch(/^PRIMARY KEY \(org_id, /);
			for (const foreignKey of table.foreignKeys) expect(foreignKey).toMatch(/^FOREIGN KEY \(org_id, /);
		}
		const items = tables.find((table) => table.name === "order_items")!;
		expect(items.columns.map((column) => column.name)).toContain("unit_price");
	});
});

describe("answer_business_question", () => {
	it("answers all ten questions from the company's data", async () => {
		for (const question of [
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
		]) {
			const rows = await answer(question);
			expect(rows.length, question).toBeGreaterThan(0);
		}
	});

	it("adds up to the same revenue whichever way it is sliced", async () => {
		const [totals] = await answer("average_order_value");
		const byMonth = await answer("monthly_revenue");
		const byCategory = await answer("revenue_by_category");
		const sum = (rows: Rows) => Math.round(rows.reduce((total, row) => total + Number(row.revenue), 0) * 100) / 100;

		expect(totals!.orders).toBe(241);
		expect(byMonth).toHaveLength(12);
		expect(sum(byMonth)).toBe(totals!.revenue);
		expect(sum(byCategory)).toBe(totals!.revenue);
	});

	it("respects the limit on ranked questions", async () => {
		expect(await answer("top_products", 3)).toHaveLength(3);
		expect(await answer("best_customers", 20)).toHaveLength(8);
	});

	it("reports the price customers paid, not today's list price", async () => {
		const rows = await answer("price_changes");

		expect(rows).toEqual([
			{ product: "Cooking Oil 5L", list_price: 3150, lowest_sale_price: 2900, highest_sale_price: 3150, prices: 2 },
		]);
	});

	it("rejects a question that isn't on the list, so no SQL can be passed in", async () => {
		const result = await callTool("answer_business_question", { question: "select * from customers" });
		expect(result.isError).toBe(true);
	});
});

describe("compare_designs", () => {
	it("shows the customer the flat sheet puts in two cities", async () => {
		const result = await callTool("compare_designs", { question: "customer_cities" });
		const { flat, normalized, findings } = result.structuredContent as { flat: Rows; normalized: Rows; findings: string[] };

		expect(flat).toEqual([{ customer: "Margalla Grocers", cities: "Islamabad, Rawalpindi", city_count: 2 }]);
		expect(normalized).toEqual([{ customer: "Margalla Grocers", city: "Rawalpindi" }]);
		expect(findings[0]).toContain("Update anomaly");
	});

	it("shows a category spelled two ways and cells that can't be added up", async () => {
		const categories = (await callTool("compare_designs", { question: "product_categories" })).structuredContent as { flat: Rows };
		expect(categories.flat).toEqual([{ product: "Tea 950g", categories: "Beverages, Drinks" }]);

		const revenue = (await callTool("compare_designs", { question: "revenue_by_category" })).structuredContent as {
			normalized: Rows;
			findings: string[];
		};
		expect(revenue.normalized).toHaveLength(6);
		expect(revenue.findings.join(" ")).toContain("1NF break");
	});

	it("counts a moved customer twice in the flat sheet", async () => {
		const result = await callTool("compare_designs", { question: "customer_count" });
		const { flat, normalized } = result.structuredContent as { flat: Rows; normalized: Rows };

		expect(flat[0]).toEqual({ customer_records: 9, distinct_emails: 8 });
		expect(normalized[0]).toEqual({ customers: 8 });
	});
});
