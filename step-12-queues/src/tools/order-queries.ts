// The fixed SQL behind list_orders, get_sales_summary and create_order. Every
// query names the company itself ($1 = org_id) even though row-level security
// already limits each transaction to one company: the filter is what the query
// means, and RLS is the net under it. test/query-check.test.ts runs each read
// query with and without RLS to prove the filter is there.
//
// Optional filters are written as ($n::type is null or ...), so each query is
// one fixed string whatever the model asks for.

const REVENUE = "round(sum(i.quantity * i.unit_price), 2)::float8";

// $1 company, $2 from date, $3 to date, $4 customer name or email, $5 product
// name, $6 + $7 cursor (the last row's date and order_id), $8 page size + 1.
// Newest first; the cursor continues after the last row of the previous page.
export const LIST_ORDERS_SQL = `
	select o.order_id::text as order_id, o.order_ref, to_char(o.ordered_on, 'YYYY-MM-DD') as ordered_on,
		cu.name as customer, cu.city, count(*)::int as lines, ${REVENUE} as total
	from orders o
	join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
	join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
	where o.org_id = $1
		and ($2::date is null or o.ordered_on >= $2::date)
		and ($3::date is null or o.ordered_on <= $3::date)
		and ($4::text is null or lower(cu.name) = lower($4::text) or lower(cu.email) = lower($4::text))
		and ($5::text is null or exists (
			select 1 from order_items fi
			join products fp on fp.org_id = fi.org_id and fp.product_id = fi.product_id
			where fi.org_id = o.org_id and fi.order_id = o.order_id and lower(fp.name) = lower($5::text)))
		and ($6::date is null or (o.ordered_on, o.order_id) < ($6::date, $7::bigint))
	group by o.order_id, o.order_ref, o.ordered_on, cu.name, cu.city
	order by o.ordered_on desc, o.order_id desc
	limit $8`;

// Totals for get_sales_summary. $1 company, $2 from date, $3 to date, $4 rows.
const RANGE = "o.org_id = $1 and ($2::date is null or o.ordered_on >= $2::date) and ($3::date is null or o.ordered_on <= $3::date)";

export const SUMMARY_SQL = {
	month: `select to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') as month,
			count(distinct o.order_id)::int as orders, sum(i.quantity)::int as units, ${REVENUE} as revenue
		from orders o
		join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
		where ${RANGE}
		group by 1 order by 1 limit $4`,
	product: `select p.name as product, c.name as category,
			count(distinct o.order_id)::int as orders, sum(i.quantity)::int as units, ${REVENUE} as revenue
		from orders o
		join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
		join products p on p.org_id = i.org_id and p.product_id = i.product_id
		join categories c on c.org_id = p.org_id and c.category_id = p.category_id
		where ${RANGE}
		group by p.product_id, p.name, c.name order by revenue desc, product limit $4`,
	customer: `select cu.name as customer, cu.city,
			count(distinct o.order_id)::int as orders, sum(i.quantity)::int as units, ${REVENUE} as revenue
		from orders o
		join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
		join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
		where ${RANGE}
		group by cu.customer_id, cu.name, cu.city order by revenue desc, customer limit $4`,
} as const;

// The whole range in one row. $1 company, $2 from date, $3 to date.
export const SUMMARY_TOTALS_SQL = `
	select count(distinct o.order_id)::int as orders, coalesce(sum(i.quantity), 0)::int as units,
		coalesce(${REVENUE}, 0)::float8 as revenue
	from orders o
	join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
	where o.org_id = $1 and ($2::date is null or o.ordered_on >= $2::date) and ($3::date is null or o.ordered_on <= $3::date)`;

// create_order, in order, inside one transaction.

// $1 company, $2 customer name or email.
export const FIND_CUSTOMER_SQL = `
	select customer_id::text as customer_id, name from customers
	where org_id = $1 and (lower(name) = lower($2) or lower(email) = lower($2))
	limit 2`;

