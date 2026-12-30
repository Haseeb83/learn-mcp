-- 0004: third normal form (3NF), and the tables the server's tools read.
--
-- The rule: no column depends on another non-key column. Every fact depends on
-- the key, the whole key and nothing but the key.
-- What breaks it: in staging.orders_2nf (key: order_ref) the customer's name
-- and city depend on customer_email, which isn't the key. That is a fact about
-- the customer stored on every order, which is how Margalla Grocers ended up in
-- two cities at once.
--
-- The fix: customers get their own table with one row each, and an order
-- points to its customer by key. Categories get their own table too. A
-- product's category name alone isn't a 3NF break, but one row per category
-- stops spelling drift ("Drinks" and "Beverages") and gives categories a
-- place for facts of their own later.
--
-- Every table belongs to a company: org_id is the company (tenant) from step 4,
-- and it is part of every primary key and every foreign key (book lesson 19.7),
-- so no row can ever point at another company's row.

create table customers (
	org_id text not null,
	customer_id bigint generated always as identity,
	name text not null check (length(trim(name)) > 0),
	email text not null check (email like '%_@_%'),
	city text not null check (length(trim(city)) > 0),
	primary key (org_id, customer_id),
	unique (org_id, email)
);

create table categories (
	org_id text not null,
	category_id bigint generated always as identity,
	name text not null check (length(trim(name)) > 0),
	primary key (org_id, category_id),
	unique (org_id, name)
);

create table products (
	org_id text not null,
	product_id bigint generated always as identity,
	name text not null check (length(trim(name)) > 0),
	category_id bigint not null,
	-- The catalog price today. Sales keep their own price (order_items.unit_price).
	list_price numeric(10, 2) not null check (list_price >= 0),
	primary key (org_id, product_id),
	unique (org_id, name),
	foreign key (org_id, category_id) references categories (org_id, category_id)
);

create table orders (
	org_id text not null,
	order_id bigint generated always as identity,
	-- The reference the customer sees, such as SO-2026-0042.
	order_ref text not null,
	customer_id bigint not null,
	ordered_on date not null,
	primary key (org_id, order_id),
	unique (org_id, order_ref),
	foreign key (org_id, customer_id) references customers (org_id, customer_id)
);

create table order_items (
	org_id text not null,
	order_id bigint not null,
	product_id bigint not null,
	quantity integer not null check (quantity > 0),
	-- A copy on purpose, breaking 3NF deliberately: the price the customer paid.
	-- It must not change when the product's list_price does, or last year's
	-- revenue would change every time the catalog is updated.
	unit_price numeric(10, 2) not null check (unit_price >= 0),
	primary key (org_id, order_id, product_id),
	foreign key (org_id, order_id) references orders (org_id, order_id) on delete cascade,
	foreign key (org_id, product_id) references products (org_id, product_id)
);

-- Postgres indexes primary keys and unique constraints, but not foreign keys.
-- These make the joins and per-company date filters the tools run fast.
create index orders_customer_idx on orders (org_id, customer_id);
create index orders_ordered_on_idx on orders (org_id, ordered_on);
create index order_items_product_idx on order_items (org_id, product_id);
create index products_category_idx on products (org_id, category_id);

-- Load the demo company from the 2NF tables.

-- A customer's current details come from their most recent order.
insert into customers (org_id, name, email, city)
select distinct on (org_id, customer_email) org_id, customer_name, customer_email, customer_city
from staging.orders_2nf
order by org_id, customer_email, order_date desc, order_ref desc;

insert into categories (org_id, name)
select distinct org_id, category from staging.products_2nf;

insert into products (org_id, name, category_id, list_price)
select p.org_id, p.product, c.category_id, p.list_price
from staging.products_2nf p
join categories c on c.org_id = p.org_id and c.name = p.category;

insert into orders (org_id, order_ref, customer_id, ordered_on)
select o.org_id, o.order_ref, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c on c.org_id = o.org_id and c.email = o.customer_email
order by o.order_date, o.order_ref;

insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select l.org_id, o.order_id, p.product_id, l.quantity, l.unit_price
from staging.order_lines_2nf l
join orders o on o.org_id = l.org_id and o.order_ref = l.order_ref
join products p on p.org_id = l.org_id and p.name = l.product;
