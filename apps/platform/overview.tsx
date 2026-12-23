import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "@tezroq/ui/cn";
import { useState } from "react";
import { SalesChart } from "./chart";
import {
	date,
	dateTime,
	money,
	overviewQuery,
	type Period,
	periods,
	useText,
} from "./data";
import { Card, Failed, Tile, Tiles, Waiting } from "./parts";

const list = "m-0 grid list-none gap-0 p-0";
const row =
	"flex items-baseline justify-between gap-3 border-t border-divider py-2.5";
const link = "min-w-0 truncate font-semibold text-link";

export function OverviewPage() {
	const { ru, t } = useText();
	const [period, setPeriod] = useState<Period>("30d");
	const query = useQuery({
		...overviewQuery(period),
		placeholderData: keepPreviousData,
		refetchInterval: 5 * 60_000,
	});
	const names: Record<Period, string> = {
		today: t("Bugun", "Сегодня"),
		"7d": t("7 kun", "7 дней"),
		"30d": t("30 kun", "30 дней"),
	};
	const data = query.data;
	return (
		<>
			<div className="mb-4 flex flex-wrap items-end justify-between gap-3">
				<div className="min-w-0">
					<h1 className="m-0 type-title-lg">
						{t("Umumiy ko‘rinish", "Обзор платформы")}
					</h1>
					<p className="m-0 mt-1 type-small text-muted">
						{t(
							"Do‘konlar va savdo ko‘rsatkichlari",
							"Магазины и показатели продаж",
						)}
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-3">
					<fieldset className="m-0 flex gap-1 rounded-sm border border-divider bg-panel p-1">
						<legend className="sr-only">{t("Davr", "Период")}</legend>
						{(Object.keys(periods) as Period[]).map((key) => (
							<button
								key={key}
								type="button"
								aria-pressed={period === key}
								onClick={() => setPeriod(key)}
								className="min-h-9 rounded-xs border-0 bg-transparent px-3 type-small font-semibold text-muted aria-pressed:bg-accent-soft aria-pressed:text-link"
							>
								{names[key]}
							</button>
						))}
					</fieldset>
					{data && (
						<span className="type-small text-muted">
							{data.refreshed_at
								? `${t("Yangilangan", "Обновлено")}: ${dateTime(data.refreshed_at)}`
								: t(
										"Statistika hali hisoblanmagan",
										"Статистика ещё не рассчитана",
									)}
						</span>
					)}
				</div>
			</div>
			{data ? (
				<div
					className={cn("grid gap-4", query.isPlaceholderData && "opacity-60")}
				>
					<Tiles>
						<Tile
							label={t("Do‘konlar", "Магазины")}
							value={data.stores.total}
						/>
						<Tile
							label={t("Buyurtma olgan", "С заказами")}
							value={data.stores.active}
						/>
						<Tile label={t("Yangi", "Новые")} value={data.stores.new} />
						<Tile
							label={t("To‘xtatilgan", "Приостановлены")}
							value={data.stores.suspended}
						/>
					</Tiles>
					{!data.totals.length && (
						<p className="m-0 text-muted">
							{t("Bu davrda savdo yo‘q", "За этот период продаж нет")}
						</p>
					)}
					{data.totals.map((x) => (
						<div key={x.currency} className="grid gap-4">
							<Tiles>
								<Tile
									label={t("Savdo", "Продажи")}
									value={money(x.sales_minor, x.currency, ru)}
									current={Number(x.sales_minor)}
									previous={Number(x.previous_sales_minor)}
								/>
								<Tile
									label={t("Tushum", "Поступления")}
									value={money(x.receipts_minor, x.currency, ru)}
									current={Number(x.receipts_minor)}
									previous={Number(x.previous_receipts_minor)}
								/>
								<Tile
									label={t("Qaytarilgan", "Возвраты")}
									value={money(x.refunds_minor, x.currency, ru)}
									current={Number(x.refunds_minor)}
									previous={Number(x.previous_refunds_minor)}
									goodWhenUp={false}
								/>
								<Tile
									label={t("Buyurtmalar", "Заказы")}
									value={x.orders}
									current={x.orders}
									previous={x.previous_orders}
								/>
							</Tiles>
							{data.length > 1 && (
								<Card
									title={`${t("Kunlik savdo", "Продажи по дням")}, ${x.currency}`}
								>
									<SalesChart
										key={data.length}
										days={data.days}
										until={data.until}
										count={data.length}
										currency={x.currency}
									/>
								</Card>
							)}
						</div>
					))}
					<div className="grid gap-4 lg:grid-cols-2">
						<Card title={t("Eng ko‘p sotganlar", "Лучшие по продажам")}>
							{data.top.length ? (
								<ol className={list}>
									{data.top.map((s) => (
										<li key={s.store_id + s.currency} className={row}>
											<Link
												to="/stores/$id"
												params={{ id: s.store_id }}
												className={link}
											>
												{s.name}
											</Link>
											<span className="shrink-0 tabular-nums">
												{money(s.sales_minor, s.currency, ru)}
											</span>
										</li>
									))}
								</ol>
							) : (
								<p className="m-0 text-muted">
									{t("Savdo yo‘q", "Продаж нет")}
								</p>
							)}
						</Card>
						<Card
							title={t(
								"7 kundan beri buyurtmasi yo‘q",
								"Нет заказов больше 7 дней",
							)}
						>
							{data.quiet.length ? (
								<ul className={list}>
									{data.quiet.map((s) => (
										<li key={s.store_id} className={row}>
											<Link
												to="/stores/$id"
												params={{ id: s.store_id }}
												className={link}
											>
												{s.name}
											</Link>
											<span className="shrink-0 text-muted tabular-nums">
												{s.last_order_at
													? date(s.last_order_at)
													: t("Buyurtma bo‘lmagan", "Заказов не было")}
											</span>
										</li>
									))}
								</ul>
							) : (
								<p className="m-0 text-muted">
									{t("Bunday do‘kon yo‘q", "Таких магазинов нет")}
								</p>
							)}
						</Card>
					</div>
				</div>
			) : query.error ? (
				<Failed error={query.error} retry={() => void query.refetch()} />
			) : (
				<Waiting />
			)}
		</>
	);
}
