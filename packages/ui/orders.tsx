import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { StatusBadge, toneOf } from "./components";
import { orderNumber } from "./format";
import {
	dateTime,
	ListPanel,
	Pager,
	RefreshButton,
	SearchField,
	Tabs,
	Toolbar,
	useSettled,
} from "./list";
import { useLoading } from "./loader";
import {
	nextStep,
	OrderDrawer,
	PaymentBadge,
	shown,
	StaleNote,
} from "./order-detail";
import { type PaymentAction, paymentName } from "./order-payment";
import { handedOverAt, orderStage } from "./order-state";
import { ApiError, request, type Store } from "./session";
import { EmptyState, ErrorState } from "./states";
import { orderEvents, useStoreEvents } from "./store-events";
import { display, localized } from "./workspace";

type Row = {
	order_id: string;
	order_number?: number;
	status: string;
	currency: string;
	total_minor: string;
	delivery?: boolean;
	created_at?: string;
	customer_name?: string | null;
	/** Present only when another person receives the order. */
	recipient_name?: string;
	item_name?: string | null;
	item_count?: number;
	pickup_handed_at?: string | null;
	pickup_overdue_at?: string | null;
	handed_over_at?: string | null;
	next_actions?: string[];
	payment_action?: PaymentAction | null;
	payment?: { status: string; remaining_minor?: string; due_minor?: string };
};
type Page = {
	orders: Row[];
	next_cursor?: string | null;
	counts?: Record<string, number>;
};
const states = [
	"pending",
	"confirmed",
	"processing",
	"ready",
	"completed",
	"cancelled",
];
/** The rest of a list error: the sign-in link, no access, or a retry. */
export function ListError({
	error,
	ru,
	retry,
}: {
	error: unknown;
	ru: boolean;
	retry: () => void;
}) {
	const status = error instanceof ApiError ? error.status : 500;
	if (status === 401 || status === 409)
		return (
			<p role="alert" className="m-0 px-4 py-10 text-center">
				<Link className="text-link" to="/">
					{ru ? "Войти и выбрать магазин" : "Kirish va do‘kon tanlash"} →
				</Link>
			</p>
		);
	return (
		<ErrorState
			title={
				status === 403
					? ru
						? "Нет доступа"
						: "Ruxsat yo‘q"
					: ru
						? "Не удалось загрузить данные"
						: "Ma’lumotlarni yuklab bo‘lmadi"
			}
			retry={ru ? "Повторить" : "Qayta urinish"}
			onRetry={retry}
		/>
	);
}
/** The name of the main action. It is empty when this member has none. */
function rowStep(row: Row, ru: boolean) {
	const { payment, payment_action: action } = row;
	if (action && payment?.due_minor)
		return paymentName(payment.due_minor, payment.status === "partial", ru);
	if (orderStage(row) === "handed_over_unpaid")
		// Another member takes the money, or a receipt waits for its review.
		return action === undefined
			? ru
				? "Принять оплату"
				: "To‘lovni qabul qilish"
			: "";
	return nextStep(row)?.[ru ? 2 : 1] ?? "";
}
export function Orders({
	store,
	ru,
	waiting,
}: {
	store?: Store;
	ru: boolean;
	/** True while the active store is not known. */
	waiting: boolean;
}) {
	const [status, setStatus] = useState(() => {
		const asked = new URLSearchParams(location.search).get("status") ?? "";
		return states.includes(asked) ? asked : "";
	});
	const [query, setQuery] = useState("");
	const asked = useSettled(query);
	const scope = [status, asked].join("\n");
	const [place, setPlace] = useState({ scope, history: [] as string[] });
	// A new filter starts at the first page.
	const history = place.scope === scope ? place.history : [];
	const cursor = history.at(-1) ?? "";
	const [opened, setOpened] = useState<Row>();
	const [open, setOpen] = useState(false);
	const id = store?.store_id ?? "";
	const path = `stores/${encodeURIComponent(id)}/orders`;
	const orders = useQuery<Page>({
		queryKey: ["orders", id, status, asked, cursor],
		enabled: !waiting,
		retry: false,
		gcTime: 0,
		placeholderData: (old, last) =>
			last?.queryKey[1] === id ? old : undefined,
		// The events cover the return to the page. A member of one branch gets none.
		refetchOnWindowFocus: false,
		refetchInterval: 30_000,
		queryFn: ({ signal }) => {
			if (!store) throw new ApiError(409);
			const params = new URLSearchParams();
			if (status) params.set("status", status);
			if (asked) params.set("q", asked);
			if (cursor) params.set("cursor", cursor);
			return request<Page>(path + (params.size ? "?" + params : ""), {
				signal,
			});
		},
	});
	useStoreEvents(
		waiting ? undefined : store?.store_id,
		orderEvents,
		() => void orders.refetch(),
	);
	useLoading(waiting || orders.isPending);
	// Only the first page has the counts, so the other pages keep them.
	const [counted, setCounted] = useState<{
		key: string;
		counts: Record<string, number>;
	}>();
	const countKey = [id, asked].join("\n");
	const fresh = orders.isPlaceholderData ? undefined : orders.data?.counts;
	if (fresh && (counted?.counts !== fresh || counted?.key !== countKey))
		setCounted({ key: countKey, counts: fresh });
	const counts = counted?.key.startsWith(id + "\n")
		? counted.counts
		: undefined;
	const page = shown(orders);
	const rows = page?.orders ?? [];
	const next = orders.data?.next_cursor ?? "";
	const editable = !!store?.permissions?.includes("order.update");
	const show = (row: Row) => {
		setOpened(row);
		setOpen(true);
	};
	const head = "px-3 py-2.5 text-start type-caption whitespace-nowrap";
	const cell = "min-w-0 md:px-3 md:py-3";
	return (
		<ListPanel>
			<Tabs
				label={ru ? "Фильтр заказов" : "Buyurtma filtri"}
				value={status}
				onChange={setStatus}
				items={["", ...states].map((key) => ({
					key,
					label: key ? localized(key, ru) : ru ? "Все" : "Barchasi",
					count: counts
						? key
							? (counts[key] ?? 0)
							: Object.values(counts).reduce((sum, n) => sum + n, 0)
						: undefined,
				}))}
			/>
			<Toolbar>
				<SearchField
					className="flex-1 sm:max-w-96"
					label={ru ? "Номер, клиент или телефон" : "Raqam, mijoz yoki telefon"}
					value={query}
					onChange={setQuery}
				/>
				<span className="ms-auto">
					<RefreshButton
						ru={ru}
						busy={orders.isFetching}
						disabled={waiting || orders.isPending}
						onClick={() => void orders.refetch()}
					/>
				</span>
			</Toolbar>
			{orders.isError && page && (
				<div className="p-3">
					<StaleNote ru={ru} retry={() => void orders.refetch()} />
				</div>
			)}
			{orders.isError && !page ? (
				<ListError
					error={orders.error}
					ru={ru}
					retry={() => void orders.refetch()}
				/>
			) : !orders.isPending && !rows.length ? (
				<EmptyState
					title={
						asked || status
							? ru
								? "Ничего не найдено"
								: "Natija topilmadi"
							: ru
								? "Заказов пока нет"
								: "Hali buyurtma yo‘q"
					}
					action={
						(asked || status) && (
							<Button
								variant="secondary"
								size="sm"
								onClick={() => {
									setQuery("");
									setStatus("");
								}}
							>
								{ru ? "Сбросить фильтр" : "Filtrni tozalash"}
							</Button>
						)
					}
				/>
			) : (
				<table
					aria-busy={orders.isFetching}
					className={cn(
						"w-full border-collapse text-start type-table transition-opacity",
						orders.isPlaceholderData && "opacity-60",
					)}
				>
					<thead className="border-b border-divider bg-panel-sunken text-muted max-md:sr-only">
						<tr>
							<th className={head}>{ru ? "Заказ" : "Buyurtma"}</th>
							<th className={head}>{ru ? "Клиент" : "Mijoz"}</th>
							<th className={cn(head, "max-xl:hidden")}>
								{ru ? "Дата" : "Sana"}
							</th>
							<th className={head}>{ru ? "Статус" : "Holat"}</th>
							<th className={cn(head, "max-lg:hidden")}>
								{ru ? "Оплата" : "To‘lov"}
							</th>
							<th className={cn(head, "text-end")}>{ru ? "Итого" : "Jami"}</th>
							{editable && (
								<th className={cn(head, "text-end")}>
									{ru ? "Следующий шаг" : "Keyingi amal"}
								</th>
							)}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => {
							const stage = orderStage(row);
							const step = rowStep(row, ru);
							const more = (row.item_count ?? 0) - 1;
							const date = dateTime(row.created_at);
							return (
								<tr
									key={row.order_id}
									className="border-b border-divider last:border-b-0 hover:bg-panel-sunken max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-start max-md:gap-x-3 max-md:gap-y-2 max-md:p-4"
								>
									<td className={cell}>
										<button
											type="button"
											title={row.order_id}
											className="cursor-pointer font-semibold text-link underline-offset-4 hover:underline"
											onClick={() => show(row)}
										>
											{orderNumber(row.order_number, row.order_id)}
										</button>
										{row.item_name && (
											<span className="block type-small text-muted [overflow-wrap:anywhere]">
												{row.item_name}
												{more > 0 && ` +${more}`}
											</span>
										)}
									</td>
									<td
										className={cn(
											cell,
											"[overflow-wrap:anywhere] max-md:order-3",
										)}
									>
										{row.customer_name || "—"}
										{row.recipient_name && (
											<span className="block type-small text-muted">
												{ru ? "Получатель" : "Qabul qiluvchi"}:{" "}
												{row.recipient_name}
											</span>
										)}
										<span className="block type-small text-muted tabular-nums xl:hidden">
											{row.created_at && date}
										</span>
									</td>
									<td
										className={cn(
											cell,
											"whitespace-nowrap text-muted tabular-nums max-xl:hidden",
										)}
									>
										{date}
									</td>
									<td
										className={cn(
											cell,
											"max-md:order-2",
											// The long state takes its own line on a phone.
											stage === "handed_over_unpaid"
												? "max-md:col-span-2"
												: "max-md:text-end",
										)}
									>
										<StatusBadge tone={toneOf(stage)}>
											{localized(stage, ru)}
										</StatusBadge>
										{row.status === "ready" &&
											row.pickup_overdue_at &&
											!handedOverAt(row) && (
												<span className="block type-small text-warning">
													{ru ? "Срок прошёл" : "Muddat o‘tdi"}
												</span>
											)}
									</td>
									<td className={cn(cell, "max-lg:hidden")}>
										<PaymentBadge status={row.payment?.status} ru={ru} />
									</td>
									<td
										className={cn(
											cell,
											"text-end font-semibold whitespace-nowrap tabular-nums max-md:order-4",
										)}
									>
										{display(row.total_minor, "total_minor", row.currency, ru)}
										{row.payment && (
											<span className="mt-1 block lg:hidden">
												<PaymentBadge status={row.payment.status} ru={ru} />
											</span>
										)}
									</td>
									{editable && (
										<td
											className={cn(
												cell,
												"text-end max-md:order-5 max-md:col-span-2",
												!step && "max-md:hidden",
											)}
										>
											{step ? (
												<Button
													variant="secondary"
													size="sm"
													className="py-1 whitespace-normal max-md:min-h-(--size-tap) max-md:w-full"
													aria-label={`${orderNumber(row.order_number, row.order_id)}: ${step}`}
													onClick={() => show(row)}
												>
													{step}
												</Button>
											) : (
												"—"
											)}
										</td>
									)}
								</tr>
							);
						})}
					</tbody>
				</table>
			)}
			<Pager
				ru={ru}
				page={history.length + 1}
				back={!!cursor}
				next={!!next}
				busy={orders.isPlaceholderData}
				onBack={() => setPlace({ scope, history: history.slice(0, -1) })}
				onNext={() => setPlace({ scope, history: [...history, next] })}
			/>
			{opened && (
				<OrderDrawer
					key={opened.order_id}
					id={opened.order_id}
					number={opened.order_number}
					path={path}
					ru={ru}
					status={opened.status}
					editable={editable}
					payable={!!store?.permissions?.includes("finance.record")}
					open={open}
					onOpenChange={setOpen}
				/>
			)}
		</ListPanel>
	);
}
