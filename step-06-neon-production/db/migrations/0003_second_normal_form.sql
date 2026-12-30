-- 0003: second normal form (2NF).
--
-- The rule: in a table with a composite key, every other column depends on the
-- whole key, not on part of it.
-- What breaks it: staging.sales_1nf is keyed by (org_id, order_ref, product).
-- * order_date and the customer's name, email and city depend on the order
--   alone (part of the key), so they repeat on every line of an order.
-- * category depends on the product alone, so it repeats on every sale of the
--   product, which is how Tea ended up both "Drinks" and "Beverages".
-- * Only quantity and unit_price depend on the whole key: they are facts about
--   this product on this order.
--
-- The fix: one table per thing the facts describe. An order's facts go into
-- orders_2nf, a product's into products_2nf, and the line keeps only what
-- belongs to the pair.

create table staging.orders_2nf (
	org_id text not null,
	order_ref text not null,
	order_date date not null,
	customer_name text not null,
	customer_email text not null,
	customer_city text not null,
	primary key (org_id, order_ref)
);

-- Every line of an order carries the same order facts, so any line will do.
insert into staging.orders_2nf
select distinct on (org_id, order_ref) org_id, order_ref, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf
order by org_id, order_ref;

create table staging.products_2nf (
	org_id text not null,
	product text not null,
	category text not null,
	-- The catalog price today: the price on the most recent sale.
	list_price numeric(10, 2) not null check (list_price >= 0),
	primary key (org_id, product)
);

-- Where the sheet disagrees with itself (Tea), the most recent row wins.
insert into staging.products_2nf
select distinct on (org_id, product) org_id, product, category, unit_price
from staging.sales_1nf
order by org_id, product, order_date desc, order_ref desc;

create table staging.order_lines_2nf (
	org_id text not null,
	order_ref text not null,
	product text not null,
	quantity integer not null check (quantity > 0),
	-- A copy on purpose: the price at the time of sale, which must not change
	-- when the catalog price does (see 0004).
	unit_price numeric(10, 2) not null check (unit_price >= 0),
	primary key (org_id, order_ref, product),
	foreign key (org_id, order_ref) references staging.orders_2nf (org_id, order_ref),
	foreign key (org_id, product) references staging.products_2nf (org_id, product)
);

insert into staging.order_lines_2nf
select org_id, order_ref, product, quantity, unit_price
from staging.sales_1nf;
