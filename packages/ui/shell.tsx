import { Dialog } from "@base-ui/react/dialog";
import {
	QueryClient,
	QueryClientProvider,
	useQueryClient,
} from "@tanstack/react-query";
import {
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
	useLocation,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { messages } from "@tezroq/i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Account } from "./account";
import {
	canOpen,
	extra,
	Menu,
	PageTabs,
	orderPages,
	productPages,
	financePages,
	settingsPages,
} from "./admin";
import { Categories } from "./categories";
import { Chats } from "./chats";
import { NavIcon, SidebarIcon } from "./icons";
import { AcceptInvitation } from "./invitations";
import { Landing } from "./landing";
import { useAnyLoading, useLoading, useScreenLoader } from "./loader";
import { Navigation } from "./navigation";
import { OpeningFrame } from "./opening/frame";
import { Opening, openingParents, openingPaths } from "./opening/opening";
import { redirectOf } from "./opening/state";
import { ChatAccess } from "./order-chat";
import { PaymentMethodsPage } from "./payment-methods";
import { PlanPage } from "./plan";
import { NewProduct } from "./product-form";
import { ProductPage } from "./product-page";
import { NoStore, Products } from "./products";
import { SalesStatePage } from "./sales-state";
import { SalesTermsPage } from "./sales-terms";
import {
	forgetPage,
	lastStore,
	openStore,
	rememberPage,
	signedIn,
	useSessionCheck,
	useSignedOut,
	useStores,
	useSwitching,
	useSwitchStore,
} from "./session";
import { SettingsHead } from "./settings";
import { ShopShell } from "./shop-shell";
import { SignInPage } from "./sign-in";
import { StoreBotPage } from "./store-bot";
import { Design } from "./store-design";
import { StorePage } from "./store-form";
import { Failure, OwnStore, StorePanel, StoreSwitch } from "./stores";
import { SupportBar, SuspendedNotice } from "./support";
import { Workspace } from "./workspace";
import "@tezroq/design-tokens/theme.css";
import "./splash.css";
import mark from "./assets/selgo-symbol.svg";
import logo from "./assets/selgo-wordmark-primary.svg";
import logoDark from "./assets/selgo-wordmark-reverse.svg";
import { Button, LanguageButton } from "./button";
import { cn } from "./cn";
import { NotFoundPage, Skeleton } from "./states";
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
	| "product-new"
	| "product"
	| "catalog"
	| "cart"
	| "history"
	| "checkout"
	| "confirm"
	| "status";
export function mount(
	app: "admin" | "storefront",
	pages: Record<string, Page>,
	catalog?: (
		ru: boolean,
		page: string,
		product: string | undefined,
	) => React.ReactNode,
	options: {
		/** Address of the store catalog. */
		home?: string;
		/** ID of the product that the start page shows for this search and hash. */
		product?: (search: string, hash: string) => string | undefined;
	} = {},
) {
	if (app === "admin") {
		for (const key of Object.keys(extra)) pages["/" + key] = key as Page;
		for (const path of openingPaths) pages[path] = "open";
	}
	function Shell() {
		const { pathname, searchStr, hash } = useLocation();
		const path = pathname.replace(/\/+$/, "") || "/";
		const opened =
			path === "/" ? options.product?.(searchStr, hash) : undefined;
		const place = path + (opened ?? "");
		// "/products/new" is a page of its own.
		const product =
			app === "admin" && !pages[path]
				? /^\/products\/([^/]+)$/.exec(path)?.[1]
				: undefined;
		const page: Page | undefined = product ? "product" : pages[path];
		// The admin keeps the choice in this browser. The storefront keeps it for the visit.
		const kept = app === "admin" ? "localStorage" : "sessionStorage";
		function preference(key: string) {
			try {
				return window[kept].getItem("tezroq:" + key);
			} catch {
				return null;
			}
		}
		const [lang, setLang] = useState<keyof typeof messages>(() =>
			preference("lang") === "ru" ? "ru" : "uz-Latn",
		);
		const [dark, setDark] = useState(() => preference("theme") === "dark");
		const [telegram] = useState(isTelegram);
		const [settings, setSettings] = useState(false);
		const navigate = useNavigate();
		const { history } = useRouter();
		// Raw history addresses must include the application's deployed base.
		function openInApp(href: string) {
			history.push(import.meta.env.BASE_URL + href.replace(/^\//, ""));
		}
		const admin = app === "admin";
		const signedOut = useSignedOut();
		/** A visitor without a session gets the public page at the home address. */
		const landing = admin && signedOut && page === "home";
		/** The buyer opened this product from the catalog. */
		const fromCatalog = useRef(false);
		useEffect(() => {
			try {
				window[kept].setItem("tezroq:lang", lang);
				if (!telegram)
					window[kept].setItem("tezroq:theme", dark ? "dark" : "light");
			} catch {
				/* Use in-memory preferences in restricted webviews. */
			}
		}, [kept, lang, dark, telegram]);
		useEffect(() => startTelegram((scheme) => setDark(scheme === "dark")), []);
		function home() {
			if (!page && app === "storefront" && options.home)
				openInApp(options.home);
			else if (opened && fromCatalog.current) history.back();
			else if (opened && options.home) openInApp(options.home);
			else void navigate({ to: "/" });
		}
		function back() {
			const parent: Record<string, string> = {
				"/checkout": "/cart",
				"/confirm": "/checkout",
				"/status": "/history",
				"/products/new": "/products",
				"/categories": "/products",
				...openingParents,
			};
			const to = parent[path] ?? (product ? "/products" : undefined);
			if (to) void navigate({ to });
			else home();
		}
		useBackButton(
			telegram &&
				(page === "open" ? path in openingParents : path !== "/" || !!opened),
			back,
		);
		useSettingsButton(() => setSettings(true), !!page);
		const t: Record<string, string> = {
			...messages[lang],
			...Object.fromEntries(
				Object.entries(extra).map(([k, v]) => [k, v[lang === "ru" ? 1 : 0]]),
			),
		};
		const title =
			t[page === "catalog" && opened ? "product" : (page ?? "missing")];
		const main = useRef<HTMLElement>(null);
		const previous = useRef(place);
		const catalogScroll = useRef(0);
		const atCatalog = app === "storefront" && place === "/";
		useLayoutEffect(() => {
			if (!atCatalog) return;
			const keep = () => {
				catalogScroll.current = window.scrollY;
			};
			window.addEventListener("scroll", keep, { passive: true });
			return () => window.removeEventListener("scroll", keep);
		}, [atCatalog]);
		useLayoutEffect(() => {
			document.documentElement.lang = lang;
			document.documentElement.dataset.theme = dark ? "dark" : "light";
			document.title = landing
				? lang === "ru"
					? "Selgo: ваш магазин в Telegram"
					: "Selgo: Telegramdagi do‘koningiz"
				: `${title} · ${messages[lang][app]} · Selgo`;
			if (previous.current !== place) {
				window.scrollTo(0, atCatalog ? catalogScroll.current : 0);
				main.current?.focus({ preventScroll: true });
				fromCatalog.current = !!opened && previous.current === "/";
			}
			previous.current = place;
		}, [lang, dark, place, opened, atCatalog, title, app, landing]);
		const client = useQueryClient();
		const stores = useStores(admin && !signedOut && !!page);
		const known = admin && !signedOut && page ? stores.data?.stores : undefined;
		// A new session has no store. Open the last store of this browser or the first one.
		const [missed, setMissed] = useState("");
		const found =
			known?.length && !known.some((s) => s.active)
				? (known.find((s) => s.store_id === lastStore()) ?? known[0])
				: undefined;
		const pick = found?.store_id === missed ? undefined : found;
		const pickOrg = pick?.organization_id;
		const pickStore = pick?.store_id;
		const picking = useRef("");
		useEffect(() => {
			if (!pickOrg || !pickStore || picking.current === pickStore) return;
			picking.current = pickStore;
			openStore(client, {
				organization_id: pickOrg,
				store_id: pickStore,
			}).catch(
				// The store selector stays empty, and the seller selects a store.
				() => setMissed(pickStore),
			);
		}, [pickOrg, pickStore, client]);
		const leave =
			admin && signedOut && !!page && page !== "sign-in" && !landing;
		useEffect(() => {
			if (!leave) return;
			rememberPage();
			void navigate({ to: "/sign-in", replace: true });
		}, [leave, navigate]);
		useEffect(() => {
			if (landing) forgetPage();
		}, [landing]);
		function enter() {
			signedIn();
			void client.resetQueries({ queryKey: ["my-stores"] });
		}
		useSessionCheck(landing, enter);
		const store = known?.find((s) => s.active);
		const permissions = store?.permissions;
		const support = store?.support_until;
		const change = useSwitchStore();
		const switching = useSwitching();
		// Keep the place of the store name while the stores load.
		const showStore = admin && !signedOut && (!!known || stores.isPending);
		const waiting = stores.isPending || switching || !!pick;
		const redirect =
			admin && page && known && !waiting
				? redirectOf(page, path, known)
				: undefined;
		useEffect(() => {
			if (redirect) void navigate({ to: redirect, replace: true });
		}, [redirect, navigate]);
		// Holds the loader until the parts of the page start their own requests.
		useLoading(admin && !!page && !signedOut && waiting);
		const partLoading = useAnyLoading();
		const opening = !signedOut && (stores.isPending || !!pick);
		const screen =
			admin &&
			!!page &&
			(leave || opening || !!redirect || (!signedOut && switching));
		const loading = screen || (admin && !signedOut && partLoading);
		const label = lang === "ru" ? "Загрузка…" : "Yuklanmoqda…";
		useScreenLoader({ screen, part: !!page && partLoading }, label);
		const [compact, setCompact] = useState(false);
		// The form has its own heading and, on a phone, its own bottom panel.
		const form = page === "product-new" || page === "product";
		// An open chat takes the whole phone, with its composer at the bottom.
		const chat =
			page === "messages" ? new URLSearchParams(searchStr).get("chat") : null;
		// The header names the page after the store, so the page starts with its content.
		const named = showStore && !!page;
		const language = (id: string) => (
			<LanguageButton
				id={id}
				ru={lang === "ru"}
				onToggle={() => setLang(lang === "ru" ? "uz-Latn" : "ru")}
			/>
		);
		const theme = (
			<Button
				variant="secondary"
				aria-pressed={dark}
				className="size-(--size-tap) rounded-sm border-divider p-0 text-ink hover:bg-accent-soft hover:text-link aria-pressed:bg-accent-soft aria-pressed:text-link"
				onClick={() => setDark(!dark)}
			>
				<span className="sr-only">{t.dark}</span>
				<NavIcon name={dark ? "sun" : "moon"} />
			</Button>
		);
		if (!admin && !telegram)
			return <NotFoundPage ru={lang === "ru"} telegramOnly />;
		if (!page)
			return (
				<NotFoundPage
					ru={lang === "ru"}
					onHome={admin || options.home ? home : undefined}
				/>
			);
		if (!admin)
			return (
				<ShopShell
					ru={lang === "ru"}
					setLang={setLang}
					dark={dark}
					setDark={setDark}
					telegram={telegram}
					settings={settings}
					setSettings={setSettings}
					missing={!page}
					product={!!opened}
					home={home}
					open={openInApp}
					t={t}
					main={main}
				>
					{page && catalog?.(lang === "ru", page, opened)}
				</ShopShell>
			);
		if (landing)
			return (
				<Landing
					ru={lang === "ru"}
					setLang={setLang}
					dark={dark}
					setDark={setDark}
				/>
			);
		if (page === "sign-in")
			return (
				<SignInPage
					ru={lang === "ru"}
					ready={!!known}
					checking={!signedOut && stores.isPending}
					onSignedIn={enter}
				>
					{!telegram && language("app-language")}
					{!telegram && theme}
				</SignInPage>
			);
		if (redirect || leave || (!signedOut && waiting && (!known || !!pick)))
			return <div className="min-h-dvh bg-canvas" />;
		if (!known && stores.error)
			return (
				<OpeningFrame
					main={main}
					tools={
						<>
							{language("opening-language")}
							{theme}
						</>
					}
				>
					<Failure
						error={stores.error}
						lang={lang}
						retry={() => void stores.refetch()}
					/>
				</OpeningFrame>
			);
		if (page === "invite" && (!known?.length || store?.launched === false))
			return (
				<OpeningFrame
					main={main}
					tools={
						<>
							{language("opening-language")}
							{theme}
						</>
					}
				>
					<AcceptInvitation ru={lang === "ru"} />
				</OpeningFrame>
			);
		if (page === "open")
			return (
				<OpeningFrame
					main={main}
					tools={
						<>
							{!!known && known.length > 1 && (
								<StoreSwitch stores={known} change={change} lang={lang} />
							)}
							{!telegram && language("opening-language")}
							{!telegram && theme}
							<Account
								ru={lang === "ru"}
								platform={stores.data?.platform_path}
								trigger={
									<Button
										variant="secondary"
										className="size-(--size-tap) shrink-0 rounded-sm border-divider p-0 text-ink hover:bg-accent-soft hover:text-link"
									/>
								}
							>
								<span className="sr-only">
									{lang === "ru" ? "Аккаунт" : "Hisob"}
								</span>
								<NavIcon name="account" />
							</Account>
						</>
					}
				>
					{store?.suspended_reason && (
						<SuspendedNotice
							reason={store.suspended_reason}
							ru={lang === "ru"}
						/>
					)}
					{(change.variables && change.error) || stores.error ? (
						<Failure
							error={(change.error ?? stores.error) as Error}
							lang={lang}
							retry={() =>
								change.variables && change.error
									? change.mutate(change.variables)
									: void stores.refetch()
							}
						/>
					) : null}
					{known && !waiting && !signedOut && (
						<Opening
							key={store?.store_id}
							store={store}
							path={path}
							ru={lang === "ru"}
						/>
					)}
				</OpeningFrame>
			);
		return (
			<div
				className={cn(
					"isolate min-h-dvh bg-canvas [--bar:3.625rem] [--rail:14.125rem] md:grid md:grid-rows-[var(--bar)_1fr] md:grid-cols-[var(--rail)_minmax(0,1fr)]",
					compact && "md:[--rail:5rem]",
					// The support bar is a part of the header, so all offsets include it.
					support && "[--bar:6.375rem]",
					!form && !chat && "max-md:pb-[calc(7rem+var(--tg-safe-bottom,0px))]",
				)}
			>
				<a
					className="fixed -top-40 start-4 z-50 rounded-sm border border-border bg-panel px-3 py-2 text-ink focus:top-4"
					href="#content"
				>
					{t.skip}
				</a>
				<header
					className={cn(
						"sticky top-0 z-30 col-span-full flex min-h-(--bar) items-center gap-3 border-b border-divider bg-panel px-3 pt-(--tg-safe-top) max-md:gap-2 md:ps-0 md:pe-6 md:max-lg:gap-2",
						support && "pt-[calc(var(--tg-safe-top,0px)+2.75rem)]",
					)}
				>
					{store && support && (
						<SupportBar
							key={store.store_id + support}
							name={store.name}
							until={support}
							platform={stores.data?.platform_path}
							ru={lang === "ru"}
						/>
					)}
					<span
						className={cn(
							"flex min-w-0 items-center gap-2 md:h-full md:w-(--rail) md:border-e md:border-divider",
							showStore ? "shrink-0" : "me-auto",
							compact
								? "md:justify-center"
								: "md:justify-between md:ps-4 md:pe-3",
						)}
					>
						{/* The signed-in seller can open the full menu directly from a phone. */}
						{showStore && !form && known?.length === 1 && (
							<Button
								variant="secondary"
								className="size-(--size-tap) border-transparent bg-transparent p-0 md:hidden"
								aria-label={t.menu}
								onClick={() => void navigate({ to: "/menu" })}
							>
								<NavIcon name="menu" />
							</Button>
						)}
						{/* The wordmark must not be narrower than 90px, so tight places show the symbol. */}
						<img
							src={mark}
							className={cn(
								"size-8 md:hidden dark:brightness-0 dark:invert",
								!showStore && "min-[356px]:hidden",
								showStore && !form && known?.length === 1 && "max-md:hidden",
							)}
							alt="Selgo"
						/>
						<span
							className={cn(
								"max-[355px]:hidden",
								showStore && "max-md:hidden",
								compact && "md:hidden",
							)}
						>
							<img
								src={logo}
								alt="Selgo"
								className="h-auto w-26.5 md:w-36 dark:hidden"
							/>
							<img
								src={logoDark}
								alt="Selgo"
								className="hidden h-auto w-26.5 md:w-36 dark:block"
							/>
						</span>
						<button
							type="button"
							aria-pressed={compact}
							aria-label={
								lang === "ru" ? "Свернуть меню" : "Menyuni ixchamlash"
							}
							onClick={() => setCompact(!compact)}
							className="hidden size-8 shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-accent-soft hover:text-link md:grid"
						>
							<SidebarIcon compact={compact} />
						</button>
					</span>
					{showStore && (
						<div className="flex min-w-0 flex-1 items-center gap-2 md:ps-2 lg:ps-3">
							<StoreSwitch stores={known} change={change} lang={lang} />
							{named && !!known?.length && (
								<span aria-hidden="true" className="text-muted">
									·
								</span>
							)}
							{named && (
								<h1
									id="page-title"
									className="m-0 min-w-0 truncate type-small font-semibold text-ink"
								>
									{title}
								</h1>
							)}
						</div>
					)}
					{!telegram && (
						<div className={cn(showStore && "max-md:hidden")}>
							{language("app-language")}
						</div>
					)}
					{!telegram && theme}
					{showStore && !known && (
						<span className="hidden size-(--size-tap) md:block" />
					)}
					{known && (
						<Account
							ru={lang === "ru"}
							platform={stores.data?.platform_path}
							trigger={
								<Button
									variant="secondary"
									className="hidden size-(--size-tap) shrink-0 rounded-sm border-divider p-0 text-ink hover:bg-accent-soft hover:text-link md:inline-flex"
								/>
							}
						>
							<span className="sr-only">
								{lang === "ru" ? "Аккаунт" : "Hisob"}
							</span>
							<NavIcon name="account" />
						</Account>
					)}
				</header>
				<div className="contents">
					<div className={form || chat ? "contents max-md:hidden" : "contents"}>
						<Navigation
							compact={compact}
							t={t}
							ru={lang === "ru"}
							permissions={permissions}
							hidden={store?.hidden_sections}
							waiting={showStore && (stores.isPending || !!pick)}
						/>
					</div>
					<main
						id="content"
						ref={main}
						tabIndex={-1}
						aria-labelledby={named ? "page-title" : undefined}
						className={cn(
							"relative min-w-0 scroll-mt-(--bar) bg-canvas p-4 [overflow-wrap:anywhere] md:p-6",
							form && "xl:p-8",
						)}
					>
						{!named && !form && (
							<h1 className="m-0 mb-4 type-title-lg text-ink">{title}</h1>
						)}
						{!signedOut && page && settingsPages.includes(page) && (
							<SettingsHead
								page={page}
								ru={lang === "ru"}
								permissions={permissions}
								waiting={waiting}
							/>
						)}
						{!signedOut &&
							page &&
							[
								"inventory",
								"reservations",
								"orders",
								"delivery",
								"transactions",
								"reports",
							].includes(page) && (
								<PageTabs
									pages={
										orderPages.includes(page)
											? orderPages
											: financePages.includes(page)
												? financePages
												: productPages
									}
									permissions={permissions}
									hidden={store?.hidden_sections}
									waiting={waiting}
									ru={lang === "ru"}
								/>
							)}
						{!signedOut && store?.suspended_reason && (
							<SuspendedNotice
								reason={store.suspended_reason}
								ru={lang === "ru"}
							/>
						)}
						{change.variables && change.error && (
							<div className="mb-4">
								<Failure
									error={change.error}
									lang={lang}
									retry={() => change.mutate(change.variables)}
								/>
							</div>
						)}
						{loading && (
							<output
								data-page-loader
								className="absolute inset-x-0 top-0 grid gap-4 p-4 transition-opacity delay-150 duration-150 starting:opacity-0 md:p-6"
							>
								<span className="sr-only">{label}</span>
								<Skeleton className="h-10 w-2/3 max-w-80 rounded-sm" />
								<span className="grid overflow-hidden rounded-md border border-divider bg-panel">
									{[..."123456"].map((key) => (
										<span
											key={key}
											className="flex items-center gap-4 border-b border-divider p-4 last:border-b-0"
										>
											<Skeleton className="size-10 shrink-0 rounded-sm" />
											<Skeleton className="w-1/3" />
											<Skeleton className="ms-auto w-1/5" />
										</span>
									))}
								</span>
							</output>
						)}
						<ChatAccess
							value={
								!!permissions?.includes("chat.write") &&
								canOpen("messages", permissions)
							}
						>
							<div className={cn(loading && "opacity-0")}>
								{!signedOut && (page === "home" || page === "create") && (
									<StorePanel
										lang={lang}
										t={t}
										create={page === "create"}
										switching={switching || !!pick}
									/>
								)}
								{!signedOut && page === "menu" && (
									<>
										<Menu
											ru={lang === "ru"}
											t={t}
											permissions={permissions}
											hidden={store?.hidden_sections}
										/>
										{showStore && !telegram && (
											<div className="mb-4 md:hidden">
												{language("menu-language")}
											</div>
										)}
										{known && <OwnStore stores={known} lang={lang} />}
										{known && (
											<Account
												ru={lang === "ru"}
												platform={stores.data?.platform_path}
												trigger={<Button variant="secondary" size="block" />}
											>
												<NavIcon name="account" />
												{lang === "ru" ? "Аккаунт" : "Hisob"}
											</Account>
										)}
									</>
								)}
								{leave ? null : page === "invite" ? (
									<AcceptInvitation ru={lang === "ru"} />
								) : page === "settings" && known?.length ? (
									waiting ? null : (
										<StorePage
											key={store?.store_id}
											store={store}
											stores={known}
											change={change}
											ru={lang === "ru"}
										/>
									)
								) : page === "design" && store ? (
									waiting ? null : (
										<Design key={store.store_id} store={store} lang={lang} />
									)
								) : page === "payments" && store ? (
									waiting ? null : (
										<PaymentMethodsPage
											key={store.store_id}
											store={store}
											ru={lang === "ru"}
										/>
									)
								) : page === "sales" && store ? (
									waiting ? null : (
										<SalesStatePage
											key={store.store_id}
											store={store}
											ru={lang === "ru"}
										/>
									)
								) : page === "terms" && store ? (
									waiting ? null : (
										<SalesTermsPage
											key={store.store_id}
											store={store}
											ru={lang === "ru"}
										/>
									)
								) : page === "plan" && store ? (
									waiting ? null : (
										<PlanPage
											key={store.store_id}
											store={store}
											ru={lang === "ru"}
										/>
									)
								) : page === "bot" && store ? (
									waiting ? null : (
										<StoreBotPage
											key={store.store_id}
											store={store}
											ru={lang === "ru"}
										/>
									)
								) : page && settingsPages.includes(page) && page !== "staff" ? (
									<NoStore
										ru={lang === "ru"}
										failed={stores.isError}
										ready={!waiting}
										retry={() => void stores.refetch()}
									/>
								) : page === "messages" ? (
									store ? (
										waiting ? null : (
											<Chats
												key={store.store_id}
												store={store}
												ru={lang === "ru"}
												chat={chat ?? ""}
												order={
													new URLSearchParams(searchStr).get("order") ?? ""
												}
												number={
													Number(
														new URLSearchParams(searchStr).get("number"),
													) || undefined
												}
											/>
										)
									) : (
										<NoStore
											ru={lang === "ru"}
											failed={stores.isError}
											ready={!waiting}
											retry={() => void stores.refetch()}
										/>
									)
								) : page === "products" || page === "categories" || form ? (
									store ? (
										product ? (
											<ProductPage
												key={store.store_id + product}
												store={store}
												ru={lang === "ru"}
												id={product}
											/>
										) : form ? (
											<NewProduct
												key={store.store_id}
												store={store}
												ru={lang === "ru"}
											/>
										) : page === "categories" ? (
											<Categories
												key={store.store_id}
												store={store}
												ru={lang === "ru"}
											/>
										) : (
											<Products
												key={store.store_id}
												store={store}
												ru={lang === "ru"}
											/>
										)
									) : (
										<NoStore
											ru={lang === "ru"}
											failed={stores.isError}
											ready={!waiting}
											retry={() => void stores.refetch()}
										/>
									)
								) : page && !["home", "create", "menu"].includes(page) ? (
									<Workspace
										key={page + (store?.store_id ?? "")}
										page={page}
										t={t}
										ru={lang === "ru"}
										store={store}
										waiting={waiting}
									/>
								) : null}
							</div>
						</ChatAccess>
					</main>
				</div>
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
								{language("telegram-language")}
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
		// The storefront puts the catalog back in its place, so the router must not scroll.
		scrollRestoration: app === "storefront" ? () => false : undefined,
	});
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
		},
	});
	const container = document.getElementById("root");
	if (container)
		createRoot(container).render(
			<QueryClientProvider client={client}>
				<RouterProvider router={router} />
			</QueryClientProvider>,
		);
}
