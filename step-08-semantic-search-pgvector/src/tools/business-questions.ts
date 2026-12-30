// The ten questions answer_business_question can answer. Each one is a fixed,
// reviewed SQL query with parameters: the model picks a question by name and
// never writes SQL, so it can't read another company's rows or run anything
// expensive. $1 is always the caller's company (org_id, from the verified
// token) and $2, where used, is how many rows to return.
//
// Revenue is quantity x unit_price, the price on the order line (what the
// customer paid), never the product's current list_price.

export type BusinessQuestion = {
	title: string;
	// Whether the query takes a row limit as $2.
	ranked: boolean;
	sql: string;
};

const REVENUE = "round(sum(i.quantity * i.unit_price), 2)::float8";

export const BUSINESS_QUESTIONS = {
	monthly_revenue: {
		title: "Revenue and orders by month",
		ranked: false,
		sql: `select to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') as month,
				count(distinct o.order_id)::int as orders,
				${REVENUE} as revenue
			from orders o
			join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
			where o.org_id = $1
			group by 1
			order by 1`,
	},
	top_products: {
		title: "Best-selling products by revenue",
		ranked: true,
		sql: `select p.name as product, c.name as category,
				sum(i.quantity)::int as units, ${REVENUE} as revenue
			from order_items i
			join products p on p.org_id = i.org_id and p.product_id = i.product_id
			join categories c on c.org_id = p.org_id and c.category_id = p.category_id
			where i.org_id = $1
			group by p.name, c.name
			order by revenue desc, product
			limit $2`,
	},
	best_customers: {
		title: "Customers who spent the most",
		ranked: true,
		sql: `select cu.name as customer, cu.city,
				count(distinct o.order_id)::int as orders, ${REVENUE} as revenue
			from customers cu
			join orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
			join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
			where cu.org_id = $1
			group by cu.customer_id, cu.name, cu.city
			order by revenue desc, customer
			limit $2`,
	},
	revenue_by_category: {
		title: "Revenue by product category",
		ranked: false,
		sql: `select c.name as category, sum(i.quantity)::int as units, ${REVENUE} as revenue
			from order_items i
			join products p on p.org_id = i.org_id and p.product_id = i.product_id
			join categories c on c.org_id = p.org_id and c.category_id = p.category_id
			where i.org_id = $1
			group by c.name
			order by revenue desc, category`,
	},
	revenue_by_city: {
		title: "Revenue by customer city",
		ranked: false,
		sql: `select cu.city, count(distinct cu.customer_id)::int as customers, ${REVENUE} as revenue
			from customers cu
			join orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
			join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
			where cu.org_id = $1
			group by cu.city
			order by revenue desc, city`,
	},
	average_order_value: {
		title: "Number of orders, total revenue and average order value",
		ranked: false,
		sql: `with order_totals as (
				select o.order_id, sum(i.quantity * i.unit_price) as total
				from orders o
				join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
				where o.org_id = $1
				group by o.order_id
			)
			select count(*)::int as orders,
				round(coalesce(sum(total), 0), 2)::float8 as revenue,
				round(coalesce(avg(total), 0), 2)::float8 as average_order_value
			from order_totals`,
	},
	repeat_customers: {
		title: "Customers who ordered most often",
		ranked: true,
		sql: `select cu.name as customer, count(*)::int as orders,
				to_char(min(o.ordered_on), 'YYYY-MM-DD') as first_order,
				to_char(max(o.ordered_on), 'YYYY-MM-DD') as last_order
			from customers cu
			join orders o on o.org_id = cu.org_id and o.customer_id = cu.customer_id
			where cu.org_id = $1
			group by cu.customer_id, cu.name
			having count(*) > 1
			order by orders desc, customer
			limit $2`,
	},
	slow_movers: {
		title: "Products that sold the fewest units",
		ranked: true,
		sql: `select p.name as product, coalesce(sum(i.quantity), 0)::int as units,
				to_char(max(o.ordered_on), 'YYYY-MM-DD') as last_sold
			from products p
			left join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
			left join orders o on o.org_id = i.org_id and o.order_id = i.order_id
			where p.org_id = $1
			group by p.product_id, p.name
			order by units, product
			limit $2`,
	},
	largest_orders: {
		title: "The largest orders by value",
		ranked: true,
		sql: `select o.order_ref, cu.name as customer, to_char(o.ordered_on, 'YYYY-MM-DD') as ordered_on,
				count(*)::int as lines, ${REVENUE} as total
			from orders o
			join customers cu on cu.org_id = o.org_id and cu.customer_id = o.customer_id
			join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
			where o.org_id = $1
			group by o.order_id, o.order_ref, cu.name, o.ordered_on
			order by total desc, o.order_ref
			limit $2`,
	},
	price_changes: {
		title: "Products sold at more than one price",
		ranked: false,
		sql: `select p.name as product, p.list_price::float8 as list_price,
				min(i.unit_price)::float8 as lowest_sale_price, max(i.unit_price)::float8 as highest_sale_price,
				count(distinct i.unit_price)::int as prices
			from products p
			join order_items i on i.org_id = p.org_id and i.product_id = p.product_id
			where p.org_id = $1
			group by p.product_id, p.name, p.list_price
			having count(distinct i.unit_price) > 1
			order by product`,
	},
} satisfies Record<string, BusinessQuestion>;

export type BusinessQuestionName = keyof typeof BUSINESS_QUESTIONS;
export const BUSINESS_QUESTION_NAMES = Object.keys(BUSINESS_QUESTIONS) as [BusinessQuestionName, ...BusinessQuestionName[]];
