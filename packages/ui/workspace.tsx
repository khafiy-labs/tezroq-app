import { RefreshCw, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Dialog } from "@base-ui/react/dialog";
import {
	QueryClient,
	QueryClientProvider,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, Select, StatusBadge } from "./components";
import { CustomerLink } from "./customer";
import { formatMoney } from "./format";
import { NavIcon } from "./icons";
import { useLoading } from "./loader";
import { type Invitation, Invitations } from "./invitations";
import { KpiCard } from "./order";
import { OrderChat } from "./order-chat";
import { isPaid, OrderPayment } from "./order-payment";
import { ReceiptQueue } from "./receipt-review";
import { useWarehouses } from "./product-stock";
import { ApiError, request, type Store } from "./session";
import {
	StockDialog,
	stockName,
	stockQuantity,
	type StockRow,
} from "./stock-dialog";

type Row = Record<string, unknown>;
type Result = { data: Row; path: string; permissions: string[] };
type Column = [string, string, string];
type Source = { path: string; list?: string; columns: Column[] };
const status: Column = ["status", "Holat", "Статус"];
const journal: Source = {
	path: "journal",
	columns: [
		["created_at", "Sana", "Дата"],
		["kind", "Amal", "Операция"],
		["debit", "Debet", "Дебет"],
		["credit", "Kredit", "Кредит"],
		["amount_minor", "Summa", "Сумма"],
	],
};
const sources: Record<string, Source> = {
	orders: {
		path: "orders",
		list: "orders",
		columns: [
			["order_id", "Buyurtma", "Заказ"],
			status,
			["delivery_minor", "Yetkazish", "Доставка"],
			["total_minor", "Jami", "Итого"],
		],
	},
	customers: {
		path: "customers",
		columns: [
			["display_name", "Ism", "Имя"],
			["id", "Mijoz ID", "ID клиента"],
		],
	},
	delivery: {
		path: "deliveries",
		columns: [["id", "Topshiriq", "Задание"], status],
	},
	inventory: {
		path: "inventory",
		columns: [
			["product_name", "Mahsulot", "Товар"],
			["on_hand", "Omborda", "В наличии"],
			["reserved", "Bron", "Бронь"],
			["available", "Erkin", "Доступно"],
		],
	},
	reservations: {
		path: "inventory/reservations",
		columns: [
			["variant_id", "Variant", "Вариант"],
			["quantity", "Miqdor", "Количество"],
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
	transactions: journal,
	reports: {
		path: "reports/sales",
		list: "customers",
		columns: [
			["id", "Mijoz", "Клиент"],
			["orders", "Buyurtmalar", "Заказы"],
			["sales_minor", "Savdo", "Продажи"],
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
		"Qaytarilgan to‘lovlarni tranzaksiyalar jurnalida tekshiring.",
		"Возвраты можно проверить в журнале операций.",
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
const totals: Column[] = [
	["sales_minor", "Savdo", "Продажи"],
	["receipts_minor", "Tushum", "Поступления"],
	["refunds_minor", "Qaytarildi", "Возвраты"],
	["expenses_minor", "Xarajat", "Расходы"],
];
const labels = new Map<string, [string, string]>([
	["draft", ["Qoralama", "Черновик"]],
	["pending", ["Kutilmoqda", "Ожидает"]],
	["confirmed", ["Tasdiqlangan", "Подтверждён"]],
	["processing", ["Jarayonda", "В работе"]],
	["ready", ["Tayyor", "Готов"]],
	["completed", ["Yakunlangan", "Выполнен"]],
	["cancelled", ["Bekor qilingan", "Отменён"]],
	["paid", ["To‘langan", "Оплачен"]],
	["delivered", ["Yetkazilgan", "Доставлен"]],
	["owner", ["Egasi", "Владелец"]],
	["seller", ["Sotuvchi", "Продавец"]],
	["admin", ["Administrator", "Администратор"]],
	["courier", ["Kuryer", "Курьер"]],
	["finance", ["Moliya", "Финансы"]],
	["warehouse", ["Ombor", "Склад"]],
	["active", ["Faol", "Активна"]],
	["released", ["Bo‘shatilgan", "Снята"]],
	["consumed", ["Topshirilgan", "Выдана"]],
	["receipt", ["To‘lov", "Оплата"]],
	["handover", ["Topshirish", "Выдача заказа"]],
	["refund", ["Pul qaytarish", "Возврат"]],
	["reversal", ["Amalni bekor qilish", "Сторно"]],
	["cash", ["Naqd", "Наличные"]],
	["bank", ["Bank", "Банк"]],
	["fake", ["Sinov to‘lovi", "Тестовая оплата"]],
	["advance", ["Avans", "Аванс"]],
	["receivable", ["Mijoz qarzi", "Долг клиента"]],
	["sales", ["Savdo", "Продажи"]],
	["returns", ["Qaytarishlar", "Возвраты"]],
	["expense", ["Xarajat", "Расход"]],
]);
export function localized(value: string, ru: boolean) {
	return labels.get(value)?.[ru ? 1 : 0] ?? value;
}
// The API completes an order only after the full payment.
const steps: Record<string, [string, string, string]> = {
	pending: ["confirmed", "Tasdiqlash", "Подтвердить"],
	confirmed: ["processing", "Tayyorlashni boshlash", "Начать подготовку"],
	processing: ["ready", "Tayyor", "Готов"],
	ready: ["completed", "Topshirildi", "Выдан"],
};
type OrderDetail = {
	lines: { sku: string; name: string; quantity: string; unit: string }[];
	currency: string;
	total_minor: string;
	/** Receipts without refunds. */
	paid_minor: string;
	status: string;
	version: number;
	required_advance_minor?: string;
	payment?: { status: string; method?: string | null };
	contact?: string;
	recipient_name?: string;
	recipient_phone?: string;
	comment?: string;
	address?: string;
};
/** Moves an order to its next status or cancels it. */
function OrderActions({
	order,
	path,
	ru,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const [busy, setBusy] = useState(false);
	const [cancelling, setCancelling] = useState(false);
	const [reason, setReason] = useState("");
	const [error, setError] = useState<number>();
	// A retry after a lost answer repeats the key, so the change applies once.
	const sent = useRef({ body: "", key: "" });
	const step = steps[order.status];
	async function move(status: string, why: string) {
		const body = JSON.stringify({
			expected_version: order.version,
			status,
			reason: why,
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(undefined);
		try {
			await request(path + "/transitions", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			setCancelling(false);
			await done();
		} catch (e) {
			setError(e instanceof ApiError ? e.status : 500);
		} finally {
			setBusy(false);
		}
	}
	if (!step) return null;
	const unpaid = order.status === "ready" && !isPaid(order);
	const advance = order.required_advance_minor ?? "0";
	const needsAdvance = BigInt(advance) > BigInt(order.paid_minor);
	const needsTransfer =
		order.status === "pending" &&
		["transfer", "click"].includes(order.payment?.method ?? "") &&
		BigInt(order.paid_minor) <
			(BigInt(advance) > 0n ? BigInt(advance) : BigInt(order.total_minor));
	return (
		<div className="grid gap-3">
			{order.status === "pending" && needsAdvance && (
				<p className="m-0 type-small text-muted">
					{ru ? "Нужна предоплата: " : "Kerakli avans: "}
					{display(advance, "required_advance_minor", order.currency, ru)}
				</p>
			)}
			{needsTransfer && (
				<p className="m-0 type-small text-muted">
					{ru ? "Сначала подтвердите оплату." : "Avval to‘lovni tasdiqlang."}
				</p>
			)}
			{unpaid && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Заказ можно выдать после полной оплаты."
						: "Buyurtma to‘liq to‘langandan keyin topshiriladi."}
				</p>
			)}
			{error !== undefined && (
				<p role="alert" className="m-0 text-danger">
					{error === 409
						? ru
							? "Не выполнено. Заказ уже изменён, бронь истекла или не внесена предоплата."
							: "Bajarilmadi. Buyurtma o‘zgargan, bron muddati tugagan yoki avans kiritilmagan."
						: error === 403
							? ru
								? "Нет доступа"
								: "Ruxsat yo‘q"
							: ru
								? "Не удалось сохранить. Повторите."
								: "Saqlanmadi. Qayta urining."}
				</p>
			)}
			{cancelling ? (
				<form
					className="grid gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						void move("cancelled", reason.trim());
					}}
				>
					<label className="type-small font-semibold">
						{ru ? "Причина отмены" : "Bekor qilish sababi"}
						<input
							required
							pattern=".*\S.*"
							maxLength={200}
							className={controlClass}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
					</label>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" variant="danger" disabled={busy}>
							{ru ? "Отменить заказ" : "Buyurtmani bekor qilish"}
						</Button>
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => setCancelling(false)}
						>
							{ru ? "Назад" : "Orqaga"}
						</Button>
					</div>
				</form>
			) : (
				<div className="flex flex-wrap gap-2">
					<Button
						disabled={busy || unpaid || needsTransfer}
						onClick={() => void move(step[0], "Admin panel")}
					>
						{step[ru ? 2 : 1]}
					</Button>
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => setCancelling(true)}
					>
						{ru ? "Отменить" : "Bekor qilish"}
					</Button>
				</div>
			)}
		</div>
	);
}
/** The order number. It opens the order beside the page. */
export function OrderLink({
	id,
	path,
	ru,
	status,
	editable,
	payable,
}: {
	id: string;
	path: string;
	ru: boolean;
	/** The status that the list shows, if it shows one. */
	status?: string;
	editable: boolean;
	/** The user can record payments. */
	payable: boolean;
}) {
	const [open, setOpen] = useState(false);
	const moved = useRef(false);
	const client = useQueryClient();
	const detail = useQuery({
		queryKey: [path, id],
		enabled: open,
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) =>
			request<OrderDetail>(path + "/" + encodeURIComponent(id), { signal }),
	});
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				// Show a changed status in the list. Refreshing it earlier would close this window.
				if (
					!next &&
					(moved.current ||
						(status && detail.data && detail.data.status !== status))
				) {
					moved.current = false;
					void client.invalidateQueries({ queryKey: ["orders"] });
					void client.invalidateQueries({ queryKey: ["dashboard"] });
				}
			}}
		>
			<Dialog.Trigger
				className="cursor-pointer font-semibold text-link underline-offset-4 hover:underline"
				title={id}
			>
				#{id.slice(-8)}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col gap-4 overflow-y-auto bg-panel p-6 text-ink shadow-pop">
					<div className="flex items-center justify-between">
						<Dialog.Title className="type-title">
							{ru ? "Заказ" : "Buyurtma"} #{id.slice(-8)}
						</Dialog.Title>
						<Dialog.Close render={<Button variant="secondary" size="sm" />}>
							{ru ? "Закрыть" : "Yopish"}
						</Dialog.Close>
					</div>
					<Dialog.Description className="break-all type-small text-muted">
						{id}
					</Dialog.Description>
					{detail.isError ? (
						<p role="alert">{ru ? "Ошибка загрузки" : "Yuklashda xato"}</p>
					) : detail.isPending ? (
						<p>{ru ? "Загрузка…" : "Yuklanmoqda…"}</p>
					) : (
						<>
							{detail.data.lines?.map((line, i) => (
								<div
									key={[line.sku, i].join("-")}
									className="flex justify-between gap-4 border-b border-divider py-3"
								>
									<span className="break-words">{line.name}</span>
									<strong className="shrink-0">
										{line.quantity} {line.unit}
									</strong>
								</div>
							))}
							<strong className="type-heading">
								{ru ? "Итого" : "Jami"} ·{" "}
								{display(
									detail.data.total_minor,
									"total_minor",
									detail.data.currency,
									ru,
								)}
							</strong>
							{[
								[ru ? "Контакт" : "Kontakt", detail.data.contact],
								[
									ru ? "Получатель" : "Qabul qiluvchi",
									[detail.data.recipient_name, detail.data.recipient_phone]
										.filter(Boolean)
										.join(", "),
								],
								[ru ? "Адрес" : "Manzil", detail.data.address],
								[ru ? "Комментарий" : "Izoh", detail.data.comment],
							].map(
								([label, value]) =>
									value && (
										<div key={label}>
											<span className="type-small text-muted">{label}</span>
											<div className="break-words">{value}</div>
										</div>
									),
							)}
							{/* The API sends the contact only to a member who can read customers. */}
							{detail.data.contact !== undefined && (
								<OrderChat
									path={path + "/" + encodeURIComponent(id) + "/chat"}
									ru={ru}
								/>
							)}
							<OrderPayment
								order={detail.data}
								path={path + "/" + encodeURIComponent(id)}
								ru={ru}
								editable={payable}
								done={() => {
									moved.current = true;
									return detail.refetch();
								}}
							/>
							{editable && (
								<OrderActions
									key={detail.data.version}
									order={detail.data}
									path={path + "/" + encodeURIComponent(id)}
									ru={ru}
									done={() => {
										moved.current = true;
										return detail.refetch();
									}}
								/>
							)}
						</>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
function display(value: unknown, key: string, currency: unknown, ru: boolean) {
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
	if (key.endsWith("_at"))
		return new Date(String(value)).toLocaleString(ru ? "ru" : "uz");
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
				<Records
					page={page}
					ru={ru}
					t={t}
					source={sources[page]}
					store={store}
					waiting={waiting}
				/>
			</QueryClientProvider>
		</div>
	);
}
function Records({
	page,
	ru,
	t,
	source,
	store,
	waiting,
}: Props & { source: Source }) {
	const warehouse = page === "inventory" || page === "reservations";
	const report = page === "reports";
	const [field, setField] = useState(() =>
		report
			? new Intl.DateTimeFormat("sv-SE").format(new Date())
			: // The product page links to the stock of one warehouse.
				(warehouse && new URLSearchParams(location.search).get("warehouse")) ||
				"",
	);
	const [history, setHistory] = useState<string[]>([]);
	const cursor = history.at(-1) ?? "";
	const stock = page === "inventory";
	const [query, setQuery] = useState(
		() => (stock && new URLSearchParams(location.search).get("q")) || "",
	);
	// The server searches the stock, because the list has many pages.
	const [asked, setAsked] = useState(query.trim());
	useEffect(() => {
		if (!stock || query.trim() === asked) return;
		const timer = setTimeout(() => {
			setHistory([]);
			setAsked(query.trim());
		}, 300);
		return () => clearTimeout(timer);
	}, [stock, query, asked]);
	const [editing, setEditing] = useState<StockRow>();
	const opener = useRef<HTMLButtonElement>(null);
	const adjust = stock && !!store?.permissions?.includes("inventory.adjust");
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
	const value = warehouse ? picked : field;
	const ready = warehouse || report ? !!value : true;
	const records = useQuery<Result>({
		queryKey: [page, value, cursor, ru, asked],
		enabled: ready && !waiting,
		retry: false,
		gcTime: 0,
		// Keep the rows during a page or language change. Rows of another warehouse or day do not stay.
		placeholderData: (old, query) =>
			query?.queryKey[1] === value ? old : undefined,
		queryFn: async ({ signal }) => {
			const init = {
				signal,
				headers: { "Accept-Language": ru ? "ru" : "uz-Latn" },
			};
			if (!store) throw new ApiError(409);
			const params = new URLSearchParams();
			if (cursor) params.set("cursor", cursor);
			if (warehouse) params.set("warehouse_id", value);
			if (stock) {
				params.set("all", "true");
				if (asked) params.set("q", asked);
			}
			if (report) params.set("day", value);
			const path =
				page === "staff"
					? "staff"
					: "stores/" + encodeURIComponent(store.store_id) + "/" + source.path;
			const data = await request<Row>(
				path + (params.size ? "?" + params : ""),
				init,
			);
			if (!Array.isArray(data[source.list ?? "items"])) throw new Error();
			return {
				data,
				path,
				permissions: store?.permissions ?? [],
			};
		},
	});
	const data = records.error ? undefined : records.data?.data;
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
	const error =
		failure instanceof ApiError ? failure.status : failure ? 500 : undefined;
	const rows = (data?.[source.list ?? "items"] ?? []) as Row[];
	const next = typeof data?.next_cursor === "string" ? data.next_cursor : "";
	const index = ru ? 2 : 1;
	const visible = rows.filter(
		(row) =>
			stock ||
			((!filter || row.status === filter) &&
				source.columns.some(([k]) =>
					localized(display(row[k], k, row.currency ?? data?.currency, ru), ru)
						.toLowerCase()
						.includes(query.trim().toLowerCase()),
				)),
	);
	const statuses = [
		...new Set(
			rows
				.map((r) => r.status)
				.filter((v): v is string => typeof v === "string"),
		),
	];
	const search = stock
		? ru
			? "Товар, SKU или штрихкод"
			: "Mahsulot, SKU yoki shtrix-kod"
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
	return (
		<div className="grid min-w-0 gap-4">
			{warehouse && (places?.length ?? 0) > 1 && (
				<div className="grid min-w-0 gap-2 sm:max-w-80">
					<label htmlFor={warehouseId} className="type-small font-semibold">
						{ru ? "Склад" : "Ombor"}
					</label>
					<Select
						id={warehouseId}
						value={value}
						onChange={(e) => {
							setHistory([]);
							setFilter("");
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
			{report && (
				<label className="flex min-w-0 flex-wrap items-center gap-2 type-small font-semibold">
					{ru ? "Дата" : "Sana"}
					<input
						type="date"
						className={controlClass + " mt-0 w-auto"}
						value={field}
						onChange={(e) => {
							setHistory([]);
							setFilter("");
							setField(e.target.value.trim());
						}}
					/>
				</label>
			)}
			{page === "staff" && store && !records.error && (
				<Invitations
					items={(data?.invitations ?? []) as Invitation[]}
					permissions={store.permissions ?? []}
					ru={ru}
					label={(role) => localized(role, ru)}
					refresh={() => void records.refetch()}
				/>
			)}
			{report && !records.error && (
				<>
					<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
						{totals.map((col) => (
							<div
								key={col[0]}
								className="rounded-md border border-divider bg-panel shadow-card p-4"
							>
								<div className="type-small text-muted">{col[index]}</div>
								<strong className="type-heading tabular-nums">
									{display(data?.[col[0]], col[0], data?.currency, ru)}
								</strong>
							</div>
						))}
					</div>
					{!!(data?.cost_incomplete || data?.journal_warning) && (
						<p role="alert" className="text-warning">
							{ru
								? "Проверьте себестоимость и журнал операций."
								: "Tannarx va tranzaksiyalar jurnalini tekshiring."}
						</p>
					)}
				</>
			)}
			{page === "orders" && data && !records.error && (
				<section
					aria-label={ru ? "Заказы на странице" : "Sahifadagi buyurtmalar"}
				>
					<div className="mb-3 type-small font-medium text-muted">
						{ru ? "Заказы на этой странице" : "Sahifadagi buyurtmalar"}
					</div>
					<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
						{[
							{ status: "", label: ru ? "Все" : "Barchasi", icon: "orders" },
							{
								status: "pending",
								label: localized("pending", ru),
								icon: "orders",
							},
							{
								status: "processing",
								label: localized("processing", ru),
								icon: "inventory",
							},
							{
								status: "completed",
								label: localized("completed", ru),
								icon: "delivery",
							},
						].map((metric) => (
							<KpiCard
								key={metric.status}
								label={metric.label}
								value={
									metric.status
										? rows.filter((row) => row.status === metric.status).length
										: rows.length
								}
								icon={<NavIcon name={metric.icon} />}
								pressed={filter === metric.status}
								onOpen={() => setFilter(metric.status)}
							/>
						))}
					</div>
				</section>
			)}
			<section className="min-w-0 overflow-hidden rounded-md border border-divider bg-panel">
				{page === "orders" && statuses.length > 0 && (
					<fieldset className="m-0 flex min-w-0 gap-4 overflow-x-auto border-0 border-b border-divider px-4 py-0">
						<legend className="sr-only">
							{ru ? "Фильтр заказов" : "Buyurtma filtri"}
						</legend>
						{["", ...statuses].map((state) => (
							<button
								key={state}
								type="button"
								aria-pressed={filter === state}
								className={cn(
									"flex min-h-(--size-tap) shrink-0 items-center gap-1.5 border-b-2 border-transparent px-1 type-small font-semibold text-muted hover:text-ink",
									filter === state && "border-accent text-link",
								)}
								onClick={() => setFilter(state)}
							>
								{state ? localized(state, ru) : ru ? "Все" : "Barchasi"}
								<span className="rounded-xs bg-neutral-soft px-1.5 py-0.5 type-caption text-muted">
									{state
										? rows.filter((row) => row.status === state).length
										: rows.length}
								</span>
							</button>
						))}
					</fieldset>
				)}
				<div className="flex flex-wrap items-center gap-2 border-b border-divider px-4 py-3">
					<strong className="me-auto type-body-strong">
						{report
							? t.customers
							: page === "transactions"
								? t.transactions
								: ru
									? "На странице"
									: "Sahifada"}
						{" · "}
						{visible.length}
					</strong>
					<Button
						variant="secondary"
						disabled={!ready || loading}
						onClick={() => void records.refetch()}
					>
						<RefreshCw
							aria-hidden="true"
							size={16}
							strokeWidth={1.8}
							className={
								records.isFetching ? "motion-safe:animate-spin" : undefined
							}
						/>
						{ru ? "Обновить" : "Yangilash"}
					</Button>
					{!records.error && (
						<>
							<span
								className={cn("relative w-full", stock ? "sm:w-76" : "sm:w-56")}
							>
								<Search
									aria-hidden="true"
									size={17}
									strokeWidth={1.8}
									className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted"
								/>
								<input
									type="search"
									aria-label={search}
									placeholder={search}
									className="min-h-(--size-control) w-full rounded-sm border border-divider bg-panel ps-10 pe-3 type-small"
									value={query}
									onChange={(e) => setQuery(e.target.value)}
								/>
							</span>
							{source.columns.includes(status) && (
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
						</>
					)}
				</div>
				<div className="overflow-x-auto">
					<table
						aria-busy={loading}
						style={{ "--cols": columns } as CSSProperties}
						className={cn(
							"w-full table-fixed border-collapse text-start type-table transition-opacity sm:min-w-[calc(var(--cols)*7rem)]",
							records.isPlaceholderData && "opacity-60",
						)}
					>
						<thead className="border-y border-divider bg-panel-sunken text-muted max-sm:sr-only">
							<tr>
								{source.columns.map((c) => (
									<th
										key={c[0]}
										className="px-3 py-2.5 text-start type-caption whitespace-nowrap"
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
							{visible.map((row) => (
								<tr
									key={String(
										row.id ??
											row.order_id ??
											row.user_id ??
											row.store_id ??
											row.variant_id ?? [row.source_id, row.kind, row.debit],
									)}
									className="border-b border-divider last:border-b-0 hover:bg-panel-sunken max-sm:grid max-sm:gap-2 max-sm:p-3"
								>
									{source.columns.map((column) => {
										const k = column[0];
										if (k === "product_name") {
											const { name, details } = stockName(row as StockRow);
											return (
												<td
													key={k}
													className="[overflow-wrap:anywhere] sm:px-4 sm:py-3"
												>
													<span className="block font-semibold text-ink">
														{name}
													</span>
													{details && (
														<span className="block type-small text-muted">
															{details}
														</span>
													)}
												</td>
											);
										}
										const value = display(
											row[k],
											k,
											row.currency ?? data?.currency,
											ru,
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
												{k === "order_id" && records.data ? (
													<OrderLink
														path={records.data.path}
														id={value}
														ru={ru}
														status={String(row.status)}
														editable={records.data.permissions.includes(
															"order.update",
														)}
														payable={records.data.permissions.includes(
															"finance.record",
														)}
													/>
												) : k === "display_name" && records.data ? (
													<CustomerLink
														id={String(row.id)}
														name={value}
														path={records.data.path}
														ru={ru}
														orders={records.data.permissions.includes(
															"order.read",
														)}
														owner={store?.role === "owner"}
														renderOrder={(order) => (
															<>
																<OrderLink
																	path={records.data.path.replace(
																		/customers$/,
																		"orders",
																	)}
																	id={order.id}
																	ru={ru}
																	editable={records.data.permissions.includes(
																		"order.update",
																	)}
																	payable={records.data.permissions.includes(
																		"finance.record",
																	)}
																/>
																<StatusBadge>
																	{localized(order.status, ru)}
																</StatusBadge>
															</>
														)}
													/>
												) : k === "status" || k === "role" ? (
													<StatusBadge
														tone={
															[
																"paid",
																"completed",
																"delivered",
																"confirmed",
															].includes(value)
																? "success"
																: [
																			"cancelled",
																			"canceled",
																			"rejected",
																		].includes(value)
																	? "danger"
																	: "neutral"
														}
													>
														{localized(value, ru)}
													</StatusBadge>
												) : stock && typeof row[k] === "string" ? (
													stockQuantity(row[k], (row as StockRow).unit, ru)
												) : ["kind", "debit", "credit"].includes(k) ? (
													localized(value, ru)
												) : (
													value
												)}
											</td>
										);
									})}
									{adjust && (
										<td className="sm:px-4 sm:py-3 sm:text-end">
											<Button
												variant="secondary"
												size="sm"
												className="max-sm:min-h-(--size-tap) max-sm:w-full"
												aria-label={`${stockName(row as StockRow).name} ${stockName(row as StockRow).details}: ${edit}`}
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
							))}
						</tbody>
					</table>
				</div>
				{!loading && !visible.length && (
					<div
						className="flex min-h-56 flex-col items-center justify-center gap-3 p-5 text-center text-muted"
						role={error ? "alert" : "status"}
					>
						<span className="rounded-md bg-accent-soft p-3 text-link">
							<NavIcon name={page} />
						</span>
						{error === 401 || error === 409 ? (
							<Link className="text-link" to="/">
								{ru ? "Войти и выбрать магазин" : "Kirish va do‘kon tanlash"} →
							</Link>
						) : error === 403 ? (
							ru ? (
								"Нет доступа"
							) : (
								"Ruxsat yo‘q"
							)
						) : noWarehouses ? (
							<>
								{ru
									? "Не удалось загрузить список складов"
									: "Omborlar ro‘yxati yuklanmadi"}
								<Button
									variant="secondary"
									size="sm"
									onClick={() => void warehouses.refetch()}
								>
									{ru ? "Повторить" : "Qayta urinish"}
								</Button>
							</>
						) : error ? (
							ru ? (
								"Не удалось загрузить данные"
							) : (
								"Ma’lumotlarni yuklab bo‘lmadi"
							)
						) : warehouse && !places?.length ? (
							ru ? (
								"Нет доступного склада"
							) : (
								"Siz uchun ochiq ombor yo‘q"
							)
						) : !ready ? (
							warehouse ? (
								ru ? (
									"Выберите склад"
								) : (
									"Omborni tanlang"
								)
							) : ru ? (
								"Выберите дату"
							) : (
								"Sanani tanlang"
							)
						) : (stock ? asked : query) || filter ? (
							ru ? (
								"Ничего не найдено"
							) : (
								"Natija topilmadi"
							)
						) : (
							t.empty
						)}
					</div>
				)}
				{(next || cursor) && (
					<div className="flex items-center justify-end gap-2 border-t border-divider px-4 py-3">
						<Button
							variant="secondary"
							disabled={!cursor || records.isPlaceholderData}
							onClick={() => {
								setHistory(history.slice(0, -1));
								setFilter("");
								if (!stock) setQuery("");
							}}
						>
							<ChevronLeft aria-hidden="true" size={16} />
							{ru ? "Назад" : "Oldingi"}
						</Button>
						{history.length + 1}
						<Button
							disabled={!next || records.isPlaceholderData}
							onClick={() => {
								setHistory([...history, next]);
								setFilter("");
								if (!stock) setQuery("");
							}}
						>
							{ru ? "Далее" : "Keyingi"}
							<ChevronRight aria-hidden="true" size={16} />
						</Button>
					</div>
				)}
			</section>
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
