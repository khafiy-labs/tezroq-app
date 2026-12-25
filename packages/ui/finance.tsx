import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { cn } from "./cn";
import { orderNumber } from "./format";
import {
	dateTime,
	ListPanel,
	Pager,
	RefreshButton,
	SearchField,
	Segments,
	Tabs,
	Toolbar,
} from "./list";
import { useLoading } from "./loader";
import { OrderLink } from "./order-detail";
import { ListError } from "./orders";
import { ApiError, request, type Store } from "./session";
import { EmptyState } from "./states";
import { display, localized } from "./workspace";

type Entry = {
	source_id: string;
	kind: string;
	debit: string;
	credit: string;
	created_at: string;
	currency: string;
	amount_minor: string;
	order_id?: string | null;
	reason?: string | null;
};
type Page = {
	items: Entry[];
	order_numbers?: Record<string, number>;
	next_cursor?: string | null;
};
type Kind = "" | "receipt" | "expense" | "refund";
type Mode = "simple" | "ledger";

const kinds: { key: Kind; uz: string; ru: string }[] = [
	{ key: "", uz: "Barchasi", ru: "Все" },
	{ key: "receipt", uz: "Kirim", ru: "Поступление" },
	{ key: "expense", uz: "Xarajat", ru: "Расход" },
	{ key: "refund", uz: "Pul qaytarish", ru: "Возврат денег" },
];
/** Money that came in has a plus. A reversal brings the money back. */
const incoming = (kind: string) => kind === "receipt" || kind === "reversal";
function name(entry: Entry, ru: boolean) {
	if (entry.kind === "reversal")
		return entry.credit === "expense"
			? ru
				? "Расход отменён"
				: "Xarajat bekor qilindi"
			: ru
				? "Возврат денег отменён"
				: "Pul qaytarish bekor qilindi";
	const kind = kinds.find(({ key }) => key === entry.kind);
	return kind ? kind[ru ? "ru" : "uz"] : localized(entry.kind, ru);
}
const modeKey = "tezroq:journal";
function savedMode(): Mode {
	try {
		return localStorage.getItem(modeKey) === "ledger" ? "ledger" : "simple";
	} catch {
		return "simple";
	}
}
/** The money of the store: a plain list, or the ledger with debit and credit. */
export function Journal({
	store,
	ru,
	waiting,
}: {
	store?: Store;
	ru: boolean;
	waiting: boolean;
}) {
	const [mode, setMode] = useState(savedMode);
	const [kind, setKind] = useState<Kind>("");
	const [history, setHistory] = useState<string[]>([]);
	const [query, setQuery] = useState("");
	const ledger = mode === "ledger";
	const cursor = history.at(-1) ?? "";
	const id = store?.store_id ?? "";
	const journal = useQuery<Page>({
		queryKey: ["transactions", id, mode, ledger ? "" : kind, cursor],
		enabled: !waiting,
		retry: false,
		gcTime: 0,
		placeholderData: (old, last) =>
			last?.queryKey[1] === id && last.queryKey[2] === mode ? old : undefined,
		queryFn: ({ signal }) => {
			if (!store) throw new ApiError(409);
			const params = new URLSearchParams({ order: "desc" });
			if (!ledger)
				params.set("kind", kind || "receipt,expense,refund,reversal");
			if (cursor) params.set("cursor", cursor);
			return request<Page>(
				`stores/${encodeURIComponent(id)}/journal?${params}`,
				{ signal },
			);
		},
	});
	useLoading(waiting || journal.isPending);
	const money = (entry: Entry) =>
		display(entry.amount_minor, "amount_minor", entry.currency, ru);
	const text = query.trim().toLowerCase();
	const rows = (journal.data?.items ?? []).filter(
		(entry) =>
			!ledger ||
			!text ||
			[
				localized(entry.kind, ru),
				localized(entry.debit, ru),
				localized(entry.credit, ru),
				dateTime(entry.created_at),
				money(entry),
			].some((value) => value.toLowerCase().includes(text)),
	);
	const numbers = journal.data?.order_numbers ?? {};
	const next = journal.data?.next_cursor ?? "";
	const head = "px-3 py-2.5 text-start type-caption whitespace-nowrap";
	const cell = "min-w-0 sm:px-3 sm:py-3";
	const permissions = store?.permissions ?? [];
	function change(next: Mode) {
		setMode(next);
		setHistory([]);
		setQuery("");
		try {
			localStorage.setItem(modeKey, next);
		} catch {
			/* The choice stays for this visit. */
		}
	}
	return (
		<ListPanel>
			{!ledger && (
				<Tabs
					label={ru ? "Вид операции" : "Amal turi"}
					value={kind}
					onChange={(next) => {
						setKind(next);
						setHistory([]);
					}}
					items={kinds.map((item) => ({
						key: item.key,
						label: ru ? item.ru : item.uz,
					}))}
				/>
			)}
			<Toolbar>
				<Segments
					label={ru ? "Режим" : "Ko‘rinish"}
					value={mode}
					onChange={change}
					items={[
						{ key: "simple", label: ru ? "Простой" : "Oddiy" },
						{ key: "ledger", label: ru ? "Бухгалтерский" : "Buxgalteriya" },
					]}
				/>
				{ledger && (
					<SearchField
						className="max-sm:order-last sm:w-56"
						label={ru ? "Поиск на странице" : "Sahifada qidirish"}
						value={query}
						onChange={setQuery}
					/>
				)}
				<span className="ms-auto">
					<RefreshButton
						ru={ru}
						busy={journal.isFetching}
						disabled={waiting || journal.isPending}
						onClick={() => void journal.refetch()}
					/>
				</span>
			</Toolbar>
			{journal.isError ? (
				<ListError
					error={journal.error}
					ru={ru}
					retry={() => void journal.refetch()}
				/>
			) : !journal.isPending && !rows.length ? (
				<EmptyState
					title={
						text || kind
							? ru
								? "Ничего не найдено"
								: "Natija topilmadi"
							: ru
								? "Деньги ещё не поступали и не расходовались"
								: "Hali pul kirimi yoki chiqimi yo‘q"
					}
				/>
			) : (
				<table
					aria-busy={journal.isFetching}
					className={cn(
						"w-full border-collapse text-start type-table transition-opacity",
						journal.isPlaceholderData && "opacity-60",
					)}
				>
					<thead className="border-b border-divider bg-panel-sunken text-muted max-sm:sr-only">
						<tr>
							<th className={head}>{ru ? "Дата" : "Sana"}</th>
							<th className={head}>{ru ? "Операция" : "Amal"}</th>
							{ledger && (
								<>
									<th className={head}>{ru ? "Дебет" : "Debet"}</th>
									<th className={head}>{ru ? "Кредит" : "Kredit"}</th>
								</>
							)}
							<th className={cn(head, "text-end")}>{ru ? "Сумма" : "Summa"}</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((entry) => (
							<tr
								key={[entry.source_id, entry.kind, entry.debit].join()}
								className="border-b border-divider last:border-b-0 hover:bg-panel-sunken max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-1 max-sm:p-4"
							>
								<td
									className={cn(
										cell,
										"text-muted tabular-nums sm:whitespace-nowrap max-sm:order-3 max-sm:col-span-2",
									)}
								>
									{dateTime(entry.created_at)}
								</td>
								{ledger ? (
									<>
										<td className={cn(cell, "font-semibold")}>
											{localized(entry.kind, ru)}
										</td>
										<td className={cn(cell, "max-sm:order-4")}>
											<span className="text-muted sm:hidden">
												{ru ? "Дебет" : "Debet"}:{" "}
											</span>
											{localized(entry.debit, ru)}
										</td>
										<td className={cn(cell, "max-sm:order-5")}>
											<span className="text-muted sm:hidden">
												{ru ? "Кредит" : "Kredit"}:{" "}
											</span>
											{localized(entry.credit, ru)}
										</td>
									</>
								) : (
									<td className={cell}>
										<span className="font-semibold">{name(entry, ru)}</span>
										<span className="block type-small text-muted [overflow-wrap:anywhere]">
											{entry.order_id ? (
												<>
													{ru ? "Заказ" : "Buyurtma"}{" "}
													{permissions.includes("order.read") ? (
														<OrderLink
															id={entry.order_id}
															number={numbers[entry.order_id]}
															path={`stores/${encodeURIComponent(id)}/orders`}
															ru={ru}
															editable={permissions.includes("order.update")}
															payable={permissions.includes("finance.record")}
														/>
													) : (
														orderNumber(numbers[entry.order_id], entry.order_id)
													)}
												</>
											) : (
												entry.reason
											)}
											{entry.kind === "receipt" &&
												` · ${localized(entry.debit, ru)}`}
										</span>
									</td>
								)}
								<td
									className={cn(
										cell,
										"text-end font-semibold whitespace-nowrap tabular-nums",
										ledger && "max-sm:order-2",
										!ledger && incoming(entry.kind) && "text-success",
									)}
								>
									{!ledger && (incoming(entry.kind) ? "+" : "−")}
									{money(entry)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			<Pager
				ru={ru}
				page={history.length + 1}
				back={!!cursor}
				next={!!next}
				busy={journal.isPlaceholderData}
				onBack={() => setHistory(history.slice(0, -1))}
				onNext={() => setHistory([...history, next])}
			/>
		</ListPanel>
	);
}