// $1 company, $2 product names (lowercase). list_price becomes each line's unit_price.
export const FIND_PRODUCTS_SQL = `
	select product_id::text as product_id, name, list_price::float8 as list_price from products
	where org_id = $1 and lower(name) = any($2::text[])`;

// One order at a time per company while the next number is worked out, so two
// orders created at the same moment can't get the same reference. The lock is
// released when the transaction ends. $1 company.
export const LOCK_ORDER_NUMBERS_SQL = "select pg_advisory_xact_lock(hashtextextended('orders:' || $1, 0))";

// The next SO-<year>-<number> for the year of the order. $1 company, $2 order date.
export const NEXT_ORDER_REF_SQL = `
	with next as (
		select (coalesce(max(substring(order_ref from '(\\d+)$')::int), 0) + 1)::text as number
		from orders
		where org_id = $1 and order_ref like 'SO-' || to_char($2::date, 'YYYY') || '-%'
	)
	-- At least four digits (0242), more once a year passes 9999 orders.
	select 'SO-' || to_char($2::date, 'YYYY') || '-' || lpad(number, greatest(4, length(number)), '0') as order_ref
	from next`;

// $1 company, $2 order_ref, $3 customer_id, $4 date, $5 the signed-in user.
export const INSERT_ORDER_SQL = `
	insert into orders (org_id, order_ref, customer_id, ordered_on, created_by)
	values ($1, $2, $3::bigint, $4::date, $5)
	returning order_id::text as order_id`;

// $1 company, $2 order_id, $3 product IDs, $4 quantities (same order), $5 unit prices.
export const INSERT_ORDER_ITEMS_SQL = `
	insert into order_items (org_id, order_id, product_id, quantity, unit_price)
	select $1, $2::bigint, line.product_id, line.quantity, line.unit_price
	from unnest($3::bigint[], $4::int[], $5::numeric[]) as line (product_id, quantity, unit_price)`;

// get_order and the order://{order_ref} resource. $1 company, $2 order reference.
export const GET_ORDER_SQL = `
	select o.order_ref, to_char(o.ordered_on, 'YYYY-MM-DD') as ordered_on, cu.name as customer, cu.city,
		p.name as product, i.quantity, i.unit_price::float8 as unit_price,
		round(i.quantity * i.unit_price, 2)::float8 as line_total
	from orders o
	join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
	join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
	join products p on p.org_id = i.org_id and p.product_id = i.product_id
	where o.org_id = $1 and o.order_ref = $2
	order by p.name`;

// The newest orders, for the order:// resource list. $1 company, $2 how many.
export const RECENT_ORDERS_SQL = `
	select o.order_ref, to_char(o.ordered_on, 'YYYY-MM-DD') as ordered_on, cu.name as customer
	from orders o
	join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
	where o.org_id = $1
	order by o.ordered_on desc, o.order_id desc
	limit $2`;

// Company settings. $1 company.
export const GET_SETTINGS_SQL = `
	select currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold,
		to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
	from company_settings where org_id = $1`;

// $1 company, $2 currency, $3 fiscal year start month, $4 sales threshold (each
// null to keep the current value, or the default for a new row), $5 the admin.
export const UPSERT_SETTINGS_SQL = `
	insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at, updated_by)
	values ($1, coalesce($2::text, 'PKR'), coalesce($3::int, 7), coalesce($4::numeric, 100000), now(), $5)
	on conflict (org_id) do update set
		currency = coalesce($2::text, company_settings.currency),
		fiscal_year_start_month = coalesce($3::int, company_settings.fiscal_year_start_month),
		sales_threshold = coalesce($4::numeric, company_settings.sales_threshold),
		updated_at = now(),
		updated_by = $5`;

