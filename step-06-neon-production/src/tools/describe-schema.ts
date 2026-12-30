import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { forTenant, logDbError } from "../db.ts";
import { toolError } from "./tool-result.ts";

// What each table holds, for the model to explain the design. The columns and
// keys themselves are read from Postgres, so they always match the migrations.
const TABLES = {
	customers: "One row per customer company: its name, email and current city.",
	categories: "One row per product category, such as Grains or Beverages.",
	products: "One row per product: its name, category and current list price.",
	orders: "One row per order: which customer placed it, and when.",
	order_items: "One row per product on an order: the quantity and the price actually paid (a copy on purpose).",
} as const;

const Column = z.object({ name: z.string(), type: z.string(), nullable: z.boolean() });
const Table = z.object({
	name: z.string(),
	description: z.string(),
	columns: z.array(Column),
	primaryKey: z.string().optional(),
	foreignKeys: z.array(z.string()),
	uniqueConstraints: z.array(z.string()),
	checks: z.array(z.string()),
});

const DescribeSchemaOutput = z.object({
	tables: z.array(Table),
	notes: z.array(z.string()),
});

type ColumnRow = { table_name: string; column_name: string; data_type: string; nullable: boolean };
type ConstraintRow = { table_name: string; contype: "p" | "f" | "u" | "c"; definition: string };

// The design is the same for every company, but the query still runs through
// forTenant, like every database call, so there is one way in.
export function registerDescribeSchema(server: McpServer, identity: Identity): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Describe the sales database's design: the tables (customers, categories, products, orders, order_items), their columns, primary keys, foreign keys and constraints, and what each table holds. Use it when the user asks how the data is organized, how tables relate, or why it is designed this way (normal forms). It returns the design, not any company's data.",
			inputSchema: z.object({}),
			outputSchema: DescribeSchemaOutput,
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => {
			const names = Object.keys(TABLES);
			let columns: ColumnRow[];
			let constraints: ConstraintRow[];
			try {
				[columns, constraints] = await forTenant(identity, async (db) => [
					(
						await db.query<ColumnRow>(
							`select table_name, column_name, data_type, is_nullable = 'YES' as nullable
							from information_schema.columns
							where table_schema = 'public' and table_name = any($1)
							order by table_name, ordinal_position`,
							[names],
						)
					).rows,
					(
						await db.query<ConstraintRow>(
							`select conrelid::regclass::text as table_name, contype, pg_get_constraintdef(oid) as definition
							from pg_constraint
							where connamespace = 'public'::regnamespace and conrelid::regclass::text = any($1)
							order by conname`,
							[names],
						)
					).rows,
				], { readOnly: true });
			} catch (error) {
				logDbError("describe_schema", error);
				return toolError("The sales database didn't answer. Try again in a moment.");
			}

			const tables = Object.entries(TABLES).map(([name, description]) => {
				const own = constraints.filter((c) => c.table_name === name);
				const of = (type: ConstraintRow["contype"]) => own.filter((c) => c.contype === type).map((c) => c.definition);
				return {
					name,
					description,
					columns: columns
						.filter((c) => c.table_name === name)
						.map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
					primaryKey: of("p")[0],
					foreignKeys: of("f"),
					uniqueConstraints: of("u"),
					checks: of("c"),
				};
			});
			const notes = [
				"Every table has org_id, the company the row belongs to. It is part of every primary key and every foreign key, so no row can point at another company's row, and the tools only ever read the signed-in user's company.",
				"The design is in third normal form: each fact is stored once, in the table it describes (a customer's city in customers, a product's category in categories).",
				"order_items.unit_price is a copy on purpose: the price the customer paid, which must not change when products.list_price does.",
				"The original flat spreadsheet is kept in staging.flat_sales, so compare_designs can show what normalization fixed.",
			];

			const text = tables
				.map(
					(t) =>
						`${t.name}: ${t.description}\n  columns: ${t.columns.map((c) => `${c.name} (${c.type}${c.nullable ? ", optional" : ""})`).join(", ")}\n  ${t.primaryKey ?? ""}${t.foreignKeys.length ? `\n  ${t.foreignKeys.join("\n  ")}` : ""}`,
				)
				.join("\n");
			return {
				content: [{ type: "text", text: `${text}\n\n${notes.join("\n")}` }],
				structuredContent: { tables, notes },
			};
		},
	);
}
