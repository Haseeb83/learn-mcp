import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { type Db, forTenant, logDbError } from "../db.ts";
import { formatRows, Row } from "./table-result.ts";
import { toolError } from "./tool-result.ts";

// Each comparison asks one question of the flat spreadsheet (staging.flat_sales)
// and of the normalized tables, both for the caller's company only ($1), and
// says what the difference shows. Fixed SQL, like every tool here.

// The flat sheet with any multi-product cells split into one row per product,
// so per-product questions can be asked of it at all.
const FLAT_LINES = `
	select f.customer_email, f.customer_name, f.customer_city, trim(item.product) as product, trim(item.category) as category
	from staging.flat_sales f
	cross join lateral unnest(string_to_array(f.product, ';'), string_to_array(f.category, ';')) as item (product, category)
	where f.org_id = $1`;

type Comparison = {
	title: string;
	flat: string;
	normalized: string;
	findings: (flat: Row[], normalized: Row[]) => string[];
};

export const COMPARISONS = {
	customer_cities: {
		title: "Which city is each customer in?",
		flat: `select customer_name as customer, string_agg(distinct customer_city, ', ' order by customer_city) as cities,
				count(distinct customer_city)::int as city_count
			from staging.flat_sales where org_id = $1
			group by customer_email, customer_name
			having count(distinct customer_city) > 1
			order by customer`,
		normalized: `select c.name as customer, c.city
			from customers c
			where c.org_id = $1 and c.email in (
				select customer_email from staging.flat_sales where org_id = $1
				group by customer_email having count(distinct customer_city) > 1)
			order by customer`,
		findings: (flat) =>
			flat.length === 0
				? ["The flat sheet agrees with itself on every customer's city."]
				: [
						`Update anomaly: in the flat sheet, ${flat.length} customer(s) have more than one city, because the city is typed again on every order line and some rows weren't updated when the customer moved.`,
						"In the normalized design the city is stored once, in customers, so a customer has exactly one city and a move is one update.",
					],
	},
	customer_count: {
		title: "How many customers are there?",
		flat: `select count(distinct (customer_name, customer_city))::int as customer_records,
				count(distinct customer_email)::int as distinct_emails
			from staging.flat_sales where org_id = $1`,
		normalized: `select count(*)::int as customers from customers where org_id = $1`,
		findings: (flat, normalized) => {
			const records = Number(flat[0]?.customer_records ?? 0);
			const customers = Number(normalized[0]?.customers ?? 0);
			return records === customers
				? ["Both designs count the same number of customers."]
				: [
						`Counting customers in the flat sheet by name and city gives ${records}, but there are really ${customers}: a customer who moved looks like two customers.`,
						"The normalized design has one row per customer, so a count is simply the number of rows.",
					];
		},
	},
	product_categories: {
		title: "Which category is each product in?",
		flat: `select product, string_agg(distinct category, ', ' order by category) as categories
			from (${FLAT_LINES}) lines
			group by product
			having count(distinct category) > 1
			order by product`,
		normalized: `select p.name as product, c.name as category
			from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
			where p.org_id = $1 and p.name in (
				select product from (${FLAT_LINES}) lines group by product having count(distinct category) > 1)
			order by product`,
		findings: (flat) =>
			flat.length === 0
				? ["The flat sheet files every product under one category."]
				: [
						`Update anomaly: ${flat.length} product(s) are filed under more than one category in the flat sheet, because the category is typed on every sale and was renamed partway through the year.`,
						"In the normalized design a product points to one row in categories, so renaming a category is one update.",
					],
	},
	revenue_by_category: {
		title: "Revenue by category",
		flat: `select category,
				round(sum(case when unit_price ~ '^[0-9.]+$' and quantity ~ '^[0-9]+$'
					then unit_price::numeric * quantity::numeric end), 2)::float8 as revenue,
				count(*) filter (where unit_price !~ '^[0-9.]+$' or quantity !~ '^[0-9]+$')::int as rows_that_cannot_be_added
			from staging.flat_sales where org_id = $1
			group by category
			order by category`,
		normalized: `select c.name as category, round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
			from order_items i
			join products p on p.org_id = i.org_id and p.product_id = i.product_id
			join categories c on c.org_id = p.org_id and c.category_id = p.category_id
			where i.org_id = $1
			group by c.name
			order by category`,
		findings: (flat, normalized) => {
			const lists = flat.filter((row) => String(row.category).includes(";"));
			const flatCategories = flat.length - lists.length;
			const findings: string[] = [];
			if (lists.length) {
				findings.push(
					`1NF break: ${lists.length} "categories" in the flat sheet are really lists ("Grains; Oils"), from cells that hold several products, and their revenue can't be added up at all.`,
				);
			}
			if (flatCategories !== normalized.length) {
				findings.push(
					`The flat sheet has ${flatCategories} single categories where the normalized design has ${normalized.length}, because one category is spelled two ways.`,
				);
			}
			findings.push("The normalized totals count every order line exactly once, under one category.");
			return findings;
		},
	},
} satisfies Record<string, Comparison>;

type ComparisonName = keyof typeof COMPARISONS;
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

const CompareDesignsOutput = z.object({
	question: z.enum(COMPARISON_NAMES),
	title: z.string(),
	flat: z.array(Row),
	normalized: z.array(Row),
	findings: z.array(z.string()),
});

export function registerCompareDesigns(server: McpServer, identity: Identity): void {
	server.registerTool(
		"compare_designs",
		{
			title: "Compare the spreadsheet with the database",
			description:
				"Ask one question of both the original flat sales spreadsheet and the normalized database, for the user's company, and report the differences and the anomalies the spreadsheet causes. Questions: customer_cities (customers recorded in more than one city), customer_count, product_categories (products filed under more than one category) and revenue_by_category. Use it when the user asks why normalization matters, or why the old spreadsheet gave inconsistent answers.",
			inputSchema: z.object({
				question: z.enum(COMPARISON_NAMES).describe("customer_cities, customer_count, product_categories or revenue_by_category."),
			}),
			outputSchema: CompareDesignsOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ question }) => {
			const comparison: Comparison = COMPARISONS[question];
			let flat: Row[];
			let normalized: Row[];
			try {
				[flat, normalized] = await forTenant(identity, async (db: Db) => [
					(await db.query<Row>(comparison.flat, [identity.orgId])).rows,
					(await db.query<Row>(comparison.normalized, [identity.orgId])).rows,
				], { readOnly: true });
			} catch (error) {
				logDbError("compare_designs", error);
				return toolError("The sales database didn't answer. Try again in a moment.");
			}
			if (flat.length === 0 && normalized.length === 0) {
				return {
					content: [{ type: "text", text: `${comparison.title}: your company has no sales data yet.` }],
					structuredContent: { question, title: comparison.title, flat, normalized, findings: [] },
				};
			}
			const findings = comparison.findings(flat, normalized);
			return {
				content: [
					{
						type: "text",
						text: `${comparison.title}\n\nFlat spreadsheet:\n${formatRows(flat)}\n\nNormalized database:\n${formatRows(normalized)}\n\nWhat this shows:\n${findings.map((f) => `- ${f}`).join("\n")}`,
					},
				],
				structuredContent: { question, title: comparison.title, flat, normalized, findings },
			};
		},
	);
}
