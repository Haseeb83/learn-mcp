-- 0005: copy the demo company's sales into a real company.
--
-- A new company has no sales, so scripts/seed.mjs (npm run db:seed) calls this
-- for a signed-in user's company, and the tests call it for their test users.
-- It copies the flat sheet too, so compare_designs has something to compare.
-- New rows get new IDs; they are matched up by email, name and order_ref,
-- which are unique within a company. Returns the number of orders copied, or
-- 0 if the company already has customers (so running it twice is harmless).

create function copy_demo_data(target_org text) returns integer
language plpgsql
as $$
declare
	copied integer;
begin
	if target_org is null or length(trim(target_org)) = 0 or target_org = 'demo' then
		raise exception 'copy_demo_data needs a real company ID, not %', coalesce(target_org, 'null');
	end if;
	if exists (select 1 from customers where org_id = target_org) then
		return 0;
	end if;

	insert into staging.flat_sales
		(org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
	select target_org, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity
	from staging.flat_sales
	where org_id = 'demo'
	order by row_id;

	insert into customers (org_id, name, email, city)
	select target_org, name, email, city from customers where org_id = 'demo';

	insert into categories (org_id, name)
	select target_org, name from categories where org_id = 'demo';

	insert into products (org_id, name, category_id, list_price)
	select target_org, p.name, target_category.category_id, p.list_price
	from products p
	join categories demo_category on demo_category.org_id = p.org_id and demo_category.category_id = p.category_id
	join categories target_category on target_category.org_id = target_org and target_category.name = demo_category.name
	where p.org_id = 'demo';

	insert into orders (org_id, order_ref, customer_id, ordered_on)
	select target_org, o.order_ref, target_customer.customer_id, o.ordered_on
	from orders o
	join customers demo_customer on demo_customer.org_id = o.org_id and demo_customer.customer_id = o.customer_id
	join customers target_customer on target_customer.org_id = target_org and target_customer.email = demo_customer.email
	where o.org_id = 'demo'
	order by o.ordered_on, o.order_ref;
	get diagnostics copied = row_count;

	insert into order_items (org_id, order_id, product_id, quantity, unit_price)
	select target_org, target_order.order_id, target_product.product_id, i.quantity, i.unit_price
	from order_items i
	join orders demo_order on demo_order.org_id = i.org_id and demo_order.order_id = i.order_id
	join orders target_order on target_order.org_id = target_org and target_order.order_ref = demo_order.order_ref
	join products demo_product on demo_product.org_id = i.org_id and demo_product.product_id = i.product_id
	join products target_product on target_product.org_id = target_org and target_product.name = demo_product.name
	where i.org_id = 'demo';

	return copied;
end;
$$;
