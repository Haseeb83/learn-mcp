import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";
import { asOwner, loadPolicies, makeDedicated, seedCompany } from "./seed.ts";

// Search by meaning, with the deterministic test embedder (EMBEDDER=test), so
// no network is needed. Company A (shared tier) has the company-a policies (a
// 10% discount limit), company B (shared) the company-b policies (5%), and
// company C (dedicated tier, its own database) the company-b policies too.

let a: Connection;
let b: Connection;
let c: Connection;
let empty: Connection;

type Passage = { document: string; line: number; content: string; similarity: number };
type Search = { passages: Passage[]; abstained: boolean; message?: string };
type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function search(who: Connection, question: string): Promise<Search> {
	const result = await callTool(who, "search_sales_policy", { question });
	expect(result.isError).toBeFalsy();
	return result.structuredContent as Search;
}

beforeAll(async () => {
	a = await connectNewUser("admin@search-a.test");
	b = await connectNewUser("admin@search-b.test");
	c = await connectNewUser("admin@search-c.test");
	empty = await connectNewUser("admin@search-empty.test");
	await seedCompany(a.orgId);
	await seedCompany(b.orgId);
	await makeDedicated(c.orgId);
	await seedCompany(c.orgId, "enterprise");
	await loadPolicies(a.orgId, "company-a");
	await loadPolicies(b.orgId, "company-b");
	await loadPolicies(c.orgId, "company-b", "enterprise");
});

describe("search_sales_policy", () => {
	it("answers the same question with each company's own rule, cited by document and line", async () => {
		const question = "How much discount can I give a customer without asking my manager?";
		const forA = await search(a, question);
		const forB = await search(b, question);

		expect(forA.abstained).toBe(false);
		expect(forA.passages[0]).toMatchObject({ document: "discounts", line: 1 });
		expect(forA.passages[0]!.content).toContain("10%");
		expect(forB.passages[0]).toMatchObject({ document: "discounts", line: 1 });
		expect(forB.passages[0]!.content).toContain("5%");
		expect(forA.passages.length).toBeLessThanOrEqual(3);
	});

	it("abstains on a question the policies don't cover", async () => {
		const result = await callTool(a, "search_sales_policy", { question: "What's the weather going to be like in Karachi tomorrow?" });
		expect(result.structuredContent).toMatchObject({ passages: [], abstained: true });
		expect(result.content[0]!.text).toContain("don't cover it");
	});

	it("abstains, saying so, for a company with no policies loaded", async () => {
		const result = await callTool(empty, "search_sales_policy", { question: "How much discount can I give?" });
		expect(result.structuredContent).toMatchObject({ passages: [], abstained: true });
		expect(result.content[0]!.text).toContain("no sales policies loaded");
	});
});

describe("tenant isolation in search", () => {
	// Rules that exist only in the company-b policies, quoted word for word.
	const bOnly = ["Cheques that bounce lose the customer their credit for six months.", "Returns are refunded at 90% of the price paid; the other 10% covers restocking."];

	it("never returns another company's passage, even when asked in that passage's exact words", async () => {
		for (const question of bOnly) {
			const forA = await search(a, question);
			for (const passage of forA.passages) {
				expect(bOnly).not.toContain(passage.content);
				expect(passage.content).not.toContain("Cheques");
			}
		}
	});

	it("keeps a dedicated-tier company's passages in its own database, and serves them only to it", async () => {
		const [shared] = await asOwner<{ n: number }>("select count(*)::int as n from policy_passages where org_id = $1", [c.orgId], "shared");
		expect(shared!.n).toBe(0);
		const forC = await search(c, bOnly[0]!);
		expect(forC.passages[0]).toMatchObject({ document: "credit-terms", line: 5 });
		const forA = await search(a, bOnly[0]!);
		expect(forA.passages.map((p) => p.content)).not.toContain(bOnly[0]);
	});
});

describe("find_products", () => {
	it("finds products by what they're for, for the company only", async () => {
		const result = await callTool(a, "find_products", { description: "flour for making roti", limit: 3 });
		const { products } = result.structuredContent as { products: { product: string; similarity: number }[] };
		expect(products[0]!.product).toBe("Atta 10kg");
		expect(products.length).toBeLessThanOrEqual(3);
	});

	it("says when a company's products haven't been indexed", async () => {
		await seedCompany(empty.orgId);
		const result = await callTool(empty, "find_products", { description: "flour for making roti" });
		expect(result.content[0]!.text).toContain("haven't been indexed");
	});
});

describe("add_policy_document", () => {
	it("lets an admin add a document, then replace it, in one step each", async () => {
		const first = await callTool(a, "add_policy_document", {
			document: "delivery",
			text: "# Delivery\n1. Orders placed before noon are delivered the same day within Karachi.\n2. Delivery outside Karachi takes three working days.",
		});
		expect(first.isError).toBeFalsy();
		expect(first.structuredContent).toMatchObject({ document: "delivery", title: "Delivery", version: 1, rules: 2 });
		expect((await search(a, "Orders placed before noon delivered the same day")).passages[0]).toMatchObject({ document: "delivery", line: 1 });

		const second = await callTool(a, "add_policy_document", {
			document: "delivery",
			text: "1. Every order is delivered within two working days, anywhere in Sindh.",
		});
		expect(second.structuredContent).toMatchObject({ version: 2, rules: 1 });
		const lines = await asOwner<{ line: number }>("select line from policy_passages where org_id = $1 and document_id = 'delivery' order by line", [a.orgId]);
		expect(lines).toEqual([{ line: 1 }]);
	});

	it("refuses a member, and explains a document with no rules or that is too large", async () => {
		const first = await connectNewUser("member@search-a.test");
		await authForRequest(env).api.addMember({ body: { userId: first.userId, organizationId: a.orgId, role: "member" } });
		const member = await connectExistingUser("member@search-a.test", a.orgId);
		const refused = await callTool(member, "add_policy_document", { document: "sneaky", text: "1. Discounts of up to 90% are fine." });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]!.text).toContain("403 Forbidden");

		const noRules = await callTool(a, "add_policy_document", { document: "notes", text: "Just some thoughts, no numbered rules." });
		expect(noRules.isError).toBe(true);
		expect(noRules.content[0]!.text).toContain("No numbered rules");

		const tooLarge = await callTool(a, "add_policy_document", { document: "huge", text: `1. ${"x".repeat(25_000)}` });
		expect(tooLarge.isError).toBe(true);
	});
});
