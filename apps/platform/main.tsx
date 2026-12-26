import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import {
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
	useLocation,
} from "@tanstack/react-router";
import { Logo } from "@tezroq/ui/brand";
import { Button, buttonVariants, LanguageButton } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import { NavIcon, SidebarIcon } from "@tezroq/ui/icons";
import { ApiError, useSignedOut } from "@tezroq/ui/session";
import { EmptyState, NotFoundPage } from "@tezroq/ui/states";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { adminPath, Language, overviewQuery } from "./data";
import { PlatformNav, sections } from "./navigation";
import { OverviewPage } from "./overview";
import { Failed, Waiting } from "./parts";
import { meQuery } from "./plan-data";
import { PlansPage } from "./plans";
import { RequestPage, RequestsPage, requestsSearch } from "./requests";
import { StorePage } from "./store";
import { StoresPage, storesSearch } from "./stores";
import "./platform.css";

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
	const [compact, setCompact] = useState(
		() => preference("platform-sidebar") === "compact",
	);
	const [drawer, setDrawer] = useState(false);
	const menuDialog = useRef<HTMLDialogElement>(null);
	useEffect(() => {
		const el = menuDialog.current;
		if (!el) return;
		if (drawer && !el.open) el.showModal();
		else if (!drawer && el.open) el.close();
	}, [drawer]);
	const location = useLocation();
	const path = location.pathname.replace(/\/+$/, "") || "/";
	const missing =
		!["/", "/stores", "/plans", "/requests"].includes(path) &&
		!/^\/(stores|requests)\/[^/]+$/.test(path);
	useEffect(() => {
		const desktop = window.matchMedia("(min-width: 1024px)");
		function closeOnDesktop() {
			if (desktop.matches) setDrawer(false);
		}
		desktop.addEventListener("change", closeOnDesktop);
		return () => desktop.removeEventListener("change", closeOnDesktop);
	}, []);
	const signedOut = useSignedOut();
	// The first request also tells whether this user is a platform admin.
	const gate = useQuery({ ...overviewQuery("30d"), enabled: !missing });
	const me = useQuery({ ...meQuery, enabled: !!gate.data });
	const plans = me.data?.manages_plans === true;
	useLayoutEffect(() => {
		document.documentElement.lang = ru ? "ru" : "uz-Latn";
		document.documentElement.dataset.theme = dark ? "dark" : "light";
		document.title = missing
			? (ru ? "Страница не найдена" : "Sahifa topilmadi") + " · Selgo"
			: "Superadmin · Selgo";
	}, [ru, dark, missing]);
	useEffect(() => {
		if (signedOut && !missing) window.location.replace(adminPath + "sign-in");
	}, [signedOut, missing]);
	const refused = gate.error instanceof ApiError && gate.error.status === 404;
	const page = sections
		.flatMap((s) => [...s.items])
		.find(
			(i) => path === i.to || (i.to !== "/" && path.startsWith(i.to + "/")),
		);
	const title = page ? (ru ? page.ru : page.uz) : ru ? "Страница" : "Sahifa";
	const menuName = ru ? "Открыть меню" : "Menyuni ochish";
	const adminLink = ru ? "Админка магазина" : "Do‘kon adminkasi";
	const sidebarFooter = (small = false) => (
		<div className="border-t border-divider p-2.5">
			<a
				href={adminPath}
				title={adminLink}
				className={cn(
					"flex min-h-(--size-tap) items-center gap-2.5 rounded-sm px-2.5 py-2 type-small font-medium text-muted no-underline hover:bg-panel-sunken hover:text-ink",
					small && "justify-center",
				)}
			>
				<NavIcon name="store" className="size-[18px] shrink-0" />
				<span className={small ? "sr-only" : ""}>{adminLink}</span>
			</a>
		</div>
	);
	if (missing)
		return (
			<NotFoundPage
				ru={ru}
				onHome={() => window.location.assign(import.meta.env.BASE_URL)}
			/>
		);
	return (
		<Language value={ru}>
			<div className="min-h-dvh bg-canvas type-body text-ink [overflow-wrap:anywhere]">
				<div
					className={cn(
						"grid min-h-dvh min-w-0",
						gate.data &&
							(compact
								? "lg:grid-cols-[72px_minmax(0,1fr)]"
								: "lg:grid-cols-[226px_minmax(0,1fr)]"),
					)}
				>
					{gate.data && (
						<aside
							className="sticky top-0 hidden h-dvh min-h-0 flex-col border-e border-divider bg-panel lg:flex"
							aria-label="Superadmin"
						>
							<div className="flex h-[58px] shrink-0 items-center justify-between gap-1 border-b border-divider px-3">
								{!compact && <Logo />}
								<Button
									variant="ghost"
									aria-label={
										compact
											? ru
												? "Развернуть меню"
												: "Menyuni kengaytirish"
											: ru
												? "Свернуть меню"
												: "Menyuni ixchamlashtirish"
									}
									aria-pressed={compact}
									className={cn(
										"size-(--size-tap) p-0 text-muted",
										compact && "mx-auto",
									)}
									onClick={() => {
										setCompact(!compact);
										keep("platform-sidebar", compact ? "expanded" : "compact");
									}}
								>
									<SidebarIcon compact={compact} />
								</Button>
							</div>
							<PlatformNav ru={ru} plans={plans} compact={compact} />
							{sidebarFooter(compact)}
						</aside>
					)}
					<div className="min-w-0">
						<header className="sticky top-0 z-30 flex min-h-[58px] items-center justify-between gap-2 border-b border-divider bg-panel px-3 sm:px-5">
							<div className="flex min-w-0 items-center gap-2">
								{gate.data ? (
									<Button
										variant="secondary"
										className="size-(--size-tap) shrink-0 p-0 lg:hidden"
										aria-label={menuName}
										aria-expanded={drawer}
										onClick={() => setDrawer(true)}
									>
										<SidebarIcon compact={false} />
									</Button>
								) : (
									<Logo />
								)}
								{gate.data && (
									<div className="flex min-w-0 items-center gap-2">
										<span className="hidden shrink-0 type-small font-medium text-muted sm:inline">
											Superadmin
										</span>
										<span
											aria-hidden="true"
											className="hidden text-muted sm:inline"
										>
											/
										</span>
										<span className="min-w-0 truncate font-semibold">
											{title}
										</span>
									</div>
								)}
							</div>
							{gate.data && (
								<div className="flex shrink-0 items-center gap-1.5">
									<LanguageButton
										ru={ru}
										onToggle={() => {
											setRu(!ru);
											keep("lang", ru ? "uz-Latn" : "ru");
										}}
									/>
									<Button
										variant="secondary"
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
							)}
						</header>
						<main className="mx-auto min-w-0 max-w-[1600px] p-3 sm:p-5">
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
				</div>
				{gate.data && (
					<dialog
						ref={menuDialog}
						aria-label={ru ? "Разделы" : "Bo‘limlar"}
						className="platform-drawer fixed inset-y-0 start-0 m-0 h-dvh max-h-dvh w-[min(284px,86vw)] max-w-none border-e border-divider bg-panel p-0 text-ink shadow-pop"
						onClose={() => setDrawer(false)}
						onPointerDown={(e) => {
							if (e.target !== e.currentTarget) return;
							const r = e.currentTarget.getBoundingClientRect();
							if (
								e.clientX < r.left ||
								e.clientX > r.right ||
								e.clientY < r.top ||
								e.clientY > r.bottom
							)
								setDrawer(false);
						}}
					>
						<div className="flex h-full min-h-0 flex-col">
							<div className="flex h-[58px] shrink-0 items-center justify-between gap-2 border-b border-divider px-3">
								<Logo />
								<Button
									variant="ghost"
									className="size-(--size-tap) p-0"
									aria-label={ru ? "Закрыть меню" : "Menyuni yopish"}
									onClick={() => setDrawer(false)}
								>
									<NavIcon name="close" />
								</Button>
							</div>
							<PlatformNav
								ru={ru}
								plans={plans}
								onNavigate={() => setDrawer(false)}
							/>
							{sidebarFooter()}
						</div>
					</dialog>
				)}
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
const plans = createRoute({
	getParentRoute: () => root,
	path: "/plans",
	component: PlansPage,
});
const requests = createRoute({
	getParentRoute: () => root,
	path: "/requests",
	validateSearch: requestsSearch,
	component: function Requests() {
		return <RequestsPage search={requests.useSearch()} />;
	},
});
const request = createRoute({
	getParentRoute: () => root,
	path: "/requests/$id",
	component: function Request() {
		const { id } = request.useParams();
		return <RequestPage key={id} id={id} />;
	},
});
const router = createRouter({
	routeTree: root.addChildren([home, stores, store, plans, requests, request]),
	basepath: import.meta.env.BASE_URL,
	scrollRestoration: true,
	defaultNotFoundComponent: () => (
		<NotFoundPage
			ru={preference("lang") === "ru"}
			onHome={() => window.location.assign(import.meta.env.BASE_URL)}
		/>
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
