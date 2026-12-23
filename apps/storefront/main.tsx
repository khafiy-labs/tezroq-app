import { EmptyState } from "@tezroq/ui/states";
import { Button } from "@tezroq/ui/button";
import {
	ArrowLeft,
	Quantity,
	ShoppingBag,
	Search,
	Package,
	Store,
} from "@tezroq/ui/buyer-controls";
import {
	Flow,
	type Line,
	load,
	money,
	total,
	useBasket,
	bar,
} from "./purchase";
import { isTelegram } from "@tezroq/ui/telegram";
import { canOrder, enter, type Shop, useShop } from "./buyer";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { formatMoney, type Money } from "@tezroq/ui/format";
import { mount } from "@tezroq/ui/shell";
import {
	ProductCard,
	useDocumentScheme,
	VariantPicker,
} from "@tezroq/ui/storefront";
import { applyStoreTheme } from "@tezroq/ui/store-theme";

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
if (slug && !slug.includes("--")) {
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
}: {
	product: Product;
	ru: boolean;
	add: Add;
}) {
	const [qty, setQty] = useState(1);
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
	const photos = product.image_urls?.length
		? product.image_urls
		: product.image_url
			? [product.image_url]
			: [];
	return (
		<div className="grid gap-4 max-md:pb-16">
			<a
				href={"/?startapp=" + slug}
				className="inline-flex w-fit items-center gap-2 type-small font-semibold text-link"
			>
				<ArrowLeft size={18} />
				{ru ? "В магазин" : "Do‘konga qaytish"}
			</a>
			<article className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-start gap-6 rounded-md border border-divider bg-panel p-4">
				{!photos.length ? (
					<div className="grid aspect-square place-items-center rounded-md bg-accent-soft text-link">
						<Package size={64} strokeWidth={1.3} />
					</div>
				) : (
					<div className="flex min-w-0 snap-x snap-mandatory gap-2 overflow-x-auto">
						{photos.map((url) => (
							<img
								key={url}
								src={url}
								alt={product.name}
								className="aspect-square w-full shrink-0 snap-center rounded-md bg-panel-sunken object-cover"
							/>
						))}
					</div>
				)}
				<div className="flex min-w-0 flex-col gap-4">
					<h2 className="m-0 type-title text-ink">{product.name}</h2>
					<output className="type-title text-link tabular-nums">
						{priceLabel(
							low === undefined ? null : amount(String(low)),
							prices.some((p) => p !== low),
							ru,
						)}
					</output>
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
						onChange={(name, value) =>
							setSelected((current) => {
								const next = { ...current, [name]: value };
								if (matches(next).length) return next;
								return through(next, name);
							})
						}
						unavailable={ru ? "нет" : "yo‘q"}
					/>
				</div>
			</article>
			<div className={bar}>
				<Quantity value={qty} onChange={setQty} ru={ru} />
				<Button
					size="block"
					className="min-w-0 flex-1 whitespace-normal px-2"
					disabled={!variant?.price_minor}
					onClick={() => {
						if (variant?.price_minor)
							add({
								id: product.id,
								variant: variant.id,
								name: product.name,
								option: variant.combination.filter((_, i) => i % 2).join(" · "),
								price: variant.price_minor,
								qty,
								image: photos[0],
							});
					}}
				>
					{!variant && names.length
						? ru
							? "Выберите вариант"
							: "Variantni tanlang"
						: variant?.price_minor
							? ru
								? "В корзину"
								: "Savatchaga qo‘shish"
							: ru
								? "Цена по запросу"
								: "Narx so‘rov bo‘yicha"}
				</Button>
			</div>
		</div>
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
	const [offline, setOffline] = useState(false);
	const [query, setQuery] = useState("");
	const [items, setItems] = useState<Product[] | null>();
	useEffect(() => {
		if (!slug || slug.includes("--")) return;
		setItems(undefined);
		setOffline(false);
		const controller = new AbortController();
		load(`/api/v1/shop/${slug}/products${id ? "/" + id : ""}`, {
			signal: controller.signal,
			cache: retry ? "reload" : "default",
		})
			.then((data) => {
				if (controller.signal.aborted) return;
				setItems(data && (id ? [data] : (data.items ?? [])));
				setCursor(data?.next_cursor ?? "");
			})
			.catch(() => {
				if (controller.signal.aborted) return;
				setOffline(true);
				setItems(null);
			});
		return () => controller.abort();
	}, [retry]);
	if (code === null && !slug)
		return (
			<div className="rounded-md border border-divider bg-panel">
				<EmptyState
					title={ru ? "Откройте ссылку магазина" : "Do‘kon havolasini oching"}
					text={
						ru
							? "Перейдите по ссылке продавца в Telegram, чтобы увидеть товары."
							: "Mahsulotlarni ko‘rish uchun Telegramda sotuvchi yuborgan havolaga o‘ting."
					}
				/>
			</div>
		);
	if (!slug || slug.includes("--") || items === null)
		return (
			<p
				role="alert"
				className="mt-4 rounded-sm bg-danger-soft px-4 py-3 type-small text-danger"
			>
				{offline
					? ru
						? "Не удалось загрузить. Проверьте интернет. "
						: "Yuklab bo‘lmadi. Internetni tekshiring. "
					: ru
						? "Ссылка недоступна "
						: "Havola mavjud emas "}
				{slug && !slug.includes("--") && (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => setRetry((n) => n + 1)}
					>
						{ru ? "Повторить" : "Qayta urinish"}
					</Button>
				)}
			</p>
		);
	// The list waits for the settings, so the layout does not jump.
	if (!items || (!id && shop === undefined))
		return (
			<output className="mt-4 block text-muted">
				{ru ? "Загрузка…" : "Yuklanmoqda…"}
			</output>
		);
	const visible = items.filter(
		(p) =>
			p.name.toLowerCase().includes(query.trim().toLowerCase()) &&
			(mode === 0 || (mode === 1 ? !!p.price : !!p.price_varies)),
	);
	const [product] = items;
	const list = shop?.layout === "list";
	if (id && product)
		return (
			<section className="mt-4">
				<Details product={product} ru={ru} add={add} />
			</section>
		);
	return (
		<section className="mt-4 flex flex-col gap-3 max-md:pb-16">
			<div className="flex items-center gap-3 rounded-lg bg-accent-soft p-5 text-ink">
				<span
					aria-hidden="true"
					className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-panel type-title text-link shadow-card"
				>
					{shop?.logo_url ? (
						<img
							src={shop.logo_url}
							alt=""
							referrerPolicy="no-referrer"
							className="size-full object-cover"
						/>
					) : (
						<Store size={24} />
					)}
				</span>
				<div className="min-w-0 wrap-anywhere">
					{shop?.name ? (
						<h2 className="m-0 type-title">{shop.name}</h2>
					) : (
						<h2 className="m-0 type-title capitalize">
							{slug.replaceAll("-", " ")}
						</h2>
					)}
					{shop?.description && (
						<p className="m-0 type-small">{shop.description}</p>
					)}
					<span className="type-small text-muted">
						{ru ? "Товаров: " + items.length : items.length + " ta mahsulot"}
					</span>
				</div>
			</div>
			{items.length > 0 && (
				<>
					<label className="flex min-h-(--size-tap) items-center gap-3 rounded-md border border-divider bg-panel px-4 text-muted focus-within:border-focus">
						<Search size={19} />
						<input
							type="search"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							aria-label={ru ? "Поиск товаров" : "Mahsulot qidirish"}
							placeholder={ru ? "Поиск товаров" : "Mahsulot qidirish"}
							className="min-w-0 flex-1 bg-transparent text-ink outline-none"
						/>
					</label>
					<div className="flex gap-2 overflow-x-auto py-1">
						{(ru
							? ["Все", "С ценой", "Разные цены"]
							: ["Barchasi", "Narxi bor", "Turli narxlar"]
						).map((label, i) => (
							<Button
								key={label}
								size="sm"
								variant={mode === i ? "primary" : "secondary"}
								className="rounded-full border-divider"
								aria-pressed={mode === i}
								onClick={() => setMode(i)}
							>
								{label}
							</Button>
						))}
					</div>
				</>
			)}
			{items.length > 0 && !visible.length && (
				<p className="text-muted">
					{ru ? "Ничего не найдено" : "Mahsulot topilmadi"}
				</p>
			)}
			{!items.length && (
				<p className="m-0 text-muted">{ru ? "Нет товаров" : "Mahsulot yo‘q"}</p>
			)}
			<div
				className={
					list
						? "grid gap-3 md:grid-cols-2"
						: "grid grid-cols-[repeat(auto-fill,minmax(min(calc(50%-0.5rem),11rem),1fr))] gap-3"
				}
			>
				{visible.map((p) => (
					<ProductCard
						key={p.id}
						row={list}
						href={`/?startapp=${slug}_${p.id}`}
						name={p.name}
						image={p.image_url || undefined}
						priceText={priceLabel(p.price, !!p.price_varies, ru)}
					/>
				))}
			</div>

			{cursor && (
				<Button
					variant="secondary"
					disabled={busy}
					onClick={async () => {
						setBusy(true);
						setFailed(false);
						try {
							const result = await load(
								"/api/v1/shop/" +
									slug +
									"/products?cursor=" +
									encodeURIComponent(cursor),
							);
							if (!result) throw new Error();
							setItems([...items, ...(result.items ?? [])]);
							setCursor(result.next_cursor ?? "");
						} catch {
							setFailed(true);
						} finally {
							setBusy(false);
						}
					}}
				>
					{failed
						? ru
							? "Повторить"
							: "Qayta urinish"
						: ru
							? "Показать ещё"
							: "Yana ko‘rsatish"}
				</Button>
			)}
			{!!lines.length && (
				<div className={bar}>
					<Button size="block" onClick={openCart}>
						<ShoppingBag size={19} />
						{ru ? "Корзина" : "Savatcha"} ·{" "}
						{lines.reduce((n, l) => n + l.qty, 0)}
						<span className="ms-auto">{money(total(lines), ru)}</span>
					</Button>
				</div>
			)}
		</section>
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
	const go = (to: string) => {
		setCovered((n) => n + 1);
		void navigate({ to });
	};
	const basket = useBasket(slug ?? "");
	const shop = useShop(slug && !slug.includes("--") ? slug : "");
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
					go("/cart");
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
			/>
		);
	return (
		<>
			{step}
			{covered > 0 && <div aria-hidden="true" className="fixed inset-0 z-50" />}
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
	{ backTo: slug && id ? "/?startapp=" + slug : undefined },
);
