import { useNavigate } from "@tanstack/react-router";
import {
	Expand,
	LayoutGrid,
	LinkIcon,
	Package,
	Quantity,
	Search,
	Send,
	Store,
	WifiOff,
} from "@tezroq/ui/buyer-controls";
import { formatMoney, type Money } from "@tezroq/ui/format";
import { PhotoViewer } from "@tezroq/ui/photo-viewer";
import { mount } from "@tezroq/ui/shell";
import { BottomBar, CartBadge, useShopShell } from "@tezroq/ui/shop-shell";
import { Skeleton } from "@tezroq/ui/states";
import { applyStoreTheme } from "@tezroq/ui/store-theme";
import {
	Action,
	CardSkeleton,
	Message,
	ProductCard,
	ProductImage,
	quietAction,
	SmoothImage,
	TextSkeleton,
	useDocumentScheme,
	VariantPicker,
} from "@tezroq/ui/storefront";
import { isBuyerLink, isTelegram } from "@tezroq/ui/telegram";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { asError, bot, canOrder, enter, type Shop, useShop } from "./buyer";
import { ChatInquiry } from "./chat";
import { closedText } from "./problems";
import { Flow, freshFor, type Line, load, useBasket } from "./purchase";
import "./storefront.css";

/** Start parameter of a Mini App link or of an address inside the app. */
function startCode(search: string, hash: string) {
	const params = new URLSearchParams(search);
	return (
		params.get("tgWebAppStartParam") ??
		params.get("startapp") ??
		new URLSearchParams(
			new URLSearchParams(hash.replace(/^#/, "")).get("tgWebAppData") ?? "",
		).get("start_param")
	);
}
const parseCode = (code: string | null) =>
	code?.match(
		/^([a-z0-9][a-z0-9-]{1,61}[a-z0-9])(?:_((?:q_)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/,
	);
const slugPattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/** Slug of the store of a bot, or the status of the failure. */
async function shopOfBot(id: string) {
	if (!/^\d{1,19}$/.test(id)) return 404;
	try {
		const data = await load("/api/v1/shop-bots/" + id, { cache: "no-store" });
		const found = String(data?.slug ?? "");
		return slugPattern.test(found) && !found.includes("--") ? found : 404;
	} catch (e) {
		return asError(e).status;
	}
}
const code = startCode(location.search, location.hash);
const target = parseCode(code);
function restoredShop() {
	if (code !== null) return;
	// Going back to the catalogue drops the start parameter, and Telegram can reload that page.
	try {
		return sessionStorage.getItem("tezroq:shop")?.match(slugPattern)?.[0];
	} catch {
		return;
	}
}
// Telegram keeps its own loading screen until the bot names its store.
const botShop =
	bot !== undefined && isTelegram() ? await shopOfBot(bot) : undefined;
const slug =
	bot === undefined
		? (target?.[1] ?? restoredShop())
		: typeof botShop === "string"
			? botShop
			: undefined;
const valid = !!slug && !slug.includes("--");
if (valid && bot === undefined) {
	try {
		sessionStorage.setItem("tezroq:shop", slug);
	} catch {
		/* storage may be unavailable */
	}
}
/** The product in the address. Moves inside the app change it without a page load. */
function productIn(search: string, hash: string) {
	const found = valid ? parseCode(startCode(search, hash)) : undefined;
	// A bot shows only its own store, so a product of another store does not open.
	return found?.[1] === slug && !found?.[2]?.startsWith("q_")
		? found?.[2]
		: undefined;
}

type Variant = {
	id: string;
	combination: string[];
	price_minor?: string | null;
};
export type Product = {
	id: string;
	name: string;
	price?: Money | null;
	price_varies?: boolean;
	image_url?: string;
	image_urls?: string[];
	variants?: Variant[] | null;
	description?: string;
	characteristics?: { name: string; value: string }[];
};

function amount(value: string): Money {
	return { amount_minor: value, currency: "UZS" };
}
function priceLabel(
	money: Money | null | undefined,
	from: boolean,
	ru: boolean,
) {
	if (!money) return ru ? "Цена по запросу" : "Narx so‘rov bo‘yicha";
	const text = formatMoney(money, ru ? "ru" : "uz");
	if (!from) return text;
	return ru ? `от ${text}` : `${text} dan`;
}

const sizes = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
function bySize(a: string, b: string) {
	const [x, y] = [sizes.indexOf(a), sizes.indexOf(b)];
	if (x >= 0 && y >= 0) return x - y;
	return a.localeCompare(b, "uz", { numeric: true });
}
function optionLabel(name: string, ru: boolean) {
	if (name === "size") return ru ? "Размер" : "O‘lcham";
	if (name === "color") return ru ? "Цвет" : "Rang";
	return name;
}
// The API sends a combination as a flat list: name, value, name, value.
function optionsOf(variant: Variant) {
	const options: Record<string, string> = {};
	for (let i = 0; i + 1 < variant.combination.length; i += 2) {
		const [name = "", value = ""] = variant.combination.slice(i, i + 2);
		options[name] = value;
	}
	return options;
}

type Add = (line: Line, image?: string) => void;
const panelTitle = "m-0 mb-2.5 text-base font-semibold";
function Details({
	product,
	preview,
	loading,
	ru,
	add,
	openCart,
}: {
	/** While `loading`, only the data that the catalogue has. */
	product: Partial<Product>;
	/** Small copy of the first image. */
	preview?: string;
	loading: boolean;
	ru: boolean;
	add: Add;
	openCart: () => void;
}) {
	const [qty, setQty] = useState(1);
	const [added, setAdded] = useState(false);
	/** Index of the photo on the full screen. */
	const [viewed, setViewed] = useState<number>();
	const [selected, setSelected] = useState<Record<string, string>>({});
	const variants = (product.variants ?? []).map((v) => ({
		...v,
		options: optionsOf(v),
	}));
	const names = [...new Set(variants.flatMap((v) => Object.keys(v.options)))];
	function through(choice: Record<string, string>, name: string) {
		return Object.fromEntries(
			Object.entries(choice).filter(
				([key]) => names.indexOf(key) <= names.indexOf(name),
			),
		);
	}
	const matches = (choice: Record<string, string>) =>
		variants.filter((v) =>
			Object.entries(choice).every(
				([name, value]) => v.options[name] === value,
			),
		);
	const prices = matches(selected).flatMap((v) =>
		v.price_minor ? [BigInt(v.price_minor)] : [],
	);
	const [first] = prices;
	const low = prices.reduce<bigint | undefined>(
		(min, p) => (min === undefined || p < min ? p : min),
		first,
	);
	const variant = names.every((name) => selected[name])
		? matches(selected)[0]
		: undefined;
	const priced = variants.some((v) => v.price_minor);
	const photos = product.image_urls?.length
		? product.image_urls
		: product.image_url
			? [product.image_url]
			: [];
	const { id, name, description, characteristics = [] } = product;
	return (
		<>
			{loading && (
				<output className="sr-only">{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
			)}
			{viewed !== undefined && (
				<PhotoViewer
					photos={photos}
					start={viewed}
					name={name}
					ru={ru}
					onClose={() => setViewed(undefined)}
				/>
			)}
			<div className="grid items-start gap-3 md:grid-cols-2 md:gap-6">
				{loading && !photos.length ? (
					<Skeleton className="aspect-4/5 h-auto rounded-3xl bg-(--placeholder)" />
				) : photos.length ? (
					<section
						aria-label={ru ? "Фотографии товара" : "Mahsulot rasmlari"}
						className="-mx-4 flex min-w-0 snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto overscroll-x-contain px-4 md:mx-0 md:scroll-px-0 md:px-0"
					>
						{photos.map((url, i) => (
							<div
								key={i ? url : "first"}
								className={
									"relative shrink-0 snap-start " +
									(photos.length > 1 ? "w-[92%]" : "w-full")
								}
							>
								<ProductImage
									whole
									src={url}
									preview={i ? undefined : preview}
									alt={name}
									className="aspect-4/5 w-full rounded-3xl"
								/>
								<button
									type="button"
									className="absolute inset-0 flex cursor-zoom-in items-end justify-end rounded-3xl p-3 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
									aria-label={
										(ru ? "Открыть фото" : "Rasmni ochish") +
										(photos.length > 1 ? ` ${i + 1} / ${photos.length}` : "")
									}
									onClick={() => setViewed(i)}
								>
									<span className="grid size-10 place-items-center rounded-full bg-(--glass) text-ink shadow-pop">
										<Expand aria-hidden="true" size={18} />
									</span>
								</button>
							</div>
						))}
					</section>
				) : (
					<ProductImage className="aspect-4/5 w-full rounded-3xl" />
				)}
				<div className="grid min-w-0 gap-3">
					<div className="grid gap-2 px-0.5 pt-2 pb-1">
						{name ? (
							<h1 className="m-0 font-display text-2xl/7.5 font-normal">
								{name}
							</h1>
						) : (
							<TextSkeleton className="h-7.5" bar="h-6 w-4/5" />
						)}
						{!loading || name ? (
							<output className="text-xl font-bold tabular-nums">
								{loading
									? priceLabel(product.price, !!product.price_varies, ru)
									: priceLabel(
											low === undefined ? null : amount(String(low)),
											prices.some((p) => p !== low),
											ru,
										)}
							</output>
						) : (
							<TextSkeleton className="h-7" bar="h-5 w-2/5" />
						)}
					</div>
					{loading && (
						<div className="rounded-lg bg-panel p-4">
							<TextSkeleton className="mb-3 h-6" bar="w-20" />
							<div className="flex gap-2">
								{[1, 2, 3].map((n) => (
									<Skeleton
										key={n}
										className="h-11.5 w-14 rounded-[14px] bg-(--placeholder)"
									/>
								))}
							</div>
						</div>
					)}
					<VariantPicker
						options={names.map((name) => ({
							name,
							label: optionLabel(name, ru),
							values: [
								...new Set(variants.flatMap((v) => v.options[name] ?? [])),
							]
								.sort(bySize)
								.map((value) => ({
									value,
									label: value,
									available:
										matches(through({ ...selected, [name]: value }, name))
											.length > 0,
								})),
						}))}
						selected={selected}
						onChange={(name, value) => {
							setAdded(false);
							setSelected((current) => {
								const next = { ...current, [name]: value };
								if (matches(next).length) return next;
								return through(next, name);
							});
						}}
						unavailable={ru ? "нет" : "yo‘q"}
					/>
					{description && (
						<section className="rounded-lg bg-panel p-4">
							<h2 className={panelTitle}>{ru ? "Описание" : "Tavsif"}</h2>
							<p className="m-0 text-[15px]/5.5 whitespace-pre-line wrap-anywhere">
								{description}
							</p>
						</section>
					)}
					{characteristics.length > 0 && (
						<section className="rounded-lg bg-panel p-4">
							<h2 className={panelTitle}>
								{ru ? "Характеристики" : "Xususiyatlar"}
							</h2>
							<dl className="m-0 grid gap-2.5 text-[15px]/5.5">
								{characteristics.map(({ name, value }, i) => (
									<div
										// Two characteristics can have the same name.
										key={`${i} ${name}`}
										className="grid grid-cols-[2fr_3fr] gap-3"
									>
										<dt className="min-w-0 wrap-anywhere text-muted">{name}</dt>
										<dd className="m-0 min-w-0 wrap-anywhere">{value}</dd>
									</div>
								))}
							</dl>
						</section>
					)}
				</div>
			</div>
			<BottomBar>
				{added && (
					<div className="flex items-center justify-between gap-3 ps-2.5 text-[15px]">
						<output className="font-semibold text-success">
							{ru ? "Добавлено в корзину" : "Savatchaga qo‘shildi"}
						</output>
						<button
							type="button"
							className="min-h-(--size-tap) shrink-0 cursor-pointer px-2.5 font-semibold underline underline-offset-3"
							onClick={openCart}
						>
							{ru ? "Открыть" : "Savatchani ochish"}
						</button>
					</div>
				)}
				{loading && (
					<div className="flex gap-2">
						<Skeleton className="h-13.5 w-30 rounded-[14px] bg-(--placeholder)" />
						<Skeleton className="h-13.5 flex-1 rounded-[14px] bg-(--placeholder)" />
					</div>
				)}
				<div className={loading ? "hidden" : "flex gap-2"}>
					{priced && (
						<Quantity
							tall
							value={qty}
							onChange={(n) => {
								setAdded(false);
								setQty(n);
							}}
							ru={ru}
						/>
					)}
					<Action
						className="flex-1"
						disabled={!variant?.price_minor}
						onClick={() => {
							if (!variant?.price_minor || !id || !name) return;
							add(
								{
									id,
									variant: variant.id,
									name,
									option: variant.combination
										.filter((_, i) => i % 2)
										.join(", "),
									price: variant.price_minor,
									qty,
								},
								photos[0],
							);
							setAdded(true);
							setQty(1);
						}}
					>
						{!priced || (variant && !variant.price_minor)
							? priceLabel(null, false, ru)
							: variant
								? ru
									? "Добавить в корзину"
									: "Savatchaga qo‘shish"
								: (ru ? "Выберите: " : "Tanlang: ") +
									names
										.filter((name) => !selected[name])
										.map((name) => optionLabel(name, ru).toLowerCase())
										.join(", ")}
					</Action>
				</div>
			</BottomBar>
		</>
	);
}

function countLabel(count: number, more: boolean, ru: boolean) {
	const text = count + (more ? "+" : "");
	if (!ru) return text + " ta mahsulot";
	const form = more ? "many" : new Intl.PluralRules("ru").select(count);
	return `${text} ${{ one: "товар", few: "товара" }[form as string] ?? "товаров"}`;
}
/** Shape and color at the last visit, so the first screen fits this store. */
type Look = {
	rows: boolean;
	about: boolean;
	tiles: boolean;
	/** Empty when the store has no color of its own. */
	color?: string;
};
const lookKey = "tezroq:look:" + slug;
const lastLook: Look = { rows: false, about: true, tiles: true };
try {
	Object.assign(lastLook, JSON.parse(localStorage.getItem(lookKey) ?? "{}"));
} catch {
	/* The usual shape is enough. */
}
if (!/^(#[0-9a-f]{6})?$/i.test(lastLook.color ?? ""))
	lastLook.color = undefined;
function keepLook(look: Partial<Look>) {
	Object.assign(lastLook, look);
	try {
		localStorage.setItem(lookKey, JSON.stringify(lastLook));
	} catch {
		/* Only the skeletons of the next visit use it. */
	}
}

function ShopHead({
	shop,
	count,
}: {
	shop: Shop | null | undefined;
	count?: string;
}) {
	if (shop === undefined)
		return (
			<div className="flex items-center gap-3.5 pt-1 pb-1.5">
				<Skeleton className="size-16 rounded-lg bg-(--placeholder)" />
				<div className="min-w-0 flex-1">
					<TextSkeleton className="h-6.5" bar="h-5 w-3/5" />
					{lastLook.about && <TextSkeleton className="h-5.5" bar="w-2/5" />}
					<TextSkeleton className="h-5.5" bar="w-24" />
				</div>
			</div>
		);
	return (
		<div className="flex items-center gap-3.5 pt-1 pb-1.5">
			<span
				aria-hidden="true"
				className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-accent text-on-accent"
			>
				{shop?.logo_url ? (
					<img
						src={shop.logo_url}
						alt=""
						referrerPolicy="no-referrer"
						className="size-full object-cover"
					/>
				) : (
					<Store size={30} strokeWidth={1.75} />
				)}
			</span>
			<div className="min-w-0 text-[15px]/5.5">
				<h1
					className={
						"m-0 font-display text-[22px]/6.5 font-normal" +
						(shop?.name ? "" : " capitalize")
					}
				>
					{shop?.name || slug?.replaceAll("-", " ")}
				</h1>
				{shop?.description && (
					<p className="m-0 text-muted">{shop.description}</p>
				)}
				{count ? (
					<p className="m-0 font-medium">{count}</p>
				) : (
					<TextSkeleton className="h-5.5" bar="w-24" />
				)}
			</div>
		</div>
	);
}

type Category = {
	id: string;
	name: string;
	parent_id?: string | null;
	image_url?: string;
};
const scroller =
	"m-0 -mx-4 flex min-w-0 shrink-0 border-0 gap-2 overflow-x-auto overscroll-x-contain px-4 py-0.5";
const chip =
	"min-h-(--size-tap) shrink-0 cursor-pointer rounded-[14px] bg-panel px-4 text-[15px] font-semibold text-ink aria-pressed:bg-accent aria-pressed:text-on-accent";

/** Image tiles for the top categories, then the categories inside the open one. */
function Categories({
	items,
	selected,
	select,
	ru,
}: {
	items: Category[];
	selected: string;
	select: (id: string) => void;
	ru: boolean;
}) {
	const byId = new Map(items.map((c) => [c.id, c]));
	const parent = (c?: Category) => byId.get(c?.parent_id ?? "");
	const current = byId.get(selected);
	// The buyer sees two levels. A deeper category belongs to the second one.
	const top = parent(current) ?? current;
	const inside = top ? items.filter((c) => parent(c) === top) : [];
	const all = ru ? "Все товары" : "Hammasi";
	const tiles: Category[] = [
		{ id: "", name: all },
		...items.filter((c) => !parent(c)),
	];
	return (
		<>
			<fieldset
				aria-label={ru ? "Категории" : "Kategoriyalar"}
				className={scroller}
			>
				{tiles.map((c) => (
					<button
						key={c.id}
						type="button"
						aria-pressed={c.id === (top?.id ?? "")}
						className="group flex w-19 shrink-0 cursor-pointer flex-col items-center gap-1.5 border-0 bg-transparent p-0 pt-0.5 text-center text-[13px]/4 font-medium text-ink aria-pressed:font-bold"
						onClick={() => select(c.id)}
					>
						<span
							aria-hidden="true"
							className="relative grid size-17 place-items-center overflow-hidden rounded-lg bg-panel font-display text-2xl text-muted group-aria-pressed:bg-accent group-aria-pressed:text-on-accent group-aria-pressed:ring-2 group-aria-pressed:ring-accent"
						>
							{c.image_url ? (
								<SmoothImage src={c.image_url} />
							) : c.id ? (
								[...c.name.trim()][0]?.toUpperCase()
							) : (
								<LayoutGrid size={26} strokeWidth={1.75} />
							)}
						</span>
						<span className="line-clamp-2 w-full break-words">{c.name}</span>
					</button>
				))}
			</fieldset>
			{top && !!inside.length && (
				<fieldset aria-label={top.name} className={scroller}>
					{[{ id: top.id, name: all }, ...inside].map((c) => (
						<button
							key={c.id}
							type="button"
							aria-pressed={selected === c.id}
							className={chip}
							onClick={() => select(c.id)}
						>
							{c.name}
						</button>
					))}
				</fieldset>
			)}
		</>
	);
}

function LoadFailed({
	status,
	ru,
	retry,
}: {
	status: number;
	ru: boolean;
	retry: () => void;
}) {
	return (
		<Message
			problem
			icon={WifiOff}
			title={
				status === 0
					? ru
						? "Нет ответа"
						: "Javob kelmadi"
					: ru
						? "Данные не загрузились"
						: "Ma’lumot yuklanmadi"
			}
			text={
				status === 0
					? ru
						? "Проверьте интернет и повторите."
						: "Internetni tekshirib, qayta urining."
					: ru
						? "Повторите чуть позже."
						: "Birozdan keyin qayta urining."
			}
			action={
				<Action className="mt-1.5 px-7" onClick={retry}>
					{ru ? "Попробовать снова" : "Qayta urinish"}
				</Action>
			}
		/>
	);
}

/** Fills the last row of a grid with two, three or four columns. */
const pageSize = 24;

/** Keeps the catalogue while the buyer is on another page, so it comes back at once. */
function useCatalog(active: boolean, ru: boolean) {
	const [wanted, setWanted] = useState(active);
	const [cursor, setCursor] = useState("");
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const [retry, setRetry] = useState(0);
	const [status, setStatus] = useState<number>();
	const [query, setQuery] = useState("");
	const [items, setItems] = useState<Product[] | null>();
	const [count, setCount] = useState<[number, boolean]>();
	const [categories, setCategories] = useState<Category[]>();
	const [category, setCategory] = useState("");
	const view = useRef({});
	const loaded = useRef(0);
	const list =
		`/api/v1/shop/${slug}/products?limit=${pageSize}` +
		(category && "&category_id=" + encodeURIComponent(category));
	useEffect(() => {
		if (!active) return;
		setWanted(true);
		if (loaded.current && Date.now() - loaded.current > freshFor)
			setRetry((n) => n + 1);
	}, [active]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a retry loads the categories again
	useEffect(() => {
		if (!valid || !wanted) return;
		const controller = new AbortController();
		// The catalogue works without the categories, so an error only hides them.
		load(`/api/v1/shop/${slug}/categories?locale=${ru ? "ru" : "uz-Latn"}`, {
			signal: controller.signal,
		})
			.then((data) => data?.items ?? [])
			.catch(() => undefined)
			.then((found) => {
				if (controller.signal.aborted) return;
				if (found) keepLook({ tiles: found.length > 1 });
				setCategories((old) => found ?? old ?? []);
			});
		return () => controller.abort();
	}, [wanted, retry, ru]);
	useEffect(() => {
		if (!valid || !wanted) return;
		view.current = {};
		setItems(undefined);
		setStatus(undefined);
		setFailed(false);
		const controller = new AbortController();
		load(list, {
			signal: controller.signal,
			cache: retry ? "reload" : "default",
		})
			.then((data) => {
				if (controller.signal.aborted) return;
				loaded.current = Date.now();
				setItems(data && (data.items ?? []));
				setCursor(data?.next_cursor ?? "");
				if (!category)
					setCount([data?.items?.length ?? 0, !!data?.next_cursor]);
			})
			.catch((e) => {
				if (!controller.signal.aborted) setStatus(asError(e).status);
			});
		return () => controller.abort();
	}, [wanted, retry, category, list]);
	async function more() {
		const from = view.current;
		setBusy(true);
		setFailed(false);
		try {
			const result = await load(list + "&cursor=" + encodeURIComponent(cursor));
			// The buyer can open a different category before the answer.
			if (view.current !== from) return;
			if (!result) throw new Error();
			const next = [...(items ?? []), ...(result.items ?? [])];
			setItems(next);
			setCursor(result.next_cursor ?? "");
			if (!category) setCount([next.length, !!result.next_cursor]);
		} catch {
			if (view.current === from) setFailed(true);
		} finally {
			setBusy(false);
		}
	}
	return {
		cursor,
		busy,
		failed,
		status,
		query,
		setQuery,
		items,
		count,
		categories,
		category,
		setCategory,
		more,
		reload: () => setRetry((n) => n + 1),
	};
}

/** Shows what the catalogue knows at once, then the full product. */
function ProductScreen({
	id,
	known,
	kept,
	ru,
	add,
	openCart,
}: {
	id: string;
	known?: Product;
	/** Products that the buyer opened before. */
	kept: Map<string, Product>;
	ru: boolean;
	add: Add;
	openCart: () => void;
}) {
	// The list has the complete product, so the page does not wait for the request.
	const [shown] = useState(
		() => kept.get(id) ?? (known?.variants ? known : undefined),
	);
	const [product, setProduct] = useState<Product | null | undefined>(shown);
	const [status, setStatus] = useState<number>();
	const [retry, setRetry] = useState(0);
	useEffect(() => {
		const controller = new AbortController();
		setStatus(undefined);
		load(`/api/v1/shop/${slug}/products/${id}`, {
			signal: controller.signal,
			cache: retry ? "reload" : "default",
		})
			.then((data) => {
				if (controller.signal.aborted) return;
				if (data) kept.set(id, data);
				else kept.delete(id);
				setProduct(data);
			})
			.catch((e) => {
				if (!controller.signal.aborted && !shown && !kept.has(id))
					setStatus(asError(e).status);
			});
		return () => controller.abort();
	}, [id, kept, shown, retry]);
	if (product === null)
		return (
			<Message
				problem
				icon={Package}
				title={ru ? "Товар недоступен" : "Mahsulot mavjud emas"}
				text={
					ru
						? "Магазин снял его с продажи. Посмотрите другие товары."
						: "Do‘kon uni sotuvdan olgan. Boshqa mahsulotlarni ko‘ring."
				}
			/>
		);
	if (status !== undefined)
		return (
			<LoadFailed
				status={status}
				ru={ru}
				retry={() => setRetry((n) => n + 1)}
			/>
		);
	return (
		<Details
			product={product ?? known ?? {}}
			preview={known?.image_url || undefined}
			loading={!product}
			ru={ru}
			add={add}
			openCart={openCart}
		/>
	);
}

function Catalog({
	ru,
	shop,
	catalog,
	openProduct,
	onQuotes,
	question,
	reloadShop,
}: {
	ru: boolean;
	shop: Shop | null | undefined;
	catalog: ReturnType<typeof useCatalog>;
	openProduct: (id: string) => void;
	onQuotes: () => void;
	question: ReturnType<typeof useBasket>["question"];
	reloadShop: () => void;
}) {
	const {
		cursor,
		busy,
		failed,
		status,
		query,
		setQuery,
		items,
		count,
		categories,
		category,
		setCategory,
		more,
		reload,
	} = catalog;
	if (code === null && !slug)
		return (
			<Message
				dead
				icon={LinkIcon}
				title={ru ? "Откройте ссылку магазина" : "Do‘kon havolasini oching"}
				text={
					ru
						? "Нажмите на ссылку, которую вам прислал магазин."
						: "Do‘kon sizga yuborgan havolani bosing."
				}
			/>
		);
	if (!valid || items === null)
		return (
			<Message
				dead
				problem
				icon={LinkIcon}
				title={ru ? "Ссылка не существует" : "Havola mavjud emas"}
				text={
					ru
						? "Адрес магазина изменился или удалён. Попросите у магазина новую ссылку."
						: "Do‘kon manzili o‘zgargan yoki o‘chirilgan. Do‘kondan yangi havola so‘rang."
				}
			/>
		);
	if (status !== undefined)
		return <LoadFailed status={status} ru={ru} retry={reload} />;
	const loading = (
		<output className="sr-only">{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
	);
	const rows = shop ? shop.layout === "list" : lastLook.rows;
	const narrowed = !!items?.length || !!category;
	const visible = items?.filter((p) =>
		p.name.toLowerCase().includes(query.trim().toLowerCase()),
	);
	const cards = visible?.map((p) => (
		<ProductCard
			key={p.id}
			row={rows}
			href={`${import.meta.env.BASE_URL}?startapp=${slug}_${p.id}`}
			name={p.name}
			image={p.image_url || undefined}
			priceText={priceLabel(p.price, !!p.price_varies, ru)}
			onOpen={() => openProduct(p.id)}
		/>
	));
	const cardList = rows
		? "rounded-lg bg-panel px-3 py-1"
		: "grid grid-cols-[repeat(auto-fill,minmax(min(calc(50%-0.75rem),11rem),1fr))] gap-x-3 gap-y-4.5";
	return (
		<>
			<ShopHead shop={shop} count={count && countLabel(...count, ru)} />
			{canOrder && shop?.sales_path === "quote" && (
				<Action className={quietAction} onClick={onQuotes}>
					{ru ? "Предложения цены" : "Narx takliflari"}
				</Action>
			)}
			{shop?.open === false && !shop.test && (
				<output className="block rounded-md bg-warning-soft px-4 py-3 text-[15px]/5.5 font-medium text-warning">
					{closedText(shop, ru)}
				</output>
			)}
			{canOrder && slug && !shop?.test && (
				<ChatInquiry
					industry={shop?.industry}
					askDate={shop?.ask_date}
					slug={slug}
					ru={ru}
					lines={[]}
					question={question}
					available={!!shop?.inquiries}
					onSent={() => {}}
					onStoreChange={reloadShop}
				/>
			)}

			<label className="relative block">
				<Search
					aria-hidden="true"
					size={20}
					className="pointer-events-none absolute top-4 left-4 text-muted"
				/>
				<input
					type="search"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					aria-label={ru ? "Поиск товара" : "Mahsulot qidirish"}
					placeholder={ru ? "Поиск товара" : "Mahsulot qidirish"}
					className="block h-13 w-full rounded-md border-[1.5px] border-transparent bg-panel ps-11.5 pe-4 text-base text-ink outline-none placeholder:text-muted focus:border-ink/35"
				/>
			</label>
			{categories === undefined && lastLook.tiles ? (
				<div className={scroller}>
					{[1, 2, 3, 4, 5].map((n) => (
						<div
							key={n}
							className="flex w-19 shrink-0 flex-col items-center gap-1.5 pt-0.5"
						>
							<Skeleton className="size-17 rounded-lg bg-(--placeholder)" />
							<TextSkeleton className="h-4 w-12" bar="h-3" />
						</div>
					))}
				</div>
			) : (
				categories &&
				categories.length > 1 && (
					<Categories
						items={categories}
						selected={category}
						select={setCategory}
						ru={ru}
					/>
				)
			)}
			{/* The list waits for the settings, so the layout does not jump. */}
			{!cards || shop === undefined ? (
				<>
					{loading}
					<div className={cardList}>
						{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
							<CardSkeleton key={n} row={rows} />
						))}
					</div>
				</>
			) : !cards.length ? (
				<div className="flex flex-col items-center gap-2.5 px-4 py-14 text-center">
					{narrowed ? (
						<Search size={44} strokeWidth={1.5} className="text-muted" />
					) : (
						<Package size={44} strokeWidth={1.5} className="text-muted" />
					)}
					<h2 className="m-0 font-display text-xl/6 font-normal">
						{narrowed
							? ru
								? "Товар не найден"
								: "Mahsulot topilmadi"
							: ru
								? "Товаров нет"
								: "Mahsulot yo‘q"}
					</h2>
					<p className="m-0 max-w-70 text-muted">
						{narrowed
							? ru
								? "Введите другое слово или посмотрите все товары."
								: "Boshqa so‘z yozing yoki hamma mahsulotlarni ko‘ring."
							: ru
								? "Магазин ещё не добавил товары. Загляните позже."
								: "Do‘kon hali mahsulot qo‘shmagan. Keyinroq kirib ko‘ring."}
					</p>
					{narrowed && (
						<Action
							className={quietAction}
							onClick={() => {
								setQuery("");
								setCategory("");
							}}
						>
							{ru ? "Показать все" : "Hammasini ko‘rsatish"}
						</Action>
					)}
				</div>
			) : (
				<div className={cardList}>{cards}</div>
			)}
			{items && cursor && (
				<Action className={quietAction + " mt-1.5"} busy={busy} onClick={more}>
					{failed
						? ru
							? "Попробовать снова"
							: "Qayta urinish"
						: ru
							? "Показать ещё"
							: "Yana ko‘rsatish"}
				</Action>
			)}
		</>
	);
}
/** The store opens only in Telegram, so a browser gets no data of the store. */
function TelegramOnly({ ru }: { ru: boolean }) {
	return (
		<Message
			dead
			icon={Send}
			title={ru ? "Страница не найдена" : "Sahifa topilmadi"}
			text={
				ru
					? "Магазин работает только в Telegram. Откройте его по ссылке или кнопке в боте."
					: "Do‘kon faqat Telegramda ishlaydi. Uni havola yoki botdagi tugma orqali oching."
			}
		/>
	);
}
function BotFailed({ ru, failure }: { ru: boolean; failure: number }) {
	const [status, setStatus] = useState<number | undefined>(failure);
	async function retry() {
		setStatus(undefined);
		const found = await shopOfBot(bot ?? "");
		if (typeof found === "number") setStatus(found);
		// The start of the page reads the store.
		else location.reload();
	}
	if (status === undefined)
		return (
			<output className="m-auto text-muted">
				{ru ? "Загрузка…" : "Yuklanmoqda…"}
			</output>
		);
	if (status !== 404)
		return <LoadFailed status={status} ru={ru} retry={retry} />;
	return (
		<Message
			dead
			problem
			icon={LinkIcon}
			title={ru ? "Магазин не найден" : "Do‘kon topilmadi"}
			text={
				ru
					? "Этот бот не подключён к магазину. Попросите у магазина новую ссылку."
					: "Bu bot do‘konga ulanmagan. Do‘kondan yangi havola so‘rang."
			}
		/>
	);
}
function Buyer({
	ru,
	page,
	product,
}: {
	ru: boolean;
	page: string;
	/** ID of the open product. */
	product?: string;
}) {
	const navigate = useNavigate();
	// The main button of the next step appears under the finger. Cover the page for
	// a moment, so the second tap of a double tap does not press it.
	const [covered, setCovered] = useState(0);
	useEffect(() => {
		if (!covered) return;
		const timer = setTimeout(() => setCovered(0), 400);
		return () => clearTimeout(timer);
	}, [covered]);
	const cover = () => setCovered((n) => n + 1);
	const go = (to: string, replace?: boolean) => {
		cover();
		void navigate({ to, replace });
	};
	const basket = useBasket(slug ?? "");
	const selectedQuote =
		target?.[1] === slug && target?.[2]?.startsWith("q_")
			? target[2].slice(2)
			: undefined;
	const [quoteOpened, setQuoteOpened] = useState(false);
	useEffect(() => {
		if (selectedQuote && !quoteOpened && page === "catalog") {
			setQuoteOpened(true);
			void navigate({ to: "/history", replace: true });
		}
	}, [selectedQuote, quoteOpened, page, navigate]);
	const inCart = basket.lines.reduce((n, l) => n + l.qty, 0);
	const [shop, reloadShop] = useShop(valid ? slug : "");
	const lastTest = useRef<boolean | undefined>(undefined);
	const [practiceEnded, setPracticeEnded] = useState(false);
	// Never keep a practice contact form when the owner ends the practice.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a verified change of practice mode resets the contact
	useEffect(() => {
		if (shop?.test === undefined) return;
		const changed =
			lastTest.current !== undefined && lastTest.current !== shop.test;
		lastTest.current = shop.test;
		if (changed) {
			setPracticeEnded(!shop.test);
			basket.resetContact();
			if (page === "checkout" || page === "confirm" || page === "status")
				go("/cart", true);
		}
	}, [shop?.test]);

	const scheme = useDocumentScheme();
	// Undefined until the store of a first visit answers.
	const color = shop
		? (shop.color ?? "")
		: valid && shop === undefined
			? lastLook.color
			: (lastLook.color ?? "");
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.toggleAttribute("data-accent-pending", color === undefined);
		applyStoreTheme(root, color || undefined, scheme);
	}, [color, scheme]);
	// Telegram's signed data expires in five minutes, long before checkout.
	useEffect(() => {
		if (canOrder && slug) enter().catch(() => {});
	}, []);
	const { open } = useShopShell();
	const catalog = useCatalog(page === "catalog" && !product, ru);
	useEffect(() => {
		if (shop)
			keepLook({
				rows: shop.layout === "list",
				about: !!shop.description,
				color: shop.color ?? "",
			});
	}, [shop]);
	const [kept] = useState(() => new Map<string, Product>());
	const step =
		page === "catalog" && product ? (
			<ProductScreen
				key={product}
				id={product}
				known={catalog.items?.find((p) => p.id === product)}
				kept={kept}
				ru={ru}
				openCart={() => go("/cart")}
				add={(line, image) => {
					basket.add(line, image);
					cover();
				}}
			/>
		) : page === "catalog" ? (
			<Catalog
				ru={ru}
				shop={shop}
				catalog={catalog}
				onQuotes={() => go("/history")}
				question={basket.question}
				reloadShop={reloadShop}
				openProduct={(id) => {
					cover();
					open(`/?startapp=${slug}_${id}`);
				}}
			/>
		) : (
			<Flow
				page={page}
				ru={ru}
				go={go}
				basket={basket}
				slug={slug ?? ""}
				// Without a Telegram account there are only drafts, so the rules of the store do not apply.
				store={(canOrder && shop) || undefined}
				reloadStore={reloadShop}
				shopName={shop?.name}
				selectedQuote={selectedQuote}
			/>
		);
	return (
		<>
			{shop?.test && (
				<output className="block rounded-md bg-warning-soft px-4 py-3 text-warning">
					<strong>{ru ? "Тестовый режим" : "Sinov rejimi"}</strong>
					<span className="block type-small">
						{ru
							? "Настоящие заказы, деньги и остатки не меняются."
							: "Haqiqiy buyurtma, pul va qoldiq o‘zgarmaydi."}
					</span>
				</output>
			)}
			{practiceEnded && !shop?.test && (
				<output className="block rounded-md bg-panel p-3 type-small text-muted">
					{ru
						? "Проверка завершена. Корзина сохранена, оформите новый заказ явно."
						: "Sinov rejimi tugagan. Savatchangiz saqlandi, haqiqiy buyurtmani qayta rasmiylashtiring."}
					<button
						className="ms-2 text-link"
						type="button"
						onClick={() => setPracticeEnded(false)}
					>
						{ru ? "Закрыть" : "Yopish"}
					</button>
				</output>
			)}
			{step}
			<CartBadge count={inCart} label={countLabel(inCart, false, ru)} />
			{covered > 0 &&
				createPortal(
					<div aria-hidden="true" className="fixed inset-0 z-50" />,
					document.body,
				)}
		</>
	);
}
// With the Mini App at the root, the main address of the site belongs to it. A person
// in a browser goes on to the panel, which has the way to open a store and to sign in.
const mainAddress =
	import.meta.env.BASE_URL === "/" &&
	location.pathname === "/" &&
	!isTelegram() &&
	!isBuyerLink(location);
if (mainAddress) location.replace(import.meta.env.VITE_ADMIN_PATH ?? "/admin/");
else
	mount(
		"storefront",
		{
			"/": "catalog",
			"/cart": "cart",
			"/checkout": "checkout",
			"/confirm": "confirm",
			"/status": "status",
			"/history": "history",
		},
		(ru, page, product) =>
			typeof botShop === "number" ? (
				<BotFailed ru={ru} failure={botShop} />
			) : isTelegram() ? (
				<Buyer ru={ru} page={page} product={product} />
			) : (
				<TelegramOnly ru={ru} />
			),
		{ home: valid ? "/?startapp=" + slug : undefined, product: productIn },
	);
