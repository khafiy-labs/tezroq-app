import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	Check,
	ChevronDown,
	HardDrive,
	Package,
	ShoppingBag,
	Star,
	Users,
} from "lucide-react";
import { useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import type { Offer } from "./plan";
import { planAmount, planMetrics, planPrice } from "./plan-limit";
import { request } from "./session";

/** The page names the limits that a new seller compares first. */
const primary = [
	["orders", ShoppingBag],
	["products", Package],
	["staff", Users],
	["storage_bytes", HardDrive],
] as const;
const details = [
	"skus",
	"categories",
	"product_images",
	"import_rows",
	"import_job_rows",
];
const always: [string, string][] = [
	["O‘z Telegram botingiz", "Свой Telegram-бот"],
	["Ombor va band qilingan mahsulotlar", "Склад и бронирование товаров"],
	["Mijozlar bilan yozishma", "Переписка с клиентами"],
	["Pul harakati va hisobotlar", "Движение денег и отчёты"],
];

/** The published plans. The platform panel changes them, so no price is in the code. */
export function LandingPlans({ ru }: { ru: boolean }) {
	const i = ru ? 1 : 0;
	const [expanded, setExpanded] = useState(false);
	const { data, isError, refetch } = useQuery({
		queryKey: ["published-plans"],
		queryFn: ({ signal }) =>
			request<{ plans: Offer[] }>("plans", { signal, cache: "default" }),
		retry: 1,
		staleTime: 5 * 60_000,
	});
	const plans = data?.plans ?? [];
	const available = (key: string) =>
		plans.some((plan) => typeof plan.limits[key] === "number");
	const extra = details.filter(available);
	const rows = [
		...primary.filter(([key]) => available(key)),
		...(expanded ? extra.map((key) => [key, null] as const) : []),
	];
	const highlight = "bg-accent-soft text-link";
	return (
		<>
			{isError ? (
				<div className="grid justify-items-start gap-4 rounded-2xl border border-divider p-6">
					<output>
						{ru
							? "Тарифы не загрузились. Начать можно бесплатно."
							: "Tariflar yuklanmadi. Bepul boshlashingiz mumkin."}
					</output>
					<Button
						variant="secondary"
						className="min-h-11"
						onClick={() => void refetch()}
					>
						{ru ? "Повторить" : "Qayta urinish"}
					</Button>
				</div>
			) : (
				<div className="overflow-hidden rounded-3xl border border-divider bg-panel shadow-sm">
					{!data ? (
						<output
							className="block min-h-96 animate-pulse bg-panel-sunken motion-reduce:animate-none"
							aria-label={ru ? "Загрузка тарифов" : "Tariflar yuklanmoqda"}
						/>
					) : (
						<div className="overflow-x-auto">
							<table
								className="w-full table-fixed border-collapse text-center tabular-nums"
								aria-label={ru ? "Сравнение тарифов" : "Tariflarni taqqoslash"}
								style={{ minWidth: plans.length * 90 }}
							>
								<thead>
									<tr>
										<th
											scope="col"
											className="w-0 p-0 text-start text-lg font-semibold md:w-[26%] md:px-6"
										>
											<span className="max-md:sr-only">
												{ru ? "Стоимость в месяц" : "Oylik narx"}
											</span>
										</th>
										{plans.map((plan) => {
											const focus = plan.code === "start";
											const [amount, period] = planPrice(
												plan.price_minor,
												ru,
											).split(" / ");
											const split = amount.lastIndexOf("\u00a0");
											return (
												<th
													key={plan.code}
													scope="col"
													className={cn(
														"relative px-1 pt-10 pb-5 align-top md:px-2 md:pb-7",
														focus && "bg-accent-soft",
													)}
												>
													{focus && (
														<span className="absolute inset-x-0 top-0 flex h-7 items-center justify-center gap-1 bg-selgo-600 text-[10px] font-semibold text-white md:text-xs">
															<Star
																aria-hidden="true"
																size={13}
																className="hidden sm:block"
																fill="currentColor"
															/>
															{ru ? "Рекомендуем" : "Tavsiya"}
														</span>
													)}
													<h3
														className={cn(
															"m-0 text-[clamp(0.75rem,3.6vw,1.25rem)] font-semibold tracking-tight [overflow-wrap:anywhere]",
															focus && "text-link",
														)}
													>
														{ru ? plan.name_ru : plan.name_uz}
													</h3>
													<p
														className={cn(
															"m-0 mt-2 text-[clamp(1rem,4.7vw,1.75rem)] leading-tight font-bold tracking-tight lg:text-3xl",
															focus && "text-link",
														)}
													>
														{period && split > 0 ? (
															<>
																{amount.slice(0, split)}{" "}
																<span className="mt-1 block text-xs font-medium tracking-normal text-muted md:text-sm">
																	{amount.slice(split + 1)} / {period}
																</span>
															</>
														) : (
															<span className="max-sm:text-[clamp(.8125rem,4vw,1.25rem)]">
																{amount}
															</span>
														)}
													</p>
												</th>
											);
										})}
									</tr>
								</thead>
								<tbody>
									{rows.map(([key, Icon]) => (
										<tr
											key={key}
											className="border-t border-divider max-md:relative"
										>
											<th
												scope="row"
												className="p-0 text-sm font-medium text-muted md:px-6 md:py-4 md:text-start md:text-base"
											>
												<span className="inline-flex items-center gap-2.5 max-md:absolute max-md:inset-x-0 max-md:top-2 max-md:justify-center">
													{Icon && (
														<Icon
															size={18}
															className="hidden shrink-0 md:block"
															aria-hidden="true"
														/>
													)}
													{planMetrics[key][i]}
												</span>
											</th>
											{plans.map((plan) => {
												const value = plan.limits[key];
												return (
													<td
														key={plan.code}
														className={cn(
															"px-1 pt-8 pb-2.5 text-sm font-semibold md:py-4 md:text-base",
															plan.code === "start" && highlight,
														)}
													>
														{typeof value !== "number"
															? "—"
															: value
																? planAmount(key, value, ru)
																: ru
																	? "Нет"
																	: "Yo‘q"}
													</td>
												);
											})}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
					{extra.length > 0 && (
						<button
							type="button"
							aria-expanded={expanded}
							onClick={() => setExpanded(!expanded)}
							className="flex min-h-13 w-full cursor-pointer items-center justify-center gap-2 border-0 border-t border-solid border-divider bg-panel text-sm font-semibold text-link hover:bg-panel-sunken"
						>
							{expanded
								? ru
									? "Свернуть"
									: "Kamroq ko‘rsatish"
								: ru
									? "Сравнить все лимиты"
									: "Barcha limitlarni solishtirish"}
							<ChevronDown
								aria-hidden="true"
								size={17}
								className={cn(expanded && "rotate-180")}
							/>
						</button>
					)}
				</div>
			)}
			<div className="mt-6 flex flex-col items-center justify-between gap-5 rounded-2xl bg-panel p-5 text-center md:flex-row md:px-7 md:text-start">
				<div>
					<h3 className="m-0 text-base font-semibold">
						{ru ? "Есть в каждом тарифе" : "Hamma tarifda bor"}
					</h3>
					<ul className="m-0 mt-2 grid list-none gap-x-6 gap-y-1 p-0 text-start text-sm text-muted sm:grid-cols-2">
						{always.map((text) => (
							<li key={text[0]} className="flex items-start gap-2">
								<Check
									aria-hidden="true"
									size={16}
									className="mt-1 shrink-0 text-link"
								/>
								{text[i]}
							</li>
						))}
					</ul>
				</div>
				<Link
					to="/open"
					className="inline-flex min-h-12 shrink-0 items-center justify-center gap-3 rounded-full bg-accent px-6 font-semibold text-on-accent no-underline hover:bg-accent-hover max-md:w-full"
				>
					{ru ? "Начать бесплатно" : "Bepul boshlash"}
					<ArrowRight size={18} aria-hidden="true" />
				</Link>
			</div>
		</>
	);
}
