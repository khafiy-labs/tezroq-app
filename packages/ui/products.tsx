import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Eye, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "./button";
import { CatalogImport } from "./catalog-import";
import { CatalogBar, categoryPaths, useCategories } from "./categories";
import { DataTable, Select, StatusBadge, toneOf } from "./components";
import { formatMoney, type Money } from "./format";
import {
	ListPanel,
	Pager,
	SearchField,
	Thumb,
	Toolbar,
	useSettled,
} from "./list";
import { useLoading } from "./loader";
import { ProductShare } from "./product-share";
import { ApiError, request, type Store } from "./session";
import { useProductLinks } from "./settings";
import { EmptyState, ErrorState } from "./states";
import { stockQuantity } from "./stock-dialog";

export type ProductStatus = "draft" | "published" | "archived";
type Row = {
	id: string;
	name: string;
	status: ProductStatus;
	category_id?: string;
	unit?: string;
	price?: Money | null;
	price_varies?: boolean;
	image_url?: string;
	sku?: string;
	variant_count?: number;
	/** Null when the employee cannot read the stock. */
	available?: string | null;
};
type Page = { items: Row[]; next_cursor?: string };

const statusNames: Record<ProductStatus, [string, string]> = {
	draft: ["Qoralama", "Черновик"],
	published: ["E’lon qilingan", "Опубликован"],
	archived: ["Arxivda", "В архиве"],
};
export function ProductBadge({
	status,
	ru,
}: {
	status: ProductStatus;
	ru: boolean;
}) {
	return (
		<StatusBadge tone={toneOf(status)}>
			{statusNames[status]?.[ru ? 1 : 0] ?? status}
		</StatusBadge>
	);
}

/** Shown while the active store is unknown. */
export function NoStore({
	ru,
	failed,
	ready,
	retry,
}: {
	ru: boolean;
	failed: boolean;
	ready: boolean;
	retry: () => void;
}) {
	if (failed)
		return (
			<ErrorState
				title={
					ru ? "Не удалось загрузить данные" : "Ma’lumotlarni yuklab bo‘lmadi"
				}
				retry={ru ? "Повторить" : "Qayta urinish"}
				onRetry={retry}
			/>
		);
	if (!ready) return null;
	return (
		<Link className="text-link" to="/">
			{ru ? "Войти и выбрать магазин" : "Kirish va do‘kon tanlash"} →
		</Link>
	);
}

