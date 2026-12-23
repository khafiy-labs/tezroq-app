import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import { controlClass, Select } from "@tezroq/ui/components";
import { request } from "@tezroq/ui/session";
import { useEffect, useState } from "react";
import { date, money, type StoreRow, useText } from "./data";
import { Failed, State, Waiting } from "./parts";

export type StoresSearch = { q?: string; state?: string; sort?: string };
export function storesSearch(search: Record<string, unknown>): StoresSearch {
	const text = (value: unknown) =>
		value === undefined || value === "" ? undefined : String(value);
	return {
		q: text(search.q),
		state: ["active", "suspended"].find((s) => s === search.state),
		sort: ["new", "last_order", "name"].find((s) => s === search.sort),
	};
}

export function StoresPage({ search }: { search: StoresSearch }) {
	const { ru, t } = useText();
	const navigate = useNavigate();
	const [text, setText] = useState(search.q ?? "");
	const { q = "", state = "", sort = "sales" } = search;
	function change(next: StoresSearch) {
		void navigate({
			to: "/stores",
			search: storesSearch({ ...search, ...next }),
			replace: true,
		});
	}
	// The page address follows the text after a pause, so each letter is not a request.
	useEffect(() => {
		if (text.trim() === q) return;
		const timer = setTimeout(
			() =>
				void navigate({
					to: "/stores",
					search: storesSearch({ state, sort, q: text.trim() }),
					replace: true,
				}),
			300,
		);
		return () => clearTimeout(timer);
	}, [text, q, state, sort, navigate]);
	const query = useInfiniteQuery({
		queryKey: ["platform-stores", q, state, sort],
		initialPageParam: "",
		queryFn: ({ signal, pageParam }) => {
			const params = new URLSearchParams({ q, state, sort });
			if (pageParam) params.set("cursor", pageParam);
			return request<{ items: StoreRow[]; next_cursor: string | null }>(
				"platform/stores?" + params,
				{ signal },
			);
		},
		getNextPageParam: (page) => page.next_cursor,
		placeholderData: keepPreviousData,
	});
	const items = query.data?.pages.flatMap((page) => page.items);
	const cell = "px-3 py-2.5 max-md:p-0";
	return (
		<>
			<div className="mb-4">
				<h1 className="m-0 type-title-lg">{t("Do‘konlar", "Магазины")}</h1>
				<p className="m-0 mt-1 type-small text-muted">
					{t(
						"Do‘konlar holati, savdosi va boshqaruvi",
						"Статус, продажи и управление магазинами",
					)}
				</p>
			</div>
			<div className="mb-3 flex flex-wrap gap-2 rounded-md border border-divider bg-panel p-3">
				<input
					type="search"
					aria-label={t("Do‘kon yoki egasini qidirish", "Поиск магазина")}
					placeholder={t(
						"Nomi, manzili yoki egasi",
						"Название, адрес или владелец",
					)}
					maxLength={60}
					value={text}
					onChange={(e) => setText(e.target.value)}
					className={cn(controlClass, "mt-0 min-w-0 flex-[1_1_16rem]")}
				/>
				<div className="flex-[1_1_9rem]">
					<Select
						aria-label={t("Holat", "Статус")}
						value={state}
						onChange={(e) => change({ state: e.target.value })}
					>
						<option value="">{t("Hammasi", "Все")}</option>
						<option value="active">{t("Ishlayapti", "Работают")}</option>
						<option value="suspended">
							{t("To‘xtatilgan", "Приостановлены")}
						</option>
					</Select>
				</div>
				<div className="flex-[1_1_9rem]">
					<Select
						aria-label={t("Saralash", "Сортировка")}
						value={sort}
						onChange={(e) => change({ sort: e.target.value })}
					>
						<option value="sales">{t("Savdo bo‘yicha", "По продажам")}</option>
						<option value="new">{t("Yangilari", "Новые")}</option>
						<option value="last_order">
							{t("Oxirgi buyurtma", "Последний заказ")}
						</option>
						<option value="name">{t("Nomi bo‘yicha", "По названию")}</option>
					</Select>
				</div>
			</div>
			{!items ? (
				query.error ? (
					<Failed error={query.error} retry={() => void query.refetch()} />
				) : (
					<Waiting />
				)
			) : !items.length ? (
				<p className="m-0 py-8 text-center text-muted">
					{t("Do‘kon topilmadi", "Магазины не найдены")}
				</p>
			) : (
				<div
					className={cn(
						"rounded-md border border-divider bg-panel",
						query.isPlaceholderData && "opacity-60",
					)}
				>
					<table className="w-full border-collapse type-table max-md:block">
						<thead className="max-md:hidden">
							<tr className="bg-panel-sunken text-start text-muted">
								{[
									t("Do‘kon", "Магазин"),
									t("Holat", "Статус"),
									t("30 kunlik savdo", "Продажи за 30 дней"),
									t("Oxirgi buyurtma", "Последний заказ"),
									t("Mahsulotlar", "Товары"),
								].map((name) => (
									<th key={name} className="px-3 py-3 text-start font-medium">
										{name}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="max-md:block">
							{items.map((s) => (
								<tr
									key={s.store_id}
									className="border-t border-divider max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:p-4 max-md:first:border-t-0"
								>
									<td className={cn(cell, "min-w-0")}>
										<Link
											to="/stores/$id"
											params={{ id: s.store_id }}
											className="type-body-strong text-link"
										>
											{s.name}
										</Link>
										<span className="block text-muted [overflow-wrap:anywhere]">
											{s.owner}
										</span>
									</td>
									<td className={cell}>
										<State suspended={!!s.suspended_at} />
									</td>
									<td className={cn(cell, "tabular-nums")}>
										{money(s.sales_minor, s.currency, ru)}
										<span className="block text-muted">
											{t(`${s.orders} ta buyurtma`, `Заказов: ${s.orders}`)}
										</span>
									</td>
									<td className={cn(cell, "tabular-nums max-md:text-end")}>
										<span className="text-muted md:hidden">
											{t("Oxirgi", "Последний")}:{" "}
										</span>
										{date(s.last_order_at)}
									</td>
									<td className={cn(cell, "tabular-nums max-md:col-span-2")}>
										<span className="text-muted md:hidden">
											{t("Mahsulotlar", "Товары")}:{" "}
										</span>
										{s.products}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{items && query.isFetchNextPageError && (
				<p role="alert" className="mt-3 mb-0 text-danger">
					{t("Yuklab bo‘lmadi", "Не удалось загрузить")}
				</p>
			)}
			{query.hasNextPage && (
				<Button
					variant="secondary"
					className="mt-4"
					disabled={query.isFetchingNextPage}
					onClick={() => void query.fetchNextPage()}
				>
					{t("Yana ko‘rsatish", "Показать ещё")}
				</Button>
			)}
		</>
	);
}
