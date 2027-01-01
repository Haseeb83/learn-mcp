import { type McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
// Built by npm run build:widgets: one self-contained HTML file per widget.
import orderFormHtml from "../widgets/dist/order-form/index.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table/index.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart/index.html?raw";

// The widgets, as ui:// resources. A tool names one in _meta.ui.resourceUri;
// the host reads it, renders it in a sandboxed iframe beside the tool's
// result, and passes the result in. The HTML is the same for every company:
// a widget only ever shows the data its tool returned for the caller.
export const WIDGETS = {
	ordersTable: "ui://stockroom/orders-table.html",
	salesChart: "ui://stockroom/sales-chart.html",
	orderForm: "ui://stockroom/order-form.html",
} as const;

const HTML: Record<string, { title: string; html: string }> = {
	[WIDGETS.ordersTable]: { title: "Orders table", html: ordersTableHtml },
	[WIDGETS.salesChart]: { title: "Sales chart", html: salesChartHtml },
	[WIDGETS.orderForm]: { title: "Order form", html: orderFormHtml },
};

export function registerWidgets(server: McpServer): void {
	for (const [uri, { title, html }] of Object.entries(HTML)) {
		registerAppResource(server, title, uri, { description: `The ${title.toLowerCase()} widget.`, mimeType: RESOURCE_MIME_TYPE }, async () => ({
			// text/html;profile=mcp-app tells the host to render it, not show its source.
			// Everything is inlined, so the widget needs no outside origins (the
			// host's default security policy, which blocks them all, is fine).
			contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
		}));
	}
}
