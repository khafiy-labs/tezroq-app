import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "./button";
import { formatQuantity } from "./format";
import { stepQuantity } from "./inputs";
import { requestAll, type Store } from "./session";
import { ErrorState, Skeleton } from "./states";

export type Warehouse = { id: string; name: string; branch_name: string };
export function useWarehouses(store: Store | undefined, enabled: boolean) {
	const id = store?.store_id ?? "";
	return useQuery({
		queryKey: ["warehouses", id],
		enabled: enabled && !!id,
		retry: false,
		queryFn: ({ signal }) =>
			requestAll<Warehouse>(
				`stores/${encodeURIComponent(id)}/inventory/warehouses`,
				signal,
			),
	});
}

function sum(values: string[]) {
	return values.reduce((total, value) => stepQuantity(total, value, 1), "0");
}
/** The physical stock of one product in each warehouse of the employee. */
export function useStock(store: Store, product = "") {
	const enabled = !!product && !!store.permissions?.includes("inventory.read");
	const warehouses = useWarehouses(store, enabled);
	const balances = useQuery({
		queryKey: ["stock", store.store_id, product],
		enabled: enabled && !!warehouses.data,
		queryFn: ({ signal }) =>
			Promise.all(
				(warehouses.data ?? []).map(async (warehouse) => ({
					warehouse,
					items: await requestAll<{ variant_id: string; on_hand: string }>(
						`stores/${encodeURIComponent(store.store_id)}/inventory?${new URLSearchParams(
							{ warehouse_id: warehouse.id, product_id: product },
						)}`,
						signal,
					),
				})),
			),
	});
	const data = balances.data;
	return {
		enabled,
		failed: warehouses.isError || balances.isError,
		retry: () =>
			void (warehouses.isError ? warehouses.refetch() : balances.refetch()),
		places: data?.map(({ warehouse, items }) => ({
			warehouse,
			quantity: sum(items.map(({ on_hand }) => on_hand)),
		})),
		/** Undefined while the stock is unknown. */
		of: (variant: string) =>
			data &&
			formatQuantity(
				sum(
					data
						.flatMap(({ items }) => items)
						.filter(({ variant_id }) => variant_id === variant)
						.map(({ on_hand }) => on_hand),
				),
			),
	};
}

/** Total stock with a link to the product in the warehouse. This page never changes it. */
export function StockCard({
	stock,
	name,
	unit,
	ru,
	opening = false,
}: {
	stock: ReturnType<typeof useStock>;
	/** The warehouse page searches for it. */
	name: string;
	unit: string;
	ru: boolean;
	opening?: boolean;
}) {
	if (!stock.enabled) return null;
	const title = ru ? "Остаток" : "Qoldiq";
	const { places } = stock;
	const open = places?.find(({ quantity }) => quantity !== "0") ?? places?.[0];
	return (
		<section
			aria-label={title}
			className="flex flex-wrap items-center gap-3 rounded-md border border-divider bg-panel p-4 shadow-card md:p-5"
		>
			{stock.failed ? (
				<div className="flex-1">
					<ErrorState
						title={ru ? "Не удалось загрузить остаток" : "Qoldiq yuklanmadi"}
						retry={ru ? "Повторить" : "Qayta urinish"}
						onRetry={stock.retry}
					/>
				</div>
			) : !places ? (
				<Skeleton className="h-11 w-40" />
			) : (
				<div className="grid min-w-0 flex-1 gap-0.5">
					<h2 className="m-0 type-heading text-ink">
						{title}: {formatQuantity(sum(places.map((p) => p.quantity)))} {unit}
					</h2>
					{/* The name of the only warehouse says nothing new. */}
					{places.length !== 1 && (
						<span className="type-small text-muted">
							{places.length
								? places
										.map(
											({ warehouse, quantity }) =>
												`${warehouse.branch_name} › ${warehouse.name}: ${formatQuantity(quantity)}`,
										)
										.join(", ")
								: ru
									? "Нет доступного склада"
									: "Siz uchun ochiq ombor yo‘q"}
						</span>
					)}
				</div>
			)}
			{open && !stock.failed && opening && (
				<p className="m-0 w-full type-small text-muted">
					{ru
						? "Управление складом откроется после запуска магазина. Если остаток ещё не записан, укажите начальное количество в форме товара."
						: "Ombor boshqaruvi do‘kon ishga tushgach ochiladi. Qoldiq hali yozilmagan bo‘lsa, boshlang‘ich miqdorni mahsulot formasida kiriting."}
				</p>
			)}
			{open && !stock.failed && !opening && (
				<Link
					to="/inventory"
					search={{ warehouse: open.warehouse.id, q: name } as never}
					className={buttonVariants({
						variant: "secondary",
						className: "min-h-(--size-tap)",
					})}
				>
					{ru ? "Открыть на складе" : "Omborda ochish"}
				</Link>
			)}
		</section>
	);
}
