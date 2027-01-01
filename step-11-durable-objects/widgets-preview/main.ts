// A stand-in host for looking at the widgets locally: it loads a built widget
// into a sandboxed iframe, as Claude and ChatGPT do, sends it a sample tool
// result over the standard MCP Apps bridge, and answers its tool calls with
// sample data. Development only: never deployed. Run with npm run preview:widgets.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import orderFormHtml from "../widgets/dist/order-form/index.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table/index.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart/index.html?raw";

const params = new URLSearchParams(location.search);
const widget = params.get("widget") ?? "orders-table";
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.body.classList.toggle("dark", theme === "dark");
const log = (line: string) => (document.getElementById("log")!.textContent += `${line}\n`);

const order = (n: number) => ({ order_ref: `SO-2026-${String(241 - n).padStart(4, "0")}`, ordered_on: `2026-12-${String(30 - n).padStart(2, "0")}`, customer: ["Karachi Foods", "Margalla Grocers", "Quetta Fresh"][n % 3]!, city: ["Karachi", "Rawalpindi", "Quetta"][n % 3]!, lines: 1 + (n % 3), total: 2450 * (1 + (n % 4)) });
const SAMPLES: Record<string, { html: string; input: Record<string, unknown>; result: Record<string, unknown> }> = {
	"orders-table": { html: ordersTableHtml, input: { limit: 5 }, result: { orders: [0, 1, 2, 3, 4].map(order), nextCursor: "abc" } },
	"sales-chart": {
		html: salesChartHtml,
		input: { by: "month" },
		result: { by: "month", totals: { orders: 60, units: 440, revenue: 506270 }, groups: [ { month: "2026-01", orders: 21, units: 157, revenue: 185620 }, { month: "2026-02", orders: 18, units: 132, revenue: 148570 }, { month: "2026-03", orders: 21, units: 151, revenue: 172080 } ] },
	},
	"order-form": {
		html: orderFormHtml,
		input: {},
		result: { customers: [ { name: "Karachi Foods", city: "Karachi" }, { name: "Quetta Fresh", city: "Quetta" } ], products: [ { name: "Basmati Rice 5kg", category: "Grains", list_price: 2450 }, { name: "Tea 950g", category: "Beverages", list_price: 1450 } ] },
	},
};
const sample = SAMPLES[widget]!;

const iframe = document.createElement("iframe");
iframe.sandbox.add("allow-scripts", "allow-forms");
iframe.srcdoc = sample.html;
document.body.append(iframe);

const bridge = new AppBridge(null, { name: "PreviewHost", version: "1.0.0" }, { serverTools: {}, openLinks: {} }, { hostContext: { theme } });
bridge.oncalltool = async ({ name, arguments: args }) => {
	log(`widget called ${name} ${JSON.stringify(args)}`);
	if (name === "list_orders") return { content: [{ type: "text", text: "more" }], structuredContent: { orders: [5, 6].map(order) } };
	if (name === "get_sales_summary") return { content: [{ type: "text", text: "regrouped" }], structuredContent: { by: args?.by, totals: { orders: 60, units: 440, revenue: 506270 }, groups: [ { [String(args?.by)]: "Karachi Foods", revenue: 260000 }, { [String(args?.by)]: "Quetta Fresh", revenue: 246270 } ] } };
	if (name === "create_order") return { content: [{ type: "text", text: "saved" }], structuredContent: { order_ref: "SO-2026-0242", customer: "Karachi Foods", ordered_on: "2026-12-30", total: 4900 } };
	return { isError: true, content: [{ type: "text", text: "unknown tool" }] };
};
bridge.onmessage = async (params) => {
	log(`widget sent a message: ${JSON.stringify(params.content)}`);
	return {};
};
bridge.onsizechange = ({ height }) => {
	if (height) iframe.style.height = `${height}px`;
};
bridge.oninitialized = async () => {
	log(`${widget} connected`);
	await bridge.sendToolInput({ arguments: sample.input });
	await bridge.sendToolResult({ content: [{ type: "text", text: "sample" }], structuredContent: sample.result });
};
iframe.addEventListener("load", () => bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!)));
