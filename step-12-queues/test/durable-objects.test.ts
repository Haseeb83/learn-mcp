import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { tenantObjectName } from "../src/tenant.ts";
import { type Draft, DRAFT_TTL_MS, RATE_LIMIT, type UserState, userState } from "../src/user-state.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";
import { seedCompany } from "./seed.ts";

// The UserState Durable Object: one per user per company, holding a draft
// order and an exact rate-limit count.

type ToolResult = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

let rep: Connection;

beforeAll(async () => {
	rep = await connectNewUser("rep@drafts.test");
	await seedCompany(rep.orgId);
});

describe("naming", () => {
	it("names each object from the verified company and user", () => {
		expect(tenantObjectName({ orgId: "orgA", userId: "u1" })).toBe("org:orgA:user:u1");
	});

	it("gives the same user in two companies two separate objects", async () => {
		const sameUser = "user-in-two-companies";
		await userState({ orgId: "company-one", userId: sameUser }).addToDraft("Karachi Foods", [{ product: "Tea 950g", quantity: 1 }]);
		expect(await userState({ orgId: "company-two", userId: sameUser }).getDraft()).toBeNull();
		expect(await userState({ orgId: "company-one", userId: sameUser }).getDraft()).toMatchObject({ customer: "Karachi Foods" });
	});

	it("keeps a real user's draft in one company out of their other company", async () => {
		const other = await connectNewUser("two-hats@drafts.test");
		await seedCompany(other.orgId);
		await authForRequest(env).api.addMember({ body: { userId: other.userId, organizationId: rep.orgId, role: "member" } });
		const inRepsCompany = await connectExistingUser("two-hats@drafts.test", rep.orgId);
		expect(inRepsCompany.userId).toBe(other.userId);

		await callTool(other, "add_to_draft", { customer: "Quetta Fresh", items: [{ product: "Salt 800g", quantity: 3 }] });
		const view = await callTool(inRepsCompany, "view_draft", {});
		expect(view.structuredContent).toMatchObject({ customer: null, lines: [] });
	});
});

describe("the draft order", () => {
	it("builds over several calls, then submits to Neon and clears", async () => {
		await callTool(rep, "clear_draft", {});
		await callTool(rep, "add_to_draft", { items: [{ product: "basmati rice 5kg", quantity: 2 }] });
		await callTool(rep, "add_to_draft", { customer: "Karachi Foods", items: [{ product: "Ghee 1kg", quantity: 1 }] });
		const third = await callTool(rep, "add_to_draft", { items: [{ product: "Basmati Rice 5kg", quantity: 3 }] });
		expect(third.structuredContent).toMatchObject({
			customer: "Karachi Foods",
			lines: [
				{ product: "Basmati Rice 5kg", quantity: 5 },
				{ product: "Ghee 1kg", quantity: 1 },
			],
		});

		const submitted = await callTool(rep, "submit_draft", { ordered_on: "2026-12-31" });
		expect(submitted.isError).toBeFalsy();
		const order = submitted.structuredContent as { order_ref: string; total: number };
		expect(order.total).toBe(5 * 2450 + 780);
		expect((await callTool(rep, "get_order", { order_ref: order.order_ref })).isError).toBeFalsy();
		expect((await callTool(rep, "view_draft", {})).structuredContent).toMatchObject({ customer: null, lines: [] });
	});

	it("keeps the draft when submitting fails, and refuses names it can't find", async () => {
		await callTool(rep, "clear_draft", {});
		const unknown = await callTool(rep, "add_to_draft", { items: [{ product: "Gold Bars", quantity: 1 }] });
		expect(unknown.isError).toBe(true);
		expect(unknown.content[0]!.text).toContain("Nothing was added");

		await callTool(rep, "add_to_draft", { items: [{ product: "Tea 950g", quantity: 2 }] });
		const noCustomer = await callTool(rep, "submit_draft", {});
		expect(noCustomer.isError).toBe(true);
		expect((await callTool(rep, "view_draft", {})).structuredContent).toMatchObject({ lines: [{ product: "Tea 950g", quantity: 2 }] });
	});

	it("is cleared by the alarm once untouched for a day, and kept if touched since", async () => {
		const tenant = { orgId: "alarm-company", userId: "alarm-user" };
		const stub = userState(tenant);
		await stub.addToDraft("Karachi Foods", [{ product: "Tea 950g", quantity: 1 }]);

		// Touched recently: the alarm re-arms and keeps it.
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await stub.getDraft()).not.toBeNull();

		// Pretend the last change was 25 hours ago, then fire the alarm.
		await runInDurableObject(stub, async (_instance: UserState, state) => {
			const draft = (await state.storage.get<Draft>("draft"))!;
			await state.storage.put("draft", { ...draft, updatedAt: new Date(Date.now() - DRAFT_TTL_MS - 3_600_000).toISOString() });
		});
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await stub.getDraft()).toBeNull();
	});
});

describe("the rate limit", () => {
	it("allows exactly 20 of 25 truly simultaneous calls, and says when to try again", async () => {
		const stub = userState({ orgId: "limit-company", userId: "limit-user" });
		const results = await Promise.all(Array.from({ length: 25 }, () => stub.takeRateLimit()));

		expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT.calls);
		const refused = results.filter((r) => !r.allowed);
		expect(refused).toHaveLength(5);
		for (const r of refused) expect(r.retryAfterSeconds).toBeGreaterThan(0);

		// A minute later the window has moved on.
		expect((await stub.takeRateLimit(Date.now() + RATE_LIMIT.windowMs + 1000)).allowed).toBe(true);
	});

	it("refuses a write tool past the limit with a recoverable error, and only for that user", async () => {
		const busy = await connectNewUser("busy@drafts.test");
		const calm = await connectNewUser("calm@drafts.test");
		const results = await Promise.all(Array.from({ length: RATE_LIMIT.calls + 3 }, () => callTool(busy, "clear_draft", {})));

		const refused = results.filter((r) => r.isError);
		expect(results.length - refused.length).toBe(RATE_LIMIT.calls);
		expect(refused[0]!.content[0]!.text).toMatch(/Too many changes.*Wait \d+ second/);
		// Reading isn't limited, and another user isn't affected.
		expect((await callTool(busy, "view_draft", {})).isError).toBeFalsy();
		expect((await callTool(calm, "clear_draft", {})).isError).toBeFalsy();
	});
});
