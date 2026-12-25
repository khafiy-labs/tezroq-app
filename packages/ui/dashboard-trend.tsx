import { useState } from "react";
import { cn } from "./cn";
import { moneyText } from "./format";

export type TrendDay = {
	day: string;
	sales_minor?: string;
	receipts_minor?: string;
	orders?: string;
	inquiries?: string;
	order_value_minor?: string;
	payment_count?: string;
	net_receipts_minor?: string;
};
type Metric = "sales_minor" | "receipts_minor" | "orders";
const names: Record<Metric, [string, string]> = {
	sales_minor: ["Savdo", "Продажи"],
	receipts_minor: ["Qabul qilingan to‘lovlar", "Полученные оплаты"],
	orders: ["Buyurtmalar", "Заказы"],
};

function shortDate(day: string) {
	return day.slice(8, 10) + "." + day.slice(5, 7);
}

/** All amounts stay integer minor units. Only the drawing height uses a ratio. */
export function DashboardTrend({
	trend,
	finance,
	orders,
	ru,
	currency,
}: {
	trend: TrendDay[];
	finance: boolean;
	orders: boolean;
	ru: boolean;
	currency: string;
}) {
	const i = ru ? 1 : 0;
	const available: Metric[] = [
		...(finance ? (["sales_minor", "receipts_minor"] as const) : []),
		...(orders ? (["orders"] as const) : []),
	];
	const [chosenMetric, setMetric] = useState<Metric>(
		finance ? "sales_minor" : "orders",
	);
	const [period, setPeriod] = useState(7);
	const [selectedDay, setSelected] = useState<string>();
	const metric = available.includes(chosenMetric) ? chosenMetric : available[0];
	if (!metric || !trend.length) return null;

	// The server sends newest first; the graph reads chronologically.
	const days = trend.slice(0, period).reverse();
	const values = days.map((day) => BigInt(day[metric] ?? "0"));
	const total = values.reduce((sum, n) => sum + n, 0n);
	const max = values.reduce((m, n) => (n > m ? n : m), 0n);
	const selected = days.findIndex((day) => day.day === selectedDay);
	const active = selected < 0 ? days.length - 1 : selected;
	const current = days[active];
	const value = (n: bigint) =>
		metric === "orders" ? String(n) : moneyText(String(n)) + " " + currency;
	const group = cn("flex flex-wrap gap-1 rounded-sm bg-panel-sunken p-1");
	const chip = (pressed: boolean) =>
		cn(
			"min-h-9 rounded-sm px-3 type-small font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-focus",
			pressed ? "bg-panel text-ink shadow-card" : "text-muted hover:text-ink",
		);

	return (
		<figure
			aria-label={ru ? "Динамика магазина" : "Do‘kon dinamikasi"}
			className="m-0 min-w-0 rounded-md border border-divider bg-panel p-4 shadow-card"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<figcaption className="min-w-0">
					<h2 className="m-0 type-heading text-ink">
						{ru ? "Динамика магазина" : "Do‘kon dinamikasi"}
					</h2>
					<p className="m-0 mt-1 type-small text-muted">
						{shortDate(days[0].day)} – {shortDate(days[days.length - 1].day)}
						{ru ? " · по часовому поясу магазина" : " · do‘kon vaqti"}
					</p>
				</figcaption>
				<fieldset className={group + " min-w-0 border-0"}>
					<legend className="sr-only">{ru ? "Период" : "Davr"}</legend>
					{[7, 14, 30].map((n) => (
						<button
							key={n}
							type="button"
							className={chip(period === n)}
							aria-pressed={period === n}
							onClick={() => {
								setPeriod(n);
								setSelected(undefined);
							}}
						>
							{n} {ru ? "дн." : "kun"}
						</button>
					))}
				</fieldset>
			</div>
			<fieldset className="mt-4 flex min-w-0 flex-wrap gap-2 border-0 p-0">
				<legend className="sr-only">
					{ru ? "Показатель" : "Grafik ko‘rsatkichi"}
				</legend>
				{available.map((key) => (
					<button
						key={key}
						type="button"
						aria-pressed={metric === key}
						onClick={() => setMetric(key)}
						className={cn(
							"rounded-sm border border-divider px-3 py-2 type-small font-semibold focus-visible:outline-2 focus-visible:outline-focus",
							key === metric
								? "border-link bg-accent-soft text-link"
								: "text-muted hover:bg-panel-sunken",
						)}
					>
						{names[key][i]}
					</button>
				))}
			</fieldset>
			<div className="mt-4 flex flex-wrap items-end justify-between gap-3">
				<div className="min-w-0">
					<div className="type-small text-muted">
						{ru ? "За период" : "Davr bo‘yicha jami"}
					</div>
					<strong className="block break-words type-heading tabular-nums text-ink">
						{value(total)}
					</strong>
				</div>
				<div className="min-w-0 text-right">
					<div className="type-small text-muted">{shortDate(current.day)}</div>
					<strong
						aria-live="polite"
						className="block break-words type-small tabular-nums text-ink"
					>
						{value(values[active])}
					</strong>
				</div>
			</div>
			<div className="relative mt-5 min-w-0">
				<span className="type-caption text-muted">{value(max)}</span>
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 bottom-0 top-6 flex flex-col justify-between pb-7"
				>
					{[0, 1, 2, 3].map((n) => (
						<span key={n} className="border-t border-divider" />
					))}
				</div>
				<div
					className="relative grid h-40 min-w-0 items-end gap-px sm:gap-1"
					style={{
						gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
					}}
				>
					{days.map((day, index) => {
						const height =
							max > 0n ? Number((values[index] * 1000n) / max) / 10 : 0;
						return (
							<button
								key={day.day}
								type="button"
								title={shortDate(day.day) + " · " + value(values[index])}
								aria-label={
									day.day +
									" · " +
									names[metric][i] +
									" · " +
									value(values[index])
								}
								aria-pressed={index === active}
								tabIndex={-1}
								onMouseEnter={() => setSelected(day.day)}
								onFocus={() => setSelected(day.day)}
								onClick={() => setSelected(day.day)}
								className="group relative flex h-40 min-w-0 items-end justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-focus"
							>
								<span
									className={cn(
										"block w-full max-w-10 rounded-t-sm",
										index === active
											? "bg-accent"
											: "bg-muted/40 group-hover:bg-accent",
									)}
									style={{ height: height > 0 ? height + "%" : "2px" }}
								/>
							</button>
						);
					})}
				</div>
				<div className="flex justify-between gap-2 pt-2 type-caption text-muted">
					<span>{shortDate(days[0].day)}</span>
					<span>{shortDate(days[Math.floor((days.length - 1) / 2)].day)}</span>
					<span>{shortDate(days[days.length - 1].day)}</span>
				</div>
			</div>
			<div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
				<label className="flex min-w-0 items-center gap-2 type-small text-muted">
					<span>{ru ? "Дата" : "Sana"}</span>
					<select
						aria-label={ru ? "Дата графика" : "Grafik sanasi"}
						className="min-h-9 min-w-0 rounded-sm border border-divider bg-panel px-2 type-small text-ink focus-visible:outline-2 focus-visible:outline-focus"
						value={current.day}
						onChange={(e) => setSelected(e.target.value)}
					>
						{days.map((day) => (
							<option key={day.day} value={day.day}>
								{shortDate(day.day)}
							</option>
						))}
					</select>
				</label>
				{max === 0n && (
					<p className="m-0 type-caption text-muted">
						{ru ? "За период операций нет" : "Bu davrda harakat bo‘lmagan"}
					</p>
				)}
			</div>
		</figure>
	);
}
