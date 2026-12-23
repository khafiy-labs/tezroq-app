import { useEffect, useState } from "react";
import mark from "./assets/tijoratchi-symbol.svg";
import { Button } from "./button";
import { cn } from "./cn";
import { formatMoney, type Locale, type Money } from "./format";
import { badgeVariants } from "./components";
import type { Scheme } from "./store-theme";

/** Catalogue card: image, name, price and an optional tag. Sold-out items stay visible. `row` puts the image beside the text. */
export function ProductCard({
	href,
	name,
	price,
	oldPrice,
	priceText,
	image,
	imageAlt = "",
	tag,
	soldOut,
	row,
	locale = "uz",
}: {
	href: string;
	name: string;
	price?: Money;
	oldPrice?: Money;
	/** Used instead of a price, e.g. "Narx so‘rov bo‘yicha". */
	priceText?: string;
	image?: string;
	imageAlt?: string;
	/** Short label such as "−20%", "Tugagan" or "Buyurtmaga · 1 kun". */
	tag?: string;
	soldOut?: boolean;
	row?: boolean;
	locale?: Locale;
}) {
	return (
		<a
			href={href}
			className={cn(
				"min-w-0 gap-1 overflow-hidden rounded-md border border-divider bg-panel shadow-card text-ink no-underline hover:shadow-pop",
				row
					? "grid min-h-24 grid-cols-[6rem_1fr] grid-rows-[1fr_1fr]"
					: "flex flex-col pb-3.5",
			)}
		>
			<span
				className={cn(
					"relative block overflow-hidden bg-panel-sunken",
					row ? "row-span-2 aspect-square" : "aspect-4/5",
				)}
			>
				{!image && (
					<img
						src={mark}
						alt=""
						className="absolute inset-0 m-auto w-1/3 opacity-45"
					/>
				)}
				{image && (
					<img
						src={image}
						alt={imageAlt}
						loading="lazy"
						className={cn("size-full object-cover", soldOut && "opacity-45")}
					/>
				)}
				{tag && (
					<span
						className={cn(
							badgeVariants({ tone: soldOut ? "neutral" : "danger" }),
							"absolute start-2 top-2",
						)}
					>
						{tag}
					</span>
				)}
			</span>
			<span
				className={cn(
					"mx-3 mt-1 line-clamp-2 type-table text-ink",
					row && "self-end",
				)}
			>
				{name}
			</span>
			<span
				className={cn(
					"mx-3 font-semibold tabular-nums",
					soldOut ? "text-muted" : "text-ink",
				)}
			>
				{price ? formatMoney(price, locale) : priceText}
				{oldPrice && (
					<s className="ms-1.5 font-normal text-muted">
						{formatMoney(oldPrice, locale)}
					</s>
				)}
			</span>
		</a>
	);
}

export type PickerOption = {
	name: string;
	label: string;
	values: {
		value: string;
		label: string;
		swatch?: string;
		available: boolean;
	}[];
};

/** One radio group per option. Unavailable values stay visible but disabled. */
export function VariantPicker({
	options,
	selected,
	onChange,
	unavailable,
}: {
	options: PickerOption[];
	selected: Record<string, string | undefined>;
	onChange: (name: string, value: string) => void;
	/** Appended to the accessible name of a disabled value, e.g. "tugagan". */
	unavailable: string;
}) {
	return (
		<div className="flex flex-col gap-4">
			{options.map((o) => {
				const chosen = o.values.find((v) => v.value === selected[o.name]);
				return (
					<fieldset key={o.name} className="m-0 border-0 p-0">
						<legend className="mb-2 p-0 type-small font-semibold text-muted">
							{o.label}
							{chosen && <span className="text-ink">: {chosen.label}</span>}
						</legend>
						<div className="flex flex-wrap gap-2">
							{o.values.map((v) => (
								<label
									key={v.value}
									className="inline-flex min-h-(--size-tap) min-w-13 cursor-pointer items-center justify-center gap-2 rounded-sm border border-divider bg-panel-sunken px-3 type-body font-semibold text-ink has-checked:border-accent has-checked:bg-accent-soft has-checked:text-link has-disabled:cursor-not-allowed has-disabled:border-dashed has-disabled:text-muted has-disabled:line-through has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
								>
									<input
										type="radio"
										className="sr-only"
										name={o.name}
										value={v.value}
										checked={selected[o.name] === v.value}
										disabled={!v.available}
										onChange={() => onChange(o.name, v.value)}
									/>
									{v.swatch && (
										<span
											aria-hidden="true"
											className="size-4 rounded-full shadow-[inset_0_0_0_1px_var(--border)]"
											style={{ background: v.swatch }}
										/>
									)}
									{v.label}
									{!v.available && (
										<span className="sr-only">, {unavailable}</span>
									)}
								</label>
							))}
						</div>
					</fieldset>
				);
			})}
		</div>
	);
}

