import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { buttonVariants } from "./button";
import { cn } from "./cn";
import { StatusBadge, toneOf } from "./components";
import { DashboardTrend, type TrendDay } from "./dashboard-trend";
import { moneyText, orderNumber } from "./format";
import { NavIcon } from "./icons";
import { dateTime, Segments } from "./list";
import { KpiCard } from "./order";
import { OrderLink } from "./order-detail";
import type { Store } from "./session";
import { stockQuantity } from "./stock-dialog";
import { localized } from "./workspace";

const grid = "my-6 grid gap-4 sm:grid-cols-2 2xl:grid-cols-4";
export const groups = [
	["Savdo", "Продажи", ["home", "orders", "products", "messages", "customers"]],
	["Boshqaruv", "Управление", ["transactions", "settings"]],
] as const;
/** Pages with tabs of their own under "Sozlamalar". The menus show only the first one. */
export const settingsPages = [
	"settings",
	"staff",
	"sales",
	"terms",
	"payments",
	"design",
	"bot",
	"plan",
];
/** Pages with tabs of their own under "Mahsulotlar". */
export const productPages = [
	"products",
	"categories",
	"inventory",
	"reservations",
];
export const orderPages = ["orders", "delivery"];
export const financePages = ["transactions", "reports"];
export function pageGroup(key: string): string[] {
	return (
		[productPages, orderPages, financePages, settingsPages].find((p) =>
			p.includes(key),
		) ?? [key]
	);
}
export function visibleMenuPage(
	key: string,
	permissions?: string[],
	hidden?: string[],
) {
	return pageGroup(key).find((page) => inMenu(page, permissions, hidden));
}
export function menuName(key: string, t: Record<string, string>, ru: boolean) {
	return key === "transactions"
		? ru
			? "Финансы"
			: "Moliya"
		: (t[key] ?? extra[key as keyof typeof extra]?.[ru ? 1 : 0] ?? key);
}
export const extra = {
	orders: ["Buyurtmalar", "Заказы"],
	categories: ["Kategoriyalar", "Категории"],
	inventory: ["Ombor", "Склад"],
	reservations: ["Band qilingan", "Забронировано"],
	messages: ["Xabarlar", "Сообщения"],
	customers: ["Mijozlar", "Клиенты"],
	addresses: ["Manzillar", "Адреса"],
	delivery: ["Yetkazish vazifalari", "Доставка"],
	transactions: ["Pul harakati", "Движение денег"],
	refunds: ["Pul qaytarish", "Возврат денег"],
	reports: ["Hisobotlar", "Отчёты"],
	design: ["Do‘kon dizayni", "Дизайн магазина"],
	bot: ["Telegram bot", "Telegram-бот"],
	sales: ["Savdo holati", "Состояние продаж"],
	terms: ["Savdo shartlari", "Условия продажи"],
	payments: ["To‘lov usullari", "Способы оплаты"],
	staff: ["Xodimlar", "Сотрудники"],
	integrations: ["Integratsiyalar", "Интеграции"],
	settings: ["Sozlamalar", "Настройки"],
	plan: ["Tarif", "Тариф"],
	create: ["Yaratish", "Создать"],
	menu: ["Menyu", "Меню"],
	open: ["Do‘kon ochish", "Открыть магазин"],
	invite: ["Taklif", "Приглашение"],
	"sign-in": ["Kirish", "Вход"],
};
const needs: Record<string, string> = {
	orders: "order.read",
	products: "catalog.read",
	categories: "catalog.read",
	inventory: "inventory.read",
	reservations: "inventory.read",
	messages: "chat.read",
	customers: "customer.read",
	addresses: "delivery.read",
	delivery: "delivery.read",
	transactions: "finance.read",
	refunds: "finance.read",
	reports: "report.read",
	design: "store.settings_update",
	bot: "store.settings_update",
	sales: "store.settings_update",
	terms: "store.settings_update",
	payments: "finance.settings",
	staff: "staff.manage",
	integrations: "store.settings_update",
};
/** Screens without a working API connection stay out of the menus. Their routes still open. */
const unfinished = new Set(["addresses", "refunds", "integrations"]);
/** Hides screens only. The API checks every request. Unknown permissions show all screens. */
export function canOpen(key: string, permissions?: string[]) {
	if (unfinished.has(key)) return false;
	if (!permissions) return true;
	if (key === "create")
		return actions.some(
			([permission, path]) =>
				!unfinished.has(path) && permissions.includes(permission),
		);
	return !needs[key] || permissions.includes(needs[key]);
}
/** The menus leave out what the owner hid. The pages still open. */
export const inMenu = (
	key: string,
	permissions?: string[],
	hidden?: string[],
) => canOpen(key, permissions) && !hidden?.includes(key);
export function PageTabs({
	pages,
	className,
	ru,
	permissions,
	hidden,
	waiting,
}: {
	/** The first page names the whole group. */
	pages: string[];
	className?: string;
	ru: boolean;
	permissions?: string[];
	hidden?: string[];
	/** Hides the tabs until the permissions are known, so they do not move. */
	waiting: boolean;
}) {
	const tabs = pages.filter((key) => inMenu(key, permissions, hidden));
	// An employee without the other pages needs no tabs.
	if (tabs.length < 2) return null;
	const name = (key: string) =>
		(key === "products"
			? ["Mahsulotlar", "Товары"]
			: extra[key as keyof typeof extra])[ru ? 1 : 0];
	return (
		<nav
			aria-label={
				pages === financePages ? (ru ? "Финансы" : "Moliya") : name(pages[0])
			}
			className={cn(
				"mb-4 flex gap-1 overflow-x-auto border-b border-divider",
				waiting && "invisible",
				className,
			)}
		>
			{tabs.map((key) => (
				<Link
					key={key}
					to={"/" + key}
					className="flex min-h-(--size-tap) shrink-0 items-center border-b-2 border-transparent px-3 type-small font-semibold text-muted no-underline hover:text-ink aria-[current=page]:border-link aria-[current=page]:text-link"
				>
					{key === "settings" ? (ru ? "Магазин" : "Do‘kon") : name(key)}
				</Link>
			))}
		</nav>
	);
}
export function Menu({
	ru,
	t,
	permissions,
	hidden,
	home = true,
}: {
	ru: boolean;
	t: Record<string, string>;
	permissions?: string[];
	hidden?: string[];
	/** The main page shows this menu without a link to itself. */
	home?: boolean;
}) {
	const visible = groups
		.map(
			([uz, rus, keys]) =>
				[
					uz,
					rus,
					keys.filter(
						(key) =>
							(home || key !== "home") &&
							!!visibleMenuPage(key, permissions, hidden),
					),
				] as const,
		)
		.filter(([, , keys]) => keys.length);
	return (
		<section className={grid}>
			{visible.map(([uz, rus, keys]) => (
				<div
					key={uz}
					className="flex flex-col gap-1 rounded-md border border-divider bg-panel shadow-card p-4"
				>
					<strong className="mb-1 type-caption text-muted uppercase">
						{ru ? rus : uz}
					</strong>
					{keys.map((key) => (
						<div key={key}>
							<Link
								to={
									key === "home"
										? "/"
										: "/" + visibleMenuPage(key, permissions, hidden)
								}
								className="flex items-center gap-3 rounded-sm px-2 py-2.5 text-link no-underline hover:bg-accent-soft"
							>
								<NavIcon name={key} />
								{menuName(
									key === "orders" &&
										visibleMenuPage(key, permissions, hidden) === "delivery"
										? "delivery"
										: key,
									t,
									ru,
								)}
							</Link>
						</div>
					))}
				</div>
			))}
		</section>
	);
}
const metrics = {
	tasks: ["E’tibor talab qiladi", "Требуют внимания"],
	review: [
		"To‘lov yoki qoldiqni tekshirish kerak",
		"Проверьте оплату или остаток",
	],
	handover: ["Savdo", "Продажи"],
	receipt: ["Qabul qilingan to‘lovlar", "Полученные оплаты"],
	new: ["Yangi buyurtmalar", "Новые заказы"],
	due: ["Hali to‘lanmagan", "Ещё не оплачено"],
	low: ["Kam qoldiq (≤ 1)", "Мало на складе (≤ 1)"],
};
type Key = keyof typeof metrics;
type Item = {
	Kind: Key;
	ID: string;
	Value: string;
	Day: number;
	OrderID?: string;
	OrderNumber?: number;
	ProductID?: string;
	Name?: string;
	Unit?: string;
	Warehouse?: string;
	Total?: string;
	Created?: string | null;
	Customer?: string;
};
type WorkItem = {
	kind: string;
	id: string;
	order_id: string;
	order_number?: number | null;
	due: string;
	count: number;
};
const workKinds: Record<string, [string, string, string, string, string]> = {
	hold_overdue: [
		"Band qilish vaqti tugagan",
		"Время бронирования закончилось",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	pickup_overdue: [
		"Olib ketish kechikdi",
		"Просрочена выдача",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	production_review: [
		"Tayyor mahsulotni tekshirish",
		"Проверить готовность",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	receipt: [
		"Chekni tekshirish",
		"Проверить чек",
		"Pul harakati",
		"Движение денег",
		"/transactions",
	],
	retry: [
		"Qayta to‘lov muddati",
		"Срок повторной оплаты",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	uncertain: [
		"To‘lov yoki qoldiqni tekshirish",
		"Проверить оплату или остаток",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	refund: [
		"Pulni qaytarish",
		"Вернуть деньги",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	return_stock: [
		"Mahsulotni omborga qabul qilish",
		"Принять товар на склад",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	cash_settle: [
		"Kuryerdan naqd qabul qilish",
		"Принять наличные у курьера",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	confirm: [
		"Buyurtmani tasdiqlash",
		"Подтвердить заказ",
		"Buyurtmalar",
		"Заказы",
		"/orders?status=pending",
	],
	prepare: [
		"Buyurtmani tayyorlash",
		"Подготовить заказ",
		"Buyurtmalar",
		"Заказы",
		"/orders",
	],
	pickup: [
		"Olib ketishga tayyor",
		"Готов к выдаче",
		"Buyurtmalar",
		"Заказы",
		"/orders?status=ready",
	],
	delivery: [
		"Yetkazish",
		"Доставка",
		"Yetkazish vazifalari",
		"Доставка",
		"/delivery",
	],
	finish: [
		"Topshirilgan buyurtmani yakunlash",
		"Завершить выданный заказ",
		"Buyurtmalar",
		"Заказы",
		"/orders?status=ready",
	],
	inquiry: [
		"Yangi savol",
		"Новый вопрос",
		"Xabarlar",
		"Сообщения",
		"/messages",
	],
	chat: [
		"O‘qilmagan xabarlar",
		"Непрочитанные сообщения",
		"Xabarlar",
		"Сообщения",
		"/messages",
	],
	courier: [
		"Mening yetkazishlarim",
		"Мои доставки",
		"Yetkazish vazifalari",
		"Доставки",
		"/delivery",
	],
};
function WorkQueue({
	work,
	ru,
	store,
	actions,
}: {
	work: WorkItem[];
	ru: boolean;
	store: Store;
	actions: Record<string, string>;
}) {
	const [selected, setSelected] = useState("");
	const i = ru ? 1 : 0;
	const kinds = Object.keys(workKinds).filter((k) =>
		work.some((row) => row.kind === k),
	);
	const current = kinds.includes(selected) ? selected : kinds[0];
	const rows = work.filter((row) => row.kind === current);
	return (
		<section className="grid min-w-0 gap-3 rounded-md border border-divider bg-panel p-4 shadow-card">
			<h2 className="m-0 type-heading">
				{ru ? "Задачи на сегодня" : "Bugungi ishlar"}
			</h2>
			{kinds.length === 0 ? (
				<p className="m-0 type-small text-muted">
					{ru ? "Нет открытых задач." : "Ochiq vazifalar yo‘q."}
				</p>
			) : (
				<>
					<fieldset className="m-0 grid min-w-0 grid-cols-2 gap-2 border-0 p-0 sm:flex sm:flex-wrap">
						<legend className="sr-only">
							{ru ? "Тип задач" : "Vazifa turi"}
						</legend>
						{kinds.map((k) => (
							<button
								key={k}
								type="button"
								aria-pressed={k === current}
								onClick={() => setSelected(k)}
								className={cn(
									"flex min-h-10 min-w-0 max-w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-start type-small sm:px-2.5",
									k === current
										? "border-link bg-accent-soft text-link"
										: "border-divider text-ink",
								)}
							>
								<span className="min-w-0 break-words">{workKinds[k][i]}</span>
								<strong className="shrink-0 tabular-nums">
									{work.find((r) => r.kind === k)?.count ?? 0}
								</strong>
							</button>
						))}
					</fieldset>
					<ul className="m-0 grid list-none gap-1 p-0" aria-live="polite">
						{rows.map((row) => (
							<li
								key={row.kind + row.id}
								className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-sm bg-panel-sunken px-3 py-2"
							>
								<div className="grid min-w-0 gap-0.5">
									<strong className="type-body-strong">
										{workKinds[row.kind][i]}
									</strong>
									<span className="type-small text-muted">
										{row.kind === "hold_overdue" ||
										row.kind === "pickup_overdue"
											? ru
												? "Срок: "
												: "Muddat: "
											: ""}
										{dateTime(row.due)}
									</span>
								</div>
								{row.kind === "receipt" ? (
									<Link
										to="/transactions"
										search={{ receipt_order: row.order_id }}
										className="text-link type-small font-semibold"
									>
										{ru ? "Проверить" : "Tekshirish"}{" "}
										{orderNumber(row.order_number, row.order_id)}
									</Link>
								) : row.order_id && actions["order.read"] ? (
									<OrderLink
										id={row.order_id}
										number={row.order_number}
										path={
											"stores/" + encodeURIComponent(store.store_id) + "/orders"
										}
										ru={ru}
										editable={!!actions["order.update"]}
										payable={!!actions["finance.record"]}
									/>
								) : (
									<Link
										to={workKinds[row.kind][4]}
										search={
											row.kind === "chat" || row.kind === "inquiry"
												? { chat: row.id }
												: undefined
										}
										className="text-link type-small font-semibold"
									>
										{ru ? "Открыть" : "Ochish"}
									</Link>
								)}
							</li>
						))}
					</ul>
					{current && rows[0]?.count > rows.length && (
						<p className="m-0 type-small text-muted">
							{ru
								? `Показано ${rows.length} из ${rows[0].count}`
								: `${rows[0].count} tadan ${rows.length} tasi ko‘rsatilmoqda`}
						</p>
					)}
					{current && (
						<Link
							className="justify-self-end text-link type-small"
							to={workKinds[current][4]}
						>
							{ru ? workKinds[current][3] : workKinds[current][2]} →
						</Link>
					)}
				</>
			)}
		</section>
	);
}
export type Snapshot = {
	has_orders?: boolean;
	items: Item[];
	work?: WorkItem[];
	orders: boolean;
	finance: boolean;
	stock: boolean;
	currency: string;
	/** The last 30 days, newest first. */
	trend?: TrendDay[];
	/** The 30 days before them. */
	trend_before?: TrendDay[];
	actions: Record<string, string>;
};
/** Rows of a list on the first screen. The page behind its link has all of them. */
const shownRows = 5;
const actions = [
	["order.create", "orders", "Buyurtma", "Заказ"],
	["catalog.write", "products", "Mahsulot", "Товар"],
	["order.create", "customers", "Mijoz", "Клиент"],
	["finance.record", "transactions", "Kirim", "Поступление"],
	["finance.record", "transactions", "Xarajat", "Расход"],
] as const;
export function Overview({
	data,
	ru,
	store,
	create,
}: {
	data: Snapshot;
	ru: boolean;
	store: Store;
	create: boolean;
}) {
	const [filter, setFilter] = useState<Key>(data.finance ? "handover" : "new");
	const [period, setPeriod] = useState<"1" | "7" | "30">("1");
	if (create) {
		const allowed = actions.filter(
			([permission, path]) => data.actions[permission] && canOpen(path),
		);
		return (
			<section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
				{allowed.length
					? allowed.map(([, path, uz, rus]) => (
							<a
								key={uz}
								href={
									import.meta.env.BASE_URL +
									(path === "products"
										? "products/new"
										: path + "?create=" + encodeURIComponent(uz))
								}
								className={
									buttonVariants({ variant: "secondary" }) +
									" min-h-24 border-divider hover:bg-accent-soft"
								}
							>
								<NavIcon name={path} />
								{ru ? rus : uz}
							</a>
						))
					: ru
						? "Нет доступа"
						: "Ruxsat yo‘q"}
			</section>
		);
	}
	const i = ru ? 1 : 0;
	const days = Number(period);
	const trend = data.trend ?? [];
	const history = [...trend, ...(data.trend_before ?? [])];
	const hasTrend = trend.some(
		(d) =>
			(data.finance &&
				(BigInt(d.sales_minor ?? "0") !== 0n ||
					BigInt(d.receipts_minor ?? "0") !== 0n)) ||
			(data.orders && BigInt(d.orders ?? "0") !== 0n),
	);
	const keys = (
		[
			["handover", data.finance],
			["receipt", data.finance],
			["new", data.orders],
			["due", data.orders && data.finance],
		] as [Key, boolean][]
	)
		.filter(([, seen]) => seen)
		.map(([key]) => key);
	const rows = (key: Key, day = 0) =>
		data.items.filter((row) => row.Kind === key && row.Day === day);
	const sum = (values: string[]) =>
		values.reduce((total, value) => total + BigInt(value), 0n);
	const dayValue = (key: Key, row: TrendDay) =>
		key === "new"
			? BigInt(row.orders ?? "0")
			: BigInt(
					(key === "receipt" ? row.receipts_minor : row.sales_minor) ?? "0",
				);
	/** The value of the period, or of the one before it. */
	function amount(key: Key, before = false) {
		if (key === "due") return sum(rows(key).map((row) => row.Value));
		if (days === 1) {
			const found = rows(key, before ? 1 : 0);
			return key === "new"
				? BigInt(found.length)
				: sum(found.map((row) => row.Value));
		}
		return history
			.slice(before ? days : 0, before ? days * 2 : days)
			.reduce((total, row) => total + dayValue(key, row), 0n);
	}
	const currency =
		data.currency === "UZS" ? (ru ? "сум" : "so‘m") : data.currency;
	const figure = (key: Key, value: bigint) =>
		key === "new" ? String(value) : moneyText(String(value));
	const total = (key: Key, value: bigint) =>
		figure(key, value) + (key === "new" ? "" : " " + currency);
	const previous =
		days === 1
			? ru
				? "Вчера"
				: "Kecha"
			: ru
				? `Прошлые ${days} дней`
				: `Oldingi ${days} kun`;
	const orders = `stores/${encodeURIComponent(store.store_id)}/orders`;
	function order(row: Item, status?: string) {
		const id = row.OrderID ?? row.ID;
		if (!data.orders)
			return <strong>{orderNumber(row.OrderNumber, id)}</strong>;
		return (
			<OrderLink
				id={id}
				number={row.OrderNumber}
				path={orders}
				ru={ru}
				status={status}
				editable={!!data.actions["order.update"]}
				payable={!!data.actions["finance.record"]}
			/>
		);
	}
	const tasks = rows("tasks");
	const reviews = rows("review");
	const low = rows("low");
	// The rows cover two days, so a longer period has only its totals.
	const detail = keys.includes(filter) && (filter === "due" || days === 1);
	const list = rows(filter);
	return (
		<section className="grid gap-4">
			{data.work && (
				<WorkQueue
					work={data.work}
					ru={ru}
					store={store}
					actions={data.actions}
				/>
			)}
			{trend.length > 1 && keys.length > 0 && (
				<div>
					<Segments
						label={ru ? "Период" : "Davr"}
						value={period}
						onChange={setPeriod}
						items={[
							{ key: "1", label: ru ? "Сегодня" : "Bugun" },
							{ key: "7", label: ru ? "7 дней" : "7 kun" },
							{ key: "30", label: ru ? "30 дней" : "30 kun" },
						]}
					/>
				</div>
			)}
			{keys.length > 0 && (
				<div className="grid grid-cols-2 gap-3 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none xl:gap-4">
					{keys.map((key) => (
						<KpiCard
							key={key}
							icon={<NavIcon name={key} />}
							label={metrics[key][i]}
							value={figure(key, amount(key))}
							unit={key === "new" ? undefined : currency}
							pressed={filter === key}
							onOpen={() => setFilter(key)}
							delta={
								key === "due"
									? ru
										? "Сейчас"
										: "Hozir"
									: `${previous} · ${total(key, amount(key, true))}`
							}
						/>
					))}
				</div>
			)}
			{trend[0] &&
				(trend[0].inquiries !== undefined ||
					trend[0].net_receipts_minor !== undefined) && (
					<section className="grid grid-cols-2 gap-3 rounded-md border border-divider bg-panel p-4 sm:grid-cols-4">
						{(
							[
								["inquiries", ru ? "Вопросы" : "Savollar", false, data.orders],
								[
									"order_value_minor",
									ru ? "Сумма заказов" : "Buyurtmalar summasi",
									true,
									data.orders,
								],
								[
									"payment_count",
									ru ? "Количество оплат" : "To‘lovlar soni",
									false,
									data.finance,
								],
								[
									"net_receipts_minor",
									ru
										? "Получено за вычетом возвратов"
										: "Qaytarilgan puldan keyin qolgani",
									true,
									data.finance,
								],
							] as const
						)
							.filter(([key, , , show]) => show && trend[0][key] !== undefined)
							.map(([key, label, money]) => {
								const value = sum(
									trend.slice(0, days).map((d) => d[key] ?? "0"),
								);
								return (
									<div key={key} className="grid min-w-0 gap-1">
										<span className="type-small text-muted">{label}</span>
										<strong className="type-heading break-words tabular-nums">
											{money
												? moneyText(String(value)) + " " + currency
												: String(value)}
										</strong>
									</div>
								);
							})}
					</section>
				)}
			{!data.work && data.orders && data.finance && reviews.length > 0 && (
				<Shortlist
					title={metrics.review[i]}
					count={reviews.length}
					empty=""
					all="/orders"
					ru={ru}
				>
					{reviews.slice(0, shownRows).map((row) => (
						<li key={row.ID} className={shortRow}>
							<span className="grid min-w-0 gap-1">
								<span>
									{ru ? "Заказ" : "Buyurtma"} {order(row, row.Value)}
								</span>
								{row.Customer && (
									<span className="type-small text-muted">{row.Customer}</span>
								)}
							</span>
							<span className="grid shrink-0 justify-items-end gap-1">
								<StatusBadge tone="warning">
									{ru ? "Нужна проверка" : "Tekshirish kerak"}
								</StatusBadge>
								{BigInt(row.Total ?? "0") > 0n && (
									<span className="type-small tabular-nums">
										{ru ? "К возврату: " : "Qaytarilishi kerak: "}
										{moneyText(row.Total ?? "0")} {currency}
									</span>
								)}
							</span>
						</li>
					))}
				</Shortlist>
			)}
			{(data.orders || data.stock) && (
				<div className="grid items-start gap-4 lg:auto-cols-fr lg:grid-flow-col">
					{!data.work && data.orders && (
						<Shortlist
							title={metrics.tasks[i]}
							count={tasks.length}
							empty={
								ru ? "Все заказы обработаны" : "Hamma buyurtma ko‘rib chiqilgan"
							}
							all="/orders?status=pending"
							ru={ru}
						>
							{tasks.slice(0, shownRows).map((row) => (
								<li key={row.ID} className={shortRow}>
									<span className="grid min-w-0 gap-0.5">
										<span>
											{ru ? "Заказ" : "Buyurtma"} {order(row, row.Value)}
										</span>
										{(row.Customer || row.Created) && (
											<span className="type-small text-muted [overflow-wrap:anywhere]">
												{[row.Customer, row.Created && dateTime(row.Created)]
													.filter(Boolean)
													.join(" · ")}
											</span>
										)}
									</span>
									<span className="grid shrink-0 justify-items-end gap-1">
										<StatusBadge tone={toneOf(row.Value)}>
											{localized(row.Value, ru)}
										</StatusBadge>
										{row.Total && (
											<span className="type-small tabular-nums">
												{moneyText(row.Total)} {currency}
											</span>
										)}
									</span>
								</li>
							))}
						</Shortlist>
					)}
					{data.stock && (
						<Shortlist
							title={metrics.low[i]}
							count={low.length}
							empty={ru ? "Остатков достаточно" : "Qoldiq yetarli"}
							all="/inventory?stock=low"
							ru={ru}
						>
							{low.slice(0, shownRows).map((row) => {
								const name = row.Name || (ru ? "Товар" : "Mahsulot");
								return (
									<li key={row.ID} className={shortRow}>
										<span className="grid min-w-0 gap-0.5">
											{row.ProductID && data.actions["catalog.read"] ? (
												<Link
													to={"/products/" + encodeURIComponent(row.ProductID)}
													className="font-semibold break-words text-link underline-offset-4 hover:underline"
												>
													{name}
												</Link>
											) : (
												<span className="font-semibold break-words">
													{name}
												</span>
											)}
											{row.Warehouse && (
												<span className="type-small text-muted">
													{row.Warehouse}
												</span>
											)}
										</span>
										<span className="shrink-0 tabular-nums">
											{stockQuantity(row.Value, row.Unit, ru)}
										</span>
									</li>
								);
							})}
						</Shortlist>
					)}
				</div>
			)}
			{(hasTrend || detail) && (
				<div
					className={cn(
						"grid min-w-0 items-start gap-4",
						trend.length > 0 &&
							detail &&
							"xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]",
					)}
				>
					{hasTrend && (
						<DashboardTrend
							trend={trend}
							finance={data.finance}
							orders={data.orders}
							ru={ru}
							currency={currency}
						/>
					)}
					{detail && (
						<section
							aria-live="polite"
							className="min-w-0 rounded-md border border-divider bg-panel p-4 shadow-card"
						>
							<h2 className="m-0 mb-2 type-heading text-ink">
								{metrics[filter][i]}
								{filter !== "due" && (
									<span className="type-small font-normal text-muted">
										{ru ? " · сегодня" : " · bugun"}
									</span>
								)}
							</h2>
							{list.length ? (
								<ul className="m-0 max-h-96 list-none overflow-y-auto p-0 type-table">
									{list.map((row) => (
										<li key={row.ID} className={shortRow}>
											<span>
												{row.OrderID ? (
													<>
														{ru ? "Заказ" : "Buyurtma"} {order(row)}
													</>
												) : (
													metrics[row.Kind][i]
												)}
											</span>
											{/* Each row of the new orders is one order, so a figure says nothing. */}
											{filter !== "new" && (
												<span className="shrink-0 tabular-nums">
													{moneyText(row.Value)} {currency}
												</span>
											)}
										</li>
									))}
								</ul>
							) : (
								<p className="m-0 text-muted">
									{ru ? "Нет данных" : "Natija yo‘q"}
								</p>
							)}
						</section>
					)}
				</div>
			)}
		</section>
	);
}
const shortRow =
	"flex items-center justify-between gap-4 border-t border-divider py-3 first:border-t-0";
/** The first rows of a list with a link to the page of the whole list. */
function Shortlist({
	title,
	count,
	empty,
	all,
	ru,
	children,
}: {
	title: string;
	count: number;
	empty: string;
	all: string;
	ru: boolean;
	children: ReactNode;
}) {
	return (
		<section className="min-w-0 rounded-md border border-divider bg-panel p-4 shadow-card">
			<div className="flex items-center justify-between gap-3">
				<h2 className="m-0 type-heading text-ink">
					{title}
					{count > 0 && (
						<span className="ms-2 rounded-xs bg-neutral-soft px-1.5 py-0.5 type-small text-muted tabular-nums">
							{count}
						</span>
					)}
				</h2>
				{count > shownRows && (
					<a
						href={import.meta.env.BASE_URL + all.slice(1)}
						className="shrink-0 type-small font-semibold text-link"
					>
						{ru ? "Все" : "Barchasi"} →
					</a>
				)}
			</div>
			{count ? (
				<ul className="m-0 mt-1 list-none p-0 type-table">{children}</ul>
			) : (
				<p className="m-0 mt-2 text-muted">{empty}</p>
			)}
		</section>
	);
}
