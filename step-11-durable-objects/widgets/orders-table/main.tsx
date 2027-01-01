import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { callTool, rupees, useToolResult } from "../shared/use-tool-result.ts";

// The orders table, shown with list_orders results. "Load more" calls
// list_orders again through the host, with the same filters and the cursor.

type Order = { order_ref: string; ordered_on: string; customer: string; city: string; lines: number; total: number };
type Page = { orders: Order[]; nextCursor?: string };

function OrdersTable() {
	const { app, result, setResult, input, error } = useToolResult<Page>("OrdersTable");
	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);

	if (error) return <p className="error">{error}</p>;
	if (!result) return <p className="muted">Loading orders…</p>;
	if (result.orders.length === 0) return <p className="muted">No orders match. Try a different customer, product or dates.</p>;

	async function loadMore() {
		if (!app || !result?.nextCursor) return;
		setLoading(true);
		setLoadError(null);
		const { data, error } = await callTool<Page>(app, "list_orders", { ...(input ?? {}), cursor: result.nextCursor });
		setLoading(false);
		if (error || !data) return setLoadError(error ?? "Couldn't load more orders.");
		setResult({ orders: [...result.orders, ...data.orders], nextCursor: data.nextCursor });
	}

	const total = result.orders.reduce((sum, order) => sum + order.total, 0);
	return (
		<main>
			<h2>Orders</h2>
			<table>
				<caption className="muted" style={{ textAlign: "left", marginBottom: 4 }}>
					{result.orders.length} order(s) shown, worth {rupees(total)}
				</caption>
				<thead>
					<tr>
						<th scope="col">Order</th>
						<th scope="col">Date</th>
						<th scope="col">Customer</th>
						<th scope="col" className="number">Lines</th>
						<th scope="col" className="number">Total</th>
					</tr>
				</thead>
				<tbody>
					{result.orders.map((order) => (
						<tr key={order.order_ref}>
							<td>{order.order_ref}</td>
							<td>{order.ordered_on}</td>
							{/* Customer names are data: React shows them as text, never as HTML. */}
							<td>
								{order.customer}
								<div className="muted">{order.city}</div>
							</td>
							<td className="number">{order.lines}</td>
							<td className="number">{rupees(order.total)}</td>
						</tr>
					))}
				</tbody>
			</table>
			{result.nextCursor && (
				<div className="row">
					<button type="button" onClick={loadMore} disabled={loading}>
						{loading ? "Loading…" : "Load more"}
					</button>
				</div>
			)}
			{loadError && <p className="error">{loadError}</p>}
		</main>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<OrdersTable />
	</StrictMode>,
);
