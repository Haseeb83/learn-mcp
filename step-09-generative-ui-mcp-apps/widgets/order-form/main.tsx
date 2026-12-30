import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { callTool, rupees, useToolResult } from "../shared/use-tool-result.ts";

// The order form, shown with open_order_form results: the company's customers
// and products to choose from. "Record order" calls create_order through the
// host; the server validates everything again, in one transaction, exactly as
// when the model calls it. Then the widget tells the conversation what it did.

type FormData = {
	customers: { name: string; city: string }[];
	products: { name: string; category: string; list_price: number }[];
};
type Created = { order_ref: string; customer: string; ordered_on: string; total: number };
type Line = { product: string; quantity: number };

function OrderForm() {
	const { app, result, error } = useToolResult<FormData>("OrderForm");
	const [customer, setCustomer] = useState("");
	const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState<Created | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);

	if (error) return <p className="error">{error}</p>;
	if (!result) return <p className="muted">Loading the form…</p>;
	if (saved) {
		return (
			<p className="ok">
				Recorded order {saved.order_ref} for {saved.customer} on {saved.ordered_on}, total {rupees(saved.total)}.
			</p>
		);
	}

	const price = (name: string) => result.products.find((product) => product.name === name)?.list_price ?? 0;
	const chosen = lines.filter((line) => line.product);
	const total = chosen.reduce((sum, line) => sum + price(line.product) * line.quantity, 0);
	const duplicate = new Set(chosen.map((line) => line.product)).size !== chosen.length;
	const ready = customer && chosen.length > 0 && !duplicate && chosen.every((line) => line.quantity >= 1 && line.quantity <= 1000);

	const update = (i: number, change: Partial<Line>) => setLines(lines.map((line, j) => (j === i ? { ...line, ...change } : line)));

	async function submit(event: React.FormEvent) {
		event.preventDefault();
		if (!app || !ready) return;
		setSaving(true);
		setSaveError(null);
		const { data, error } = await callTool<Created>(app, "create_order", { customer, items: chosen });
		setSaving(false);
		if (error || !data) return setSaveError(error ?? "The order wasn't saved.");
		setSaved(data);
		// So the conversation knows what happened in the widget.
		await app.sendMessage({
			role: "user",
			content: [{ type: "text", text: `I recorded order ${data.order_ref} for ${data.customer} in the order form, total ${rupees(data.total)}.` }],
		});
	}

	return (
		<form onSubmit={submit}>
			<h2>New order</h2>
			<div className="row">
				<label htmlFor="customer">Customer</label>
				<select id="customer" value={customer} onChange={(event) => setCustomer(event.target.value)} required>
					<option value="">Choose a customer…</option>
					{result.customers.map((c) => (
						<option key={c.name} value={c.name}>
							{c.name} ({c.city})
						</option>
					))}
				</select>
			</div>
			{lines.map((line, i) => (
				<div className="row" key={i}>
					<label className="muted" htmlFor={`product-${i}`}>
						Product {i + 1}
					</label>
					<select id={`product-${i}`} value={line.product} onChange={(event) => update(i, { product: event.target.value })}>
						<option value="">Choose a product…</option>
						{result.products.map((p) => (
							<option key={p.name} value={p.name}>
								{p.name}, {rupees(p.list_price)}
							</option>
						))}
					</select>
					<label className="muted" htmlFor={`quantity-${i}`}>
						Qty
					</label>
					<input
						id={`quantity-${i}`}
						type="number"
						min={1}
						max={1000}
						value={line.quantity}
						onChange={(event) => update(i, { quantity: Number(event.target.value) })}
						style={{ width: 80 }}
					/>
					{lines.length > 1 && (
						<button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove product ${i + 1}`}>
							Remove
						</button>
					)}
				</div>
			))}
			<div className="row">
				<button type="button" onClick={() => setLines([...lines, { product: "", quantity: 1 }])} disabled={lines.length >= 20}>
					Add a product
				</button>
			</div>
			{duplicate && <p className="error">Each product can be listed once: change its quantity instead.</p>}
			<div className="row">
				<button type="submit" className="primary" disabled={!ready || saving}>
					{saving ? "Recording…" : `Record order (${rupees(total)})`}
				</button>
			</div>
			<p className="muted">Prices are today's list prices; the server works out the final total.</p>
			{saveError && <p className="error">{saveError}</p>}
		</form>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<OrderForm />
	</StrictMode>,
);
