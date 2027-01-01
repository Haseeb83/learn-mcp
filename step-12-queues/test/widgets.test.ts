import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";
import { asOwner, seedCompany } from "./seed.ts";

// MCP Apps widgets: each tool names a ui:// resource, the resource is a
// self-contained HTML page the host renders, and every tool a widget calls is
// checked exactly like a call from the model.

const MCP_APP_MIME = "text/html;profile=mcp-app";

let a: Connection;
let b: Connection;

type Tool = { name: string; _meta?: { ui?: { resourceUri?: string } } };
type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

beforeAll(async () => {
	a = await connectNewUser("admin@widgets-a.test");
	b = await connectNewUser("admin@widgets-b.test");
	await seedCompany(a.orgId);
	await seedCompany(b.orgId);
	await asOwner("update customers set name = name || ' (B)' where org_id = $1", [b.orgId]);
});

describe("tools name their widgets", () => {
	it("links the table, the chart and the form to ui:// resources that exist", async () => {
		const tools = ((await rpc(a.token, "tools/list", {})).result as { tools: Tool[] }).tools;
		const linked = Object.fromEntries(tools.filter((tool) => tool._meta?.ui?.resourceUri).map((tool) => [tool.name, tool._meta!.ui!.resourceUri]));
		expect(linked).toEqual({
			list_orders: "ui://stockroom/orders-table.html",
			get_sales_summary: "ui://stockroom/sales-chart.html",
			open_order_form: "ui://stockroom/order-form.html",
		});

		const resources = ((await rpc(a.token, "resources/list", {})).result as { resources: { uri: string; mimeType: string }[] }).resources;
		for (const uri of Object.values(linked)) {
			expect(resources).toContainEqual(expect.objectContaining({ uri, mimeType: MCP_APP_MIME }));
		}
	});
});

describe("each widget", () => {
	it.each(["orders-table", "sales-chart", "order-form"])("%s is one self-contained HTML page", async (name) => {
		const uri = `ui://stockroom/${name}.html`;
		const body = await rpc(a.token, "resources/read", { uri }, uri);
		const [content] = (body.result as { contents: { uri: string; mimeType: string; text: string }[] }).contents;

		expect(content).toMatchObject({ uri, mimeType: MCP_APP_MIME });
		expect(content!.text).toMatch(/^<!doctype html>/i);
		expect(content!.text).toContain('<div id="root"></div>');
		// The iframe's security policy blocks other origins: nothing may be loaded from outside.
		expect(content!.text).not.toMatch(/<script[^>]+src=/i);
		expect(content!.text).not.toMatch(/<link[^>]+href=["']https?:/i);
		// Small enough to send with every connection: well under a megabyte.
		expect(content!.text.length).toBeLessThan(1_000_000);
	});
});

describe("tenant isolation in widgets", () => {
	it("the order form offers only the caller's own customers and products", async () => {
		const result = await callTool(a, "open_order_form", {});
		const form = result.structuredContent as { customers: { name: string }[]; products: { name: string }[] };

		expect(form.customers).toHaveLength(8);
		expect(form.products).toHaveLength(10);
		expect(JSON.stringify(form)).not.toContain("(B)");
	});

	it("a widget's create_order call is checked like any other: company from the token, current membership", async () => {
		// The form only offers company A's customers, but a tampered widget could
		// send anything. Company B's customer is simply not found for company A.
		const tampered = await callTool(a, "create_order", { customer: "Karachi Foods (B)", items: [{ product: "Tea 950g", quantity: 1 }] });
		expect(tampered.isError).toBe(true);
		expect(tampered.content[0]!.text).toContain("No customer called");

		// And a member removed while the form was open can't submit it.
		const first = await connectNewUser("clerk@widgets-a.test");
		await authForRequest(env).api.addMember({ body: { userId: first.userId, organizationId: a.orgId, role: "member" } });
		const clerk = await connectExistingUser("clerk@widgets-a.test", a.orgId);
		expect((await callTool(clerk, "open_order_form", {})).isError).toBeFalsy();
		await env.DB.prepare(`delete from "member" where "userId" = ? and "organizationId" = ?`).bind(clerk.userId, a.orgId).run();
		const response = await rpc(clerk.token, "tools/list", {}).catch((error: Error) => error);
		expect(response).toBeInstanceOf(Error); // rpc() expects 200; the server answers 403
	});

	it("the table and the chart show only the caller's data", async () => {
		const table = await callTool(a, "list_orders", { limit: 50 });
		const chart = await callTool(a, "get_sales_summary", { by: "customer", limit: 50 });
		expect(JSON.stringify(table.structuredContent)).not.toContain("(B)");
		expect(JSON.stringify(chart.structuredContent)).not.toContain("(B)");
		expect(JSON.stringify(chart.structuredContent)).toContain("Karachi Foods");
	});
});
