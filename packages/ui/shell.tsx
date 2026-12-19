import { StorePanel } from "./stores";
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
import { messages } from "../i18n";
import "../design-tokens/theme.css";

type Page = "home" | "orders" | "products" | "catalog" | "cart";
export function mount(
	app: "admin" | "storefront",
	pages: Record<string, Page>,
) {
	function Shell() {
		const path = useLocation().pathname.replace(/\/+$/, "") || "/";
		const page = pages[path];
		const [lang, setLang] = useState<keyof typeof messages>("uz-Latn");
		const [dark, setDark] = useState(false);
		const t = messages[lang];
		const title = t[page ?? "missing"];
		const main = useRef<HTMLElement>(null);
		const previous = useRef(path);
		useLayoutEffect(() => {
			document.documentElement.lang = lang;
			document.documentElement.dataset.theme = dark ? "dark" : "light";
			document.title = `${title} · ${t[app]} · Tezroq`;
			if (previous.current !== path) main.current?.focus();
			previous.current = path;
		}, [lang, dark, path, title, t, app]);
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
				<nav aria-label={t[app]}>
					{Object.entries(pages).map(([to, key]) => (
						<Link key={to} to={to} activeOptions={{ exact: true }}>
							{t[key]}
						</Link>
					))}
				</nav>
				<main id="content" ref={main} tabIndex={-1}>
					<h1>{title}</h1>
					{app === "admin" && page === "home" && <StorePanel lang={lang} />}
					{page === "products" ? (
						<ProductExample ru={lang === "ru"} />
					) : (
						page && <p>{page === "home" ? t.welcome : t.empty}</p>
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
