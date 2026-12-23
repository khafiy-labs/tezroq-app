import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Eye, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "./button";
import { CatalogImport } from "./catalog-import";
import { CatalogBar, categoryPaths, useCategories } from "./categories";
import { DataTable, StatusBadge, toneOf } from "./components";
import { formatMoney, type Money } from "./format";
import { useLoading } from "./loader";
import { unitName } from "./product-form";
import { ProductShare } from "./product-share";
import { ApiError, request, type Store } from "./session";
import { useProductLinks } from "./settings";
import { EmptyState, ErrorState } from "./states";

export type ProductStatus = "draft" | "published" | "archived";
type Row = {
	id: string;
	name: string;
	status: ProductStatus;
	category_id?: string;
	unit?: string;
	price?: Money | null;
	price_varies?: boolean;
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
	const [history, setHistory] = useState<string[]>([]);
	const cursor = history.at(-1) ?? "";
	const products = useQuery({
		queryKey: ["products", store.store_id, cursor],
		// The rows stay during a page change.
		placeholderData: keepPreviousData,
		queryFn: ({ signal }) =>
			request<Page>(
				`stores/${encodeURIComponent(store.store_id)}/products` +
					(cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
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
			) : products.isPending ? null : !products.data.items.length && !cursor ? (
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
				<DataTable
					rows={products.data.items}
					empty={ru ? "Нет результатов" : "Natija yo‘q"}
					columns={[
						{
							label: ru ? "Название" : "Nomi",
							cell: (row) => (
								<>
									<Link
										id={"product-" + row.id}
										to={"/products/" + encodeURIComponent(row.id)}
										className="flex min-h-(--size-tap) items-center font-semibold text-link no-underline hover:underline"
									>
										{row.name}
									</Link>
									{/* A phone has no room for these columns. */}
									<div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 md:hidden">
										<ProductBadge status={row.status} ru={ru} />
										<span className="tabular-nums whitespace-nowrap">
											{price(row)}
										</span>
									</div>
								</>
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
							label: ru ? "Ед. изм." : "Birlik",
							className: "max-lg:hidden",
							cell: (row) => (row.unit ? unitName(row.unit, ru) : "—"),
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
											<Icon aria-hidden="true" size={16} strokeWidth={1.8} />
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
			{(next || cursor) && (
				<div className="flex items-center justify-end gap-3">
					<Button
						variant="secondary"
						className="min-h-(--size-tap)"
						disabled={!cursor || products.isPlaceholderData}
						onClick={() => setHistory(history.slice(0, -1))}
					>
						<ChevronLeft aria-hidden="true" size={16} />
						{ru ? "Назад" : "Oldingi"}
					</Button>
					{history.length + 1}
					<Button
						className="min-h-(--size-tap)"
						variant="secondary"
						disabled={!next || products.isPlaceholderData}
						onClick={() => setHistory([...history, next])}
					>
						{ru ? "Далее" : "Keyingi"}
						<ChevronRight aria-hidden="true" size={16} />
					</Button>
				</div>
			)}
		</div>
	);
}
