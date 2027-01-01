import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";
import { seedCompany } from "./seed.ts";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};
type Rows = Record<string, string | number | null>[];

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function rows(who: Connection, name: string, args: Record<string, unknown>, key = "rows"): Promise<Rows> {
	const result = await callTool(who, name, args);
	expect(result.isError).toBeFalsy();
	return (result.structuredContent as Record<string, Rows>)[key]!;
}

// Ali is the admin of his company, which has a year of sales. Sara joins Ali's
// company as a member. Omar has a company of his own, with no sales yet.
let ali: Connection;
let sara: Connection;
let omar: Connection;

beforeAll(async () => {
	ali = await connectNewUser("ali@karachi-foods.test");
	await seedCompany(ali.orgId);
	const saraFirst = await connectNewUser("sara@karachi-foods.test");
	omar = await connectNewUser("omar@lahore-traders.test");
	await authForRequest(env).api.addMember({
		body: { userId: saraFirst.userId, organizationId: ali.orgId, role: "member" },
	});
	sara = await connectExistingUser("sara@karachi-foods.test", ali.orgId);
});

describe("each company sees only its own sales", () => {
	it("gives another company's user nothing from Ali's sales", async () => {
		expect(await rows(omar, "answer_business_question", { question: "best_customers", limit: 20 })).toEqual([]);
		expect(await rows(omar, "answer_business_question", { question: "monthly_revenue" })).toEqual([]);
		expect(await rows(omar, "compare_designs", { question: "customer_cities" }, "flat")).toEqual([]);
		const [totals] = await rows(omar, "answer_business_question", { question: "average_order_value" });
		expect(totals).toEqual({ orders: 0, revenue: 0, average_order_value: 0 });
	});

	it("gives everyone in Ali's company the same company figures", async () => {
		const forAli = await rows(ali, "answer_business_question", { question: "best_customers", limit: 20 });
		const forSara = await rows(sara, "answer_business_question", { question: "best_customers", limit: 20 });

		expect(forAli).toHaveLength(8);
		expect(forSara).toEqual(forAli);
	});

	it("keeps a second company's data apart even when both have the same demo customers", async () => {
		await seedCompany(omar.orgId);
		const [aliTotals] = await rows(ali, "answer_business_question", { question: "average_order_value" });
		const [omarTotals] = await rows(omar, "answer_business_question", { question: "average_order_value" });

		// Each company sees its own 241 orders, never the 482 the two have together.
		expect(aliTotals!.orders).toBe(241);
		expect(omarTotals!.orders).toBe(241);
	});
});

describe("list_company_members is admin-only", () => {
	it("lists the company's members for an admin", async () => {
		const result = await callTool(ali, "list_company_members", {});

		expect(result.isError).toBeFalsy();
		const { members, total } = result.structuredContent as { members: { email: string; role: string }[]; total: number };
		expect(total).toBe(2);
		expect(members).toContainEqual(expect.objectContaining({ email: "ali@karachi-foods.test", role: "admin" }));
		expect(members).toContainEqual(expect.objectContaining({ email: "sara@karachi-foods.test", role: "member" }));
		expect(members.map((member) => member.email)).not.toContain("omar@lahore-traders.test");
	});

	it("refuses a member with a 403-style error", async () => {
		const result = await callTool(sara, "list_company_members", {});

		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("403");
	});

	it("refuses an admin on their next call after they are demoted", async () => {
		const admin = await connectNewUser("demoted@example.test");
		expect((await callTool(admin, "list_company_members", {})).isError).toBeFalsy();

		await env.DB.prepare(`update "member" set role = 'member' where "userId" = ? and "organizationId" = ?`)
			.bind(admin.userId, admin.orgId)
			.run();

		expect((await callTool(admin, "list_company_members", {})).isError).toBe(true);
	});
});
