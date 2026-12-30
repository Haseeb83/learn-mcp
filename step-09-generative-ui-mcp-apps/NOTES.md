# Step 09 notes

**Live MCP URL:** _not deployed yet_ (will be https://learn-mcp-step-09.haseb842.workers.dev/mcp)

The step 8 server, now with a face. Three React widgets render inside the chat with the company's own data: an **orders table**, a **sales chart** and an **order form**. The model picks whichever fits the request. They use only the standard MCP Apps API (`@modelcontextprotocol/ext-apps`), with nothing Claude- or ChatGPT-specific, so the same widgets run in both.

## How a widget works

```
user: "show my orders"
  model ──tools/call list_orders──► server ── rows for the caller's company ──┐
  host sees list_orders' _meta.ui.resourceUri = ui://stockroom/orders-table.html
  host ──resources/read──► server ── the widget's HTML (text/html;profile=mcp-app)
  host renders it in a sandboxed iframe and passes it the tool result (ontoolresult)
  widget "Load more" ──app.callServerTool(list_orders, cursor)──► host ──► server (checked again)
```

- **A tool names its widget** in `_meta.ui.resourceUri` (registered with `registerAppTool`, which also writes the older `ui/resourceUri` key some hosts read).
- **A widget is a `ui://` resource:** one self-contained HTML file, with React, the `ext-apps` runtime, the widget code and its CSS all inlined. The iframe's security policy blocks every outside origin, so a widget that loaded React from a CDN would render blank. Nothing is loaded from outside, so the default policy is fine.
- **Every tool still returns text** too, so a host without MCP Apps shows the same orders, totals and choices as text.
- **A widget gets no extra rights.** `app.callServerTool` goes through the host as the signed-in user, so the server checks the token, the company and the current role exactly as for a call the model makes. The widget can't name a company: the only way in is the same tools.

## The widgets

| Widget | Tool | What it does |
| --- | --- | --- |
| **OrdersTable** (`widgets/orders-table`) | `list_orders` | A table of orders (reference, date, customer and city, lines, total) with a total row and **Load more**, which calls `list_orders` again with the same filters and the cursor |
| **SalesChart** (`widgets/sales-chart`) | `get_sales_summary` | Horizontal bars of revenue by month, product or customer, with each value written beside its bar (so it doesn't rely on colour or length alone), the range's totals, and buttons that regroup it by calling `get_sales_summary` again |
| **OrderForm** (`widgets/order-form`) | `open_order_form` (new, read-only) | The company's customers and products to choose from, quantities, and a running total at list prices. **Record order** calls `create_order`, which validates everything again in one transaction. Then `app.sendMessage` tells the conversation what was recorded |

**Theming:** `useHostStyles` applies the host's CSS variables (colours, fonts, light or dark), with fallbacks to the system colours for hosts that send none. Buttons and fields have visible keyboard focus, the chart has a text label, and the bar values are text.

**Payload:** each widget is about 455 KB minified, about 130 KB compressed (React, react-dom and the `ext-apps` runtime with its validation library), sent once when a host loads the widget, not with every tool result. The tool results themselves stay small: a page of up to 50 orders, or up to 50 groups.

## Letting the model choose

The tool descriptions say what each one **shows**, and when to use another instead:
- `list_orders`: "Show the company's orders as an interactive table… For totals or trends use `get_sales_summary` (a chart) instead; to record an order use `open_order_form`."
- `get_sales_summary`: "Show the company's sales… as a bar chart… for totals, comparisons and trends, rather than paging through `list_orders`."
- `open_order_form`: "Open an order-entry form… when the user wants to record an order but hasn't given every detail. If they've already said the customer, products and quantities, call `create_order` directly."

**Prompts that should each produce a different widget:**
1. *"Show me my latest orders."* gives **the table**. *"Show Margalla Grocers' orders from March."* gives the table, filtered.
2. *"How did my sales go month by month this year?"* gives **the chart**. *"Which customers bought the most?"* gives the chart by customer.
3. *"I want to place an order."* gives **the form**. *"Record an order for Karachi Foods: 2 Tea 950g."* records it directly with `create_order`, no form.

## Build and test

| Command | What it does |
| --- | --- |
| `npm run build:widgets` | Builds each widget into `widgets/dist/<name>/index.html` (git-ignored). It runs before `npm run dev`, `npm test` and `npm run deploy` |
| `npm run typecheck` | The widgets, then the Worker (`tsc`), then the widgets' own browser config (`tsc -p widgets`) |
| `npm test` | Everything, including `test/widgets.test.ts` |
| `npm run preview:widgets` | A stand-in host at http://localhost:5199/?widget=orders-table (also `sales-chart`, `order-form`, `&theme=dark`). It loads a built widget in a sandboxed iframe, sends it a sample tool result over the standard MCP Apps bridge (`AppBridge`), and answers its tool calls with sample data. Development only, never deployed. It builds and serves, but I haven't looked at it in a browser yet: that's the first thing to check when testing |

`test/widgets.test.ts` checks that:
- each tool names a `ui://` widget that is listed as `text/html;profile=mcp-app`;
- each widget is one HTML page that loads nothing from outside and is under a megabyte;
- the order form offers only the caller's company's customers and products;
- a tampered widget call naming another company's customer is refused;
- a member removed while the form was open can't submit it.

## Portability checklist (instruction 7)

Test each in **Claude (web)**, **Claude Desktop** and **ChatGPT**, signed in as a user whose company has demo data (`npm run db:seed -- --email …`):

- [ ] **Rendering:** each of the three prompts above shows its widget inline, not just text.
- [ ] **Theming:** switch the client to dark mode. The widget's background and text follow it.
- [ ] **Tool callbacks:** **Load more** adds older orders, **By product** regroups the chart, and **Record order** records an order and a message about it appears in the chat.
- [ ] **Error states:** in the form, choose the same product twice; the widget explains, and the button stays disabled. In the chat, ask for orders of a customer that doesn't exist; the table says no orders match.
- [ ] **Without widgets:** the MCP Inspector, which shows tool results as text, gets the same data as text.
- [ ] **Differences between clients:** note what differs (for example the widget's height, the border around it, whether `sendMessage` appears as the user's message).

## Decisions

- **No chart library:** plain SVG bars keep the chart small and fully themeable.
- **A separate `open_order_form` tool** opens the form, because `create_order` changes data and should only run when the user presses **Record order** (or asks directly with every detail).
- **The widgets have their own `tsconfig`** (DOM and JSX), separate from the Worker's (Workers runtime).
- **`compatibilityDate` is 2026-12-22**, the newest date the local workerd runtime supports (the step was created on 2026-12-30).

## Clients tested

- [ ] ChatGPT: a widget rendering in the chat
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
