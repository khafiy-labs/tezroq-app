import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import {
	createRootRoute,
	createRoute,
	createRouter,
	Link,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { Logo } from "@tezroq/ui/brand";
import { Button, buttonVariants } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import { NavIcon } from "@tezroq/ui/icons";
import { ApiError, useSignedOut } from "@tezroq/ui/session";
import { EmptyState } from "@tezroq/ui/states";
import { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { adminPath, Language, overviewQuery } from "./data";
import { OverviewPage } from "./overview";
import { Failed, Waiting } from "./parts";
import { StorePage } from "./store";
import { StoresPage, storesSearch } from "./stores";

/** The seller admin uses the same keys, so both panels look the same. */
function preference(key: string) {
	try {
		return localStorage.getItem("tezroq:" + key);
	} catch {
		return null;
	}
}
function keep(key: string, value: string) {
	try {
		localStorage.setItem("tezroq:" + key, value);
	} catch {
		/* The choice lasts until the page closes. */
	}
}

function Shell() {
	const [ru, setRu] = useState(() => preference("lang") === "ru");
	const [dark, setDark] = useState(() => preference("theme") === "dark");
	const signedOut = useSignedOut();
	// The first request also tells whether this user is a platform admin.
	const gate = useQuery(overviewQuery("30d"));
	useLayoutEffect(() => {
		document.documentElement.lang = ru ? "ru" : "uz-Latn";
		document.documentElement.dataset.theme = dark ? "dark" : "light";
		document.title = "Superadmin · Tijoratchi";
	}, [ru, dark]);
	useEffect(() => {
		if (signedOut) location.replace(adminPath + "sign-in");
	}, [signedOut]);
	const refused = gate.error instanceof ApiError && gate.error.status === 404;
	const tab =
		"flex min-h-(--size-tap) items-center border-b-2 border-transparent px-1 type-small font-semibold text-muted no-underline aria-[current=page]:border-accent aria-[current=page]:text-ink";
	return (
		<Language value={ru}>
			<div className="min-h-dvh bg-canvas type-body text-ink [overflow-wrap:anywhere]">
				<header className="sticky top-0 z-30 border-b border-divider bg-panel">
					<div className="mx-auto flex max-w-(--page-max) flex-wrap items-center gap-x-4 px-4 pt-2 md:px-6 md:pt-0">
						<Logo />
						<nav
							aria-label={ru ? "Разделы" : "Bo‘limlar"}
							className="flex gap-4 max-md:order-1 max-md:w-full md:h-16 md:items-center"
						>
							<Link to="/" activeOptions={{ exact: true }} className={tab}>
								{ru ? "Обзор" : "Umumiy"}
							</Link>
							<Link
								to="/stores"
								activeOptions={{ includeSearch: false }}
								className={tab}
							>
								{ru ? "Магазины" : "Do‘konlar"}
							</Link>
						</nav>
						<div className="ms-auto flex items-center gap-1">
							<Button
								variant="ghost"
								className="min-h-(--size-tap)"
								onClick={() => {
									setRu(!ru);
									keep("lang", ru ? "uz-Latn" : "ru");
								}}
							>
								{ru ? "O‘zbekcha" : "Русский"}
							</Button>
							<Button
								variant="ghost"
								aria-pressed={dark}
								className="size-(--size-tap) p-0"
								onClick={() => {
									setDark(!dark);
									keep("theme", dark ? "light" : "dark");
								}}
							>
								<span className="sr-only">
									{ru ? "Тёмная тема" : "Tungi rejim"}
								</span>
								<NavIcon name={dark ? "sun" : "moon"} />
							</Button>
						</div>
					</div>
				</header>
				<main className="mx-auto max-w-(--page-max) p-4 md:p-6">
					{signedOut ? null : gate.data ? (
						<Outlet />
					) : refused ? (
						<EmptyState
							title={ru ? "Страница не найдена" : "Sahifa topilmadi"}
							action={
								<a
									href={adminPath}
									className={cn(buttonVariants({ variant: "secondary" }))}
								>
									{ru ? "В админку магазина" : "Do‘kon adminkasiga"}
								</a>
							}
						/>
					) : gate.error ? (
						<Failed error={gate.error} retry={() => void gate.refetch()} />
					) : (
						<Waiting />
					)}
				</main>
			</div>
		</Language>
	);
}

const root = createRootRoute({ component: Shell });
const home = createRoute({
	getParentRoute: () => root,
	path: "/",
	component: OverviewPage,
});
const stores = createRoute({
	getParentRoute: () => root,
	path: "/stores",
	validateSearch: storesSearch,
	component: function Stores() {
		return <StoresPage search={stores.useSearch()} />;
	},
});
const store = createRoute({
	getParentRoute: () => root,
	path: "/stores/$id",
	component: function Store() {
		const { id } = store.useParams();
		return <StorePage key={id} id={id} />;
	},
});
const router = createRouter({
	routeTree: root.addChildren([home, stores, store]),
	basepath: import.meta.env.BASE_URL,
	scrollRestoration: true,
	defaultNotFoundComponent: () => (
		<EmptyState title="Sahifa topilmadi / Страница не найдена" />
	),
});
const client = new QueryClient({
	defaultOptions: {
		queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false },
	},
});
const container = document.getElementById("root");
if (container)
	createRoot(container).render(
		<QueryClientProvider client={client}>
			<RouterProvider router={router} />
		</QueryClientProvider>,
	);
