import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { buttonVariants } from "./button";
import { KpiCard } from "./order";

const grid =
	"my-6 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4";
export const groups = [
	[
		"Operatsiyalar",
		"Операции",
		["home", "orders", "products", "inventory", "reservations"],
	],
	["Xaridor", "Покупатель", ["customers", "addresses", "delivery"]],
	["Hisob", "Учёт", ["finance", "transactions", "refunds", "reports"]],
	["Biznes", "Бизнес", ["design", "staff", "integrations", "settings", "plan"]],
] as const;
export const extra = {
	inventory: ["Ombor", "Склад"],
	reservations: ["Bronlar", "Брони"],
	customers: ["Mijozlar", "Клиенты"],
	addresses: ["Manzillar", "Адреса"],
	delivery: ["Yetkazish vazifalari", "Доставка"],
	finance: ["Moliya", "Финансы"],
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
};
export function Menu({ ru, t }: { ru: boolean; t: Record<string, string> }) {
	return (
		<section className={grid}>
			{groups.map(([uz, rus, keys]) => (
				<div key={uz} className="flex flex-col gap-1">
					<strong className="mb-1 type-caption text-muted uppercase">
						{ru ? rus : uz}
					</strong>
					{keys.map((key) => (
						<div key={key}>
							<Link
								to={key === "home" ? "/" : "/" + key}
								className="block rounded-sm px-2 py-1.5 text-link no-underline hover:bg-accent-soft"
							>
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
	["finance.record", "finance", "Xarajat", "Расход"],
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
	const [filter, setFilter] = useState<Key>();
	const denied = ru ? "Нет доступа" : "Ruxsat yo‘q";
	if (create) {
		const allowed = actions.filter(([permission]) => data.actions[permission]);
		return (
			<section className="mt-6 flex flex-wrap gap-2">
				{allowed.length
					? allowed.map(([, path, uz, rus]) => (
							<a
								key={uz}
								href={
									import.meta.env.BASE_URL +
									path +
									"?create=" +
									encodeURIComponent(uz)
								}
								className={buttonVariants({ variant: "secondary" })}
							>
								{ru ? rus : uz}
							</a>
						))
					: denied}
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
	const keys = (Object.keys(metrics) as Key[]).filter((k) => visible[k]);
	const rows = (key: Key, day = 0) =>
		data.items.filter((row) => row.Kind === key && row.Day === day);
	function total(key: Key, day = 0) {
		const list = rows(key, day);
		return ["tasks", "new", "low"].includes(key)
			? list.length
			: list
					.reduce((sum, row) => sum + BigInt(row.Value), 0n)
					.toLocaleString(ru ? "ru" : "uz") +
					" " +
					data.currency;
	}
	const i = ru ? 1 : 0;
	return (
		<section>
			<p className="mt-2 mb-0 type-small text-muted">
				{ru
					? "Сегодня и вчера · текущие задачи, долг и склад"
					: "Bugun va kecha · joriy vazifalar, qarz va ombor"}
			</p>
			<div className={grid}>
				{keys.length
					? keys.map((key) => (
							<KpiCard
								key={key}
								label={metrics[key][i]}
								value={total(key)}
								pressed={filter === key}
								onOpen={() => setFilter(key)}
								delta={
									["new", "handover", "receipt"].includes(key)
										? `${ru ? "Вчера" : "Kecha"} · ${total(key, 1)}`
										: undefined
								}
							/>
						))
					: denied}
			</div>
			{filter && visible[filter] && (
				<section
					aria-live="polite"
					className="rounded-md border border-divider p-4"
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
									{row.ID} · {row.Value}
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
		</section>
	);
}
