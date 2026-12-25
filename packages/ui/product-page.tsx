import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Lock, SearchX } from "lucide-react";
import {
	type ReactNode,
	useContext,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { Button, buttonVariants } from "./button";
import { StepProduct } from "./opening/state";
import { categoryPaths, useCategories } from "./categories";
import { formatMoney, type Money } from "./format";
import { ImageQueue } from "./image-queue";
import { ProductActions } from "./product-actions";
import { codeNames, ExtraSettings } from "./product-codes";
import {
	BackLink,
	Card,
	card,
	failure,
	LoadFailed,
	NoInternet,
	ProductForm,
	ProductHeading,
	ru,
	unitAfter,
	unitName,
	uz,
} from "./product-form";
import { ProductImages } from "./product-images";
import {
	combinationKey,
	type Detail,
	loadProduct,
	type SavedVariant,
	savedOptions,
} from "./product-save";
import { useStock } from "./product-stock";
import { rowsOf, toValues, type Values } from "./product-values";
import { ApiError, type Store } from "./session";
import { EmptyState, ErrorState, LockedNotice, Skeleton } from "./states";

const texts = {
	uz: {
		loading: "Mahsulot yuklanmoqda",
		missing: "Topilmadi",
		missingText: "Mahsulot o‘chirilgan yoki havola noto‘g‘ri.",
		openList: "Mahsulotlarni ochish",
		denied: "Ruxsatingiz yo‘q",
		deniedText:
			"Mahsulotlarni do‘kon egasi ruxsat bergan xodimlar ochadi. Undan ruxsat so‘rang.",
		home: "Bosh sahifaga o‘tish",
		viewOnly:
			"Siz faqat ko‘ra olasiz. O‘zgartirish uchun do‘kon egasidan ruxsat so‘rang.",
		archived:
			"Mahsulot arxivda. Uni faqat ko‘rish mumkin, qayta sotish uchun nusxa yarating.",
		failed: "Mahsulotni yuklab bo‘lmadi",
		noAnswer: "Internet aloqasini tekshiring.",
		stock: "Qoldiq",
		noPrice: "Narx yo‘q",
	},
	ru: {
		loading: "Товар загружается",
		missing: "Не найдено",
		missingText: "Товар удалён или ссылка неверна.",
		openList: "Открыть товары",
		denied: "Нет доступа",
		deniedText:
			"Товары открывают сотрудники с разрешением владельца магазина. Попросите у него доступ.",
		home: "На главную",
		viewOnly:
			"Вы можете только смотреть. Чтобы изменять, попросите доступ у владельца магазина.",
		archived:
			"Товар в архиве. Его можно только смотреть. Чтобы продавать снова, создайте копию.",
		failed: "Не удалось загрузить товар",
		noAnswer: "Проверьте подключение к интернету.",
		stock: "Остаток",
		noPrice: "Нет цены",
	},
};

/** Bars in the shape of the form. */
function Loading({ label, t }: { label: string; t: typeof uz }) {
	const field = (
		<div className="grid gap-1.5">
			<Skeleton className="w-20" />
			<Skeleton className="h-11" />
		</div>
	);
	return (
		<>
			<output className="sr-only">{label}</output>
			<BackLink t={t} />
			<div aria-hidden="true" className="grid gap-4">
				<Skeleton className="my-2 h-7 w-48" />
				<div className={card}>
					<Skeleton className="h-4 w-24" />
					<div className="flex gap-2">
						<Skeleton className="size-18" />
						<Skeleton className="size-18" />
						<Skeleton className="size-18" />
					</div>
				</div>
				<div className={card}>
					<Skeleton className="h-4 w-20" />
					{field}
					{field}
					{field}
				</div>
				<div className={card}>
					<Skeleton className="h-4 w-28" />
					{field}
				</div>
			</div>
		</>
	);
}

function Fields({ items }: { items: [string, ReactNode][] }) {
	return (
		<dl className="m-0 grid">
			{items.map(([label, value], i) => (
				<div
					// Two characteristics can have the same name.
					key={`${i} ${label}`}
					className="flex items-baseline justify-between gap-4 border-t border-divider py-2.5"
				>
					<dt className="shrink-0 text-muted">{label}</dt>
					<dd className="m-0 min-w-0 text-end wrap-anywhere text-ink">
						{value}
					</dd>
				</div>
			))}
		</dl>
	);
}

/** The product without a form, for an archived one or an employee who cannot change it. */
function ProductView({
	store,
	product,
	values,
	ru: russian,
	notice,
}: {
	store: Store;
	product: Detail;
	/** Gives the order and the names of the variants, when the form can show them. */
	values?: Values;
	ru: boolean;
	notice: string;
}) {
	const t = russian ? ru : uz;
	const own = texts[russian ? "ru" : "uz"];
	const flow = useContext(StepProduct);
	const categories = useCategories(store, true, russian ? "ru" : "uz-Latn");
	const stock = useStock(store, product.id);
	const canSeeImages = !!store.permissions?.includes("media.write");
	const [queue] = useState(() => {
		const images = new ImageQueue(store.store_id);
		images.load(product.product_images.map(({ media_id }) => media_id));
		return images;
	});
	const images = useSyncExternalStore(queue.subscribe, queue.snapshot);
	useEffect(() => {
		if (canSeeImages) queue.loadPreviews();
		return () => queue.clear();
	}, [queue, canSeeImages]);
	const unit = unitName(product.unit, russian);
	const money = (amount?: Money | null) =>
		amount ? formatMoney(amount, russian ? "ru" : "uz") : "—";
	const price = ({ price_minor }: SavedVariant) =>
		price_minor === null
			? own.noPrice
			: money({ amount_minor: price_minor, currency: "UZS" });
	const variants = product.variants ?? [];
	const plain = variants.length === 1 && !variants[0].combination.length;
	const names = new Map(
		values &&
			rowsOf(values).map((row, at) => [
				combinationKey(row.options),
				{ name: row.name, at },
			]),
	);
	const listed = variants
		.map((variant) => {
			const options = savedOptions(variant);
			const known = names.get(combinationKey(options));
			return {
				variant,
				name: known?.name ?? Object.values(options).join(" "),
				at: known?.at ?? 0,
			};
		})
		.sort((a, b) => a.at - b.at);
	const stockOf = ({ id }: SavedVariant): [string, ReactNode][] =>
		stock.enabled
			? [
					[
						own.stock,
						stock.failed ? (
							<LoadFailed key="stock" t={t} retry={stock.retry} />
						) : (
							`${stock.of(id) ?? "…"} ${unitAfter(product.unit, russian)}`
						),
					],
				]
			: [];
	const { description, characteristics = [] } = product;
	const [settings, setSettings] = useState(false);
	const codes = codeNames(russian);
	const code = (text: string | null) => (
		<span className="font-mono">{text || "—"}</span>
	);
	return (
		<>
			<NoInternet t={t} />
			<ProductHeading
				t={t}
				ru={russian}
				title={product.name}
				status={product.status}
			>
				{store.permissions?.includes("catalog.write") && (
					<ProductActions
						store={store}
						product={product}
						ru={russian}
						explain={(error) => failure(error, t)}
						onOpeningRemove={flow?.remove}
					/>
				)}
			</ProductHeading>
			<div className="grid min-w-0 gap-4">
				<LockedNotice>{notice}</LockedNotice>
				{images.length > 0 && (
					<Card title={t.images}>
						<ProductImages
							queue={queue}
							items={images}
							ru={russian}
							disabled
							readOnly
						/>
					</Card>
				)}
				<Card title={t.main}>
					<Fields
						items={[
							[
								t.category,
								categories.isError ? (
									<LoadFailed
										key="categories"
										t={t}
										retry={() => void categories.refetch()}
									/>
								) : (
									(categoryPaths(categories.data ?? []).find(
										({ id }) => id === product.category_id,
									)?.label ?? "…")
								),
							],
							[t.unit, unit],
						]}
					/>
				</Card>
				{(plain || product.cost !== undefined) && (
					<Card title={stock.enabled && plain ? t.prices : t.pricesOnly}>
						<Fields
							items={[
								...(plain
									? ([[t.price, price(variants[0])]] as [string, ReactNode][])
									: []),
								...(product.cost !== undefined
									? ([[t.cost, money(product.cost)]] as [string, ReactNode][])
									: []),
								...(plain ? stockOf(variants[0]) : []),
							]}
						/>
					</Card>
				)}
				{!plain && variants.length > 0 && (
					<Card title={t.variants}>
						{listed.map(({ variant, name }) => (
							<section key={variant.id} aria-label={name}>
								<h3 className="m-0 mb-2 type-body-strong text-ink">{name}</h3>
								<Fields
									items={[[t.price, price(variant)], ...stockOf(variant)]}
								/>
							</section>
						))}
					</Card>
				)}
				{(description || characteristics.length > 0) && (
					<Card title={t.about}>
						{description && (
							<p className="m-0 whitespace-pre-line wrap-anywhere text-ink">
								{description}
							</p>
						)}
						{characteristics.length > 0 && (
							<Fields
								items={characteristics.map(({ name, value }) => [name, value])}
							/>
						)}
					</Card>
				)}
				{variants.length > 0 && (
					<ExtraSettings ru={russian} open={settings} onOpen={setSettings}>
						{listed.map(({ variant, name }) => (
							<section key={variant.id} aria-label={plain ? undefined : name}>
								{!plain && (
									<h3 className="m-0 mb-2 type-body-strong text-ink">{name}</h3>
								)}
								<Fields
									items={[
										[codes.code, code(variant.sku)],
										[codes.barcode, code(variant.barcode)],
									]}
								/>
							</section>
						))}
					</ExtraSettings>
				)}
			</div>
		</>
	);
}

/** /products/{id}: the form, the read-only view, or why neither can open. */
export function ProductPage({
	store,
	ru: russian,
	id,
}: {
	store: Store;
	ru: boolean;
	id: string;
}) {
	const t = russian ? ru : uz;
	const own = texts[russian ? "ru" : "uz"];
	const can = (permission: string) => !!store.permissions?.includes(permission);
	const flow = useContext(StepProduct);
	const canRead = can("catalog.read") || can("catalog.write");
	const query = useQuery({
		queryKey: ["product", store.store_id, id],
		enabled: canRead,
		// The form keeps the version that it opened. A save finds a newer one.
		staleTime: Number.POSITIVE_INFINITY,
		refetchOnReconnect: false,
		queryFn: ({ signal }) => loadProduct(store.store_id, id, signal),
	});
	const { error } = query;
	const status = error instanceof ApiError ? error.status : undefined;
	const state = (content: ReactNode) => (
		<>
			<NoInternet t={t} />
			<ProductHeading t={t} ru={russian} />
			<div className="grid min-h-80 place-items-center">{content}</div>
		</>
	);
	const action = buttonVariants({ className: "mt-2 min-h-(--size-tap)" });
	if (!canRead || status === 403)
		return state(
			<EmptyState
				icon={<Lock size={24} strokeWidth={1.8} />}
				title={own.denied}
				text={own.deniedText}
				action={
					<Link
						to="/"
						className={buttonVariants({
							variant: "secondary",
							className: "mt-2 min-h-(--size-tap)",
						})}
					>
						{own.home}
					</Link>
				}
			/>,
		);
	// The server refuses a text that is not a product ID with 422.
	if (status === 404 || status === 422)
		return state(
			<EmptyState
				icon={<SearchX size={24} strokeWidth={1.8} />}
				title={own.missing}
				text={own.missingText}
				action={
					flow ? (
						<Button onClick={() => void flow.remove()}>
							{russian ? "Добавить другой товар" : "Boshqa mahsulot qo‘shish"}
						</Button>
					) : (
						<Link to="/products" className={action}>
							{own.openList}
						</Link>
					)
				}
			/>,
		);
	if (error)
		return state(
			<ErrorState
				title={own.failed}
				text={status === 0 ? own.noAnswer : undefined}
				retry={t.retry}
				onRetry={() => void query.refetch()}
			/>,
		);
	if (!query.data)
		return (
			<>
				<NoInternet t={t} />
				<Loading label={own.loading} t={t} />
			</>
		);
	const { cost, ...rest } = query.data;
	const product: Detail = can("product.cost_read") ? query.data : rest;
	const values = toValues(product);
	const archived = product.status === "archived";
	if (archived && flow)
		return state(
			<EmptyState
				title={own.archived}
				action={
					<Button onClick={() => void flow.remove()}>
						{russian ? "Добавить другой товар" : "Boshqa mahsulot qo‘shish"}
					</Button>
				}
			/>,
		);
	if (!can("catalog.write") || !values || archived)
		return (
			<ProductView
				store={store}
				product={product}
				values={values}
				ru={russian}
				notice={
					!can("catalog.write")
						? own.viewOnly
						: archived
							? own.archived
							: t.unusual
				}
			/>
		);
	return (
		<ProductForm
			store={store}
			ru={russian}
			product={product}
			initial={values}
		/>
	);
}
