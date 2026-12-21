import { TrendingUp, TrendingDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { formatMoney, type Locale, type Money } from "./format";

export type PriceLine = {
	label: string;
	amount: Money;
	/** "+" adds, "-" subtracts; omit for the first (base) line. */
	sign?: "+" | "-";
};

const row = "flex items-baseline justify-between gap-4 py-1.5";

/**
 * Server-calculated order price, in the fixed order: unit price and extras,
 * × quantity, one-off extras, line discount, order discount, delivery, total,
 * then advance and the rest. Zero lines are hidden; nothing is computed here.
 */
export function PriceBreakdown({
	title,
	lines,
	totalLabel,
	total,
	split,
	locale = "uz",
}: {
	title?: string;
	lines: PriceLine[];
	totalLabel: string;
	total: Money;
	split?: { label: string; amount: Money }[];
	locale?: Locale;
}) {
	const shown = lines.filter((l) => !/^-?0+$/.test(l.amount.amount_minor));
	return (
		<section className="rounded-md border border-divider bg-panel p-4">
			{title && <h3 className="m-0 mb-2 type-heading text-ink">{title}</h3>}
			<dl className="m-0 tabular-nums">
				{shown.map((l) => (
					<div key={l.label} className={row}>
						<dt className="text-muted">{l.label}</dt>
						<dd className="m-0 whitespace-nowrap text-ink">
							{l.sign === "-" ? "\u2212" : l.sign === "+" ? "+" : ""}
							{formatMoney(l.amount, locale)}
						</dd>
					</div>
				))}
				<div className={cn(row, "mt-2 border-t border-divider pt-3")}>
					<dt className="font-semibold text-ink">{totalLabel}</dt>
					<dd className="m-0 type-amount-lg whitespace-nowrap text-ink">
						{formatMoney(total, locale)}
					</dd>
				</div>
			</dl>
			{split && split.length > 0 && (
				<dl className="m-0 mt-3 rounded-sm bg-panel-sunken px-3 py-2 tabular-nums">
					{split.map((s) => (
						<div key={s.label} className={row}>
							<dt className="text-muted">{s.label}</dt>
							<dd className="m-0 font-semibold whitespace-nowrap text-ink">
								{formatMoney(s.amount, locale)}
							</dd>
						</div>
					))}
				</dl>
			)}
		</section>
	);
}

/** Payment state of an order: total, paid, advance, due and refunded. */
export function PaymentSummary({
	rows,
	locale = "uz",
}: {
	rows: { label: string; amount: Money; emphasis?: boolean }[];
	locale?: Locale;
}) {
	return (
		<dl className="m-0 rounded-sm bg-panel-sunken px-3 py-2 tabular-nums">
			{rows.map((r) => (
				<div key={r.label} className={row}>
					<dt className="text-muted">{r.label}</dt>
					<dd
						className={cn(
							"m-0 whitespace-nowrap text-ink",
							r.emphasis && "font-semibold",
						)}
					>
						{formatMoney(r.amount, locale)}
					</dd>
				</div>
			))}
		</dl>
	);
}

/** Dashboard metric. The whole card opens the filtered list. */
export function KpiCard({
	icon,
	label,
	value,
	unit,
	delta,
	direction = "flat",
	onOpen,
	pressed,
}: {
	label: string;
	value: ReactNode;
	unit?: string;
	delta?: string;
	direction?: "up" | "down" | "flat";
	onOpen?: () => void;
	/** Set when the card acts as a filter toggle. */
	pressed?: boolean;
	icon?: ReactNode;
}) {
	return (
		<button
			type="button"
			onClick={onOpen}
			aria-pressed={pressed}
			className="flex min-w-0 w-full cursor-pointer flex-col items-start gap-1.5 rounded-md border border-divider bg-panel p-3.5 sm:p-5 text-start shadow-card hover:bg-panel-sunken aria-pressed:border-accent/35 aria-pressed:bg-accent-soft"
		>
			<span className="flex w-full items-center justify-between gap-2 type-small text-muted">
				{label}
				{icon && (
					<span className="hidden rounded-sm bg-accent-soft p-2 text-link sm:flex">
						{icon}
					</span>
				)}
			</span>
			<span className="type-heading xl:type-kpi text-ink tabular-nums">
				{value}
				{unit && (
					<span className="ms-0.5 type-caption text-muted"> {unit}</span>
				)}
			</span>
			{delta && (
				<span
					className={cn(
						"inline-flex items-center gap-1 type-caption sm:type-small font-medium",
						direction === "up" && "text-success",
						direction === "down" && "text-danger",
						direction === "flat" && "text-muted",
					)}
				>
					{direction === "up" ? (
						<TrendingUp aria-hidden="true" size={16} />
					) : direction === "down" ? (
						<TrendingDown aria-hidden="true" size={16} />
					) : null}
					{delta}
				</span>
			)}
		</button>
	);
}
