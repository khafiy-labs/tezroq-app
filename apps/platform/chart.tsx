import { useRef, useState } from "react";
import { type Day, dayText, money, useText } from "./data";

/** Every calendar day of the period, also the days that the API leaves out. */
function fill(days: Day[], until: string, count: number, currency: string) {
	const known = new Map(days.map((d) => [d.day, d]));
	const last = Date.parse(until + "T00:00:00Z");
	return Array.from({ length: count }, (_, i) => {
		const day = new Date(last - (count - 1 - i) * 86_400_000)
			.toISOString()
			.slice(0, 10);
		return known.get(day) ?? { day, currency, sales_minor: "0", orders: 0 };
	});
}
function roundUp(value: number) {
	const power = 10 ** Math.floor(Math.log10(value));
	return ([1, 2, 4, 5, 10].find((step) => step * power >= value) ?? 10) * power;
}

/** Daily sales of one currency. The table below the columns has the same values. */
export function SalesChart({
	days,
	until,
	count,
	currency,
}: {
	days: Day[];
	until: string;
	count: number;
	currency: string;
}) {
	const { ru, t } = useText();
	const rows = fill(
		days.filter((d) => d.currency === currency),
		until,
		count,
		currency,
	);
	const [shown, setShown] = useState<number>();
	const [stop, setStop] = useState(count - 1);
	const plot = useRef<HTMLDivElement>(null);
	const compact = new Intl.NumberFormat(ru ? "ru" : "uz", {
		notation: "compact",
		maximumFractionDigits: 1,
	});
	const values = rows.map((d) => Number(d.sales_minor) / 100);
	const highest = Math.max(...values);
	if (highest <= 0)
		return (
			<p className="m-0 text-muted">
				{t("Bu davrda savdo yo‘q", "За этот период продаж нет")}
			</p>
		);
	const top = roundUp(highest);
	const active = shown === undefined ? undefined : rows[shown];
	const orders = (d: Day) =>
		t(`${d.orders} ta buyurtma`, `Заказов: ${d.orders}`);
	function move(to: number) {
		const next = Math.min(rows.length - 1, Math.max(0, to));
		setStop(next);
		plot.current?.querySelectorAll("button")[next]?.focus();
	}
	return (
		<div>
			<div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
				<div
					aria-hidden="true"
					className="flex h-48 flex-col justify-between text-end type-caption text-muted tabular-nums"
				>
					{[top, top / 2, 0].map((tick) => (
						<span key={tick} className="-my-2">
							{compact.format(tick)}
						</span>
					))}
				</div>
				<div className="relative h-48">
					<div
						aria-hidden="true"
						className="absolute inset-0 flex flex-col justify-between"
					>
						{[0, 1, 2].map((line) => (
							<span key={line} className="h-px bg-divider" />
						))}
					</div>
					<div
						ref={plot}
						className="absolute inset-0 flex"
						onPointerLeave={() => setShown(undefined)}
					>
						{rows.map((d, i) => (
							<button
								key={d.day}
								type="button"
								tabIndex={i === Math.min(stop, rows.length - 1) ? 0 : -1}
								aria-label={`${dayText(d.day)}: ${money(d.sales_minor, currency, ru)}, ${orders(d)}`}
								onPointerEnter={() => setShown(i)}
								onPointerDown={() => setShown(i)}
								onFocus={() => setShown(i)}
								onBlur={() => setShown(undefined)}
								onKeyDown={(e) => {
									const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
									if (!step) return;
									e.preventDefault();
									move(i + step);
								}}
								className="group flex h-full min-w-0 flex-1 items-end justify-center border-0 bg-transparent px-px"
							>
								<span
									className="block w-full max-w-6 rounded-t-xs bg-accent group-hover:bg-accent-active group-focus:bg-accent-active"
									style={{
										height: `${(Math.max(0, values[i]) / top) * 100}%`,
									}}
								/>
							</button>
						))}
					</div>
					{active && shown !== undefined && (
						<div
							aria-hidden="true"
							className="pointer-events-none absolute top-0 z-10 rounded-sm border border-divider bg-panel-raised px-3 py-2 whitespace-nowrap shadow-pop"
							// The same share for the place and the shift keeps the box inside the plot.
							style={{
								left: `${((shown + 0.5) / rows.length) * 100}%`,
								transform: `translateX(-${((shown + 0.5) / rows.length) * 100}%)`,
							}}
						>
							<strong className="block type-body-strong text-ink">
								{money(active.sales_minor, currency, ru)}
							</strong>
							<span className="type-caption text-muted">
								{dayText(active.day)} · {orders(active)}
							</span>
						</div>
					)}
				</div>
				<div
					aria-hidden="true"
					className="col-start-2 mt-2 flex justify-between type-caption text-muted tabular-nums"
				>
					<span>{dayText(rows[0].day)}</span>
					<span>{dayText(rows[Math.floor((rows.length - 1) / 2)].day)}</span>
					<span>{dayText(rows[rows.length - 1].day)}</span>
				</div>
			</div>
			<details className="mt-3 type-small">
				<summary className="cursor-pointer font-semibold text-link">
					{t("Jadval ko‘rinishi", "Показать таблицей")}
				</summary>
				<table className="mt-2 w-full border-collapse type-table tabular-nums">
					<thead>
						<tr className="text-muted">
							<th className="py-1.5 text-start font-medium">
								{t("Kun", "День")}
							</th>
							<th className="py-1.5 text-end font-medium">
								{t("Buyurtma", "Заказы")}
							</th>
							<th className="py-1.5 text-end font-medium">
								{t("Savdo", "Продажи")}
							</th>
						</tr>
					</thead>
					<tbody>
						{[...rows].reverse().map((d) => (
							<tr key={d.day} className="border-t border-divider">
								<td className="py-1.5">{dayText(d.day)}</td>
								<td className="py-1.5 text-end">{d.orders}</td>
								<td className="py-1.5 text-end">
									{money(d.sales_minor, currency, ru)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</details>
		</div>
	);
}
