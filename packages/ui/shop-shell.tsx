import { Dialog } from "@base-ui/react/dialog";
import { Link, useLocation } from "@tanstack/react-router";
import { Check, ChevronLeft, X } from "lucide-react";
import {
	createContext,
	type ReactNode,
	type Ref,
	useContext,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import logo from "./assets/tijoratchi-wordmark-primary.svg";
import logoDark from "./assets/tijoratchi-wordmark-reverse.svg";
import { cn } from "./cn";
import { NavIcon } from "./icons";

const Shop = createContext<{
	telegram: boolean;
	slot: HTMLElement | null;
	/** Place for the count on the cart icon. */
	badge: HTMLElement | null;
	home: () => void;
	/** Opens an address of the app without a page load. */
	open: (href: string) => void;
}>({
	telegram: false,
	slot: null,
	badge: null,
	home: () => {},
	open: () => {},
});
export const useShopShell = () => useContext(Shop);

/** True for a click that must not open a new tab or window. */
export function plainClick(event: React.MouseEvent) {
	return (
		event.button === 0 &&
		!event.metaKey &&
		!event.ctrlKey &&
		!event.shiftKey &&
		!event.altKey
	);
}

/** Puts the main action of a page into the floating panel above the menu. */
export function BottomBar({ children }: { children: ReactNode }) {
	const { slot } = useShopShell();
	return (
		slot &&
		createPortal(
			<div className="pointer-events-auto mx-auto flex w-full max-w-2xl flex-col gap-2 rounded-3xl bg-(--glass) p-2 shadow-pop backdrop-blur-lg backdrop-saturate-150 motion-safe:transition-[opacity,translate] motion-safe:duration-300 starting:translate-y-6 starting:opacity-0">
				{children}
			</div>,
			slot,
		)
	);
}

/** Puts the number of items on the cart icon of the menu. */
export function CartBadge({ count, label }: { count: number; label: string }) {
	const { badge } = useShopShell();
	return (
		badge &&
		count > 0 &&
		createPortal(
			<span
				key={count}
				className="absolute top-1 left-1/2 ms-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-ink px-1.25 text-xs font-bold text-panel tabular-nums motion-safe:transition-[scale] motion-safe:duration-300 starting:scale-50"
			>
				<span aria-hidden="true">{count > 99 ? "99+" : count}</span>
				<span className="sr-only">{label}</span>
			</span>,
			badge,
		)
	);
}

/** Telegram names the app above the page, so there only a screen reader gets the title. */
export function PageTitle({ children }: { children: ReactNode }) {
	const { telegram } = useShopShell();
	return (
		<h1
			className={
				telegram ? "sr-only" : "m-0 pt-0.5 pb-1 font-display text-[26px]/8"
			}
		>
			{children}
		</h1>
	);
}

const tabs = [
	["catalog", "/"],
	["cart", "/cart"],
	["history", "/history"],
] as const;
/** Pages from the left to the right. A move to the left slides back. */
const order = [
	"/",
	"product",
	"/cart",
	"/checkout",
	"/confirm",
	"/history",
	"/status",
];
const steps: Record<string, number> = {
	"/cart": 1,
	"/checkout": 2,
	"/confirm": 3,
};

export function ShopShell({
	ru,
	setLang,
	dark,
	setDark,
	telegram,
	settings,
	setSettings,
	missing,
	homeHref,
	product,
	home,
	open,
	back,
	t,
	main,
	children,
}: {
	ru: boolean;
	setLang: (lang: "uz-Latn" | "ru") => void;
	dark: boolean;
	setDark: (dark: boolean) => void;
	telegram: boolean;
	settings: boolean;
	setSettings: (open: boolean) => void;
	missing: boolean;
	/** Address of the store catalog. */
	homeHref?: string;
	/** The start page shows one product instead of the catalog. */
	product: boolean;
	home: () => void;
	open: (href: string) => void;
	back: () => void;
	t: Record<string, string>;
	main: Ref<HTMLElement>;
	children: ReactNode;
}) {
	const path = useLocation().pathname.replace(/\/+$/, "") || "/";
	const [slot, setSlot] = useState<HTMLElement | null>(null);
	const [badge, setBadge] = useState<HTMLElement | null>(null);
	const content = useRef<HTMLElement>(null);
	useImperativeHandle(main, () => content.current as HTMLElement);
	const place = product && path === "/" ? "product" : path;
	const previous = useRef(place);
	useLayoutEffect(() => {
		const from = order.indexOf(previous.current);
		previous.current = place;
		const to = order.indexOf(place);
		if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches)
			return;
		const moved = content.current?.animate(
			[
				// The new page is visible from the first frame, so it does not look empty.
				{ opacity: 0.5, transform: `translateX(${to < from ? -28 : 28}px)` },
				{ opacity: 1, transform: "none" },
			],
			{ duration: 240, easing: "cubic-bezier(.2,.8,.3,1)" },
		);
		return () => moved?.cancel();
	}, [place]);
	const tab = tabs.findIndex(([, to]) => to === path);
	const step = steps[path];
	const backText = missing
		? undefined
		: product && path === "/"
			? ru
				? "Вернуться в магазин"
				: "Do‘konga qaytish"
			: {
					"/cart": ru ? "В магазин" : "Do‘konga",
					"/history": ru ? "В магазин" : "Do‘konga",
					"/checkout": t.cart,
					"/confirm": t.checkout,
					"/status": t.history,
				}[path];
	const toHome = ["/", "/cart", "/history"].includes(path);
	const backClass =
		"flex min-h-(--size-tap) cursor-pointer items-center gap-1.5 pe-3 font-semibold text-ink no-underline";
	const backContent = (
		<>
			<ChevronLeft aria-hidden="true" size={20} strokeWidth={2.2} />
			{backText}
		</>
	);
	const stepText = step && (
		<span className="shrink-0 font-semibold text-muted tabular-nums">
			{step} / 3
		</span>
	);
	const square =
		"flex h-(--size-tap) min-w-(--size-tap) cursor-pointer items-center justify-center rounded-[14px] bg-panel text-[15px] font-semibold text-ink";
	return (
		<Shop.Provider value={{ telegram, slot, badge, home, open }}>
			<div className="group/shop isolate mx-auto flex min-h-dvh max-w-4xl flex-col overflow-x-clip pt-[calc(var(--tg-safe-top,0px)+0.75rem)] pr-[calc(var(--tg-safe-right,0px)+1rem)] pl-[calc(var(--tg-safe-left,0px)+1rem)]">
				<a
					className="fixed -top-40 start-4 z-50 rounded-sm border border-border bg-panel px-3 py-2 text-ink focus:top-4"
					href="#content"
				>
					{t.skip}
				</a>
				{!telegram && (
					<header className="flex h-14 shrink-0 items-center gap-2 pb-3">
						<img
							src={logo}
							alt="Tijoratchi"
							className="me-auto h-auto w-33 dark:hidden"
						/>
						<img
							src={logoDark}
							alt="Tijoratchi"
							className="me-auto hidden h-auto w-33 dark:block"
						/>
						<button
							type="button"
							aria-label={t.language}
							aria-haspopup="dialog"
							className={square}
							onClick={() => setSettings(true)}
						>
							{ru ? "RU" : "UZ"}
						</button>
						<button
							type="button"
							aria-label={t.dark}
							aria-pressed={dark}
							className={square}
							onClick={() => setDark(!dark)}
						>
							<NavIcon name={dark ? "sun" : "moon"} />
						</button>
					</header>
				)}
				{((!telegram && backText) || step) && (
					<div className="mb-3 grid shrink-0 gap-2">
						{!telegram && backText && (
							<div className="flex items-center justify-between gap-4">
								{toHome && homeHref ? (
									<a
										href={homeHref}
										className={backClass}
										onClick={(event) => {
											if (!plainClick(event)) return;
											event.preventDefault();
											home();
										}}
									>
										{backContent}
									</a>
								) : (
									<button type="button" onClick={back} className={backClass}>
										{backContent}
									</button>
								)}
								<span className="group-has-[[data-message]]/shop:hidden">
									{stepText}
								</span>
							</div>
						)}
						{step && (
							<div className="flex items-center gap-3 group-has-[[data-message]]/shop:hidden">
								<div
									aria-hidden="true"
									className="grid flex-1 grid-cols-3 gap-1.5"
								>
									{[1, 2, 3].map((n) => (
										<span
											key={n}
											className={cn(
												"h-1.25 rounded-full transition-colors duration-300",
												n <= step ? "bg-accent" : "bg-panel",
											)}
										/>
									))}
								</div>
								{telegram && stepText}
							</div>
						)}
					</div>
				)}
				<main
					id="content"
					ref={content}
					tabIndex={-1}
					className="flex min-w-0 flex-1 flex-col gap-3 pb-5 outline-none [overflow-wrap:anywhere]"
				>
					{missing ? (
						<h1 className="m-0 font-display text-[26px]/8">{t.missing}</h1>
					) : (
						children
					)}
				</main>
				<div className="pointer-events-none sticky bottom-0 z-20 -mx-1 flex shrink-0 flex-col items-center gap-2.5 pb-[calc(max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))+0.75rem)]">
					<div ref={setSlot} className="w-full empty:hidden" />
					{(missing || (tab >= 0 && !(product && path === "/"))) && (
						<nav
							aria-label={t.storefront}
							className="pointer-events-auto relative flex rounded-3xl bg-(--glass) p-1.5 shadow-pop backdrop-blur-lg backdrop-saturate-150 group-has-[[data-no-nav]]/shop:hidden"
						>
							{tab >= 0 && (
								<span
									aria-hidden="true"
									className="absolute top-1.5 left-1.5 h-12 w-18 rounded-[18px] bg-accent motion-safe:transition-[translate] motion-safe:duration-400 motion-safe:ease-[cubic-bezier(.3,1.25,.4,1)]"
									style={{ translate: `${tab * 4.5}rem` }}
								/>
							)}
							{tabs.map(([key, to]) => {
								const className =
									"relative flex h-12 w-18 items-center justify-center rounded-[18px] text-ink aria-[current=page]:text-on-accent";
								const icon = (
									<>
										<NavIcon name={key} className="size-6" />
										<span className="sr-only">{t[key]}</span>
										{key === "cart" && <span ref={setBadge} />}
									</>
								);
								return (
									<Link
										key={key}
										to={to}
										title={t[key]}
										activeOptions={{ exact: true, includeSearch: false }}
										className={className}
									>
										{icon}
									</Link>
								);
							})}
						</nav>
					)}
				</div>
				<Dialog.Root open={settings} onOpenChange={setSettings}>
					<Dialog.Portal>
						<Dialog.Backdrop className="fixed inset-0 bg-[rgba(10,11,13,.55)] motion-safe:transition-opacity motion-safe:duration-250 data-ending-style:opacity-0 data-starting-style:opacity-0" />
						<Dialog.Popup className="fixed inset-x-0 bottom-0 mx-auto flex max-w-2xl flex-col gap-3.5 rounded-t-[28px] bg-panel px-4 pt-5 pb-[calc(max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))+1.75rem)] text-ink motion-safe:transition-[translate] motion-safe:duration-350 motion-safe:ease-[cubic-bezier(.2,.9,.3,1)] data-ending-style:translate-y-full data-starting-style:translate-y-full">
							<div className="flex items-center justify-between">
								<Dialog.Title className="m-0 font-display text-[22px]/7 font-normal">
									{t.settings}
								</Dialog.Title>
								<Dialog.Close
									aria-label={t.close}
									className="grid size-(--size-tap) cursor-pointer place-items-center rounded-[14px] bg-panel-sunken"
								>
									<X aria-hidden="true" size={20} strokeWidth={2.2} />
								</Dialog.Close>
							</div>
							<div className="text-[15px] font-semibold text-muted">
								{t.language}
							</div>
							{(
								[
									["uz-Latn", "O‘zbekcha"],
									["ru", "Русский"],
								] as const
							).map(([id, name]) => {
								const on = (id === "ru") === ru;
								return (
									<button
										key={id}
										type="button"
										aria-pressed={on}
										className="flex min-h-15 cursor-pointer items-center justify-between rounded-[18px] bg-panel-sunken px-4.5 font-semibold aria-pressed:bg-accent aria-pressed:text-on-accent"
										onClick={() => setLang(id)}
									>
										<span lang={id}>{name}</span>
										{on && (
											<Check aria-hidden="true" size={22} strokeWidth={3} />
										)}
									</button>
								);
							})}
						</Dialog.Popup>
					</Dialog.Portal>
				</Dialog.Root>
			</div>
		</Shop.Provider>
	);
}
