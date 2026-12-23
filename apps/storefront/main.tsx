import {
	LayoutGrid,
	LinkIcon,
	Package,
	Quantity,
	Search,
	Store,
	WifiOff,
} from "@tezroq/ui/buyer-controls";
import { formatMoney, type Money } from "@tezroq/ui/format";
import { mount } from "@tezroq/ui/shell";
import { BottomBar } from "@tezroq/ui/shop-shell";
import { Skeleton } from "@tezroq/ui/states";
import { applyStoreTheme } from "@tezroq/ui/store-theme";
import {
	Action,
	Message,
	ProductCard,
	ProductImage,
	quietAction,
	useDocumentScheme,
	VariantPicker,
} from "@tezroq/ui/storefront";
import { isTelegram } from "@tezroq/ui/telegram";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { asError, canOrder, enter, type Shop, useShop } from "./buyer";
import { Flow, type Line, load, money, total, useBasket } from "./purchase";
import "./storefront.css";

const params = new URLSearchParams(location.search);
const code =
	params.get("tgWebAppStartParam") ??
	params.get("startapp") ??
	new URLSearchParams(
		new URLSearchParams(location.hash.slice(1)).get("tgWebAppData") ?? "",
	).get("start_param");
const target = code?.match(
	/^([a-z0-9][a-z0-9-]{1,61}[a-z0-9])(?:_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/,
);
function restoredShop() {
	if (code !== null) return;
	// Going back to the catalogue drops the start parameter. Telegram can reload that
	// page, while a browser that opens "/" has not chosen a store.
	if (location.pathname === "/" && !isTelegram()) return;
	try {
		return sessionStorage
			.getItem("tezroq:shop")
			?.match(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/)?.[0];
	} catch {
		return;
	}
}
const slug = target?.[1] ?? restoredShop();
const valid = !!slug && !slug.includes("--");
if (valid) {
	try {
		sessionStorage.setItem("tezroq:shop", slug);
	} catch {
		/* storage may be unavailable */
	}
}
const id = target?.[2];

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
// The API sends a combination as a flat list: name, value, name, value.
function optionsOf(variant: Variant) {
	const options: Record<string, string> = {};
	for (let i = 0; i + 1 < variant.combination.length; i += 2) {
		const [name = "", value = ""] = variant.combination.slice(i, i + 2);
		options[name] = value;
	}
	return options;
}

type Add = (line: Line) => void;
function Details({
	product,
	ru,
	add,
	openCart,
}: {
	product: Product;
	ru: boolean;
	add: Add;
	openCart: () => void;
}) {
	const [qty, setQty] = useState(1);
	const [added, setAdded] = useState(false);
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
	return (
		<>
			<div className="grid items-start gap-3 md:grid-cols-2 md:gap-6">
				{photos.length ? (
					<section
						aria-label={ru ? "Фотографии товара" : "Mahsulot rasmlari"}
						className="-mx-4 flex min-w-0 snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto overscroll-x-contain px-4 md:mx-0 md:scroll-px-0 md:px-0"
					>
						{photos.map((url) => (
							<ProductImage
								key={url}
								src={url}
								alt={product.name}
								className={
									"aspect-square snap-start rounded-3xl " +
									(photos.length > 1 ? "w-[92%]" : "w-full")
								}
							/>
						))}
					</section>
				) : (
					<ProductImage className="aspect-square w-full rounded-3xl" />
				)}
				<div className="grid min-w-0 gap-3">
					<div className="grid gap-2 px-0.5 pt-2 pb-1">
						<h1 className="m-0 font-display text-2xl/7.5 font-normal">
							{product.name}
						</h1>
						<output className="text-xl font-bold tabular-nums">
							{priceLabel(
								low === undefined ? null : amount(String(low)),
								prices.some((p) => p !== low),
								ru,
							)}
						</output>
					</div>
					<VariantPicker
						options={names.map((name) => ({
							name,
							label:
								name === "size"
									? ru
										? "Размер"
										: "O‘lcham"
									: name === "color"
										? ru
											? "Цвет"
											: "Rang"
										: name,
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
				<div className="flex gap-2">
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
							if (!variant?.price_minor) return;
							add({
								id: product.id,
								variant: variant.id,
								name: product.name,
								option: variant.combination.filter((_, i) => i % 2).join(", "),
								price: variant.price_minor,
								qty,
								image: photos[0],
							});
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
								: ru
									? "Выберите вариант"
									: "Variantni tanlang"}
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
				<div className="grid flex-1 gap-2.5">
					<Skeleton className="h-5 w-3/5 rounded-full bg-(--placeholder)" />
					<Skeleton className="h-3.5 w-2/5 rounded-full bg-(--placeholder)" />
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
					<Skeleton className="my-1 h-3.5 w-24 rounded-full bg-(--placeholder)" />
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
							className="grid size-17 place-items-center overflow-hidden rounded-lg bg-panel font-display text-2xl text-muted group-aria-pressed:bg-accent group-aria-pressed:text-on-accent group-aria-pressed:ring-2 group-aria-pressed:ring-accent"
						>
							{c.image_url ? (
								<img
									src={c.image_url}
									alt=""
									loading="lazy"
									className="size-full object-cover"
								/>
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

function Catalog({
	ru,
	add,
	lines,
	openCart,
	shop,
}: {
	shop: Shop | null | undefined;
	ru: boolean;
	add: Add;
	lines: Line[];
	openCart: () => void;
}) {
	const [mode, setMode] = useState(0);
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
	const shown = useRef(category);
	const list =
		`/api/v1/shop/${slug}/products` +
		(category && "?category_id=" + encodeURIComponent(category));
	useEffect(() => {
		if (!valid || id) return;
		const controller = new AbortController();
		// The catalogue works without the categories, so an error only hides them.
		load(`/api/v1/shop/${slug}/categories`, { signal: controller.signal })
			.then((data) => data?.items ?? [])
			.catch(() => [])
			.then((found) => {
				if (!controller.signal.aborted) setCategories(found);
			});
		return () => controller.abort();
	}, []);
	useEffect(() => {
		if (!valid) return;
		shown.current = category;
		setItems(undefined);
		setStatus(undefined);
		setFailed(false);
		const controller = new AbortController();
		load(id ? list + "/" + id : list, {
			signal: controller.signal,
			cache: retry ? "reload" : "default",
		})
			.then((data) => {
				if (controller.signal.aborted) return;
				setItems(data && (id ? [data] : (data.items ?? [])));
				setCursor(data?.next_cursor ?? "");
				if (!category)
					setCount([data?.items?.length ?? 0, !!data?.next_cursor]);
			})
			.catch((e) => {
				if (!controller.signal.aborted) setStatus(asError(e).status);
			});
		return () => controller.abort();
	}, [retry, category, list]);
	if (code === null && !slug)
		return (
			<Message
				dead
				icon={LinkIcon}
				title={ru ? "Откройте ссылку магазина" : "Do‘kon havolasini oching"}
				text={
					ru
						? "Приложение открывается по ссылке магазина. Нажмите на ссылку от продавца."
						: "Ilova do‘kon havolasi orqali ochiladi. Sotuvchi yuborgan havolani bosing."
				}
			/>
		);
	if (!valid || (items === null && !id))
		return (
			<Message
				dead
				problem
				icon={LinkIcon}
				title={ru ? "Ссылка не существует" : "Havola mavjud emas"}
				text={
					ru
						? "Ссылка на магазин изменилась или удалена. Попросите у продавца новую."
						: "Do‘kon havolasi o‘zgargan yoki o‘chirilgan. Sotuvchidan yangi havola so‘rang."
				}
			/>
		);
	if (items === null)
		return (
			<Message
				problem
				icon={Package}
				title={ru ? "Товар недоступен" : "Mahsulot mavjud emas"}
				text={
					ru
						? "Продавец снял его с продажи. Посмотрите другие товары магазина."
						: "Sotuvchi uni sotuvdan olgan. Do‘konning boshqa mahsulotlarini ko‘ring."
				}
			/>
		);
	if (status !== undefined)
		return (
			<Message
				problem
				icon={WifiOff}
				title={
					status === 0
						? ru
							? "Нет интернета"
							: "Internet yo‘q"
						: ru
							? "Не удалось загрузить"
							: "Yuklab bo‘lmadi"
				}
				text={
					status === 0
						? ru
							? "Проверьте подключение и попробуйте снова."
							: "Ulanishni tekshirib, qayta urining."
						: ru
							? "Попробуйте чуть позже."
							: "Birozdan keyin qayta urining."
				}
				action={
					<Action
						className="mt-1.5 px-7"
						onClick={() => setRetry((n) => n + 1)}
					>
						{ru ? "Попробовать снова" : "Qayta urinish"}
					</Action>
				}
			/>
		);
	const loading = (
		<output className="sr-only">{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
	);
	const [product] = items ?? [];
	if (id)
		return product ? (
			<Details product={product} ru={ru} add={add} openCart={openCart} />
		) : (
			<div className="grid items-start gap-3 md:grid-cols-2 md:gap-6">
				{loading}
				<Skeleton className="aspect-square h-auto rounded-3xl bg-(--placeholder)" />
				<div className="grid gap-3 pt-2">
					<Skeleton className="h-6 w-4/5 rounded-full bg-(--placeholder)" />
					<Skeleton className="h-5 w-2/5 rounded-full bg-(--placeholder)" />
					<Skeleton className="h-28 rounded-lg bg-(--placeholder)" />
				</div>
			</div>
		);
	const rows = shop?.layout === "list";
	const narrowed = !!items?.length || !!category;
	const visible = items?.filter(
		(p) =>
			p.name.toLowerCase().includes(query.trim().toLowerCase()) &&
			(mode === 0 || (mode === 1 ? !!p.price : !!p.price_varies)),
	);
	const cards = visible?.map((p) => (
		<ProductCard
			key={p.id}
			row={rows}
			href={`/?startapp=${slug}_${p.id}`}
			name={p.name}
			image={p.image_url || undefined}
			priceText={priceLabel(p.price, !!p.price_varies, ru)}
		/>
	));
	const grid =
		"grid grid-cols-[repeat(auto-fill,minmax(min(calc(50%-0.75rem),11rem),1fr))] gap-x-3 gap-y-4.5";
	return (
		<>
			<ShopHead shop={shop} count={count && countLabel(...count, ru)} />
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
					className="block h-13 w-full rounded-md border-[1.5px] border-transparent bg-panel ps-11.5 pe-4 text-base text-ink outline-none placeholder:text-muted focus:border-ink"
				/>
			</label>
			{categories === undefined ? (
				<div className={scroller}>
					{[1, 2, 3, 4, 5].map((n) => (
						<div
							key={n}
							className="grid w-19 shrink-0 justify-items-center gap-2 pt-0.5"
						>
							<Skeleton className="size-17 rounded-lg bg-(--placeholder)" />
							<Skeleton className="h-3 w-12 rounded-full bg-(--placeholder)" />
						</div>
					))}
				</div>
			) : (
				categories.length > 1 && (
					<Categories
						items={categories}
						selected={category}
						select={setCategory}
						ru={ru}
					/>
				)
			)}
			<fieldset aria-label={ru ? "Фильтры" : "Filtrlar"} className={scroller}>
				{(ru
					? ["Все", "С ценой", "Разные цены"]
					: ["Barchasi", "Narxi bor", "Turli narxlar"]
				).map((label, i) => (
					<button
						key={label}
						type="button"
						aria-pressed={mode === i}
						className={chip}
						onClick={() => setMode(i)}
					>
						{label}
					</button>
				))}
			</fieldset>
			{/* The list waits for the settings, so the layout does not jump. */}
			{!cards || shop === undefined ? (
				<div className={grid}>
					{loading}
					{[1, 2, 3, 4].map((n) => (
						<div key={n} className="grid gap-2.25">
							<Skeleton className="aspect-4/5 h-auto rounded-lg bg-(--placeholder)" />
							<Skeleton className="h-3.5 rounded-full bg-(--placeholder)" />
							<Skeleton className="h-3.5 w-3/5 rounded-full bg-(--placeholder)" />
						</div>
					))}
				</div>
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
								? "Введите другое слово или сбросьте фильтр."
								: "Boshqa so‘z yozing yoki filtrni olib tashlang."
							: ru
								? "Магазин ещё не добавил товары. Загляните позже."
								: "Do‘kon hali mahsulot qo‘shmagan. Keyinroq kirib ko‘ring."}
					</p>
					{narrowed && (
						<Action
							className={quietAction}
							onClick={() => {
								setQuery("");
								setMode(0);
								if (!items?.length) setCategory("");
							}}
						>
							{ru ? "Сбросить фильтр" : "Filtrni tozalash"}
						</Action>
					)}
				</div>
			) : (
				<div className={rows ? "rounded-lg bg-panel px-3 py-1" : grid}>
					{cards}
				</div>
			)}
			{items && cursor && (
				<Action
					className={quietAction + " mt-1.5"}
					busy={busy}
					onClick={async () => {
						setBusy(true);
						setFailed(false);
						try {
							const result = await load(
								list +
									(category ? "&" : "?") +
									"cursor=" +
									encodeURIComponent(cursor),
							);
							// The buyer can open a different category before the answer.
							if (shown.current !== category) return;
							if (!result) throw new Error();
							const next = [...items, ...(result.items ?? [])];
							setItems(next);
							setCursor(result.next_cursor ?? "");
							if (!category) setCount([next.length, !!result.next_cursor]);
						} catch {
							if (shown.current === category) setFailed(true);
						} finally {
							setBusy(false);
						}
					}}
				>
					{failed
						? ru
							? "Попробовать снова"
							: "Qayta urinish"
						: ru
							? "Показать ещё"
							: "Yana ko‘rsatish"}
				</Action>
			)}
			{!!lines.length && (items || categories) && (
				<BottomBar>
					<Action className="justify-between" onClick={openCart}>
						<span>
							{ru ? "Корзина" : "Savatcha"} ·{" "}
							{lines.reduce((n, l) => n + l.qty, 0)}
						</span>
						<span className="tabular-nums">{money(total(lines), ru)}</span>
					</Action>
				</BottomBar>
			)}
		</>
	);
}
function Buyer({ ru, page }: { ru: boolean; page: string }) {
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
	const shop = useShop(valid ? slug : "");
	const scheme = useDocumentScheme();
	const color = shop?.color;
	useEffect(() => {
		if (color) applyStoreTheme(document.documentElement, color, scheme);
	}, [color, scheme]);
	// Telegram's signed data expires in five minutes, long before checkout.
	useEffect(() => {
		if (canOrder && slug) enter().catch(() => {});
	}, []);
	const step =
		page === "catalog" ? (
			<Catalog
				ru={ru}
				shop={shop}
				lines={basket.lines}
				openCart={() => go("/cart")}
				add={(line) => {
					basket.add(line);
					cover();
				}}
			/>
		) : (
			<Flow
				page={page}
				ru={ru}
				go={go}
				basket={basket}
				slug={slug ?? ""}
				// A browser keeps only drafts, so the rules of the store do not apply.
				store={(canOrder && shop) || undefined}
				shopName={shop?.name}
			/>
		);
	return (
		<>
			{step}
			{covered > 0 &&
				createPortal(
					<div aria-hidden="true" className="fixed inset-0 z-50" />,
					document.body,
				)}
		</>
	);
}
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
	(ru, page) => <Buyer ru={ru} page={page} />,
	{ home: valid ? "/?startapp=" + slug : undefined, product: valid && !!id },
);
