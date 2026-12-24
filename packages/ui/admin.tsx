import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { buttonVariants } from "./button";
import { DayBars } from "./charts";
import { cn } from "./cn";
import { StatusBadge, toneOf } from "./components";
import { moneyText } from "./format";
import { NavIcon } from "./icons";
import { dateTime, Segments } from "./list";
import { KpiCard } from "./order";
import { OrderLink } from "./order-detail";
import type { Store } from "./session";
import { stockQuantity } from "./stock-dialog";
import { localized } from "./workspace";

const grid = "my-6 grid gap-4 sm:grid-cols-2 2xl:grid-cols-4";
export const groups = [
	[
		"Operatsiyalar",
		"Операции",
		["home", "orders", "products", "inventory", "reservations"],
	],
	["Xaridor", "Покупатель", ["customers", "addresses", "delivery"]],
	["Hisob", "Учёт", ["transactions", "refunds", "reports"]],
	["Biznes", "Бизнес", ["integrations", "settings", "plan"]],
] as const;
/** Pages with tabs of their own under "Sozlamalar". The menus show only the first one. */
export const settingsPages = ["settings", "staff", "payments", "design", "bot"];
/** Pages with tabs of their own under "Mahsulotlar". */
export const productPages = ["products", "categories"];
export const extra = {
	categories: ["Kategoriyalar", "Категории"],
	inventory: ["Ombor", "Склад"],
	reservations: ["Bronlar", "Брони"],
	customers: ["Mijozlar", "Клиенты"],
	addresses: ["Manzillar", "Адреса"],
	delivery: ["Yetkazish vazifalari", "Доставка"],
	transactions: ["Tranzaksiyalar", "Транзакции"],
	refunds: ["Refundlar", "Возвраты"],
	reports: ["Hisobotlar", "Отчёты"],
	design: ["Do‘kon dizayni", "Дизайн магазина"],
	bot: ["Telegram bot", "Telegram-бот"],
	payments: ["To‘lov usullari", "Способы оплаты"],
	staff: ["Xodimlar", "Сотрудники"],
	integrations: ["Integratsiyalar", "Интеграции"],
	settings: ["Sozlamalar", "Настройки"],
	plan: ["Tarif va limitlar", "Тариф и лимиты"],
	create: ["Yaratish", "Создать"],
	menu: ["Menyu", "Меню"],
	invite: ["Taklif", "Приглашение"],
	"sign-in": ["Kirish", "Вход"],
};
const needs: Record<string, string> = {
	orders: "order.read",
	products: "catalog.read",
	categories: "catalog.read",
	inventory: "inventory.read",
	reservations: "inventory.read",
	customers: "customer.read",
	addresses: "delivery.read",
	delivery: "delivery.read",
	transactions: "finance.read",
	refunds: "finance.read",
	reports: "report.read",
	design: "store.settings_update",
	bot: "store.settings_update",
	payments: "finance.settings",
	staff: "staff.manage",
	integrations: "store.settings_update",
	plan: "plan.manage",
};
/** Screens without a working API connection stay out of the menus. Their routes still open. */
const unfinished = new Set(["addresses", "refunds", "integrations", "plan"]);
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
export function PageTabs({
	pages,
	className,
	ru,
	permissions,
	waiting,
}: {
	/** The first page names the whole group. */
	pages: string[];
	className?: string;
	ru: boolean;
	permissions?: string[];
	/** Hides the tabs until the permissions are known, so they do not move. */
	waiting: boolean;
}) {
	const tabs = pages.filter((key) => canOpen(key, permissions));
	// An employee without the other pages needs no tabs.
	if (tabs.length < 2) return null;
	const name = (key: string) =>
		(key === "products"
			? ["Mahsulotlar", "Товары"]
			: extra[key as keyof typeof extra])[ru ? 1 : 0];
	return (
		<nav
			aria-label={name(pages[0])}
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
					{key === "settings" ? (ru ? "Магазины" : "Do‘konlar") : name(key)}
				</Link>
			))}
		</nav>
	);
}
export function Menu({
	ru,
	t,
	permissions,
	home = true,
}: {
	ru: boolean;
	t: Record<string, string>;
	permissions?: string[];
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
						(key) => (home || key !== "home") && canOpen(key, permissions),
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
								to={key === "home" ? "/" : "/" + key}
								className="flex items-center gap-3 rounded-sm px-2 py-2.5 text-link no-underline hover:bg-accent-soft"
							>
								<NavIcon name={key} />
								{t[key] ?? extra[key as keyof typeof extra][ru ? 1 : 0]}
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
	handover: ["Savdo", "Продажи"],
	receipt: ["Tushum", "Поступления"],
	new: ["Yangi buyurtmalar", "Новые заказы"],
	due: ["To‘lanmagan qoldiq", "Задолженность"],
	low: ["Kam qoldiq (≤ 1)", "Мало на складе (≤ 1)"],
};
type Key = keyof typeof metrics;
type Item = {
	Kind: Key;
	ID: string;
	Value: string;
	Day: number;
	OrderID?: string;
	ProductID?: string;
	Name?: string;
	Unit?: string;
	Warehouse?: string;
	Total?: string;
	Created?: string | null;
	Customer?: string;
};
type TrendDay = {
	day: string;
	sales_minor: string;
	receipts_minor: string;
	orders: number;
};
export type Snapshot = {
	items: Item[];
	/** The last 60 days, oldest first. */
	trend?: TrendDay[];
	orders: boolean;
	finance: boolean;
	stock: boolean;
	currency: string;
	actions: Record<string, string>;
};
/** Rows of a list on the first screen. The page behind its link has all of them. */
const shownRows = 5;
const actions = [
	["order.create", "orders", "Buyurtma", "Заказ"],
	["catalog.write", "products", "Mahsulot", "Товар"],
	["order.create", "customers", "Mijoz", "Клиент"],
	["finance.record", "transactions", "Kirim", "Приход"],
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
			? BigInt(row.orders)
			: BigInt(key === "receipt" ? row.receipts_minor : row.sales_minor);
	/** The value of the period, or of the one before it. */
	function amount(key: Key, before = false) {
		if (key === "due") return sum(rows(key).map((row) => row.Value));
		if (days === 1) {
			const found = rows(key, before ? 1 : 0);
			return key === "new"
				? BigInt(found.length)
				: sum(found.map((row) => row.Value));
		}
		return trend
			.slice(-days * (before ? 2 : 1), before ? -days : undefined)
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
	function order(id: string, status?: string) {
		if (!data.orders) return <strong>#{id.slice(-8)}</strong>;
		return (
			<OrderLink
				id={id}
				path={orders}
				ru={ru}
				status={status}
				editable={!!data.actions["order.update"]}
				payable={!!data.actions["finance.record"]}
			/>
		);
	}
	const tasks = rows("tasks");
	const low = rows("low");
	const detailed = keys.includes(filter);
	const now = amount(filter);
	const last = amount(filter, true);
	const peak = now > last ? now : last;
	const list = rows(filter);
	return (
		<section className="grid gap-4">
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
			{(data.orders || data.stock) && (
				<div className="grid items-start gap-4 lg:auto-cols-fr lg:grid-flow-col">
					{data.orders && (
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
											{ru ? "Заказ" : "Buyurtma"}{" "}
											{order(row.OrderID ?? row.ID, row.Value)}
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
			{detailed && (
				<div className="grid items-start gap-4 lg:auto-cols-fr lg:grid-flow-col">
					{filter !== "due" && (days > 1 || peak > 0n) && (
						<figure className="m-0 grid min-w-0 gap-4 rounded-md border border-divider bg-panel p-4 shadow-card">
							<figcaption className="type-heading text-ink">
								{metrics[filter][i]}
							</figcaption>
							{days > 1 ? (
								<DayBars
									ru={ru}
									label={metrics[filter][i]}
									bars={trend.slice(-days).map((row) => ({
										day: row.day,
										value: dayValue(filter, row),
									}))}
									format={(value) => total(filter, value)}
								/>
							) : (
								[
									[ru ? "Сегодня" : "Bugun", now, "bg-accent"] as const,
									[previous, last, "bg-muted/55"] as const,
								].map(([label, value, color]) => (
									<div key={label}>
										<div className="mb-2 flex flex-wrap justify-between gap-2 type-small">
											<span className="text-muted">{label}</span>
											<strong className="tabular-nums">
												{total(filter, value)}
											</strong>
										</div>
										<div
											aria-hidden="true"
											className="h-2.5 overflow-hidden rounded-full bg-panel-sunken"
										>
											<div
												className={"h-full rounded-full " + color}
												style={{
													width:
														Math.max(0, Number((value * 1000n) / peak) / 10) +
														"%",
												}}
											/>
										</div>
									</div>
								))
							)}
						</figure>
					)}
					{(filter === "due" || days === 1) && (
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
														{ru ? "Заказ" : "Buyurtma"} {order(row.OrderID)}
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
