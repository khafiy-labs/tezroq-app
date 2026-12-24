import { CircleAlert, Inbox, Lock, TriangleAlert, WifiOff } from "lucide-react";
import {
	useState,
	useLayoutEffect,
	useRef,
	type ReactNode,
	type Ref,
} from "react";
import { Button } from "./button";
import { cn } from "./cn";

/** Placeholder bar shaped like the content it replaces. Pulse stops under reduced motion. */
export function Skeleton({ className }: { className?: string }) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"block h-3 rounded-xs bg-divider motion-safe:animate-pulse",
				className,
			)}
		/>
	);
}

function StateIcon({
	tone,
	icon,
}: {
	tone: "neutral" | "danger";
	icon?: ReactNode;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid size-12 place-items-center rounded-full type-heading",
				tone === "danger"
					? "bg-danger-soft text-danger"
					: "bg-neutral-soft text-muted",
			)}
		>
			{icon ??
				(tone === "danger" ? (
					<CircleAlert size={24} strokeWidth={1.8} />
				) : (
					<Inbox size={24} strokeWidth={1.8} />
				))}
		</span>
	);
}

/** Empty list or page: says what to do next and offers one action. */
export function EmptyState({
	title,
	text,
	action,
	icon,
}: {
	title: string;
	text?: string;
	action?: ReactNode;
	/** Replaces the icon of an empty list. */
	icon?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
			<StateIcon tone="neutral" icon={icon} />
			<h3 className="m-0 type-heading text-ink">{title}</h3>
			{text && <p className="m-0 max-w-80 text-muted">{text}</p>}
			{action}
		</div>
	);
}

/** Network or server failure with retry and a copyable request id. */
export function ErrorState({
	title,
	text,
	retry,
	onRetry,
	requestId,
	copy,
	copied,
}: {
	title: string;
	text?: string;
	retry: string;
	onRetry: () => void;
	requestId?: string;
	copy?: string;
	copied?: string;
}) {
	const [done, setDone] = useState(false);
	return (
		<div
			role="alert"
			className="flex flex-col items-center gap-2 px-4 py-8 text-center"
		>
			<StateIcon tone="danger" />
			<h3 className="m-0 type-heading text-ink">{title}</h3>
			{text && <p className="m-0 max-w-80 text-muted">{text}</p>}
			<Button variant="secondary" size="sm" onClick={onRetry}>
				{retry}
			</Button>
			{requestId && copy && (
				<button
					type="button"
					className="border-0 bg-transparent p-1 type-code text-muted underline"
					onClick={() => {
						void navigator.clipboard?.writeText(requestId);
						setDone(true);
					}}
				>
					{requestId} · {done && copied ? copied : copy}
				</button>
			)}
		</div>
	);
}

/** Thin banner at the top of the page while the device is offline. */
export function OfflineBanner({ children }: { children: ReactNode }) {
	return (
		<output className="flex items-center gap-2 bg-ink px-4 py-2 type-small text-canvas">
			<WifiOff aria-hidden="true" size={18} className="shrink-0" />
			<span>{children}</span>
		</output>
	);
}

/** Shown instead of an action the current role cannot take, saying who can. */
export function LockedNotice({ children }: { children: ReactNode }) {
	return (
		<div className="flex items-start gap-2 rounded-sm border border-dashed border-border p-3 type-small text-muted">
			<Lock
				aria-hidden="true"
				size={16}
				strokeWidth={1.8}
				className="mt-0.5 shrink-0"
			/>
			<span className="min-w-0">{children}</span>
		</div>
	);
}

/** Result of an action at the top of a form: what happened, why, and one next step. */
export function Notice({
	tone,
	title,
	children,
	action,
	ref,
}: {
	tone: "danger" | "warning";
	title: string;
	children?: ReactNode;
	action?: ReactNode;
	/** Moves the focus here when no field can take it. */
	ref?: Ref<HTMLDivElement>;
}) {
	const color = tone === "danger" ? "text-danger" : "text-warning";
	return (
		<div
			ref={ref}
			role="alert"
			tabIndex={-1}
			className={cn(
				"flex scroll-mt-24 items-start gap-3 rounded-md p-4 text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus",
				tone === "danger" ? "bg-danger-soft" : "bg-warning-soft",
			)}
		>
			<TriangleAlert
				aria-hidden="true"
				size={20}
				strokeWidth={1.8}
				className={cn("mt-0.5 shrink-0", color)}
			/>
			<div className="grid min-w-0 flex-1 justify-items-start gap-1">
				<strong className={cn("type-body-strong", color)}>{title}</strong>
				{children}
				{action && <div className="mt-2">{action}</div>}
			</div>
		</div>
	);
}

/** Standalone route error, deliberately outside all application chrome. */
export function NotFoundPage({
	ru,
	telegramOnly = false,
	onHome,
}: {
	ru: boolean;
	telegramOnly?: boolean;
	onHome?: () => void;
}) {
	const main = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		main.current?.focus({ preventScroll: true });
	}, []);
	const title = ru ? "Страница не найдена" : "Sahifa topilmadi";
	return (
		<main
			ref={main}
			tabIndex={-1}
			data-not-found
			className="grid min-h-dvh place-items-center bg-canvas px-5 py-8 text-ink outline-none [padding-top:max(2rem,var(--tg-safe-top,0px))] [padding-bottom:max(2rem,var(--tg-safe-bottom,0px))]"
		>
			<div className="flex w-full max-w-sm flex-col items-center gap-3 text-center">
				{!telegramOnly && (
					<span
						aria-hidden="true"
						className="rounded-sm border border-divider bg-panel px-3 py-1 type-small font-semibold text-muted tabular-nums"
					>
						404
					</span>
				)}
				<h1
					className={cn(
						"m-0 text-[24px]/8",
						telegramOnly ? "font-display" : "font-semibold",
					)}
				>
					{telegramOnly ? "404 · " + title : title}
				</h1>
				<p className="m-0 max-w-xs text-muted">
					{telegramOnly
						? ru
							? "Магазин работает только в Telegram."
							: "Do‘kon faqat Telegramda ishlaydi."
						: ru
							? "Адрес страницы изменился или она больше недоступна."
							: "Sahifa manzili o‘zgargan yoki u mavjud emas."}
				</p>
				{onHome && (
					<Button className="mt-2" onClick={onHome}>
						{ru ? "На главную" : "Bosh sahifaga"}
					</Button>
				)}
			</div>
		</main>
	);
}
