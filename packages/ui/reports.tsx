import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { Button } from "./button";
import { DayBars, dayText } from "./charts";
import { cn } from "./cn";
import { controlClass } from "./components";
import { moneyText } from "./format";
import { ListPanel, RefreshButton, Segments } from "./list";
import { useLoading } from "./loader";
import { KpiCard } from "./order";
import { ListError } from "./orders";
import { ApiError, request, type Store } from "./session";
import { EmptyState } from "./states";
import { display } from "./workspace";

const measures = [
	["sales_minor", "Savdo", "Продажи"],
	["receipts_minor", "Qabul qilingan to‘lovlar", "Полученные оплаты"],
	["refunds_minor", "Qaytarilgan pul", "Возвращённые деньги"],
	["expenses_minor", "Xarajat", "Расход"],
] as const;
type Measure = (typeof measures)[number][0];
type Sums = Partial<Record<Measure, string>>;
type Counts = {
	inquiries?: number;
	orders?: number;
	order_value_minor?: string;
	completed_orders?: number;
	payment_count?: number;
};
type Report = Sums &
	Counts & {
		currency: string;
		cost_incomplete?: boolean;
		journal_warning?: boolean;
		days?: ({ day: string } & Sums & Counts)[];
		customers?: {
			id: string;
			name?: string;
			orders?: number;
			sales_minor?: string;
		}[];
	};
