# Step 05 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-05.haseb842.workers.dev/mcp)

The step 4 server, now answering questions about a company's sales from a real database. The business data lives in **Neon Postgres** and is designed in third normal form. Sign-in stays in D1 (`learn-mcp-step-05-auth`). Step 4's KV notes tools are replaced by three read-only sales tools.

## Neon

| | |
| --- | --- |
| Project | `learn-mcp` (`damp-night-28520315`), in my own organization, region `aws-ap-southeast-1` (Singapore), Postgres 18 |
| `step-05` | This step's branch: the deployed Worker reads it |
| `step-05-dev` | A branch of `step-05` to try migrations on; `npm run dev` and `npm run db:migrate` used it. **Deleted** once the step was finished, to stay within Neon's free plan of 10 branches; to work on this step again, recreate it (`npx neonctl branches create --name step-05-dev --parent step-05`) and put its connection string in `.dev.vars` |
| `test` | Owned by the tests: `npm test` wipes it and applies every migration from scratch on each run |

Each later step gets its own `step-NN` branch from the one before, so a later migration can't break this step while it's graded. All connection strings live only in the git-ignored `.dev.vars`; `.dev.vars.example` shows the names with placeholders.

## Run, test and deploy

Run these from `step-05-relational-databases/`. Claude runs them and I approve them.

| Command | What it does |
| --- | --- |
| `npm run db:migrate` | Applies the files in `db/migrations/` to `DATABASE_URL`, in order, each once, each in a transaction, and records them in `schema_migrations` |
| `npm run db:anomalies` | Shows the flat sheet's anomalies, and the normalized tables without them, with read-only queries |
| `npm run db:seed -- --email you@example.com` | Copies the demo company's year of sales into your company, so your account has data. Sign in from Claude or ChatGPT first |
| `npm test` | Runs the 33 tests in the Workers runtime against the Neon `test` branch |
| `npm run dev` | The Worker locally, on the `step-05-dev` branch |
| `npm run deploy` | Deploys `learn-mcp-step-05` |

## Tables, rows and keys (from what we built)

- A **table** holds one kind of thing: `customers` holds customer companies, `orders` holds orders.
- A **row** is one of them: Margalla Grocers is one row in `customers`.
- A **primary key** identifies one row. In `customers` it is `(org_id, customer_id)`: the company that owns the row, and the customer's number within the database.
- A **foreign key** points to a row in another table. `orders (org_id, customer_id)` points to `customers (org_id, customer_id)`, so every order belongs to a customer that exists. Because `org_id` is part of both keys, an order can never point at another company's customer.
- **Relationships:** one customer has many orders (one-to-many). Orders and products are many-to-many: an order holds several products, and a product appears on many orders, so `order_items` has one row per pair.

## The flat spreadsheet and its anomalies

`db/migrations/0001_staging_flat_sales.sql` loads `staging.flat_sales`: 241 orders in 2026 for 8 customers and 10 products. It has one row per order line, repeating the customer's name, email and city and the product's category and price on every row. The output of `npm run db:anomalies` on `step-05-dev`:

- **1NF break, several values in one cell:** order `SO-2026-0017` is one row whose product cell is `Mineral Water 6x1.5L; Ghee 1kg; Daal Chana 1kg`, with quantity `2; 4; 6`. You can't add up a quantity of "2; 4; 6".
- **Update anomaly:** Margalla Grocers moved from Islamabad to Rawalpindi in June. Only some of the rows typed after that were updated, so the sheet has 33 rows saying Islamabad (the last on 7 September) and 24 saying Rawalpindi (the first on 14 June). Asked "where is Margalla Grocers?", the sheet gives two answers.
- **Update anomaly:** Tea is filed under "Drinks" on 7 rows (until April) and "Beverages" on 20, so revenue by category splits it in two.
- **Delete anomaly:** Salt was sold once, on `SO-2026-0241`. Delete that order and the sheet forgets that Salt exists, what it costs and which category it is in.
- **Insert anomaly:** `order_ref` and `order_date` are required on every row, so a new product can't be added to the sheet until someone orders it.

## Normalizing, one form at a time

### First normal form: `0002_first_normal_form.sql`

- **Rule:** each cell holds one value, and there are no repeating groups.
- **What breaks it:** the `product`, `category`, `unit_price` and `quantity` cells that hold lists.
- **The fix:** `staging.sales_1nf` splits each list into one row per product, with `unnest` matching the nth product with the nth category, price and quantity. 466 flat rows become 481 lines. The columns get real types (`numeric`, `integer`), and a row is identified by `(org_id, order_ref, product)`.

### Second normal form: `0003_second_normal_form.sql`

- **Rule:** with a composite key, every other column depends on the **whole** key.
- **What breaks it:** in `sales_1nf`, keyed by `(order_ref, product)`:
  - `order_date` and the customer's name, email and city depend on `order_ref` alone;
  - `category` depends on `product` alone;
  - only `quantity` and `unit_price` depend on both.
