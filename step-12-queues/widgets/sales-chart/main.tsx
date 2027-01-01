import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { callTool, rupees, useToolResult } from "../shared/use-tool-result.ts";

// The sales chart, shown with get_sales_summary results: one bar per month,
// product or customer. The buttons regroup it by calling get_sales_summary
// again through the host. Bars are plain SVG, so the widget needs no chart
// library and stays small. Values are written beside each bar, so the chart
// doesn't rely on colour or length alone.

type By = "month" | "product" | "customer";
type Summary = { by: By; totals: { orders: number; units: number; revenue: number }; groups: Record<string, string | number | null>[] };

const BAR_HEIGHT = 22;
const LABEL_WIDTH = 150;
const CHART_WIDTH = 520;

function SalesChart() {
	const { app, result, setResult, input, error } = useToolResult<Summary>("SalesChart");
	const [busy, setBusy] = useState(false);
	const [regroupError, setRegroupError] = useState<string | null>(null);

	if (error) return <p className="error">{error}</p>;
	if (!result) return <p className="muted">Loading sales…</p>;

	async function regroup(by: By) {
		if (!app) return;
		setBusy(true);
		setRegroupError(null);
		const { data, error } = await callTool<Summary>(app, "get_sales_summary", { ...(input ?? {}), by });
		setBusy(false);
		if (error || !data) return setRegroupError(error ?? "Couldn't regroup the chart.");
		setResult(data);
	}

	const groups = result.groups.map((group) => ({ label: String(group[result.by] ?? ""), revenue: Number(group.revenue ?? 0) }));
	const max = Math.max(1, ...groups.map((group) => group.revenue));
	const height = groups.length * (BAR_HEIGHT + 6);
	return (
		<main>
			<h2>Sales by {result.by}</h2>
			<p className="muted">
				{result.totals.orders} orders, {result.totals.units} units, {rupees(result.totals.revenue)} in total
			</p>
			<div className="row" role="group" aria-label="Group sales by">
				{(["month", "product", "customer"] as const).map((by) => (
					<button key={by} type="button" onClick={() => regroup(by)} disabled={busy || by === result.by} aria-pressed={by === result.by}>
						By {by}
					</button>
				))}
			</div>
			{regroupError && <p className="error">{regroupError}</p>}
			{groups.length === 0 ? (
				<p className="muted">No sales in this range.</p>
			) : (
				<svg width="100%" viewBox={`0 0 ${CHART_WIDTH} ${height}`} role="img" aria-label={`Revenue by ${result.by}`}>
					{groups.map((group, i) => {
						const width = ((CHART_WIDTH - LABEL_WIDTH - 90) * group.revenue) / max;
						const y = i * (BAR_HEIGHT + 6);
						return (
							<g key={group.label}>
								<text x={LABEL_WIDTH - 6} y={y + BAR_HEIGHT / 2} textAnchor="end" dominantBaseline="middle" fontSize="12" fill="currentColor">
									{group.label.length > 22 ? `${group.label.slice(0, 21)}…` : group.label}
								</text>
								<rect x={LABEL_WIDTH} y={y} width={Math.max(2, width)} height={BAR_HEIGHT} rx="3" fill="var(--accent)" />
								<text x={LABEL_WIDTH + width + 6} y={y + BAR_HEIGHT / 2} dominantBaseline="middle" fontSize="12" fill="currentColor">
									{rupees(group.revenue)}
								</text>
							</g>
						);
					})}
				</svg>
			)}
		</main>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<SalesChart />
	</StrictMode>,
);
