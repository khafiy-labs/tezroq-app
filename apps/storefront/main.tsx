import { EmptyState } from "@tezroq/ui/states";
import { FilterBar } from "@tezroq/ui/components";
import { useEffect, useState } from "react";
import { formatMoney, type Money } from "@tezroq/ui/format";
import { mount } from "@tezroq/ui/shell";
import { ProductCard, VariantPicker } from "@tezroq/ui/storefront";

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
const slug = target?.[1];
const id = target?.[2];

type Variant = {
	id: string;
	combination: string[];
	price_minor?: string | null;
};
type Product = {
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

function Details({ product, ru }: { product: Product; ru: boolean }) {
	const [selected, setSelected] = useState<Record<string, string>>({});
	const variants = (product.variants ?? []).map((v) => ({
		...v,
		options: optionsOf(v),
	}));
	const names = [...new Set(variants.flatMap((v) => Object.keys(v.options)))];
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
	return (
		<article className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] items-start gap-6 rounded-md border border-divider bg-panel p-4">
			{!!product.image_urls?.length && (
				<div className="flex snap-x gap-2 overflow-x-auto">
					{product.image_urls.map((url) => (
						<img
							key={url}
							src={url}
							alt={product.name}
							className="aspect-square w-full shrink-0 snap-center rounded-md bg-panel-sunken object-cover"
						/>
					))}
				</div>
			)}
			<div className="flex flex-col gap-4">
				<h2 className="m-0 type-title text-ink">{product.name}</h2>
				<output className="type-heading text-ink tabular-nums">
					{priceLabel(
						low === undefined ? null : amount(String(low)),
						prices.some((p) => p !== low),
						ru,
					)}
				</output>
				<VariantPicker
					options={names.map((name) => ({
						name,
						label: name,
						values: [...new Set(variants.flatMap((v) => v.options[name] ?? []))]
							.sort(bySize)
							.map((value) => ({
								value,
								label: value,
								available: matches({ ...selected, [name]: value }).length > 0,
							})),
					}))}
					selected={selected}
					onChange={(name, value) =>
						setSelected({ ...selected, [name]: value })
					}
					unavailable={ru ? "нет" : "yo‘q"}
				/>
			</div>
		</article>
	);
}

function Catalog({ ru }: { ru: boolean }) {
	const [query, setQuery] = useState("");
	const [items, setItems] = useState<Product[] | null>();
	useEffect(() => {
		if (!slug || slug.includes("--")) return;
		const controller = new AbortController();
		fetch(`/api/v1/shop/${slug}/products${id ? "/" + id : ""}`, {
			credentials: "omit",
			redirect: "error",
			signal: controller.signal,
		})
			.then(async (response) => {
				if (!response.ok) throw new Error();
				const data = await response.json();
				setItems(id ? [data] : data.items);
			})
			.catch(() => {
				if (!controller.signal.aborted) setItems(null);
			});
		return () => controller.abort();
	}, []);
	if (code === null)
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
				{ru ? "Ссылка недоступна" : "Havola mavjud emas"}
			</p>
		);
	if (!items)
		return (
			<output className="mt-4 block text-muted">
				{ru ? "Загрузка…" : "Yuklanmoqda…"}
			</output>
		);
	const visible = items.filter((p) =>
		p.name.toLowerCase().includes(query.trim().toLowerCase()),
	);
	const [product] = items;
	if (id && product)
		return (
			<section className="mt-4">
				<Details product={product} ru={ru} />
			</section>
		);
	return (
		<section className="mt-4 flex flex-col gap-3">
			<div className="flex items-center gap-3 rounded-md bg-accent p-4 text-on-accent">
				<span
					aria-hidden="true"
					className="grid size-12 shrink-0 place-items-center rounded-full bg-panel type-title text-link"
				>
					{slug[0].toUpperCase()}
				</span>
				<div>
					<h2 className="m-0 type-title capitalize">
						{slug.replaceAll("-", " ")}
					</h2>
					<span className="type-small">
						{ru ? "Товаров: " + items.length : items.length + " ta mahsulot"}
					</span>
				</div>
			</div>
			{items.length > 0 && (
				<FilterBar
					label={ru ? "Поиск товаров" : "Mahsulot qidirish"}
					onChange={setQuery}
				/>
			)}
			{items.length > 0 && !visible.length && (
				<p className="text-muted">
					{ru ? "Ничего не найдено" : "Mahsulot topilmadi"}
				</p>
			)}
			{!items.length && (
				<p className="m-0 text-muted">{ru ? "Нет товаров" : "Mahsulot yo‘q"}</p>
			)}
			<div className="grid grid-cols-[repeat(auto-fill,minmax(min(calc(50%-0.5rem),11rem),1fr))] gap-4">
				{visible.map((p) => (
					<ProductCard
						key={p.id}
						href={`/?startapp=${slug}_${p.id}`}
						name={p.name}
						image={p.image_url || undefined}
						priceText={priceLabel(p.price, !!p.price_varies, ru)}
					/>
				))}
			</div>
		</section>
	);
}

mount(
	"storefront",
	{ "/": "catalog", "/cart": "cart" },
	(ru) => <Catalog ru={ru} />,
	{ backTo: slug && id ? `/?startapp=${slug}` : undefined },
);
