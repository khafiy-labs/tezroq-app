import { NavIcon } from "./icons";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { buttonVariants } from "./button";
import { cn } from "./cn";
import { KpiCard } from "./order";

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
export const settingsPages = ["settings", "staff", "design"];
export const extra = {
	inventory: ["Ombor", "Склад"],
	reservations: ["Bronlar", "Брони"],
	customers: ["Mijozlar", "Клиенты"],
	addresses: ["Manzillar", "Адреса"],
	delivery: ["Yetkazish vazifalari", "Доставка"],
	transactions: ["Tranzaksiyalar", "Транзакции"],
	refunds: ["Refundlar", "Возвраты"],
	reports: ["Hisobotlar", "Отчёты"],
	design: ["Do‘kon dizayni", "Дизайн магазина"],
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
	inventory: "inventory.read",
	reservations: "inventory.read",
	customers: "customer.read",
	addresses: "delivery.read",
	delivery: "delivery.read",
	transactions: "finance.read",
	refunds: "finance.read",
	reports: "report.read",
	design: "store.settings_update",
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
export function SettingsTabs({
	ru,
	permissions,
	waiting,
}: {
	ru: boolean;
	permissions?: string[];
	/** Hides the tabs until the permissions are known, so they do not move. */
	waiting: boolean;
}) {
	const tabs = settingsPages.filter((key) => canOpen(key, permissions));
	// An employee without the other pages needs no tabs.
	if (tabs.length < 2) return null;
	const [uz, rus] = extra.settings;
	return (
		<nav
			aria-label={ru ? rus : uz}
			className={cn(
				"mb-4 flex gap-1 overflow-x-auto border-b border-divider",
				waiting && "invisible",
			)}
		>
			{tabs.map((key) => (
				<Link
					key={key}
					to={"/" + key}
					className="flex min-h-(--size-tap) shrink-0 items-center border-b-2 border-transparent px-3 type-small font-semibold text-muted no-underline hover:text-ink aria-[current=page]:border-link aria-[current=page]:text-link"
				>
					{key === "settings"
						? ru
							? "Магазины"
							: "Do‘konlar"
						: extra[key as keyof typeof extra][ru ? 1 : 0]}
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
	tasks: ["Vazifalar", "Задачи"],
	handover: ["Savdo", "Продажи"],
	receipt: ["Tushum", "Поступления"],
	new: ["Yangi buyurtmalar", "Новые заказы"],
	due: ["To‘lanmagan qoldiq", "Задолженность"],
	low: ["Kam qoldiq (≤ 1)", "Мало на складе (≤ 1)"],
};
type Key = keyof typeof metrics;
export type Snapshot = {
	items: { Kind: Key; ID: string; Value: string; Day: number }[];
	orders: boolean;
	finance: boolean;
	stock: boolean;
	currency: string;
	actions: Record<string, string>;
};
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
	create,
}: {
	data: Snapshot;
	ru: boolean;
	create: boolean;
}) {
	const [filter, setFilter] = useState<Key>(
		data.orders ? "tasks" : data.finance ? "handover" : "low",
	);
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
	const visible = {
		tasks: data.orders,
		new: data.orders,
		handover: data.finance,
		receipt: data.finance,
		due: data.orders && data.finance,
		low: data.stock,
	};
	const keys = (
		["handover", "receipt", "new", "due", "tasks", "low"] as Key[]
	).filter((k) => visible[k]);
	const rows = (key: Key, day = 0) =>
		data.items.filter((row) => row.Kind === key && row.Day === day);
	function amount(key: Key, day: number) {
		return rows(key, day).reduce((sum, row) => sum + BigInt(row.Value), 0n);
	}
	const isCount = (key: Key) => ["tasks", "new", "low"].includes(key);
	function metric(key: Key, day = 0) {
		return isCount(key)
			? rows(key, day).length
			: amount(key, day)
					.toLocaleString(ru ? "ru" : "uz")
					.replaceAll(",", " ");
	}
	function total(key: Key, day = 0) {
		return isCount(key)
			? metric(key, day)
			: metric(key, day) + " " + data.currency;
	}
	const sales = data.finance
		? [amount("handover", 0), amount("handover", 1)]
		: [];
	const peak = sales.reduce((max, value) => (value > max ? value : max), 0n);
	const i = ru ? 1 : 0;
	return (
		<section>
			<p className="mt-2 mb-0 type-small text-muted">
				{ru
					? "Сегодня и вчера · текущие задачи, долг и склад"
					: "Bugun va kecha · joriy vazifalar, qarz va ombor"}
			</p>
			<div className="my-4 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:gap-4">
				{keys.map((key) => (
					<KpiCard
						key={key}
						icon={<NavIcon name={key} />}
						label={metrics[key][i]}
						value={metric(key)}
						unit={isCount(key) ? undefined : data.currency}
						pressed={filter === key}
						onOpen={() => setFilter(key)}
						delta={
							["new", "handover", "receipt"].includes(key)
								? `${ru ? "Вчера" : "Kecha"} · ${total(key, 1)}`
								: undefined
						}
					/>
				))}
			</div>
			<div
				className={data.finance && peak > 0n ? "grid gap-4 lg:grid-cols-2" : ""}
			>
				{data.finance && peak > 0n && (
					<figure className="m-0 flex flex-col gap-4 rounded-md border border-divider bg-panel shadow-card p-4">
						<figcaption className="type-heading text-ink">
							{metrics.handover[i]}
						</figcaption>
						{sales.map((value, day) => (
							<div key={day === 0 ? "today" : "yesterday"}>
								<div className="mb-2 flex flex-wrap justify-between gap-2 type-small">
									<span className="text-muted">
										{day === 0
											? ru
												? "Сегодня"
												: "Bugun"
											: ru
												? "Вчера"
												: "Kecha"}
									</span>
									<strong className="tabular-nums">
										{total("handover", day)}
									</strong>
								</div>
								<div
									aria-hidden="true"
									className="h-2.5 overflow-hidden rounded-full bg-panel-sunken"
								>
									<div
										className={
											day === 0
												? "h-full rounded-full bg-accent"
												: "h-full rounded-full bg-muted/55"
										}
										style={{
											width:
												Math.max(0, Number((value * 1000n) / peak) / 10) + "%",
										}}
									/>
								</div>
							</div>
						))}
					</figure>
				)}
				{filter && visible[filter] && (
					<section
						aria-live="polite"
						className="rounded-md border border-divider bg-panel shadow-card p-4"
					>
						<h2 className="m-0 mb-2 type-heading text-ink">
							{metrics[filter][i]}
						</h2>
						{rows(filter).length ? (
							<ul className="m-0 list-none p-0 type-table">
								{rows(filter).map((row) => (
									<li
										key={row.ID}
										className="border-t border-divider py-2 first:border-t-0"
									>
										<span className="font-semibold">{row.ID}</span> ·{" "}
										<span className="tabular-nums">{row.Value}</span>
									</li>
								))}
							</ul>
						) : ru ? (
							"Нет данных"
						) : (
							"Natija yo‘q"
						)}
					</section>
				)}
			</div>
		</section>
	);
}
