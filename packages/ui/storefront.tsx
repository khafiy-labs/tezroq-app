import { type LucideIcon, Package } from "lucide-react";
import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { badgeVariants } from "./components";
import { formatMoney, type Locale, type Money } from "./format";
import { plainClick } from "./shop-shell";
import { Skeleton } from "./states";
import type { Scheme } from "./store-theme";

/** Placeholder of one text line. `className` has the line height of the real text. */
export function TextSkeleton({
	className,
	bar,
}: {
	className: string;
	bar?: string;
}) {
	return (
		<span className={cn("flex items-center", className)}>
			<Skeleton
				className={cn("h-3.5 w-full rounded-full bg-(--placeholder)", bar)}
			/>
		</span>
	);
}

/** Main action of a buyer page. While `busy` it shows a spinner and takes no taps. */
export function Action({
	busy,
	className,
	children,
	type = "button",
	disabled,
	...props
}: ComponentProps<"button"> & { busy?: boolean }) {
	return (
		<button
			type={type}
			disabled={disabled || busy}
			aria-busy={busy}
			className={cn(
				"flex min-h-13.5 min-w-0 cursor-pointer items-center justify-center gap-2.5 rounded-md bg-accent px-4.5 py-2 text-base/5 font-semibold text-on-accent motion-safe:transition-[background-color,color,scale] motion-safe:duration-200 motion-safe:enabled:active:scale-96 disabled:cursor-default disabled:bg-panel-sunken disabled:text-muted",
				className,
			)}
			{...props}
		>
			{busy && (
				<span
					aria-hidden="true"
					className="size-5 shrink-0 rounded-full border-[2.5px] border-current border-e-transparent motion-safe:animate-spin"
				/>
			)}
			{children}
		</button>
	);
}
/** Second action of a buyer page, on the ground color. */
export const quietAction = "bg-panel text-ink disabled:bg-panel";

/** Full page state: what happened and the next step. */
export function Message({
	icon: Icon,
	title,
	text,
	action,
	problem,
	dead,
}: {
	icon: LucideIcon;
	title: string;
	text?: string;
	action?: ReactNode;
	/** Announces a failure. */
	problem?: boolean;
	/** Hides the menu, because no page of the store can open. */
	dead?: boolean;
}) {
	return (
		<section
			role={problem ? "alert" : undefined}
			data-message=""
			data-no-nav={dead ? "" : undefined}
			className="flex flex-1 flex-col items-center justify-center gap-3.5 px-3 pt-6 pb-15 text-center motion-safe:transition-[opacity,translate] motion-safe:duration-400 starting:translate-y-6 starting:opacity-0"
		>
			<span
				aria-hidden="true"
				className="grid size-24 place-items-center rounded-[30px] bg-panel"
			>
				<Icon size={42} strokeWidth={1.5} />
			</span>
			<h1 className="m-0 pt-1.5 font-display text-[22px]/7 font-normal">
				{title}
			</h1>
			{text && <p className="m-0 max-w-72.5 text-muted">{text}</p>}
			{action}
		</section>
	);
}

/** Product image, or a box when the product has none. The parent sets the size. */
/** Shows an image only when all of it is here, so it does not appear in strips. */
export function SmoothImage({
	src,
	alt = "",
	whole,
}: {
	src: string;
	alt?: string;
	/** Shows all of the image instead of a full frame. */
	whole?: boolean;
}) {
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const image = useRef<HTMLImageElement>(null);
	// An image that the browser already has appears at once.
	useLayoutEffect(() => {
		if (image.current?.complete && image.current.naturalWidth)
			setState("ready");
	}, []);
	if (state === "failed")
		return (
			<Package
				role={alt ? "img" : undefined}
				aria-label={alt || undefined}
				aria-hidden={!alt}
				strokeWidth={1}
				className="size-[42%] max-h-24 max-w-24"
			/>
		);
	return (
		<img
			ref={image}
			src={src}
			alt={alt}
			loading="lazy"
			decoding="async"
			onLoad={() => setState("ready")}
			onError={() => setState("failed")}
			className={cn(
				// In the flow of a grid, a tall image makes its row taller than the frame.
				"absolute inset-0 size-full transition-opacity duration-300 motion-reduce:transition-none",
				whole ? "object-contain" : "object-cover",
				state === "loading" && "opacity-0",
			)}
		/>
	);
}

