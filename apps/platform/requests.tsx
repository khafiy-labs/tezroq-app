import {
	keepPreviousData,
	useInfiniteQuery,
	useMutation,
	useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import {
	ConfirmDialog,
	FormField,
	Select,
	StatusBadge,
} from "@tezroq/ui/components";
import { planTime } from "@tezroq/ui/plan-limit";
import { ApiError, request } from "@tezroq/ui/session";
import { useState } from "react";
import { failure, send, useText } from "./data";
import { Card, Failed, Waiting } from "./parts";
import {
	DayField,
	ReasonField,
	useOnce,
	useStorePlanSaved,
} from "./plan-change";
import {
	catalogQuery,
	type PlanRequest,
	type PlanRequestDetail,
	planName,
	type RequestStatus,
	type StorePlan,
	statuses,
	storePlanQuery,
} from "./plan-data";
import { GrantDialog } from "./store-plan";

export type RequestsSearch = { status?: string; from?: string; to?: string };
export function requestsSearch(
	search: Record<string, unknown>,
): RequestsSearch {
	const day = (value: unknown) =>
		/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : undefined;
	return {
		status: ["all", ...Object.keys(statuses)].find((s) => s === search.status),
		from: day(search.from),
		to: day(search.to),
	};
}

function Status({ status }: { status: RequestStatus }) {
	const { ru } = useText();
	const { name, tone } = statuses[status];
	return <StatusBadge tone={tone}>{name[ru ? 1 : 0]}</StatusBadge>;
}

export function RequestsPage({ search }: { search: RequestsSearch }) {
	const { ru, t } = useText();
	const navigate = useNavigate();
	const { status = "open", from = "", to = "" } = search;
	const change = (next: RequestsSearch) =>
		void navigate({
			to: "/requests",
			search: requestsSearch({ ...search, ...next }),
			replace: true,
		});
	const plans = useQuery(catalogQuery).data?.plans;
	const query = useInfiniteQuery({
		queryKey: ["platform-plan-requests", status, from, to],
		initialPageParam: "",
		queryFn: ({ signal, pageParam }) => {
			const params = new URLSearchParams({ status, from, to });
			if (pageParam) params.set("cursor", pageParam);
			return request<{ items: PlanRequest[]; next_cursor: string | null }>(
				"platform/plan-requests?" + params,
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
				<h1 className="m-0 type-title-lg">{t("Arizalar", "Заявки")}</h1>
				<p className="m-0 mt-1 type-small text-muted">
					{t(
						"Tarif so‘ragan do‘konlar. Ariza to‘lov yoki tarif emas",
						"Магазины, которые просят тариф. Заявка не является оплатой или тарифом",
					)}
				</p>
			</div>
			<div className="mb-3 grid gap-3 rounded-md border border-divider bg-panel p-3 sm:grid-cols-3">
				<FormField label={t("Holat", "Статус")}>
					{(props) => (
						<Select
							{...props}
							value={status}
							onChange={(e) => change({ status: e.target.value })}
						>
							<option value="open">{t("Ochiq", "Открытые")}</option>
							{Object.entries(statuses).map(([code, { name }]) => (
								<option key={code} value={code}>
									{name[ru ? 1 : 0]}
								</option>
							))}
							<option value="all">{t("Hammasi", "Все")}</option>
						</Select>
					)}
				</FormField>
				<DayField
					label={t("Kundan", "С даты")}
					value={from}
					min=""
					onChange={(value) => change({ from: value })}
				/>
				<DayField
					label={t("Kungacha", "По дату")}
					value={to}
					min={from}
					onChange={(value) => change({ to: value })}
				/>
			</div>
			{!items ? (
				query.error ? (
					<Failed error={query.error} retry={() => void query.refetch()} />
				) : (
					<Waiting />
				)
			) : !items.length ? (
				<p className="m-0 py-8 text-center text-muted">
					{t("Ariza topilmadi", "Заявок не найдено")}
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
									t("Hozirgi tarif → so‘ralgan", "Текущий тариф → запрошенный"),
									t("Yuborilgan", "Отправлена"),
								].map((name) => (
									<th key={name} className="px-3 py-3 text-start font-medium">
										{name}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="max-md:block">
							{items.map((r) => (
								<tr
									key={r.id}
									className="border-t border-divider max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-x-3 max-md:gap-y-1 max-md:p-4 max-md:first:border-t-0"
								>
									<td className={cn(cell, "min-w-0")}>
										<Link
											to="/requests/$id"
											params={{ id: r.id }}
											className="type-body-strong text-link"
										>
											{r.store_name}
										</Link>
										<span className="block type-caption text-muted">
											№ {r.id.slice(0, 8)}
										</span>
									</td>
									<td className={cell}>
										<Status status={r.status} />
									</td>
									<td className={cell}>
										{planName(plans, r.current_plan, ru)} →{" "}
										<strong>{planName(plans, r.plan_code, ru)}</strong>
									</td>
									<td className={cn(cell, "tabular-nums max-md:text-end")}>
										{planTime(r.created_at, true)}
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

const kinds = {
	telegram: ["Telegram", "Telegram"],
	phone: ["Telefon", "Телефон"],
	email: ["Email", "Эл. почта"],
} as const;

export function RequestPage({ id }: { id: string }) {
	const { ru, t } = useText();
	const query = useQuery({
		queryKey: ["platform-plan-request", id],
		queryFn: ({ signal }) =>
			request<PlanRequestDetail>(
				"platform/plan-requests/" + encodeURIComponent(id),
				{ signal },
			),
	});
	const plans = useQuery(catalogQuery).data?.plans;
	const r = query.data;
	const back = (
		<Link to="/requests" className="type-small font-semibold text-link">
			← {t("Arizalar", "Заявки")}
		</Link>
	);
	if (!r)
		return (
			<>
				{back}
				{query.error ? (
					<Failed error={query.error} retry={() => void query.refetch()} />
				) : (
					<Waiting />
				)}
			</>
		);
	const rows: [string, React.ReactNode][] = [
		[
			t("Do‘kon", "Магазин"),
			<Link
				key="store"
				to="/stores/$id"
				params={{ id: r.store_id }}
				className="text-link"
			>
				{r.store_name}
			</Link>,
		],
		[t("Hozirgi tarif", "Текущий тариф"), planName(plans, r.current_plan, ru)],
		[
			t("So‘ralgan tarif", "Запрошенный тариф"),
			`${planName(plans, r.plan_code, ru)} v${r.plan_version}`,
		],
		[t("Yuborgan", "Отправил"), r.requester],
		[
			kinds[r.contact_kind][ru ? 1 : 0],
			r.contact ? (
				<>
					{r.contact}{" "}
					<span className="type-small text-muted">
						{r.contact_verified
							? t("tasdiqlangan", "подтверждён")
							: t("tasdiqlanmagan", "не подтверждён")}
					</span>
				</>
			) : (
				t("O‘chirilgan", "Удалён")
			),
		],
		[t("Izoh", "Комментарий"), r.note ?? "—"],
		[t("Yuborilgan", "Отправлена"), planTime(r.created_at, true)],
	];
	if (r.closed_at)
		rows.push([t("Yopilgan", "Закрыта"), planTime(r.closed_at, true)]);
	if (r.decided_by) rows.push([t("Operator", "Оператор"), r.decided_by]);
	if (r.reason)
		rows.push([
			t("Sabab (egasi ko‘rmaydi)", "Причина (владелец не видит)"),
			r.reason,
		]);
	return (
		<div className="grid gap-4">
			<div>{back}</div>
			<div>
				<h1 className="m-0 mb-1 type-title-lg">
					{t("Ariza", "Заявка")} № {r.id.slice(0, 8)}
				</h1>
				<Status status={r.status} />
			</div>
			<Card title={t("Ma’lumot", "Сведения")}>
				<dl className="m-0 grid gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)]">
					{rows.map(([name, value]) => (
						<div key={name} className="contents">
							<dt className="text-muted">{name}</dt>
							<dd className="m-0 whitespace-pre-wrap max-sm:mb-2">{value}</dd>
						</div>
					))}
				</dl>
			</Card>
			{!r.closed_at && <Decision item={r} />}
		</div>
	);
}

function Decision({ item }: { item: PlanRequestDetail }) {
	const { t } = useText();
	const saved = useStorePlanSaved(item.store_id);
	const store = useQuery(storePlanQuery(item.store_id));
	const plans = useQuery(catalogQuery).data?.plans;
	const [open, setOpen] = useState<"grant" | "reject">();
	const [reason, setReason] = useState("");
	const decide = useMutation({
		mutationFn: (body: {
			status: "contacting" | "rejected";
			reason?: string;
		}) =>
			send<StorePlan>(
				`stores/${item.store_id}/plan/requests/${item.id}/status`,
				"POST",
				{ version: item.version, ...body },
			),
		onSuccess: (plan) => {
			setOpen(undefined);
			saved(plan);
		},
		onError: (error) => {
			if (error instanceof ApiError && error.status === 409) saved();
		},
	});
	const once = useOnce();
	const problem = decide.error ? failure(decide.error, t) : undefined;
	return (
		<Card title={t("Qaror", "Решение")}>
			<p className="mt-0 mb-3 text-muted">
				{t(
					"Mijoz bilan o‘zingiz bog‘laning. Tizim xabar yubormaydi va to‘lov olmaydi.",
					"Свяжитесь с клиентом сами. Система не отправляет сообщений и не принимает оплату.",
				)}
			</p>
			<div className="flex flex-wrap gap-2">
				{item.status === "submitted" && (
					<Button
						variant="secondary"
						disabled={decide.isPending}
						onClick={() =>
							once((done) => decide.mutate({ status: "contacting" }, done))
						}
					>
						{t("Bog‘lanilmoqda deb belgilash", "Отметить: связываемся")}
					</Button>
				)}
				<Button
					disabled={!store.data || !plans || decide.isPending}
					onClick={() => setOpen("grant")}
				>
					{t("Tarif berish", "Выдать тариф")}
				</Button>
				<Button
					variant="danger-soft"
					disabled={decide.isPending}
					onClick={() => {
						decide.reset();
						setOpen("reject");
					}}
				>
					{t("Rad etish", "Отклонить")}
				</Button>
			</div>
			{store.error && (
				<Failed error={store.error} retry={() => void store.refetch()} />
			)}
			{problem && open !== "reject" && (
				<p role="alert" className="mt-3 mb-0 text-danger">
					{problem}
				</p>
			)}
			{open === "grant" && store.data && (
				<GrantDialog
					id={item.store_id}
					data={store.data}
					plans={plans}
					request={item}
					onClose={() => setOpen(undefined)}
				/>
			)}
			{open === "reject" && (
				<ConfirmDialog
					title={t("Ariza rad etilsinmi?", "Отклонить заявку?")}
					text={t(
						"Do‘kon egasi faqat holatni ko‘radi, sababni ko‘rmaydi.",
						"Владелец увидит только статус, но не причину.",
					)}
					tone="danger"
					cancel={t("Bekor qilish", "Отмена")}
					confirm={t("Rad etish", "Отклонить")}
					confirmDisabled={!reason.trim()}
					busy={decide.isPending}
					error={problem}
					onCancel={() => setOpen(undefined)}
					onConfirm={() =>
						once((done) =>
							decide.mutate(
								{ status: "rejected", reason: reason.trim() },
								done,
							),
						)
					}
				>
					<ReasonField value={reason} onChange={setReason} />
				</ConfirmDialog>
			)}
		</Card>
	);
}
