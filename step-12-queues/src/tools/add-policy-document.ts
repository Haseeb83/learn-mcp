import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import { embed, toVector } from "../embed.ts";
import { MAX_RULES, splitPolicy } from "../policy-text.ts";
import { checkRateLimit } from "../rate-limit.ts";
import type { TenantContext } from "../tenant.ts";
import { DELETE_DOCUMENT_SQL, DOCUMENT_VERSION_SQL, INSERT_DOCUMENT_SQL, INSERT_PASSAGES_SQL } from "./search-queries.ts";
import { toolError } from "./tool-result.ts";

const MAX_DOCUMENT_LENGTH = 20_000;

export function registerAddPolicyDocument(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a sales policy",
			description: `Add a sales policy document for the company, or replace the existing one with the same name, so search_sales_policy can find its rules. The text must be numbered rules, one per line ("1. ...", "2. ..."), optionally under a "# Title" line, at most ${MAX_RULES} rules. Only company admins may. Replacing a document removes its old rules. Confirm with the user before replacing.`,
			inputSchema: z.object({
				document: z
					.string()
					.trim()
					.toLowerCase()
					.regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use a short name of lowercase words and dashes, such as "discounts" or "delivery-charges".')
					.max(60)
					.describe('The document\'s short name, used in citations, such as "discounts".'),
				text: z
					.string()
					.min(3)
					.max(MAX_DOCUMENT_LENGTH, `A document can be at most ${MAX_DOCUMENT_LENGTH.toLocaleString("en")} characters. Split it into several documents.`)
					.describe("The policy: numbered rules, one per line."),
			}),
			outputSchema: z.object({ document: z.string(), title: z.string(), version: z.number().int(), rules: z.number().int() }),
			// Replaces the previous version of the document: its old rules are gone.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
		},
		async ({ document, text }) => {
			const limited = await checkRateLimit(tenant);
			if (limited) return limited;
			if (tenant.role !== "admin") {
				return toolError(
					`403 Forbidden: only company admins can add or change sales policies, and your role in this company is ${tenant.role}. Ask an admin of your company.`,
				);
			}
			let policy;
			try {
				policy = splitPolicy(text, document);
			} catch (error) {
				return toolError(`${(error as Error).message} Nothing was saved.`);
			}
			try {
				// Embed first: the model call can be slow, and needs no transaction open.
				const vectors = await embed(policy.passages.map((passage) => passage.content));
				const version = await forTenant(tenant, async (db) => {
					const previous = (await db.query<{ version: number }>(DOCUMENT_VERSION_SQL, [tenant.orgId, document])).rows[0]?.version ?? 0;
					// One transaction: the old version and its rules go, and the new ones
					// arrive, together. A search never sees half a document.
					await db.query(DELETE_DOCUMENT_SQL, [tenant.orgId, document]);
					await db.query(INSERT_DOCUMENT_SQL, [tenant.orgId, document, policy.title, previous + 1, tenant.userId]);
					await db.query(INSERT_PASSAGES_SQL, [
						tenant.orgId,
						document,
						policy.passages.map((passage) => passage.line),
						policy.passages.map((passage) => passage.content),
						vectors.map(toVector),
					]);
					return previous + 1;
				});
				const replaced = version > 1 ? ` It replaces version ${version - 1}.` : "";
				return {
					content: [{ type: "text", text: `Saved "${policy.title}" (${document}, version ${version}) with ${policy.passages.length} rules.${replaced}` }],
					structuredContent: { document, title: policy.title, version, rules: policy.passages.length },
				};
			} catch (error) {
				logDbError("add_policy_document", error);
				return toolError("The document wasn't saved: the search index didn't answer. Nothing changed; try again in a moment.");
			}
		},
	);
}
