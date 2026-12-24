import {
	ChevronLeft,
	ChevronRight,
	Package,
	RefreshCw,
	Search,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";

/** The white panel of a list: tabs, toolbar, rows and pages. */
export function ListPanel({ children }: { children: ReactNode }) {
	return (
		<section className="min-w-0 overflow-hidden rounded-md border border-divider bg-panel">
			{children}
		</section>
	);
}
export function Toolbar({ children }: { children: ReactNode }) {
	return (
		<div className="flex flex-wrap items-center gap-2 border-b border-divider px-4 py-3">
			{children}
		</div>
	);
}
/** One row of filter buttons. It scrolls on a phone. */
export function Tabs<K extends string>({
	label,
	items,
	value,
	onChange,
	className,
}: {
	label: string;
	items: { key: K; label: string; count?: number }[];
	value: K;
	onChange: (key: K) => void;
	className?: string;
}) {
	return (
		<fieldset
			className={cn(
				"m-0 flex min-w-0 gap-4 overflow-x-auto border-0 border-b border-divider px-4 py-0",
				className,
			)}
		>
			<legend className="sr-only">{label}</legend>
			{items.map((item) => (
				<button
					key={item.key}
					type="button"
					aria-pressed={value === item.key}
					className={cn(
						"flex min-h-(--size-tap) shrink-0 cursor-pointer items-center gap-1.5 border-b-2 border-transparent px-1 type-small font-semibold text-muted hover:text-ink",
						value === item.key && "border-accent text-link",
					)}
					onClick={() => onChange(item.key)}
				>
					{item.label}
					{item.count !== undefined && (
						<span className="rounded-xs bg-neutral-soft px-1.5 py-0.5 type-caption text-muted tabular-nums">
							{item.count}
						</span>
					)}
				</button>
			))}
		</fieldset>
	);
}
/** A small choice of two to four values, for example a period. */
export function Segments<K extends string>({
	label,
	items,
	value,
	onChange,
}: {
	label: string;
	items: { key: K; label: string }[];
	value: K;
	onChange: (key: K) => void;
}) {
	return (
		<fieldset className="m-0 inline-flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-sm border border-divider bg-panel p-1">
			<legend className="sr-only">{label}</legend>
			{items.map((item) => (
				<button
					key={item.key}
					type="button"
					aria-pressed={value === item.key}
					className="min-h-9 shrink-0 cursor-pointer rounded-xs px-3 type-small font-semibold text-muted hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-link max-md:min-h-(--size-tap)"
					onClick={() => onChange(item.key)}
				>
					{item.label}
				</button>
			))}
		</fieldset>
	);
}
export function SearchField({
	label,
	value,
	onChange,
	className,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	className?: string;
}) {
	return (
		<span className={cn("relative block w-full min-w-0 sm:w-76", className)}>
			<Search
				aria-hidden="true"
				size={17}
				strokeWidth={1.8}
				className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted"
			/>
			<input
				type="search"
				aria-label={label}
				placeholder={label}
				className="min-h-(--size-control) w-full rounded-sm border border-divider bg-panel ps-10 pe-3 type-small"
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
		</span>
	);
}
export function RefreshButton({
	ru,
	busy,
	disabled,
	onClick,
}: {
	ru: boolean;
	busy: boolean;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			variant="secondary"
			className="max-sm:size-(--size-tap) max-sm:p-0"
			disabled={disabled}
			onClick={onClick}
		>
			<RefreshCw
				aria-hidden="true"
				size={16}
				strokeWidth={1.8}
				className={busy ? "motion-safe:animate-spin" : undefined}
			/>
			<span className="max-sm:sr-only">{ru ? "Обновить" : "Yangilash"}</span>
		</Button>
	);
}
export function Pager({
	ru,
	page,
	back,
	next,
	busy,
	onBack,
	onNext,
}: {
	ru: boolean;
	page: number;
	back: boolean;
	next: boolean;
	busy: boolean;
	onBack: () => void;
	onNext: () => void;
}) {
	if (!back && !next) return null;
	return (
		<div className="flex items-center justify-end gap-2 border-t border-divider px-4 py-3">
			<Button variant="secondary" disabled={!back || busy} onClick={onBack}>
				<ChevronLeft aria-hidden="true" size={16} />
				{ru ? "Назад" : "Oldingi"}
			</Button>
			<span className="tabular-nums">{page}</span>
			<Button variant="secondary" disabled={!next || busy} onClick={onNext}>
				{ru ? "Далее" : "Keyingi"}
				<ChevronRight aria-hidden="true" size={16} />
			</Button>
		</div>
	);
}
/** The first picture of a product, or an icon when it has none. */
export function Thumb({
	url,
	className,
}: {
	url?: string | null;
	className?: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid size-11 shrink-0 place-items-center overflow-hidden rounded-sm bg-panel-sunken text-muted",
				className,
			)}
		>
			{url ? (
				<img
					src={url}
					alt=""
					loading="lazy"
					referrerPolicy="no-referrer"
					className="size-full object-cover"
				/>
			) : (
				<Package size={20} strokeWidth={1.6} />
			)}
		</span>
	);
}
/** The text after the user stops typing, so that each letter is not a request. */
export function useSettled(text: string) {
	const [settled, setSettled] = useState(text.trim());
	useEffect(() => {
		const timer = setTimeout(() => setSettled(text.trim()), 300);
		return () => clearTimeout(timer);
	}, [text]);
	return settled;
}
/** "24.12.2026, 10:05". Browsers have no short Uzbek dates, so both languages use this form. */
export function dateTime(value: string | null | undefined) {
	if (!value) return "—";
	return new Date(value).toLocaleString("ru", {
		day: "2-digit",
		month: "2-digit",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}
