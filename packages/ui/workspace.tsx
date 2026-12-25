import {
	QueryClient,
	QueryClientProvider,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	type CSSProperties,
	Fragment,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Select, StatusBadge, toneOf } from "./components";
import { Journal } from "./finance";
import { DeliveryLink } from "./courier";
import { CustomerLink } from "./customer";
import { formatMoney, orderNumber } from "./format";
import { NavIcon } from "./icons";
import { type Invitation, Invitations } from "./invitations";
import {
	dateTime,
	ListPanel,
	Pager,
	RefreshButton,
	SearchField,
	Tabs,
	Thumb,
	Toolbar,
	useSettled,
} from "./list";
import { useLoading } from "./loader";
import { OrderLink } from "./order-detail";
import { handedStages } from "./order-state";
import { ListError, Orders } from "./orders";
import { useWarehouses } from "./product-stock";
import { ReceiptQueue } from "./receipt-review";
import { Reports } from "./reports";
import { ApiError, request, type Store } from "./session";
import { EmptyState, ErrorState } from "./states";
import {
	StockDialog,
	type StockRow,
	stockName,
	stockQuantity,
} from "./stock-dialog";

type Row = Record<string, unknown>;
type Column = [string, string, string];
type Source = { path: string; list?: string; columns: Column[] };
const status: Column = ["status", "Holat", "Статус"];
const sources: Record<string, Source> = {
	customers: {
		path: "customers",
		columns: [
			["display_name", "Ism", "Имя"],
			["orders_count", "Buyurtmalar", "Заказы"],
			["last_order_at", "Oxirgi xarid", "Последняя покупка"],
		],
	},
	delivery: {
		path: "deliveries",
		columns: [
			["order_id", "Buyurtma", "Заказ"],
			["address", "Manzil", "Адрес"],
			["courier", "Kuryer", "Курьер"],
			["created_at", "Sana", "Дата"],
			status,
		],
	},
	inventory: {
		path: "inventory",
		columns: [
			["product_name", "Mahsulot", "Товар"],
			["on_hand", "Omborda bor", "Есть на складе"],
			["reserved", "Band qilingan", "Забронировано"],
			["available", "Sotish mumkin", "Можно продать"],
		],
	},
	reservations: {
		path: "inventory/reservations",
		columns: [
			["product_name", "Mahsulot", "Товар"],
			["quantity", "Miqdor", "Количество"],
			["order_id", "Buyurtma", "Заказ"],
			status,
			["expires_at", "Tugashi", "Истекает"],
		],
	},
	staff: {
		path: "staff",
		list: "members",
		columns: [
			["email", "Email", "Email"],
			["name", "Telegram nomi", "Имя в Telegram"],
			["role", "Rol", "Роль"],
			["blocked", "Holat", "Статус"],
		],
	},
};
const related: Record<string, [string, string, string]> = {
	addresses: [
		"delivery",
		"Manzil yetkazish topshirig‘iga bog‘langan. Alohida manzillar ro‘yxati hali ulanmagan.",
		"Адрес связан с доставкой. Отдельный список адресов пока недоступен.",
	],
	refunds: [
		"transactions",
		"Qaytarilgan pulni «Pul harakati» bo‘limida ko‘ring.",
		"Возвращённые деньги видны в разделе «Движение денег».",
	],
	integrations: [
		"settings",
		"Integratsiyalar boshqaruvi hali ulanmagan. Vitrina havolasini sozlamalarda yozing.",
		"Управление интеграциями пока недоступно. Ссылку на витрину можно указать в настройках.",
	],
	plan: [
		"settings",
		"Tarif ma’lumotlari hali ulanmagan.",
		"Информация о тарифе пока недоступна.",
	],
};
const labels = new Map<string, [string, string]>([
	["draft", ["Qoralama", "Черновик"]],
	["pending", ["Kutilmoqda", "Ожидает"]],
	["confirmed", ["Tasdiqlangan", "Подтверждён"]],
	["processing", ["Jarayonda", "В работе"]],
	["ready", ["Tayyor", "Готов"]],
	...Object.entries(handedStages).map(
		([stage, [uz, ru]]): [string, [string, string]] => [stage, [uz, ru]],
	),
	["completed", ["Yakunlangan", "Завершён"]],
	["cancelled", ["Bekor qilingan", "Отменён"]],
	["paid", ["To‘langan", "Оплачен"]],
	["delivered", ["Yetkazilgan", "Доставлен"]],
	["assigned", ["Kuryer biriktirilgan", "Курьер назначен"]],
	["on_road", ["Yo‘lda", "В пути"]],
	["failed", ["Yetkazilmadi", "Не доставлен"]],
	["returning", ["Do‘konga qaytmoqda", "Возвращается в магазин"]],
	["returned", ["Do‘konga qaytdi", "Возвращён в магазин"]],
	["owner", ["Egasi", "Владелец"]],
	["seller", ["Sotuvchi", "Продавец"]],
	["admin", ["Administrator", "Администратор"]],
	["courier", ["Kuryer", "Курьер"]],
	["finance", ["Moliya", "Финансы"]],
	["warehouse", ["Ombor", "Склад"]],
	["active", ["Faol", "Действует"]],
	["released", ["Sotuvga qaytgan", "Вернулся в продажу"]],
	["consumed", ["Topshirilgan", "Выдан"]],
	["receipt", ["To‘lov", "Оплата"]],
	["handover", ["Topshirish", "Выдача заказа"]],
	["refund", ["Pul qaytarish", "Возврат денег"]],
	["reversal", ["Amalni bekor qilish", "Отмена операции"]],
	["cash", ["Naqd", "Наличные"]],
	["bank", ["Bank", "Банк"]],
	["click", ["CLICK", "CLICK"]],
	["fake", ["Sinov to‘lovi", "Тестовая оплата"]],
	["advance", ["Oldindan to‘langan pul", "Предоплата клиентов"]],
	["receivable", ["Mijoz qarzi", "Долг клиента"]],
	["sales", ["Savdo", "Продажи"]],
	["returns", ["Savdodan qaytarilgan", "Возвраты продаж"]],
	["expense", ["Xarajat", "Расход"]],
]);
export function localized(value: string, ru: boolean) {
	return labels.get(value)?.[ru ? 1 : 0] ?? value;
}
export function display(
	value: unknown,
	key: string,
	currency: unknown,
	ru: boolean,
) {
	if (value === undefined || value === null || value === "") return "—";
	if (
		key.endsWith("_minor") &&
		currency === "UZS" &&
		/^-?\d+$/.test(String(value))
	)
		return formatMoney(
			{ amount_minor: String(value), currency },
			ru ? "ru" : "uz",
		);
	if (key.endsWith("_at")) return dateTime(String(value));
	if (key === "blocked")
		return value
			? ru
				? "Заблокирован"
				: "Bloklangan"
			: ru
				? "Активен"
				: "Faol";
	return String(value);
}
type Props = {
	page: string;
	t: Record<string, string>;
	ru: boolean;
	store?: Store;
	/** True while the active store is not known. */
	waiting: boolean;
};
export function Workspace({ page, t, ru, store, waiting }: Props) {
	const [client] = useState(() => new QueryClient());
	const link = related[page];
	if (link)
		return (
			<section className="rounded-md border border-divider bg-panel shadow-card p-6">
				<NavIcon name={page} />
				<p className="my-4 text-muted">{link[ru ? 2 : 1]}</p>
				<Link className="font-semibold text-link" to={"/" + link[0]}>
					{t[link[0]]} →
				</Link>
			</section>
		);
	return (
		<div className="grid min-w-0 gap-4">
			<QueryClientProvider client={client}>
				{page === "transactions" &&
					store?.permissions?.includes("finance.record") &&
					!waiting && (
						<ReceiptQueue key={store.store_id} store={store.store_id} ru={ru} />
					)}
				{page === "orders" ? (
					<Orders store={store} ru={ru} waiting={waiting} />
				) : page === "transactions" ? (
					<Journal store={store} ru={ru} waiting={waiting} />
				) : page === "reports" ? (
					<Reports store={store} ru={ru} waiting={waiting} />
				) : (
					<Records
						page={page}
						ru={ru}
						t={t}
						source={sources[page]}
						store={store}
						waiting={waiting}
					/>
				)}
			</QueryClientProvider>
		</div>
	);
}
type StockFilter = "" | "low" | "out";
const holds = ["active", "confirmed", "consumed", "released"];
/** Rows of one product that follow each other become one group. */
function groupRows(rows: Row[]) {
	const groups: { key: string; rows: Row[] }[] = [];
	for (const row of rows) {
		const key = String(row.product_id ?? row.variant_id);
		const last = groups.at(-1);
		if (last?.key === key) last.rows.push(row);
		else groups.push({ key, rows: [row] });
	}
	return groups;
}
function Records({
	page,
	ru,
	t,
	source,
	store,
	waiting,
}: Props & { source: Source }) {
	const stock = page === "inventory";
	const reserved = page === "reservations";
	const warehouse = stock || reserved;
	const [asked] = useState(() => new URLSearchParams(location.search));
	const permissions = store?.permissions ?? [];
	// The product page links to the stock of one warehouse.
	const [field, setField] = useState(
		() => (warehouse && asked.get("warehouse")) || "",
	);
	const [history, setHistory] = useState<string[]>([]);
	const cursor = history.at(-1) ?? "";
	const [query, setQuery] = useState(() => (stock && asked.get("q")) || "");
	// The server searches the stock and the customers, because the lists have many pages.
	const remote = stock || page === "customers";
	const settled = useSettled(query);
	const search = remote ? settled : "";
	const [searched, setSearched] = useState(search);
	if (searched !== search) {
		setSearched(search);
		setHistory([]);
	}
	const [level, setLevel] = useState<StockFilter>(() => {
		const value = stock ? asked.get("stock") : "";
		return value === "low" || value === "out" ? value : "";
	});
	const [editing, setEditing] = useState<StockRow>();
	const opener = useRef<HTMLButtonElement>(null);
	const adjust = stock && permissions.includes("inventory.adjust");
	const [filter, setFilter] = useState("");
	const warehouseId = useId();
	const warehouses = useWarehouses(store, warehouse && !waiting);
	const places = warehouses.data;
	// A link can name a warehouse that is not open to the employee. Only a listed one is selected.
	const picked =
		places?.length === 1
			? places[0].id
			: places?.some(({ id }) => id === field)
				? field
				: "";
	const value = warehouse ? picked : "";
	const ready = !warehouse || !!value;
	// A courier sees only the own deliveries.
	const everyDelivery =
		page === "delivery" &&
		!!store?.role &&
		store.role !== "courier" &&
		permissions.includes("customer.read");
	const hold = reserved ? filter : "";
	const records = useQuery<Row>({
		queryKey: [page, value, cursor, ru, search, level, hold],
		enabled: ready && !waiting,
		retry: false,
		gcTime: 0,
		refetchOnWindowFocus: page === "delivery" ? "always" : true,
		// Keep the rows during a page or language change. Rows of another warehouse do not stay.
		placeholderData: (old, query) =>
			query?.queryKey[1] === value ? old : undefined,
		queryFn: async ({ signal }) => {
			if (!store) throw new ApiError(409);
			const params = new URLSearchParams();
			if (cursor) params.set("cursor", cursor);
			if (warehouse) params.set("warehouse_id", value);
			if (stock) params.set("all", "true");
			if (level) params.set("stock", level);
			if (hold) params.set("status", hold);
			if (search) params.set("q", search);
			if (everyDelivery) params.set("all", "true");
			const path =
				page === "staff"
					? "staff"
					: "stores/" + encodeURIComponent(store.store_id) + "/" + source.path;
			const data = await request<Row>(
				path + (params.size ? "?" + params : ""),
				{
					signal,
					headers: { "Accept-Language": ru ? "ru" : "uz-Latn" },
				},
			);
			if (!Array.isArray(data[source.list ?? "items"])) throw new Error();
			return data;
		},
	});
	const data = records.error ? undefined : records.data;
	const loading =
		waiting ||
		(warehouse && !!store && warehouses.isPending) ||
		(ready && !data && !records.error);
	useLoading(loading);
	const noWarehouses = warehouse && !!warehouses.error && !places;
	const failure = !warehouse
		? records.error
		: !store
			? new ApiError(409)
			: noWarehouses
				? warehouses.error
				: records.error;
	const denied = failure instanceof ApiError && failure.status === 403;
	const rows = (data?.[source.list ?? "items"] ?? []) as Row[];
	const next = typeof data?.next_cursor === "string" ? data.next_cursor : "";
	const index = ru ? 2 : 1;
	const visible = rows.filter(
		(row) =>
			remote ||
			((reserved || !filter || row.status === filter) &&
				[...source.columns.map(([k]) => k), "id", "sku"].some((k) =>
					localized(display(row[k], k, row.currency, ru), ru)
						.concat(k === "order_id" ? ` №${row.order_number ?? ""}` : "")
						.toLowerCase()
						.includes(query.trim().toLowerCase()),
				)),
	);
	const statuses = reserved
		? holds
		: [
				...new Set(
					rows
						.map((r) => r.status)
						.filter((v): v is string => typeof v === "string"),
				),
			];
	const searchLabel = stock
		? ru
			? "Название товара"
			: "Mahsulot nomi"
		: page === "customers"
			? ru
				? "Имя или телефон"
				: "Ism yoki telefon"
			: ru
				? "Поиск на странице"
				: "Sahifada qidirish";
	const columns = source.columns.length + (adjust ? 1 : 0);
	const edit = ru ? "Изменить" : "O‘zgartirish";
	// The dialog shows the balance of the last answer, also after a conflict.
	const edited =
		editing &&
		((rows as StockRow[]).find(
			({ variant_id }) => variant_id === editing.variant_id,
		) ??
			editing);
	function restart() {
		setHistory([]);
		setFilter("");
	}
	function cell(row: Row, k: string): ReactNode {
		const value = display(row[k], k, row.currency, ru);
		if (k === "order_id") {
			const id = String(row.order_id ?? (reserved ? "" : (row.id ?? "")));
			if (!id) return "—";
			const number = row.order_number as number | null | undefined;
			if (!permissions.includes("order.read"))
				return page === "delivery" && row.mine === true ? (
					<DeliveryLink
						path={`stores/${encodeURIComponent(store?.store_id ?? "")}/deliveries`}
						id={id}
						number={number}
						ru={ru}
					/>
				) : (
					orderNumber(number, id)
				);
			return (
				<OrderLink
					path={`stores/${encodeURIComponent(store?.store_id ?? "")}/orders`}
					id={id}
					number={number}
					ru={ru}
					editable={permissions.includes("order.update")}
					payable={permissions.includes("finance.record")}
				/>
			);
		}
		if (page === "customers" && k === "display_name" && data && row.id) {
			const stores = `stores/${encodeURIComponent(store?.store_id ?? "")}`;
			return (
				<CustomerLink
					id={String(row.id)}
					name={value}
					path={stores + "/customers"}
					ru={ru}
					orders={permissions.includes("order.read")}
					owner={store?.role === "owner"}
					renderOrder={(order) => (
						<>
							<OrderLink
								path={stores + "/orders"}
								id={order.id}
								number={order.order_number}
								ru={ru}
								editable={permissions.includes("order.update")}
								payable={permissions.includes("finance.record")}
							/>
							<StatusBadge tone={toneOf(order.status)}>
								{localized(order.status, ru)}
							</StatusBadge>
						</>
					)}
				/>
			);
		}
		if (k === "status" || k === "role")
			return (
				<StatusBadge tone={toneOf(value)}>{localized(value, ru)}</StatusBadge>
			);
		if ((stock || k === "quantity") && typeof row[k] === "string")
			return stockQuantity(row[k], (row as StockRow).unit, ru);
		return value;
	}
	function product(row: Row, grouped: boolean) {
		const { name, details } = stockName(row as StockRow);
		return (
			<span
				className={cn("flex min-w-0 items-center gap-3", grouped && "ps-3")}
			>
				{!grouped && <Thumb url={row.image_url as string | undefined} />}
				<span className="min-w-0 [overflow-wrap:anywhere]">
					{!grouped && (
						<span className="block font-semibold text-ink">{name}</span>
					)}
					{(details || grouped) && (
						<span
							className={cn(
								"block",
								grouped ? "font-medium" : "type-small text-muted",
							)}
						>
							{details || name}
						</span>
					)}
				</span>
			</span>
		);
	}
	function line(row: Row, grouped = false) {
		return (
			<tr
				key={String(row.id ?? row.user_id ?? row.variant_id)}
				className="border-b border-divider last:border-b-0 hover:bg-panel-sunken max-sm:grid max-sm:gap-2 max-sm:p-4"
			>
				{source.columns.map((column) => {
					const k = column[0];
					if (k === "product_name")
						return (
							<td key={k} className="sm:px-4 sm:py-3">
								{product(row, grouped)}
							</td>
						);
					return (
						<td
							key={k}
							className="sm:px-3 sm:py-3 tabular-nums first:font-semibold max-sm:flex max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:text-end"
						>
							<span
								aria-hidden="true"
								className="shrink-0 type-caption text-muted sm:hidden"
							>
								{column[index]}
							</span>
							{cell(row, k)}
						</td>
					);
				})}
				{adjust && (
					<td className="sm:px-4 sm:py-3 sm:text-end">
						<Button
							variant="secondary"
							size="sm"
							className="max-sm:min-h-(--size-tap) max-sm:w-full"
							aria-label={`${Object.values(stockName(row as StockRow))
								.filter(Boolean)
								.join(" ")}: ${edit}`}
							onClick={(e) => {
								opener.current = e.currentTarget;
								setEditing(row as StockRow);
							}}
						>
							{edit}
						</Button>
					</td>
				)}
			</tr>
		);
	}
	const filtered = !!(search || filter || level || (!remote && query.trim()));
	const empty =
		warehouse && !places?.length
			? ru
				? "Нет доступного склада"
				: "Siz uchun ochiq ombor yo‘q"
			: !ready
				? ru
					? "Выберите склад"
					: "Omborni tanlang"
				: filtered
					? ru
						? "Ничего не найдено"
						: "Natija topilmadi"
					: t.empty;
	return (
		<div className="grid min-w-0 gap-4">
			{page === "staff" && store && !records.error && (
				<Invitations
					items={(data?.invitations ?? []) as Invitation[]}
					permissions={permissions}
					ru={ru}
					label={(role) => localized(role, ru)}
					refresh={() => void records.refetch()}
				/>
			)}
			{warehouse && (places?.length ?? 0) > 1 && (
				<div className="grid min-w-0 gap-2 sm:max-w-80">
					<label htmlFor={warehouseId} className="type-small font-semibold">
						{ru ? "Склад" : "Ombor"}
					</label>
					<Select
						id={warehouseId}
						value={value}
						onChange={(e) => {
							restart();
							setField(e.target.value);
						}}
					>
						<option value="" disabled>
							{ru ? "Выберите склад" : "Omborni tanlang"}
						</option>
						{places?.map(({ id, name, branch_name }) => (
							<option key={id} value={id}>
								{branch_name} › {name}
							</option>
						))}
					</Select>
				</div>
			)}
			<ListPanel>
				{stock && (
					<Tabs<StockFilter>
						label={ru ? "Фильтр остатков" : "Qoldiq filtri"}
						value={level}
						onChange={(next) => {
							setHistory([]);
							setLevel(next);
						}}
						items={[
							{ key: "", label: ru ? "Все" : "Barchasi" },
							{ key: "low", label: ru ? "Мало (≤ 1)" : "Kam qolgan (≤ 1)" },
							{ key: "out", label: ru ? "Закончились" : "Tugagan" },
						]}
					/>
				)}
				{reserved && (
					<Tabs
						label={ru ? "Фильтр забронированных" : "Band qilinganlar filtri"}
						value={filter}
						onChange={(next) => {
							setHistory([]);
							setFilter(next);
						}}
						items={["", ...holds].map((key) => ({
							key,
							label: key ? localized(key, ru) : ru ? "Все" : "Barchasi",
						}))}
					/>
				)}
				<Toolbar>
					{!records.error && (
						<SearchField
							className="flex-1 sm:max-w-96"
							label={searchLabel}
							value={query}
							onChange={setQuery}
						/>
					)}
					{!records.error &&
						!reserved &&
						source.columns.includes(status) &&
						statuses.length > 1 && (
							<Select
								className="min-h-(--size-control) py-2 type-small"
								aria-label={status[index]}
								value={filter}
								onChange={(e) => setFilter(e.target.value)}
							>
								<option value="">
									{ru ? "Все статусы" : "Barcha holatlar"}
								</option>
								{statuses.map((v) => (
									<option key={v} value={v}>
										{localized(v, ru)}
									</option>
								))}
							</Select>
						)}
					<span className="ms-auto">
						<RefreshButton
							ru={ru}
							busy={records.isFetching}
							disabled={!ready || loading}
							onClick={() => void records.refetch()}
						/>
					</span>
				</Toolbar>
				{failure ? (
					noWarehouses && !denied ? (
						<ErrorState
							title={
								ru
									? "Не удалось загрузить список складов"
									: "Omborlar ro‘yxati yuklanmadi"
							}
							retry={ru ? "Повторить" : "Qayta urinish"}
							onRetry={() => void warehouses.refetch()}
						/>
					) : (
						<ListError
							error={failure}
							ru={ru}
							retry={() => void (noWarehouses ? warehouses : records).refetch()}
						/>
					)
				) : !loading && !visible.length ? (
					<output className="block">
						<EmptyState title={empty} icon={<NavIcon name={page} />} />
					</output>
				) : (
					<div className="overflow-x-auto">
						<table
							aria-busy={loading}
							style={{ "--cols": columns } as CSSProperties}
							className={cn(
								"w-full table-fixed border-collapse text-start type-table transition-opacity sm:min-w-[calc(var(--cols)*7rem)]",
								records.isPlaceholderData && "opacity-60",
							)}
						>
							<thead className="border-b border-divider bg-panel-sunken text-muted max-sm:sr-only">
								<tr>
									{source.columns.map((c) => (
										<th
											key={c[0]}
											className={cn(
												"px-3 py-2.5 text-start type-caption",
												["product_name", "address"].includes(c[0]) && "w-[34%]",
												c[0] === "product_name" && "sm:px-4",
											)}
										>
											{c[index]}
										</th>
									))}
									{adjust && (
										<th className="px-4 py-3">
											<span className="sr-only">{edit}</span>
										</th>
									)}
								</tr>
							</thead>
							<tbody>
								{stock
									? groupRows(visible).map(({ key, rows: variants }) => (
											<Fragment key={key + String(variants[0].variant_id)}>
												{variants.length > 1 && (
													<tr className="border-b border-divider bg-panel-sunken/60 max-sm:block max-sm:p-4">
														<th
															colSpan={columns}
															scope="rowgroup"
															className="text-start font-normal max-sm:block sm:px-4 sm:py-2.5"
														>
															<span className="flex items-center gap-3">
																<Thumb
																	url={
																		variants[0].image_url as string | undefined
																	}
																/>
																<span className="min-w-0 [overflow-wrap:anywhere]">
																	<strong className="block">
																		{stockName(variants[0] as StockRow).name}
																	</strong>
																	<span className="type-small text-muted">
																		{variants.length}{" "}
																		{ru ? "вар. на странице" : "ta variant"}
																	</span>
																</span>
															</span>
														</th>
													</tr>
												)}
												{variants.map((row) => line(row, variants.length > 1))}
											</Fragment>
										))
									: visible.map((row) => line(row))}
							</tbody>
						</table>
					</div>
				)}
				<Pager
					ru={ru}
					page={history.length + 1}
					back={!!cursor}
					next={!!next}
					busy={records.isPlaceholderData}
					onBack={() => setHistory(history.slice(0, -1))}
					onNext={() => setHistory([...history, next])}
				/>
			</ListPanel>
			{edited && store && (
				<StockDialog
					key={edited.variant_id}
					store={store}
					warehouse={value}
					row={edited}
					ru={ru}
					refresh={() => records.refetch()}
					onClose={() => setEditing(undefined)}
					finalFocus={opener}
				/>
			)}
		</div>
	);
}
