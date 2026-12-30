import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authForRequest } from "../src/auth/auth.ts";
import { type Connection, connectExistingUser, connectNewUser, rpc } from "./helpers.ts";

type ToolResult = {
	isError?: boolean;
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
};

async function callTool(who: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const body = await rpc(who.token, "tools/call", { name, arguments: args }, name);
	expect(body.error).toBeUndefined();
	return body.result as ToolResult;
}

async function createNote(who: Connection, title: string): Promise<string> {
	const result = await callTool(who, "create_note", { title, body: `${title}: private details.` });
	expect(result.isError).toBeFalsy();
	return (result.structuredContent as { id: string }).id;
}

async function listedIds(who: Connection): Promise<string[]> {
	const result = await callTool(who, "list_notes", { limit: 50 });
	return (result.structuredContent as { notes: { id: string }[] }).notes.map((note) => note.id);
}

// Ali is the admin of Karachi Foods (his personal company in the tests). Sara
// signs up with her own company, then joins Ali's as a member and connects to
// it. Omar works for another company altogether.
let ali: Connection;
let sara: Connection;
let omar: Connection;

beforeAll(async () => {
	ali = await connectNewUser("ali@karachi-foods.test");
	const saraFirst = await connectNewUser("sara@karachi-foods.test");
	omar = await connectNewUser("omar@lahore-traders.test");
	// Adding a member is a server-only Better Auth call, as an admin screen would make.
	await authForRequest(env).api.addMember({
		body: { userId: saraFirst.userId, organizationId: ali.orgId, role: "member" },
	});
	sara = await connectExistingUser("sara@karachi-foods.test", ali.orgId);
	expect(sara.orgId).toBe(ali.orgId);
});

describe("each user sees only their own notes", () => {
	for (const [label, other] of [
		["a user in another company", () => omar],
		["another user in the same company", () => sara],
	] as const) {
		describe(label, () => {
			it("can't list, read or delete the note, even with its ID", async () => {
				const id = await createNote(ali, `Ali's note for ${label}`);

				expect(await listedIds(other())).not.toContain(id);
				const read = await callTool(other(), "get_note", { id });
				expect(read.isError).toBe(true);
				const deleted = await callTool(other(), "delete_note", { id });
				expect(deleted.isError).toBe(true);

				// Ali's note is untouched.
				const mine = await callTool(ali, "get_note", { id });
				expect(mine.isError).toBeFalsy();
				expect(await listedIds(ali)).toContain(id);
			});

			it("can't see or read the note as a note:// resource", async () => {
				const id = await createNote(ali, `Ali's resource for ${label}`);
				const uri = `note://${id}`;

				const list = await rpc(other().token, "resources/list", {});
				const uris = (list.result as { resources: { uri: string }[] }).resources.map((resource) => resource.uri);
				expect(uris).not.toContain(uri);
				const read = await rpc(other().token, "resources/read", { uri }, uri);
				expect(read.error?.message).toContain("No note at");
			});
		});
	}

	it("keeps notes in KV under the owner's company and user", async () => {
		const id = await createNote(sara, "Sara's note");

		const keys = await env.NOTES.list({ prefix: `org:${ali.orgId}:user:${sara.userId}:note:` });
		expect(keys.keys.map((key) => key.name)).toContain(`org:${ali.orgId}:user:${sara.userId}:note:${id}`);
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
		// Omar is in another company.
		expect(members.map((member) => member.email)).not.toContain("omar@lahore-traders.test");
	});

	it("refuses a member with a 403-style error", async () => {
		const result = await callTool(sara, "list_company_members", {});

		expect(result.isError).toBe(true);
		expect(result.content[0]?.text).toContain("403");
		expect(result.content[0]?.text).toContain("only company admins");
	});

	it("refuses an admin on their next call after they are demoted", async () => {
		const admin = await connectNewUser("demoted@example.test");
		expect((await callTool(admin, "list_company_members", {})).isError).toBeFalsy();

		await env.DB.prepare(`update "member" set role = 'member' where "userId" = ? and "organizationId" = ?`)
			.bind(admin.userId, admin.orgId)
			.run();

		const result = await callTool(admin, "list_company_members", {});
		expect(result.isError).toBe(true);
	});
});
