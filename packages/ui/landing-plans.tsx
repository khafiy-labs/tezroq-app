import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { Button } from "./button";
import { cn } from "./cn";
import type { Offer } from "./plan";
import { planAmount, planMetrics, planPrice } from "./plan-limit";
import { request } from "./session";

/** The page names the limits that a new seller compares first. */
const shown = [
	"products",
	"skus",
	"orders",
	"staff",
	"categories",
	"product_images",
	"storage_bytes",
	"import_rows",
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
	const { data, isError, refetch } = useQuery({
		queryKey: ["published-plans"],
		queryFn: ({ signal }) =>
			request<{ plans: Offer[] }>("plans", { signal, cache: "default" }),
		retry: 1,
		staleTime: 5 * 60_000,
	});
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
				<ul
					aria-busy={!data}
					className="m-0 grid min-h-120 list-none overflow-hidden rounded-3xl border border-divider bg-panel p-0 lg:grid-cols-3"
				>
					{data?.plans.map((plan) => {
						const free = plan.price_minor === 0;
						const name = ru ? plan.name_ru : plan.name_uz;
						const [amount, period] = planPrice(plan.price_minor, ru).split(
							" / ",
						);
						return (
							<li
								key={plan.code}
								className="flex min-w-0 flex-col gap-6 border-divider p-6 max-lg:border-t max-lg:first:border-t-0 sm:p-8 lg:border-s lg:first:border-s-0"
							>
								<div>
									<h3 className="m-0 text-lg font-semibold">{name}</h3>
									<p className="m-0 mt-2 flex flex-wrap items-baseline gap-x-2">
										<strong className="text-3xl font-bold tracking-[-0.03em] tabular-nums">
											{amount}
										</strong>
										{period && <span className="text-muted">/ {period}</span>}
									</p>
								</div>
								<dl className="m-0 text-[15px]">
									{shown.map((metric) => {
										const limit = plan.limits[metric];
										if (typeof limit !== "number") return null;
										return (
											<div
												key={metric}
												className="flex justify-between gap-4 border-t border-divider py-2.5"
											>
												<dt className="text-muted">{planMetrics[metric][i]}</dt>
												<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
													{limit
														? planAmount(metric, limit, ru)
														: ru
															? "Нет"
															: "Yo‘q"}
												</dd>
											</div>
										);
									})}
								</dl>
								<Link
									to="/open"
									className={cn(
										"mt-auto flex min-h-12 items-center justify-center rounded-full px-5 text-center font-semibold no-underline",
										free
											? "bg-accent text-on-accent hover:bg-accent-hover"
											: "border border-divider text-ink hover:bg-panel-sunken",
									)}
								>
									{free
										? ru
											? "Начать бесплатно"
											: "Bepul boshlash"
										: ru
											? "Открыть и подать заявку"
											: "Do‘kon ochib, ariza berish"}
								</Link>
							</li>
						);
					})}
				</ul>
			)}
			<div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.4fr] lg:gap-16">
				<p className="m-0 max-w-120 text-muted">
					{ru
						? "Каждый магазин начинает с тарифа Free, срока у него нет. Другой тариф запрашивают в панели. Заявка ничего не списывает: мы свяжемся с вами."
						: "Har bir do‘kon Free tarifidan boshlaydi, uning muddati yo‘q. Boshqa tarif paneldan so‘raladi. Ariza pul yechmaydi, siz bilan bog‘lanamiz."}
				</p>
				<div>
					<h3 className="m-0 text-base font-semibold">
						{ru ? "Есть в каждом тарифе" : "Hamma tarifda bor"}
					</h3>
					<ul className="m-0 mt-3 grid list-none gap-x-6 gap-y-2 p-0 sm:grid-cols-2">
						{always.map((text) => (
							<li key={text[0]} className="flex gap-2.5">
								<Check
									aria-hidden="true"
									size={18}
									className="mt-0.75 shrink-0 text-link"
								/>
								{text[i]}
							</li>
						))}
					</ul>
				</div>
			</div>
		</>
	);
}
