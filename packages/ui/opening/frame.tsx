import { Link } from "@tanstack/react-router";
import { Check, ChevronLeft } from "lucide-react";
import type { ReactNode, Ref } from "react";
import logo from "../assets/tijoratchi-wordmark-primary.svg";
import logoDark from "../assets/tijoratchi-wordmark-reverse.svg";
import { cn } from "../cn";
import { type SetupStep, type StepKey, stepKeys } from "./state";

type Text = [uz: string, ru: string];
export const stepNames: Record<StepKey, Text> = {
	store: ["Do‘kon", "Магазин"],
	product: ["Mahsulot", "Товар"],
	sales: ["Olish va to‘lov", "Получение и оплата"],
	telegram: ["Telegram", "Telegram"],
};

/** The page of the flow without the panel. The shell gives the tools and the main element. */
export function OpeningFrame({
	tools,
	main,
	children,
}: {
	/** Language, theme, account and the store selector. */
	tools: ReactNode;
	main: Ref<HTMLElement>;
	children: ReactNode;
}) {
	return (
		<div className="isolate min-h-dvh bg-canvas [--bar:calc(4rem+var(--tg-safe-top,0px))] md:grid md:h-dvh md:min-h-0 md:place-items-center md:p-4">
			<div
				data-opening-window
				className="min-w-0 md:flex md:h-[min(90dvh,56rem)] md:w-full md:max-w-[960px] md:flex-col md:overflow-hidden md:rounded-lg md:border md:border-divider md:bg-panel md:shadow-pop"
			>
				<header className="sticky top-0 z-30 flex h-(--bar) items-center gap-2 border-b border-divider bg-panel px-4 pt-(--tg-safe-top) md:shrink-0 md:px-6">
					<img
						src={logo}
						alt="Tijoratchi"
						className="w-24 shrink-0 sm:w-28 dark:hidden"
					/>
					<img
						src={logoDark}
						alt="Tijoratchi"
						className="hidden w-24 shrink-0 sm:w-28 dark:block"
					/>
					<div className="ms-auto flex min-w-0 items-center gap-2">{tools}</div>
				</header>
				<main
					id="content"
					ref={main}
					tabIndex={-1}
					className="mx-auto min-w-0 max-w-5xl scroll-mt-(--bar) p-4 outline-none [overflow-wrap:anywhere] [&_input]:scroll-mt-24 [&_input]:scroll-mb-28 [&_textarea]:scroll-mt-24 [&_textarea]:scroll-mb-28 [&_select]:scroll-mt-24 [&_select]:scroll-mb-28 md:min-h-0 md:w-full md:flex-1 md:overflow-y-auto md:p-0"
				>
					{children}
				</main>
			</div>
		</div>
	);
}

/** The four steps. The owner can open each step up to the current one. */
export function StepList({
	step,
	current,
	steps = [],
	ru,
}: {
	/** The open page. */
	step: StepKey;
	/** Where the owner continues. A step after it stays closed. */
	current: StepKey;
	steps?: SetupStep[];
	ru: boolean;
}) {
	const last = stepKeys.indexOf(current);
	return (
		<nav
			aria-label={ru ? "Шаги" : "Qadamlar"}
			className="mb-4 md:mb-0 md:overflow-y-auto md:border-e md:border-divider md:bg-canvas md:p-5"
		>
			<div className="mb-3 flex items-center justify-between gap-2 type-small text-muted md:hidden">
				<span>{ru ? "Шаг" : "Qadam"}</span>
				<strong data-opening-progress>{stepKeys.indexOf(step) + 1}/4</strong>
			</div>
			<ol className="m-0 grid list-none grid-cols-4 gap-1 p-0 sm:gap-2 md:grid-cols-1 md:gap-4">
				{stepKeys.map((key, at) => {
					const ready = steps.some((s) => s.key === key && s.ready);
					const open = key === step;
					const content = (
						<>
							<span
								className={cn(
									"mx-auto grid size-7 md:mx-0 place-items-center rounded-full border",
									ready || open
										? "border-accent bg-accent-soft text-link"
										: "border-divider",
								)}
							>
								{ready ? <Check aria-hidden="true" size={15} /> : at + 1}
							</span>
							<span>{stepNames[key][ru ? 1 : 0]}</span>
							{ready && (
								<span className="sr-only">{ru ? "Готово" : "Tayyor"}</span>
							)}
						</>
					);
					const look = cn(
						"grid min-h-(--size-tap) min-w-0 content-start gap-1.5 rounded-sm text-center type-caption no-underline md:grid-cols-[1.75rem_minmax(0,1fr)] md:items-center md:gap-3 md:text-start md:type-small",
						open ? "font-semibold text-link" : "text-muted",
					);
					return (
						<li key={key} className="min-w-0">
							{at <= last && !open ? (
								<Link
									to={`/open/${key}`}
									className={cn(look, "hover:text-link")}
								>
									{content}
								</Link>
							) : (
								<span aria-current={open ? "step" : undefined} className={look}>
									{content}
								</span>
							)}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}

/** One step: the way back, the title, the content and its main action. */
export function StepBody({
	title,
	hint,
	back,
	action,
	ru,
	children,
}: {
	title: string;
	hint?: string;
	/** Address of the previous page. */
	back?: string;
	/** Omit it when the content has its own main action. */
	action?: ReactNode;
	ru: boolean;
	children: ReactNode;
}) {
	return (
		<section aria-labelledby="step-title" className="grid min-w-0 gap-4">
			<div className="grid justify-items-start gap-1">
				{back && (
					<Link
						to={back}
						className="inline-flex min-h-(--size-tap) items-center gap-1 type-small font-semibold text-link no-underline"
					>
						<ChevronLeft aria-hidden="true" size={18} />
						{ru ? "Назад" : "Orqaga"}
					</Link>
				)}
				<h1 id="step-title" className="m-0 type-title-lg text-ink">
					{title}
				</h1>
				{hint && <p className="m-0 text-muted">{hint}</p>}
			</div>
			<div className="grid min-w-0 gap-4">{children}</div>
			{action && (
				<div className="sticky bottom-0 z-10 -mx-4 -mb-4 grid gap-3 border-t border-divider bg-panel px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:-mx-5 md:-mb-5 md:p-4">
					{action}
				</div>
			)}
		</section>
	);
}
