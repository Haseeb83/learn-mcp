-- 0002: first normal form (1NF).
--
-- The rule: every cell holds one value, and there are no repeating groups.
-- What breaks it: in staging.flat_sales a few rows list several products in
-- one cell ("Atta 10kg; Ghee 1kg"), with category, unit_price and quantity
-- listed the same way. You can't sum a quantity of "2; 1" or look up one product.
--
-- The fix: split each list into one row per product, matching the nth product
-- with the nth category, price and quantity. Every cell now holds one value of
-- one type, and a row is identified by (org_id, order_ref, product).

create table staging.sales_1nf (
	org_id text not null,
	order_ref text not null,
	order_date date not null,
	customer_name text not null,
	customer_email text not null,
	customer_city text not null,
	product text not null,
	category text not null,
	unit_price numeric(10, 2) not null check (unit_price >= 0),
	quantity integer not null check (quantity > 0),
	primary key (org_id, order_ref, product)
);

insert into staging.sales_1nf
select
	f.org_id, f.order_ref, f.order_date, f.customer_name, f.customer_email, f.customer_city,
	trim(item.product), trim(item.category), trim(item.unit_price)::numeric, trim(item.quantity)::integer
from staging.flat_sales f
-- unnest with several arrays walks them side by side: one row per position.
cross join lateral unnest(
	string_to_array(f.product, ';'),
	string_to_array(f.category, ';'),
	string_to_array(f.unit_price, ';'),
	string_to_array(f.quantity, ';')
) as item (product, category, unit_price, quantity);
