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
} from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { messages } from "@tezroq/i18n";
import "@tezroq/design-tokens/theme.css";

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
) {
	if (app === "admin")
		for (const key of Object.keys(extra)) pages["/" + key] = key as Page;
	function Shell() {
		const path = useLocation().pathname.replace(/\/+$/, "") || "/";
		const page = pages[path];
		const [lang, setLang] = useState<keyof typeof messages>("uz-Latn");
		const [dark, setDark] = useState(false);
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
		return (
			<>
				<a className="skip" href="#content">
					{t.skip}
				</a>
				<header>
					<strong>
						Tezroq <span>/ {t[app]}</span>
					</strong>
					<label>
						{t.language}{" "}
						<select
							value={lang}
							onChange={(e) =>
								setLang(e.target.value === "ru" ? "ru" : "uz-Latn")
							}
						>
							<option lang="uz-Latn" value="uz-Latn">
								O‘zbekcha
							</option>
							<option lang="ru" value="ru">
								Русский
							</option>
						</select>
					</label>
					<button
						type="button"
						aria-pressed={dark}
						onClick={() => setDark(!dark)}
					>
						{t.dark}
					</button>
				</header>
				<nav className={app} aria-label={t[app]}>
					{(app === "admin"
						? ["/", "/orders", "/create", "/products", "/menu"].map((to) => [
								to,
								pages[to],
							])
						: Object.entries(pages)
					).map(([to, key]) => (
						<Link key={to} to={to} activeOptions={{ exact: true }}>
							{t[key]}
						</Link>
					))}
				</nav>
				<main id="content" ref={main} tabIndex={-1}>
					<h1>{title}</h1>
					{app === "admin" && (page === "home" || page === "create") && (
						<StorePanel lang={lang} create={page === "create"} />
					)}
					{app === "admin" && (page === "menu" || page === "home") && (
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
						!["home", "create", "menu"].includes(page) && <p>{t.empty}</p>
					)}
				</main>
			</>
		);
	}
	const root = createRootRoute({ component: Shell });
	const routes = [...Object.keys(pages), "$"].map((path) =>
		createRoute({ getParentRoute: () => root, path }),
	);
	const router = createRouter({ routeTree: root.addChildren(routes) });
	const container = document.getElementById("root");
	if (container)
		createRoot(container).render(<RouterProvider router={router} />);
}
