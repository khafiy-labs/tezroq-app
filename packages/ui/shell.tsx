import { Menu, extra } from "./admin";
import { StorePanel, Design } from "./stores";
import { ProductExample } from "./example";
import {
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
	Link,
	useLocation,
	useNavigate,
} from "@tanstack/react-router";
import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { messages } from "@tezroq/i18n";
import "@tezroq/design-tokens/theme.css";
import logoDark from "./assets/tezroq-horizontal-reverse.svg";
import logo from "./assets/tezroq-horizontal-primary.svg";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass } from "./components";
import {
	isTelegram,
	startTelegram,
	useBackButton,
	useSettingsButton,
} from "./telegram";

type Page =
	| keyof typeof extra
	| "home"
	| "orders"
	| "products"
	| "catalog"
	| "cart";
export function mount(
	app: "admin" | "storefront",
	pages: Record<string, Page>,
	catalog?: (ru: boolean) => React.ReactNode,
	options: {
		/** Where Telegram's back button leads from the start page (e.g. a product opened by link). */
		backTo?: string;
	} = {},
) {
	if (app === "admin")
		for (const key of Object.keys(extra)) pages["/" + key] = key as Page;
	function Shell() {
		const path = useLocation().pathname.replace(/\/+$/, "") || "/";
		const page = pages[path];
		const [lang, setLang] = useState<keyof typeof messages>("uz-Latn");
		const [dark, setDark] = useState(false);
		const [telegram] = useState(isTelegram);
		const [settings, setSettings] = useState(false);
		const navigate = useNavigate();
		useEffect(() => startTelegram((scheme) => setDark(scheme === "dark")), []);
		useBackButton(telegram && (path !== "/" || !!options.backTo), () => {
			if (path !== "/") navigate({ to: "/" });
			else if (options.backTo) location.assign(options.backTo);
		});
		useSettingsButton(() => setSettings(true));
		const t: Record<string, string> = {
			...messages[lang],
			...Object.fromEntries(
				Object.entries(extra).map(([k, v]) => [k, v[lang === "ru" ? 1 : 0]]),
			),
		};
		const title = t[page ?? "missing"];
		const main = useRef<HTMLElement>(null);
		const previous = useRef(path);
		useLayoutEffect(() => {
			document.documentElement.lang = lang;
			document.documentElement.dataset.theme = dark ? "dark" : "light";
			document.title = `${title} · ${messages[lang][app]} · Tezroq`;
			if (previous.current !== path) main.current?.focus();
			previous.current = path;
		}, [lang, dark, path, title, app]);
		const admin = app === "admin";
		const language = (
			<label className="flex items-center gap-2 type-small font-semibold text-muted">
				{t.language}
				<select
					className={cn(controlClass, "mt-0 w-auto py-1.5")}
					value={lang}
					onChange={(e) => setLang(e.target.value === "ru" ? "ru" : "uz-Latn")}
				>
					<option lang="uz-Latn" value="uz-Latn">
						O‘zbekcha
					</option>
					<option lang="ru" value="ru">
						Русский
					</option>
				</select>
			</label>
		);
		return (
			<div
				className={cn(
					"mx-auto max-w-(--page-max) p-[clamp(1rem,4vw,3rem)] pt-[calc(var(--tg-safe-top,0px)+clamp(1rem,4vw,3rem))] pb-[calc(var(--tg-safe-bottom,0px)+clamp(1rem,4vw,3rem))]",
					admin && "max-[700px]:pb-28",
				)}
			>
				<a
					className="absolute -top-40 start-4 z-10 rounded-sm border border-border bg-panel px-3 py-2 text-ink focus:top-4"
					href="#content"
				>
					{t.skip}
				</a>
				<header className="flex flex-wrap items-center gap-3">
					<span className="me-auto flex min-w-0 items-center gap-2">
						<img src={logo} alt="Tezroq" className="h-8 w-auto dark:hidden" />
						<img
							src={logoDark}
							alt="Tezroq"
							className="hidden h-8 w-auto dark:block"
						/>
						<span className="type-heading text-muted">/ {t[app]}</span>
					</span>
					{!telegram && language}
					{!telegram && (
						<Button
							variant="secondary"
							aria-pressed={dark}
							className="aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-link"
							onClick={() => setDark(!dark)}
						>
							{t.dark}
						</Button>
					)}
				</header>
				<nav
					aria-label={t[app]}
					className={cn(
						"my-6 flex flex-wrap gap-1",
						admin &&
							"max-[700px]:fixed max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:z-20 max-[700px]:m-0 max-[700px]:grid max-[700px]:min-h-(--size-nav-bottom) max-[700px]:grid-cols-5 max-[700px]:gap-0 max-[700px]:border-t max-[700px]:border-divider max-[700px]:bg-panel max-[700px]:pb-[max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))]",
					)}
				>
					{(admin
						? ["/", "/orders", "/create", "/products", "/menu"].map((to) => [
								to,
								pages[to],
							])
						: Object.entries(pages)
					).map(([to, key]) => (
						<Link
							key={to}
							to={to}
							activeOptions={{ exact: true }}
							className={cn(
								"rounded-sm px-3 py-2.5 type-body font-semibold text-muted no-underline hover:bg-panel-sunken hover:text-ink aria-[current=page]:bg-accent aria-[current=page]:text-on-accent",
								admin &&
									"max-[700px]:flex max-[700px]:items-center max-[700px]:justify-center max-[700px]:rounded-none max-[700px]:px-0.5 max-[700px]:text-center max-[700px]:type-caption max-[700px]:[overflow-wrap:anywhere]",
							)}
						>
							{t[key]}
						</Link>
					))}
				</nav>
				<main
					id="content"
					ref={main}
					tabIndex={-1}
					className="rounded-md bg-panel p-[clamp(1rem,4vw,3rem)] [overflow-wrap:anywhere]"
				>
					<h1 className="m-0 type-title-lg text-ink">{title}</h1>
					{admin && (page === "home" || page === "create") && (
						<StorePanel lang={lang} create={page === "create"} />
					)}
					{admin && (page === "menu" || page === "home") && (
						<Menu ru={lang === "ru"} t={t} />
					)}
					{page === "catalog" && catalog ? (
						catalog(lang === "ru")
					) : page === "design" ? (
						<Design lang={lang} />
					) : page === "products" ? (
						<ProductExample ru={lang === "ru"} />
					) : (
						page &&
						!["home", "create", "menu"].includes(page) && (
							<p className="mt-4 text-muted">{t.empty}</p>
						)
					)}
				</main>
				{telegram && (
					<Dialog.Root open={settings} onOpenChange={setSettings}>
						<Dialog.Portal>
							<Dialog.Backdrop className="fixed inset-0 bg-scrim" />
							<Dialog.Popup className="fixed inset-x-0 bottom-0 flex flex-col gap-4 rounded-t-lg bg-panel-raised px-4 pt-3 pb-[calc(var(--tg-safe-bottom,0px)+1rem)] text-ink shadow-pop">
								<span
									aria-hidden="true"
									className="mx-auto h-1 w-9 rounded-full bg-divider"
								/>
								<Dialog.Title className="m-0 type-heading text-ink">
									{t.settings}
								</Dialog.Title>
								{language}
								<Dialog.Close
									render={<Button variant="secondary" size="block" />}
								>
									{t.close}
								</Dialog.Close>
							</Dialog.Popup>
						</Dialog.Portal>
					</Dialog.Root>
				)}
			</div>
		);
	}
	const root = createRootRoute({ component: Shell });
	const routes = [...Object.keys(pages), "$"].map((path) =>
		createRoute({ getParentRoute: () => root, path }),
	);
	const router = createRouter({
		routeTree: root.addChildren(routes),
		basepath: import.meta.env.BASE_URL,
	});
	const container = document.getElementById("root");
	if (container)
		createRoot(container).render(<RouterProvider router={router} />);
}
