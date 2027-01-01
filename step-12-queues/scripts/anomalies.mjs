// Shows the flat sheet's problems with queries, and that the normalized tables
// don't have them. Read-only: it runs everything in a transaction it rolls back.
//
//   npm run db:anomalies          against DATABASE_URL in .dev.vars (this step's branch)

import pg from "pg";

const checks = [
	[
		"1NF: cells holding several products",
		`select order_ref, product, quantity from staging.flat_sales
		 where org_id = 'demo' and product like '%;%' order by order_ref limit 3`,
	],
	[
		"Update anomaly: one customer, two cities in the flat sheet",
		`select customer_name, customer_city, count(*) as rows, to_char(min(order_date), 'YYYY-MM-DD') as first, to_char(max(order_date), 'YYYY-MM-DD') as last
		 from staging.flat_sales where org_id = 'demo' and customer_email = 'hello@margallagrocers.pk'
		 group by customer_name, customer_city order by first`,
	],
	[
		"Update anomaly: one product, two category spellings",
		`select category, count(*) as rows from staging.sales_1nf
		 where org_id = 'demo' and product = 'Tea 950g' group by category`,
	],
	[
		"Delete anomaly: Salt exists only on one order",
		`select order_ref, product, category, unit_price from staging.flat_sales
		 where org_id = 'demo' and product like '%Salt%'`,
	],
	[
		"Insert anomaly: a new product with no sale yet has nowhere to go (every flat row needs an order)",
		`select column_name from information_schema.columns
		 where table_schema = 'staging' and table_name = 'flat_sales' and is_nullable = 'NO' and column_name like 'order%'`,
	],
	[
		"After 3NF: the customer has one city",
		`select name, city from customers where org_id = 'demo' and email = 'hello@margallagrocers.pk'`,
	],
	[
		"After 3NF: Tea has one category",
		`select p.name, c.name as category from products p join categories c using (org_id, category_id)
		 where p.org_id = 'demo' and p.name = 'Tea 950g'`,
	],
	[
		"A copy on purpose: Cooking Oil sold at two prices, list price is today's",
		`select p.list_price, i.unit_price, count(*) as lines from order_items i join products p using (org_id, product_id)
		 where i.org_id = 'demo' and p.name = 'Cooking Oil 5L' group by 1, 2 order by 2`,
	],
	[
		"Row counts: flat rows, 1NF rows, normalized tables",
		`select (select count(*) from staging.flat_sales where org_id = 'demo') as flat_rows,
		        (select count(*) from staging.sales_1nf where org_id = 'demo') as rows_1nf,
		        (select count(*) from customers where org_id = 'demo') as customers,
		        (select count(*) from products where org_id = 'demo') as products,
		        (select count(*) from categories where org_id = 'demo') as categories,
		        (select count(*) from orders where org_id = 'demo') as orders,
		        (select count(*) from order_items where org_id = 'demo') as order_items`,
	],
];

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error(`Postgres connection error: ${error.message}`));
await client.connect();
try {
	await client.query("begin read only");
	// The demo company only: row-level security (0007) shows each company its own rows.
	await client.query("select set_config('app.tenant_id', 'demo', true)");
	for (const [title, sql] of checks) {
		const { rows } = await client.query(sql);
		console.log(`\n## ${title}`);
		console.table(rows);
	}
} finally {
	await client.query("rollback");
	await client.end();
}