function remaining(expiresAt: string, now: number) {
	return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
}

/**
 * Countdown for a reservation. Pass `serverOffsetMs` (server time − device time)
 * so a wrong device clock does not change the result.
 */
export function ReservationTimer({
	expiresAt,
	serverOffsetMs = 0,
	title,
	text,
	expiredTitle,
	expiredText,
	refresh,
	onRefresh,
	onExpire,
}: {
	expiresAt: string;
	serverOffsetMs?: number;
	title: string;
	text: string;
	expiredTitle: string;
	expiredText: string;
	refresh: string;
	onRefresh: () => void;
	onExpire?: () => void;
}) {
	const [left, setLeft] = useState(() =>
		remaining(expiresAt, Date.now() + serverOffsetMs),
	);
	useEffect(() => {
		const tick = () => {
			const next = remaining(expiresAt, Date.now() + serverOffsetMs);
			setLeft(next);
			if (next === 0) onExpire?.();
			return next;
		};
		if (tick() === 0) return;
		const id = setInterval(() => {
			if (tick() === 0) clearInterval(id);
		}, 1000);
		return () => clearInterval(id);
	}, [expiresAt, serverOffsetMs, onExpire]);
	const expired = left === 0;
	const mm = String(Math.floor(left / 60)).padStart(2, "0");
	const ss = String(left % 60).padStart(2, "0");
	return (
		<div
			role={expired ? "alert" : "timer"}
			className={cn(
				"flex items-center gap-3 rounded-md px-4 py-3",
				expired ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning",
			)}
		>
			<div className="type-small">
				<strong className="m-0 block type-body-strong text-current">
					{expired ? expiredTitle : title}
				</strong>
				{expired ? expiredText : text}
			</div>
			{expired ? (
				<Button
					variant="secondary"
					size="sm"
					className="ms-auto"
					onClick={onRefresh}
				>
					{refresh}
				</Button>
			) : (
				<span
					className="ms-auto type-amount-lg tabular-nums"
					aria-hidden="true"
				>
					{mm}:{ss}
				</span>
			)}
		</div>
	);
}

/** Individual price offer (furniture). Only the latest version can be accepted. */
export function QuoteCard({
	title,
	version,
	amount,
	split,
	note,
	stale,
	staleText,
	accept,
	onAccept,
	busy,
	locale = "uz",
}: {
	title: string;
	version: string;
	amount: Money;
	split?: { label: string; amount: Money }[];
	note?: string;
	stale?: boolean;
	staleText?: string;
	accept: string;
	onAccept: () => void;
	busy?: boolean;
	locale?: Locale;
}) {
	return (
		<section
			className={cn(
				"flex flex-col gap-3 rounded-md border border-divider bg-panel p-4",
				stale && "border-dashed",
			)}
		>
			<div className="flex items-center justify-between gap-2">
				<h3 className="m-0 type-heading text-ink">{title}</h3>
				<span
					className={badgeVariants({ tone: stale ? "neutral" : "warning" })}
				>
					{version}
				</span>
			</div>
			<div
				className={cn(
					"type-amount-lg tabular-nums",
					stale ? "text-muted line-through" : "text-ink",
				)}
			>
				{formatMoney(amount, locale)}
			</div>
			{!stale && split && split.length > 0 && (
				<dl className="m-0 rounded-sm bg-panel-sunken px-3 py-2 tabular-nums">
					{split.map((s) => (
						<div key={s.label} className="flex justify-between gap-4 py-1.5">
							<dt className="text-muted">{s.label}</dt>
							<dd className="m-0 font-semibold whitespace-nowrap text-ink">
								{formatMoney(s.amount, locale)}
							</dd>
						</div>
					))}
				</dl>
			)}
			{(stale ? staleText : note) && (
				<p className="m-0 type-small text-muted">{stale ? staleText : note}</p>
			)}
			{!stale && (
				<Button
					size="block"
					aria-busy={busy}
					disabled={busy}
					onClick={onAccept}
				>
					{accept}
				</Button>
			)}
		</section>
	);
}

function documentScheme(): Scheme {
	return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}
/** Current `data-theme` of <html>, updated when it changes. */
export function useDocumentScheme(): Scheme {
	const [scheme, setScheme] = useState(documentScheme);
	useEffect(() => {
		const observer = new MutationObserver(() => setScheme(documentScheme()));
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme"],
		});
		return () => observer.disconnect();
	}, []);
	return scheme;
}