const maxDays = 92;
const isoDay = (date: Date) => new Intl.DateTimeFormat("sv-SE").format(date);
function daysAgo(count: number) {
	const date = new Date();
	date.setDate(date.getDate() - count);
	return isoDay(date);
}
type Period = "1" | "7" | "30" | "custom";
/** Quotes a cell. A leading formula sign must not run in a spreadsheet. */
export function csvCell(value: string) {
	const formula = /^[=+\-@\t\r]/.test(value) && !/^-?[\d.]+$/.test(value);
	return `"${(formula ? "'" : "") + value.replaceAll('"', '""')}"`;
}
const plain = (minor = "0") => {
	const digits = minor.replace("-", "").padStart(3, "0");
	return `${minor.startsWith("-") ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
};
function download(report: Report, from: string, to: string, ru: boolean) {
	const index = ru ? 2 : 1;
	const hasCounts = report.orders !== undefined;
	const countLabels = ru
		? [
				"Вопросы",
				"Заказы",
				"Сумма заказов",
				"Завершённые заказы",
				"Количество оплат",
			]
		: [
				"Savollar",
				"Buyurtmalar",
				"Buyurtmalar summasi",
				"Yakunlangan buyurtmalar",
				"To‘lovlar soni",
			];
	const counts = (r: Counts) =>
		hasCounts
			? [
					String(r.inquiries ?? 0),
					String(r.orders ?? 0),
					plain(r.order_value_minor),
					String(r.completed_orders ?? 0),
					String(r.payment_count ?? 0),
				]
			: [];
	const lines = [
		[
			ru ? "Дата" : "Sana",
			...measures.map((m) => m[index]),
			...(hasCounts ? countLabels : []),
		],
		...(report.days ?? []).map((row) => [
			row.day,
			...measures.map(([key]) => plain(row[key])),
			...counts(row),
		]),
		[
			ru ? "Итого" : "Jami",
			...measures.map(([key]) => plain(report[key])),
			...counts(report),
		],
	];
	// Excel reads UTF-8 only with this mark.
	const text =
		"\ufeff" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n");
	const url = URL.createObjectURL(
		new Blob([text], { type: "text/csv;charset=utf-8" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = `hisobot-${from}_${to}.csv`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function Reports({
	store,
	ru,
	waiting,
}: {
	store?: Store;
	ru: boolean;
	waiting: boolean;
}) {
	const [period, setPeriod] = useState<Period>("7");
	const [custom, setCustom] = useState(() => ({
		from: daysAgo(6),
		to: daysAgo(0),
	}));
	const [measure, setMeasure] = useState<Measure>("sales_minor");
	const { from, to } =
		period === "custom"
			? custom
			: { from: daysAgo(Number(period) - 1), to: daysAgo(0) };
	const length =
		Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
	const valid = length >= 1 && length <= maxDays;
	const id = store?.store_id ?? "";
	const query = useQuery<Report>({
		queryKey: ["reports", id, from, to],
		enabled: !waiting && valid,
		retry: false,
		gcTime: 0,
		placeholderData: (old, last) =>
			last?.queryKey[1] === id ? old : undefined,
		queryFn: ({ signal }) => {
			if (!store) throw new ApiError(409);
			return request<Report>(
				`stores/${encodeURIComponent(id)}/reports/sales/range?${new URLSearchParams({ from, to })}`,
				{ signal },
			);
		},
	});
	useLoading(waiting || (valid && query.isPending));
	const report = query.isError || !valid ? undefined : query.data;
	const index = ru ? 2 : 1;
	const currency =
		report && report.currency !== "UZS" ? report.currency : ru ? "сум" : "so‘m";
	const days = report?.days ?? [];
	const named = measures.find(([key]) => key === measure) ?? measures[0];
	const canExport = store?.permissions?.includes("report.export");
	const head = "px-4 py-2.5 text-start type-caption whitespace-nowrap";
	return (
		<div className="grid min-w-0 gap-4">
			<div className="flex flex-wrap items-end gap-3">
				<Segments
					label={ru ? "Период" : "Davr"}
					value={period}
					onChange={(next) => {
						if (next === "custom") setCustom({ from, to });
						setPeriod(next);
					}}
					items={[
						{ key: "1", label: ru ? "Сегодня" : "Bugun" },
						{ key: "7", label: ru ? "7 дней" : "7 kun" },
						{ key: "30", label: ru ? "30 дней" : "30 kun" },
						{ key: "custom", label: ru ? "Период" : "Davr" },
					]}
				/>
				{period === "custom" && (
					<div className="flex min-w-0 flex-wrap gap-2">
						{(
							[
								["from", "Dan", "С"],
								["to", "Gacha", "По"],
							] as const
						).map(([key, uz, rus]) => (
							<label
								key={key}
								className="flex items-center gap-2 type-small font-semibold"
							>
								{ru ? rus : uz}
								<input
									type="date"
									className={controlClass + " mt-0 w-auto"}
									value={custom[key]}
									onChange={(e) =>
										setCustom({ ...custom, [key]: e.target.value })
									}
								/>
							</label>
						))}
					</div>
				)}
				<div className="ms-auto flex gap-2">
					<RefreshButton
						ru={ru}
						busy={query.isFetching}
						disabled={waiting || !valid || query.isPending}
						onClick={() => void query.refetch()}
					/>
					{canExport && (
						<Button
							variant="secondary"
							disabled={!days.length || query.isPlaceholderData}
							onClick={() => report && download(report, from, to, ru)}
						>
							<Download aria-hidden="true" size={16} strokeWidth={1.8} />
							CSV
						</Button>
					)}
				</div>
			</div>
			{!valid ? (
				<p role="alert" className="m-0 text-danger">
					{ru
						? `Выберите период от 1 до ${maxDays} дней.`
						: `1 kundan ${maxDays} kungacha bo‘lgan davrni tanlang.`}
				</p>
			) : query.isError ? (
				<ListPanel>
					<ListError
						error={query.error}
						ru={ru}
						retry={() => void query.refetch()}
					/>
				</ListPanel>
			) : (
				<>
					<div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
						{measures.map((m) => (
							<KpiCard
								key={m[0]}
								label={m[index]}
								value={report?.[m[0]] ? moneyText(report[m[0]] ?? "0") : "—"}
								unit={report?.[m[0]] ? currency : undefined}
								pressed={measure === m[0]}
								onOpen={() => setMeasure(m[0])}
							/>
						))}
					</div>
					{report?.orders !== undefined && (
						<section
							aria-label={ru ? "Итоги продаж" : "Savdo natijalari"}
							className="grid grid-cols-2 gap-3 rounded-md border border-divider bg-panel p-4 sm:grid-cols-3 xl:grid-cols-5"
						>
							{(
								[
									[ru ? "Вопросы" : "Savollar", String(report.inquiries ?? 0)],
									[
										ru ? "Новые заказы" : "Yangi buyurtmalar",
										String(report.orders ?? 0),
									],
									[
										ru ? "Сумма заказов" : "Buyurtmalar summasi",
										moneyText(report.order_value_minor ?? "0") + " " + currency,
									],
									[
										ru ? "Завершённые заказы" : "Yakunlangan buyurtmalar",
										String(report.completed_orders ?? 0),
									],
									[
										ru ? "Количество оплат" : "To‘lovlar soni",
										String(report.payment_count ?? 0),
									],
								] as const
							).map(([label, value]) => (
								<div key={label} className="grid gap-1">
									<span className="type-small text-muted">{label}</span>
									<strong className="type-body-strong tabular-nums">
										{value}
									</strong>
								</div>
							))}
						</section>
					)}
					{!!(report?.cost_incomplete || report?.journal_warning) && (
						<p role="alert" className="m-0 text-warning">
							{ru
								? "Отчёт может быть неточным. Проверьте себестоимость товаров и раздел «Движение денег»."
								: "Hisobot aniq bo‘lmasligi mumkin. Mahsulotlar tannarxini va «Pul harakati» bo‘limini tekshiring."}
						</p>
					)}
					{days.length > 1 && (
						<figure className="m-0 grid min-w-0 gap-4 rounded-md border border-divider bg-panel p-4 shadow-card">
							<figcaption className="type-heading">
								{named[index]}{" "}
								<span className="type-small font-normal text-muted">
									{ru ? "по дням" : "kunlar bo‘yicha"}
								</span>
							</figcaption>
							<DayBars
								ru={ru}
								label={named[index]}
								bars={days.map((row) => ({
									day: row.day,
									value: BigInt(row[measure] ?? "0"),
								}))}
								format={(value) => `${moneyText(String(value))} ${currency}`}
							/>
							<details className="min-w-0">
								<summary className="cursor-pointer type-small font-semibold text-link">
									{ru ? "Таблица по дням" : "Kunlar jadvali"}
								</summary>
								<div className="mt-3 max-h-96 overflow-auto rounded-sm border border-divider">
									<table className="w-full border-collapse type-table">
										<thead className="sticky top-0 bg-panel-sunken text-muted">
											<tr>
												<th className={head}>{ru ? "Дата" : "Sana"}</th>
												{measures.map((m) => (
													<th key={m[0]} className={cn(head, "text-end")}>
														{m[index]}
													</th>
												))}
											</tr>
										</thead>
										<tbody>
											{[...days].reverse().map((row) => (
												<tr key={row.day} className="border-t border-divider">
													<td className="px-4 py-2 whitespace-nowrap">
														{dayText(row.day, ru)}
													</td>
													{measures.map(([key]) => (
														<td
															key={key}
															className="px-4 py-2 text-end whitespace-nowrap tabular-nums"
														>
															{moneyText(row[key] ?? "0")}
														</td>
													))}
												</tr>
											))}
										</tbody>
									</table>
								</div>
							</details>
						</figure>
					)}
					{report && (
						<ListPanel>
							<h2 className="m-0 border-b border-divider px-4 py-3 type-body-strong">
								{ru ? "Лучшие клиенты" : "Eng faol mijozlar"}
							</h2>
							{report.customers?.length ? (
								<table className="w-full border-collapse type-table">
									<thead className="bg-panel-sunken text-muted">
										<tr>
											<th className={head}>{ru ? "Клиент" : "Mijoz"}</th>
											<th className={cn(head, "text-end")}>
												{ru ? "Заказы" : "Buyurtmalar"}
											</th>
											<th className={cn(head, "text-end")}>
												{ru ? "Продажи" : "Savdo"}
											</th>
										</tr>
									</thead>
									<tbody>
										{report.customers.map((row, i) => (
											<tr key={row.id ?? i} className="border-t border-divider">
												<td className="px-4 py-2.5 [overflow-wrap:anywhere]">
													{row.name || "—"}
												</td>
												<td className="px-4 py-2.5 text-end tabular-nums">
													{row.orders ?? "—"}
												</td>
												<td className="px-4 py-2.5 text-end whitespace-nowrap tabular-nums">
													{display(
														row.sales_minor,
														"sales_minor",
														report.currency,
														ru,
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							) : (
								<EmptyState
									title={
										ru
											? "Продаж за этот период нет"
											: "Bu davrda savdo bo‘lmagan"
									}
								/>
							)}
						</ListPanel>
					)}
				</>
			)}
		</div>
	);
}