// open_order_form: what the order form offers. $1 company.
export const FORM_CUSTOMERS_SQL = "select name, city from customers where org_id = $1 order by name";
export const FORM_PRODUCTS_SQL = `
	select p.name, c.name as category, p.list_price::float8 as list_price
	from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
	where p.org_id = $1
	order by p.name`;

// The company playbook (step 10). $1 company.
export const GET_PLAYBOOK_SQL = `
	select monthly_revenue_target::float8 as monthly_revenue_target, product_terms, sign_off_steps,
		to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
	from company_playbooks where org_id = $1`;

// $1 company, $2 target (or null), $3 product terms (JSON), $4 sign-off steps (JSON), $5 the admin.
export const UPSERT_PLAYBOOK_SQL = `
	insert into company_playbooks (org_id, monthly_revenue_target, product_terms, sign_off_steps, updated_at, updated_by)
	values ($1, $2::numeric, $3::jsonb, $4::jsonb, now(), $5)
	on conflict (org_id) do update set
		monthly_revenue_target = excluded.monthly_revenue_target,
		product_terms = excluded.product_terms,
		sign_off_steps = excluded.sign_off_steps,
		updated_at = now(),
		updated_by = excluded.updated_by`;

// Bulk imports (step 12). $1 company throughout.
// $2 import id, $3 the user starting it, $4 number of rows.
export const INSERT_IMPORT_SQL = "insert into imports (org_id, import_id, started_by, total_rows) values ($1, $2, $3, $4)";
// $2 import id. Locks the import row until commit, so a stop and rows being
// written can't cross: rows are written only while it is running.
export const LOCK_IMPORT_SQL = "select status, started_by from imports where org_id = $1 and import_id = $2 for share";
// Takes back an import whose rows couldn't be queued, before any was written. $2 import id.
export const DELETE_IMPORT_SQL = "delete from imports where org_id = $1 and import_id = $2";
// $2 import id, $3 reason. Only the first reason is kept.
export const REFUSE_IMPORT_SQL = "update imports set status = 'refused', refused_reason = $3 where org_id = $1 and import_id = $2 and status = 'running'";
// Claims a CSV row, as part of the same transaction that records its order.
// Returns nothing if the row already has an outcome (a redelivered message), so
// the row is skipped; a second copy running at the same moment waits here for
// the first to commit, then gets nothing too. $2 import id, $3 row number.
export const CLAIM_ROW_SQL = `
	insert into import_rows (org_id, import_id, row_number, outcome)
	values ($1, $2, $3, 'imported')
	on conflict (org_id, import_id, row_number) do nothing
	returning row_number`;
// $2 import id, $3 row number, $4 the order it became.
export const SET_ROW_ORDER_SQL = "update import_rows set order_ref = $4 where org_id = $1 and import_id = $2 and row_number = $3";
// $2 import id, $3 row number, $4 reason.
export const RECORD_FAILED_ROW_SQL = `
	insert into import_rows (org_id, import_id, row_number, outcome, reason)
	values ($1, $2, $3, 'failed', $4)
	on conflict (org_id, import_id, row_number) do nothing`;
// The signed-in user's import: the latest, or one by id. $2 the user, $3 import id (or null).
export const IMPORT_STATUS_SQL = `
	select i.import_id, i.total_rows, i.status, i.refused_reason,
		to_char(i.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
		(count(r.row_number) filter (where r.outcome = 'imported'))::int as rows_imported,
		(count(r.row_number) filter (where r.outcome = 'failed'))::int as rows_failed
	from imports i
	left join import_rows r on r.org_id = i.org_id and r.import_id = i.import_id
	where i.org_id = $1 and i.started_by = $2 and ($3::text is null or i.import_id = $3)
	group by i.org_id, i.import_id
	order by i.created_at desc
	limit 1`;
// The first failed rows of an import, with reasons. $2 import id.
export const IMPORT_FAILURES_SQL = `
	select row_number, reason from import_rows
	where org_id = $1 and import_id = $2 and outcome = 'failed'
	order by row_number
	limit 10`;