- **The fix:** `orders_2nf` (one row per order), `products_2nf` (one row per product, taking the most recent category, so Tea is Beverages) and `order_lines_2nf` (quantity and price per order and product).

### Third normal form: `0004_third_normal_form.sql`

- **Rule:** no column depends on another non-key column.
- **What breaks it:** in `orders_2nf`, keyed by `order_ref`, the customer's name and city depend on `customer_email`, which isn't the key. That's why Margalla could be in two cities at once.
- **The fix:**
  - `customers` has one row per customer, and an order points to it by key.
  - `categories` gets its own table too. A category name on a product isn't strictly a 3NF break, but one row per category ends the "Drinks" and "Beverages" drift and gives categories room for facts of their own.
  - The final tables are `customers`, `categories`, `products`, `orders` and `order_items`.
  - Each table has `org_id` in its primary key and in every foreign key.
  - The tables have `NOT NULL`, `CHECK` (positive quantities, non-negative prices, a real email) and `UNIQUE` (one email per customer per company) constraints.
  - Margalla's one city is the one on their latest order: Rawalpindi.

### The copy we keep on purpose

`order_items.unit_price` repeats a price that `products.list_price` also holds, which breaks 3NF deliberately. Cooking Oil went from 2,900 to 3,150 in July. Its list price is now 3,150, but 13 lines were sold at 2,900 and 14 at 3,150. If revenue were computed from the list price, January's revenue would change every time the catalog did. The price paid is a fact about the sale, so it lives on the sale.

### ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold on"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "unique per company"
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name "unique per company"
    }
    products {
        text org_id PK
        bigint product_id PK
        text name "unique per company"
        bigint category_id FK
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_ref "unique per company"
        bigint customer_id FK
        date ordered_on
    }
    order_items {
        text org_id PK
        bigint order_id PK
        bigint product_id PK
        integer quantity
        numeric unit_price "price paid: a copy on purpose"
    }
```

Every foreign key includes `org_id`: `orders (org_id, customer_id) → customers`, `order_items (org_id, order_id) → orders`, `order_items (org_id, product_id) → products` and `products (org_id, category_id) → categories`.

## The tools

All three are read-only and have fixed SQL. The model chooses a question by name, and never writes SQL.

| Tool | What it does |
| --- | --- |
| `describe_schema` | The five tables, their columns, keys and constraints (read from Postgres, so they always match the migrations) and what each table holds |
| `answer_business_question` | One of ten named questions: `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `slow_movers`, `largest_orders`, `price_changes`. Each is a parameterized query with `$1` = the caller's company |
| `compare_designs` | Asks `customer_cities`, `customer_count`, `product_categories` or `revenue_by_category` of both the flat sheet and the normalized tables, and explains the difference |
| `list_company_members` | From step 4, admin-only |

Each tool runs inside a `begin read only` transaction, so even a mistake in a query can't change data.

## Prompts to try (instruction 7)

Sign in, then have Claude seed your company: `npm run db:seed -- --email <your email>`.

1. *"Explain how my sales database is designed, and why customers and orders are separate tables."*
2. *"Who were my best customers this year?"*
3. *"Show my revenue month by month. Which month was best?"*
4. *"Which products sold the fewest units?"*
5. *"Why did my old spreadsheet say Margalla Grocers was in two different cities?"*

## Decisions

- **`pg` (node-postgres) with one connection per call.** It's what Neon recommends with Hyperdrive, which step 6 adds and which will pool connections. A Worker keeps nothing between requests, so there is no pool to share yet.
- **Pooled Neon connection strings** (`-pooler` hosts), because each tool call opens a connection.
- **An error listener on every client**, so a dropped connection is logged instead of crashing the request.
- **The migration runner is ours** (`scripts/migrate.mjs`, 60 lines). Each file runs once, in order, inside a transaction, and is recorded in `schema_migrations`.
- **Tests use a real Postgres:** the Neon `test` branch, wiped and migrated on every run. A mock can't catch a wrong SQL statement. In the Workers test runtime, `pg` (CommonJS) is pre-bundled, with Node's built-ins left to the runtime's Node.js compatibility.
- **Tenant isolation:** every query has `org_id = $1` from the verified token. A test shows another company sees nothing, and I checked that removing the filter from one query makes 2 isolation tests fail. Row-level security arrives in step 6.
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT (custom MCP server): explained the schema and answered a business question
- [ ] Claude (custom connector)
- [ ] `chatgpt.png` saved
- [ ] `claude.png` saved

## Practice questions

Practice: <!-- e.g. 1 B, 2 D, 3 A, ... answer without AI, then mark them -->

## Reflection

<!-- Three lines in your own words. -->
- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