export function ProductImage({
	src,
	preview,
	alt = "",
	whole,
	className,
}: {
	src?: string;
	/** A small copy that shows until `src` is here. */
	preview?: string;
	alt?: string;
	/** Shows all of the image instead of a full frame. */
	whole?: boolean;
	className?: string;
}) {
	return (
		<span
			style={
				preview
					? { backgroundImage: `url(${JSON.stringify(preview)})` }
					: undefined
			}
			className={cn(
				"relative grid shrink-0 place-items-center overflow-hidden bg-center text-muted",
				whole
					? "bg-panel bg-contain bg-no-repeat"
					: "bg-(--placeholder,var(--panel-sunken)) bg-cover",
				className,
			)}
		>
			{src ? (
				<SmoothImage key={src} src={src} alt={alt} whole={whole} />
			) : (
				<Package
					aria-hidden="true"
					strokeWidth={1}
					className="size-[42%] max-h-24 max-w-24"
				/>
			)}
		</span>
	);
}

const cardShape = (row?: boolean) =>
	row
		? "items-center gap-3.5 border-t border-divider py-3 first:border-t-0"
		: "flex-col gap-2.25 rounded-lg";
const cardImage = (row?: boolean) =>
	row ? "size-21 rounded-md" : "aspect-4/5 w-full rounded-lg";
const cardText = (row?: boolean) =>
	cn(
		"min-w-0",
		row ? "flex-1" : "grid grow grid-rows-[1fr_auto] gap-2.25 px-0.5",
	);

/** Has the same size as a `ProductCard` with a short name. */
export function CardSkeleton({ row }: { row?: boolean }) {
	return (
		<div className={cn("flex min-w-0", cardShape(row))}>
			<Skeleton
				className={cn("h-auto shrink-0 bg-(--placeholder)", cardImage(row))}
			/>
			<span className={cardText(row)}>
				<TextSkeleton className={row ? "h-5.5" : "h-5"} bar="w-4/5" />
				<TextSkeleton className={row ? "h-7.25 pt-1.25" : "h-6"} bar="w-3/5" />
			</span>
		</div>
	);
}

/** Catalogue card. `row` puts the image beside the text, for a list inside one panel. */
export function ProductCard({
	href,
	name,
	priceText,
	image,
	row,
	onOpen,
}: {
	/** Replaces the page load of a plain click. */
	onOpen: () => void;
	href: string;
	name: string;
	/** Price, or a text such as "Narx so‘rov bo‘yicha". */
	priceText: string;
	image?: string;
	row?: boolean;
}) {
	return (
		<a
			href={href}
			onClick={(event) => {
				if (!plainClick(event)) return;
				event.preventDefault();
				onOpen();
			}}
			className={cn(
				"flex min-w-0 text-ink no-underline motion-safe:transition-[scale] motion-safe:duration-200 motion-safe:active:scale-96",
				cardShape(row),
			)}
		>
			<ProductImage src={image} className={cardImage(row)} />
			<span className={cardText(row)}>
				<span
					className={cn(
						"line-clamp-2",
						row ? "text-base/5.5" : "text-[15px]/5",
					)}
				>
					{name}
				</span>
				<span className={cn("block font-bold tabular-nums", row && "pt-1.25")}>
					{priceText}
				</span>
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
		<div className="flex flex-col gap-3">
			{options.map((o) => {
				const chosen = o.values.find((v) => v.value === selected[o.name]);
				return (
					<fieldset
						key={o.name}
						className="m-0 min-w-0 rounded-lg border-0 bg-panel p-4"
					>
						{/* A floated legend keeps its place inside the panel. */}
						<legend className="float-start mb-3 flex w-full justify-between gap-4 p-0 font-semibold">
							{o.label}
							{chosen && (
								<span className="font-normal text-muted">{chosen.label}</span>
							)}
						</legend>
						<div className="clear-both flex flex-wrap gap-2">
							{o.values.map((v) => (
								<label
									key={v.value}
									className="relative inline-flex min-h-11.5 min-w-13 cursor-pointer items-center justify-center gap-2 rounded-[14px] bg-panel-sunken px-4 font-semibold text-ink has-checked:bg-accent has-checked:text-on-accent has-disabled:cursor-not-allowed has-disabled:text-muted has-disabled:line-through has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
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
