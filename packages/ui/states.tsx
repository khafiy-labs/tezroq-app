import { CircleAlert, Inbox } from "lucide-react";
import { useState, type ReactNode } from "react";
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

function StateIcon({ tone }: { tone: "neutral" | "danger" }) {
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
			{tone === "danger" ? (
				<CircleAlert size={24} strokeWidth={1.8} />
			) : (
				<Inbox size={24} strokeWidth={1.8} />
			)}
		</span>
	);
}

/** Empty list or page: says what to do next and offers one action. */
export function EmptyState({
	title,
	text,
	action,
}: {
	title: string;
	text?: string;
	action?: ReactNode;
}) {
	return (
		<div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
			<StateIcon tone="neutral" />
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
			{children}
		</output>
	);
}

/** Shown instead of an action the current role cannot take, saying who can. */
export function LockedNotice({ children }: { children: ReactNode }) {
	return (
		<div className="flex items-start gap-2 rounded-sm border border-dashed border-border p-3 type-small text-muted">
			{children}
		</div>
	);
}
