import { cn } from "@tezroq/ui/cn";
import { StatusBadge } from "@tezroq/ui/components";
import { ErrorState, Skeleton } from "@tezroq/ui/states";
import type { ReactNode } from "react";
import { failure, useText } from "./data";

export function Card({
	title,
	children,
	className,
}: {
	title: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<section
			className={cn(
				"min-w-0 rounded-md border border-divider bg-panel p-4 shadow-card sm:p-5",
				className,
			)}
		>
			<h2 className="m-0 mb-3 type-heading text-ink">{title}</h2>
			{children}
		</section>
	);
}

export function Tiles({ children }: { children: ReactNode }) {
	return (
		<dl className="m-0 grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</dl>
	);
}
/** One number. `previous` adds the change from the previous period. */
export function Tile({
	label,
	value,
	current,
	previous,
	note,
	goodWhenUp = true,
}: {
	label: string;
	value: ReactNode;
	current?: number;
	previous?: number;
	note?: ReactNode;
	goodWhenUp?: boolean;
}) {
	const { t } = useText();
	const change =
		current !== undefined && previous
			? Math.round(((current - previous) / Math.abs(previous)) * 100)
			: undefined;
	return (
		<div className="flex min-w-0 flex-col gap-1 rounded-md border border-divider bg-panel p-3.5 shadow-card sm:p-5">
			<dt className="type-small text-muted">{label}</dt>
			<dd className="m-0 type-body-strong text-ink sm:type-amount-lg">
				{value}
			</dd>
			{change !== undefined && (
				<dd
					className={cn(
						"m-0 type-caption",
						!change
							? "text-muted"
							: change > 0 === goodWhenUp
								? "text-success"
								: "text-danger",
					)}
				>
					{change > 0 ? "▲ +" : change < 0 ? "▼ −" : ""}
					{Math.abs(change)}%{" "}
					<span className="text-muted">
						{t("oldingi davrga nisbatan", "к прошлому периоду")}
					</span>
				</dd>
			)}
			{note && <dd className="m-0 type-caption text-muted">{note}</dd>}
		</div>
	);
}

export function State({ suspended }: { suspended: boolean }) {
	const { t } = useText();
	return (
		<StatusBadge tone={suspended ? "danger" : "success"}>
			{suspended
				? t("To‘xtatilgan", "Приостановлен")
				: t("Ishlayapti", "Работает")}
		</StatusBadge>
	);
}

export function Waiting() {
	const { t } = useText();
	return (
		<output className="grid gap-3">
			<span className="sr-only">{t("Yuklanmoqda…", "Загрузка…")}</span>
			<Skeleton className="h-24 w-full rounded-md" />
			<Skeleton className="h-64 w-full rounded-md" />
		</output>
	);
}
export function Failed({ error, retry }: { error: Error; retry: () => void }) {
	const { t } = useText();
	return (
		<ErrorState
			title={failure(error, t)}
			retry={t("Qayta urinish", "Повторить")}
			onRetry={retry}
		/>
	);
}
