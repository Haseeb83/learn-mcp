-- 0001: the flat spreadsheet, exactly as a customer would send it.
--
-- One row per order line, repeating the customer's details and the product's
-- details on every row. It is deliberately badly designed, so the next
-- migrations can fix it one normal form at a time. The data belongs to a demo
-- company (org_id 'demo'); scripts/seed.mjs copies it into a real company.
--
-- Problems built in on purpose (NOTES.md shows each one with a query):
-- * A few cells hold several products ("Atta 10kg; Ghee 1kg"), with the
--   category, price and quantity cells listed the same way (breaks 1NF).
-- * Margalla Grocers moved from Islamabad to Rawalpindi in June, but some of
--   the rows typed after that still say Islamabad (an update anomaly).
-- * Tea was filed under "Drinks" until April, then under "Beverages".
-- * Salt was sold only once, so it only exists in this sheet as long as that
--   one order does (a delete anomaly).
-- * Cooking Oil's price went up in July. That one is correct: the price at the
--   time of sale belongs on the order line.

create schema if not exists staging;

create table staging.flat_sales (
	row_id integer generated always as identity primary key,
	org_id text not null,
	order_ref text not null,
	order_date date not null,
	customer_name text not null,
	customer_email text not null,
	customer_city text not null,
	-- Text, because a spreadsheet cell can hold a list ("2450; 780").
	product text not null,
	category text not null,
	unit_price text not null,
	quantity text not null
);

with customers (c, name, email, city) as (
	values
		(1, 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi'),
		(2, 'Lahore Traders', 'buying@lahoretraders.pk', 'Lahore'),
		(3, 'Indus Mart', 'accounts@indusmart.pk', 'Hyderabad'),
		(4, 'Margalla Grocers', 'hello@margallagrocers.pk', 'Islamabad'),
		(5, 'Peshawar Wholesale', 'sales@peshawarwholesale.pk', 'Peshawar'),
		(6, 'Quetta Fresh', 'orders@quettafresh.pk', 'Quetta'),
		(7, 'Multan Stores', 'info@multanstores.pk', 'Multan'),
		(8, 'Faisal Distributors', 'purchase@faisaldistributors.pk', 'Faisalabad')
),
products (p, name, category, price) as (
	values
		(1, 'Basmati Rice 5kg', 'Grains', 2450.00),
		(2, 'Atta 10kg', 'Grains', 1650.00),
		(3, 'Cooking Oil 5L', 'Oils', 2900.00),
		(4, 'Ghee 1kg', 'Oils', 780.00),
		(5, 'Sugar 5kg', 'Pantry', 850.00),
		(6, 'Tea 950g', 'Beverages', 1450.00),
		(7, 'Red Chilli 200g', 'Spices', 320.00),
		(8, 'Daal Chana 1kg', 'Pulses', 420.00),
		(9, 'Mineral Water 6x1.5L', 'Beverages', 540.00)
),
-- 240 orders spread through 2026, each for one customer.
orders as (
	select
		n,
		'SO-2026-' || lpad(n::text, 4, '0') as order_ref,
		date '2026-01-01' + ((n - 1) * 364 / 239) as order_date,
		1 + (n * 7) % 8 as c
	from generate_series(1, 240) as n
),
-- One to three lines per order, never the same product twice in one order.
lines as (
	select o.*, k, 1 + (o.n * 5 + k * 4) % 9 as p, 1 + (o.n + k * 2) % 6 as quantity
	from orders o
	cross join lateral generate_series(1, 1 + o.n % 3) as k
),
rows as (
	select
		l.n, l.k, l.order_ref, l.order_date, c.name as customer_name, c.email as customer_email,
		case
			-- Moved in June; rows typed in June to September are only partly updated.
			when c.c = 4 and l.order_date >= date '2026-06-01'
				and (l.order_date >= date '2026-10-01' or l.n % 16 = 13) then 'Rawalpindi'
			else c.city
		end as customer_city,
		p.name as product,
		case when p.p = 6 and l.order_date < date '2026-04-01' then 'Drinks' else p.category end as category,
		case when p.p = 3 and l.order_date >= date '2026-07-01' then 3150.00 else p.price end as unit_price,
		l.quantity
	from lines l
	join customers c using (c)
	join products p using (p)
)
insert into staging.flat_sales
	(org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
select
	'demo', order_ref, order_date, customer_name, customer_email, customer_city,
	-- Every 17th order was typed as one row, with each cell listing all its lines.
	string_agg(product, '; ' order by k),
	string_agg(category, '; ' order by k),
	string_agg(unit_price::text, '; ' order by k),
	string_agg(quantity::text, '; ' order by k)
from rows
where n % 17 = 0
group by n, order_ref, order_date, customer_name, customer_email, customer_city
union all
select 'demo', order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price::text, quantity::text
from rows
where n % 17 <> 0;

-- The only Salt sale all year.
insert into staging.flat_sales
	(org_id, order_ref, order_date, customer_name, customer_email, customer_city, product, category, unit_price, quantity)
values
	('demo', 'SO-2026-0241', date '2026-12-30', 'Quetta Fresh', 'orders@quettafresh.pk', 'Quetta', 'Salt 800g', 'Pantry', '60.00', '10');
