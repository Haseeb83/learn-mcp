-- 0012: copy_demo_data, now copying product descriptions too (0011).
--
-- With FORCE ROW LEVEL SECURITY, a role without BYPASSRLS sees only the company
-- set in app.tenant_id. Copying needs two companies, one after the other: read
-- the demo company's rows into temporary tables (which have no policies), then
-- switch to the target company and write them. On Neon the owner has BYPASSRLS
-- and would see everything anyway; setting the company keeps this working on
-- any Postgres, and keeps the rule simple: every query runs as one company.

create or replace function copy_demo_data(target_org text) returns integer
language plpgsql
as $$
declare
	copied integer;
begin
	if target_org is null or length(trim(target_org)) = 0 or target_org = 'demo' then
		raise exception 'copy_demo_data needs a real company ID, not %', coalesce(target_org, 'null');
	end if;

	-- Read as the demo company.
	perform set_config('app.tenant_id', 'demo', true);
	create temporary table demo_flat on commit drop as
		select order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity, row_id
		from staging.flat_sales where org_id = 'demo';
	create temporary table demo_customers on commit drop as
		select name, email, city from customers where org_id = 'demo';
	create temporary table demo_products on commit drop as
		select p.name, c.name as category, p.list_price, p.description
		from products p join categories c on c.org_id = p.org_id and c.category_id = p.category_id
		where p.org_id = 'demo';
	create temporary table demo_orders on commit drop as
		select o.order_ref, c.email as customer_email, o.ordered_on
		from orders o join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
		where o.org_id = 'demo';
	create temporary table demo_items on commit drop as
		select o.order_ref, p.name as product, i.quantity, i.unit_price
		from order_items i
		join orders o on o.org_id = i.org_id and o.order_id = i.order_id
		join products p on p.org_id = i.org_id and p.product_id = i.product_id
		where i.org_id = 'demo';

	-- Write as the target company.
	perform set_config('app.tenant_id', target_org, true);
	if exists (select 1 from customers where org_id = target_org) then
		return 0;
	end if;

	insert into staging.flat_sales
		(org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
	select target_org, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity
	from demo_flat order by row_id;

	insert into customers (org_id, name, email, city) select target_org, name, email, city from demo_customers;
	insert into categories (org_id, name) select distinct target_org, category from demo_products;
	insert into products (org_id, name, category_id, list_price, description)
	select target_org, d.name, c.category_id, d.list_price, d.description
	from demo_products d join categories c on c.org_id = target_org and c.name = d.category;

	insert into orders (org_id, order_ref, customer_id, ordered_on)
	select target_org, d.order_ref, c.customer_id, d.ordered_on
	from demo_orders d join customers c on c.org_id = target_org and c.email = d.customer_email
	order by d.ordered_on, d.order_ref;
	get diagnostics copied = row_count;

	insert into order_items (org_id, order_id, product_id, quantity, unit_price)
	select target_org, o.order_id, p.product_id, d.quantity, d.unit_price
	from demo_items d
	join orders o on o.org_id = target_org and o.order_ref = d.order_ref
	join products p on p.org_id = target_org and p.name = d.product;

	return copied;
end;
$$;

-- create or replace keeps the privileges from 0006: only the owner may run it.