export function Products({ store, ru }: { store: Store; ru: boolean }) {
	const [query, setQuery] = useState("");
	const asked = useSettled(query);
	const [filters, setFilters] = useState({
		category_id: "",
		status: "",
		stock: "",
	});
	const params = new URLSearchParams(
		Object.entries({ q: asked, ...filters }).filter(([, value]) => value),
	);
	const scope = String(params);
	const [place, setPlace] = useState({ scope, history: [] as string[] });
	// A new filter starts at the first page.
	const history = place.scope === scope ? place.history : [];
	const cursor = history.at(-1) ?? "";
	if (cursor) params.set("cursor", cursor);
	const products = useQuery({
		queryKey: ["products", store.store_id, String(params)],
		// The rows stay during a page change.
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			request<Page>(
				`stores/${encodeURIComponent(store.store_id)}/products` +
					(params.size ? "?" + params : ""),
				{ signal },
			),
	});
	useLoading(products.isPending);
	const next = products.data?.next_cursor ?? "";
	const linkFor = useProductLinks(
		store,
		!!products.data?.items.some((row) => row.status === "published"),
	);
	const canWrite = !!store.permissions?.includes("catalog.write");
	// The list does not wait for the category names.
	const categories = useCategories(store, true);
	const paths = new Map(
		categoryPaths(categories.data ?? []).map(({ id, label }) => [id, label]),
	);
	const create = canWrite && (
		<Link
			to="/products/new"
			className={buttonVariants({
				className: "min-h-(--size-tap) max-md:px-3",
			})}
		>
			<Plus aria-hidden="true" size={18} className="max-md:hidden" />
			{ru ? "Новый товар" : "Yangi mahsulot"}
		</Link>
	);
	function price(row: Row) {
		if (!row.price) return "—";
		const text = formatMoney(row.price, ru ? "ru" : "uz");
		if (!row.price_varies) return text;
		return ru ? `от ${text}` : `${text} dan`;
	}
	const seesStock = !!store.permissions?.includes("inventory.read");
	const available = (row: Row) =>
		row.available == null ? "—" : stockQuantity(row.available, row.unit, ru);
	const filter = (
		key: keyof typeof filters,
		label: string,
		options: [string, string][],
	) => (
		<Select
			aria-label={label}
			className="min-h-(--size-control) py-2 type-small"
			value={filters[key]}
			onChange={(e) => setFilters({ ...filters, [key]: e.target.value })}
		>
			<option value="">{label}</option>
			{options.map(([value, text]) => (
				<option key={value} value={value}>
					{text}
				</option>
			))}
		</Select>
	);
	const denied =
		products.error instanceof ApiError && products.error.status === 403;
	return (
		<div className="grid min-w-0 gap-4">
			<CatalogBar
				ru={ru}
				permissions={store.permissions}
				busy={products.isFetching}
				onRefresh={() => void products.refetch()}
			>
				{canWrite && <CatalogImport store={store} ru={ru} />}
				{create}
			</CatalogBar>
			{products.isError ? (
				<ErrorState
					title={
						denied
							? ru
								? "Нет доступа"
								: "Ruxsat yo‘q"
							: ru
								? "Не удалось загрузить данные"
								: "Ma’lumotlarni yuklab bo‘lmadi"
					}
					retry={ru ? "Повторить" : "Qayta urinish"}
					onRetry={() => void products.refetch()}
				/>
			) : products.isPending ? null : !products.data.items.length &&
				!cursor &&
				!scope ? (
				<EmptyState
					title={ru ? "Товаров пока нет" : "Hali mahsulot yo‘q"}
					text={
						create
							? ru
								? "Создайте первый товар. Его можно сохранить как черновик."
								: "Birinchi mahsulotni yarating. Uni qoralama qilib saqlash mumkin."
							: undefined
					}
				/>
			) : (
				<ListPanel>
					<Toolbar>
						<SearchField
							label={
								ru ? "Название, SKU или штрихкод" : "Nomi, SKU yoki shtrix-kod"
							}
							value={query}
							onChange={setQuery}
						/>
						<div className="grid min-w-0 grid-cols-2 gap-2 max-sm:w-full sm:flex sm:flex-wrap [&>*:first-child]:max-sm:col-span-2 sm:[&>*]:w-44">
							{filter(
								"category_id",
								ru ? "Все категории" : "Barcha kategoriyalar",
								[...paths],
							)}
							{filter(
								"status",
								ru ? "Все статусы" : "Barcha holatlar",
								(Object.keys(statusNames) as ProductStatus[]).map((key) => [
									key,
									statusNames[key][ru ? 1 : 0],
								]),
							)}
							{seesStock &&
								filter("stock", ru ? "Любой остаток" : "Har qanday qoldiq", [
									["low", ru ? "Мало (≤ 1)" : "Kam qolgan (≤ 1)"],
									["out", ru ? "Закончились" : "Tugagan"],
								])}
						</div>
					</Toolbar>
					{!products.data.items.length ? (
						<EmptyState
							title={ru ? "Ничего не найдено" : "Natija topilmadi"}
							action={
								<Button
									variant="secondary"
									size="sm"
									onClick={() => {
										setQuery("");
										setFilters({ category_id: "", status: "", stock: "" });
									}}
								>
									{ru ? "Сбросить фильтр" : "Filtrni tozalash"}
								</Button>
							}
						/>
					) : (
						<DataTable
							plain
							rows={products.data.items}
							empty={ru ? "Нет результатов" : "Natija yo‘q"}
							columns={[
								{
									label: ru ? "Название" : "Nomi",
									cell: (row) => (
										<div className="flex min-w-0 items-center gap-3">
											<Thumb
												url={row.image_url}
												className="size-12 max-md:size-14"
											/>
											<div className="min-w-0">
												<Link
													id={"product-" + row.id}
													to={"/products/" + encodeURIComponent(row.id)}
													className="flex items-center py-1 font-semibold text-link no-underline [overflow-wrap:anywhere] hover:underline max-md:min-h-8"
												>
													{row.name}
												</Link>
												{row.sku && (
													<span className="block type-small text-muted [overflow-wrap:anywhere]">
														{row.sku}
														{(row.variant_count ?? 0) > 1 &&
															` · ${row.variant_count} ${ru ? "вар." : "ta variant"}`}
													</span>
												)}
												{/* A phone has no room for these columns. */}
												<div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 md:hidden">
													<ProductBadge status={row.status} ru={ru} />
													<span className="tabular-nums whitespace-nowrap">
														{price(row)}
													</span>
													{row.available != null && (
														<span className="type-small text-muted tabular-nums">
															{available(row)}
														</span>
													)}
												</div>
											</div>
										</div>
									),
								},
								{
									label: ru ? "Категория" : "Kategoriya",
									className: "max-lg:hidden",
									cell: (row) => paths.get(row.category_id ?? "") ?? "—",
								},
								{
									label: ru ? "Статус" : "Holat",
									className: "max-md:hidden",
									cell: (row) => <ProductBadge status={row.status} ru={ru} />,
								},
								{
									label: ru ? "Цена" : "Narx",
									className: "max-md:hidden",
									cell: (row) => (
										<span className="tabular-nums whitespace-nowrap">
											{price(row)}
										</span>
									),
								},
								{
									label: ru ? "Остаток" : "Qoldiq",
									className: seesStock ? "max-lg:hidden" : "hidden",
									cell: (row) => (
										<span className="tabular-nums whitespace-nowrap">
											{available(row)}
										</span>
									),
								},
								{
									label: ru ? "Действие" : "Amal",
									className: "text-end",
									cell: (row) => {
										// An archived product opens without the form.
										const edit = canWrite && row.status !== "archived";
										const Icon = edit ? Pencil : Eye;
										return (
											<div className="flex items-center justify-end gap-1">
												{row.status === "published" && (
													<ProductShare
														href={linkFor(row.id)}
														ru={ru}
														compact
														name={row.name}
													/>
												)}
												<Link
													to={"/products/" + encodeURIComponent(row.id)}
													aria-describedby={"product-" + row.id}
													className={buttonVariants({
														variant: "secondary",
														size: "sm",
														className:
															"min-h-(--size-tap) max-lg:w-(--size-tap) max-lg:p-0",
													})}
												>
													<Icon
														aria-hidden="true"
														size={16}
														strokeWidth={1.8}
													/>
													<span className="max-lg:sr-only">
														{edit
															? ru
																? "Изменить"
																: "Tahrirlash"
															: ru
																? "Открыть"
																: "Ko‘rish"}
													</span>
												</Link>
											</div>
										);
									},
								},
							]}
						/>
					)}
					<Pager
						ru={ru}
						page={history.length + 1}
						back={!!cursor}
						next={!!next}
						busy={products.isPlaceholderData}
						onBack={() => setPlace({ scope, history: history.slice(0, -1) })}
						onNext={() => setPlace({ scope, history: [...history, next] })}
					/>
				</ListPanel>
			)}
		</div>
	);
}
