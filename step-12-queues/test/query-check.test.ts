import { beforeAll, describe, expect, it } from "vitest";
import { BUSINESS_QUESTIONS } from "../src/tools/business-questions.ts";
import { COMPARISONS } from "../src/tools/compare-designs.ts";
import {
	FIND_CUSTOMER_SQL,
	FIND_PRODUCTS_SQL,
	FORM_CUSTOMERS_SQL,
	FORM_PRODUCTS_SQL,
	GET_ORDER_SQL,
	GET_PLAYBOOK_SQL,
	IMPORT_FAILURES_SQL,
	IMPORT_STATUS_SQL,
	GET_SETTINGS_SQL,
	LIST_ORDERS_SQL,
	NEXT_ORDER_REF_SQL,
	RECENT_ORDERS_SQL,
	SUMMARY_SQL,
	SUMMARY_TOTALS_SQL,
} from "../src/tools/order-queries.ts";
import { FIND_PRODUCTS_BY_MEANING_SQL, INDEXED_PRODUCTS_SQL, SEARCH_PASSAGES_SQL } from "../src/tools/search-queries.ts";
import { testEmbedding } from "../src/test-embedder.ts";
import { connectNewUser } from "./helpers.ts";
import { asConnector, asOwner, loadPolicies, seedCompany } from "./seed.ts";

// The check of the queries themselves. Row-level security hides other
// companies' rows even from a query that forgot its org_id filter, so the data
// matrix can't see that bug: the tool still answers correctly, by luck. Here
// every read query runs twice with company A's parameters: as the owner, who
// bypasses row-level security on Neon, and as the connector with company A
// set. With a second company's data in the same tables, a query that doesn't
// filter by org_id itself returns more rows as the owner, and the check fails.

let orgA: string;
const SAME_IMPORT = "imp_000000000000000000000001";

beforeAll(async () => {
	const a = await connectNewUser("a@query-check.test");
	const b = await connectNewUser("b@query-check.test");
	orgA = a.orgId;
	await seedCompany(a.orgId);
	await seedCompany(b.orgId);
	// The same policies in both companies, so a search without its company filter returns both.
	await loadPolicies(a.orgId, "company-a");
	await loadPolicies(b.orgId, "company-a");
	// Both companies have settings, so the settings query has rows to compare.
	await asOwner("insert into company_settings (org_id) values ($1), ($2)", [a.orgId, b.orgId]);
	await asOwner("insert into company_playbooks (org_id, monthly_revenue_target) values ($1, 1), ($2, 2)", [a.orgId, b.orgId]);
	// The same import id and starter in both companies, each with a failed row,
	// so an import query without its company filter returns both.
	await asOwner("insert into imports (org_id, import_id, started_by, total_rows) values ($1, $3, 'same-user', 1), ($2, $3, 'same-user', 1)", [a.orgId, b.orgId, SAME_IMPORT]);
	await asOwner("insert into import_rows (org_id, import_id, row_number, outcome, reason) values ($1, $3, 1, 'failed', 'x'), ($2, $3, 1, 'failed', 'x')", [
		a.orgId,
		b.orgId,
		SAME_IMPORT,
	]);
});

type Query = [name: string, sql: string, params: () => unknown[]];

const vector = (text: string) => `[${testEmbedding(text).join(",")}]`;

const QUERIES: Query[] = [
	...Object.entries(BUSINESS_QUESTIONS).map(([name, q]): Query => [`answer_business_question ${name}`, q.sql, () => (q.ranked ? [orgA, 50] : [orgA])]),
	...Object.entries(COMPARISONS).flatMap(([name, c]): Query[] => [
		[`compare_designs ${name} (flat)`, c.flat, () => [orgA]],
		[`compare_designs ${name} (normalized)`, c.normalized, () => [orgA]],
	]),
	["list_orders", LIST_ORDERS_SQL, () => [orgA, null, null, null, null, null, null, 500]],
	["list_orders by product", LIST_ORDERS_SQL, () => [orgA, null, null, null, "Tea 950g", null, null, 500]],
	...Object.entries(SUMMARY_SQL).map(([by, sql]): Query => [`get_sales_summary ${by}`, sql, () => [orgA, null, null, 50]]),
	["get_sales_summary totals", SUMMARY_TOTALS_SQL, () => [orgA, null, null]],
	// Emails and product names are the same in both demo companies.
	["create_order find customer", FIND_CUSTOMER_SQL, () => [orgA, "orders@karachifoods.pk"]],
	["create_order find products", FIND_PRODUCTS_SQL, () => [orgA, ["tea 950g", "salt 800g"]]],
	["create_order next order number", NEXT_ORDER_REF_SQL, () => [orgA, "2026-12-31"]],
	// Order references are the same in both demo companies.
	["get_order", GET_ORDER_SQL, () => [orgA, "SO-2026-0017"]],
	["order:// resource list", RECENT_ORDERS_SQL, () => [orgA, 500]],
	["get_company_settings", GET_SETTINGS_SQL, () => [orgA]],
	["search_sales_policy", SEARCH_PASSAGES_SQL, () => [orgA, vector("How much discount can I give?"), 50]],
	["find_products", FIND_PRODUCTS_BY_MEANING_SQL, () => [orgA, vector("flour for roti"), 50]],
	["find_products indexed count", INDEXED_PRODUCTS_SQL, () => [orgA]],
	["open_order_form customers", FORM_CUSTOMERS_SQL, () => [orgA]],
	["open_order_form products", FORM_PRODUCTS_SQL, () => [orgA]],
	["company playbook", GET_PLAYBOOK_SQL, () => [orgA]],
	["get_import_status", IMPORT_STATUS_SQL, () => [orgA, "same-user", null]],
	["get_import_status failures", IMPORT_FAILURES_SQL, () => [orgA, SAME_IMPORT]],
];

describe("every tool query filters by company itself", () => {
	it.each(QUERIES)("%s", async (_name, sql, params) => {
		const withoutPolicies = await asOwner(sql, params());
		const [withPolicies] = await asConnector(orgA, [[sql, params()]]);

		expect(withoutPolicies.length).toBeGreaterThan(0);
		expect(withoutPolicies).toEqual((withPolicies as { rows: unknown[] }).rows);
	});
});
