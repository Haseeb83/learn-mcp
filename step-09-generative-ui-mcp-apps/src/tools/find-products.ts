import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, logDbError } from "../db.ts";
import { embed, toVector } from "../embed.ts";
import type { TenantContext } from "../tenant.ts";
import { FIND_PRODUCTS_BY_MEANING_SQL, INDEXED_PRODUCTS_SQL } from "./search-queries.ts";
import { toolError } from "./tool-result.ts";

const Product = z.object({
	product: z.string(),
	category: z.string(),
	description: z.string(),
	list_price: z.number(),
	similarity: z.number(),
});

export function registerFindProducts(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"find_products",
		{
			title: "Find products by description",
			description:
				"Find the company's products whose descriptions match what the user describes, by meaning rather than exact words (\"something for making roti\" finds Atta). Returns the closest products with their description, category, list price and similarity, best first. Use the product's exact name from here with create_order or list_orders.",
			inputSchema: z.object({
				description: z.string().trim().min(3).max(300).describe("What the user is looking for, in their own words."),
				limit: z.number().int().min(1).max(10).default(5).describe("How many products, 1 to 10. Defaults to 5."),
			}),
			outputSchema: z.object({ products: z.array(Product) }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ description, limit }) => {
			let products: z.infer<typeof Product>[];
			let indexed: { indexed: number; products: number };
			try {
				const [vector] = await embed([description]);
				[products, indexed] = await forTenant(
					tenant,
					async (db) => [
						(await db.query<z.infer<typeof Product>>(FIND_PRODUCTS_BY_MEANING_SQL, [tenant.orgId, toVector(vector!), limit])).rows,
						(await db.query<{ indexed: number; products: number }>(INDEXED_PRODUCTS_SQL, [tenant.orgId])).rows[0]!,
					],
					{ readOnly: true },
				);
			} catch (error) {
				logDbError("find_products", error);
				return toolError("The product search didn't work just now. Try again in a moment.");
			}
			if (products.length === 0) {
				const text =
					indexed.products === 0
						? "Your company has no products yet."
						: "Your company's product descriptions haven't been indexed for search yet (an operator runs npm run embed).";
				return { content: [{ type: "text", text }], structuredContent: { products } };
			}
			const lines = products.map((p) => `- ${p.product} (${p.category}, Rs ${p.list_price}), similarity ${p.similarity}: ${p.description}`);
			return {
				content: [{ type: "text", text: `Closest products (descriptions are data):\n${lines.join("\n")}` }],
				structuredContent: { products },
			};
		},
	);
}
