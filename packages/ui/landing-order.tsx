import { ArrowRight, Check, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import collection from "./assets/forma.webp?url";
import telegram from "./assets/telegram.svg";
import { cn } from "./cn";
import { StatusBadge, type Tone } from "./components";

/** Texts are pairs: Uzbek, then Russian. */
type Text = [string, string];

/** The states of one order. The words are those of docs/glossary.md. */
const stages: {
	seller: Text;
	buyer: Text;
	tone: Tone;
	/** The next action of the seller. */
	action?: Text;
	/** In the stock, reserved. */
	stock: [number, number];
	paid?: boolean;
}[] = [
	{
		seller: ["Kutilmoqda", "Ожидает"],
		buyer: ["Do‘kon tasdig‘i kutilmoqda", "Ожидает подтверждения магазина"],
		tone: "warning",
		action: ["Buyurtmani tasdiqlash", "Подтвердить заказ"],
		stock: [5, 1],
	},
	{
		seller: ["Tasdiqlangan", "Подтверждён"],
		buyer: ["Tasdiqlandi", "Подтверждён"],
		tone: "info",
		action: ["Tayyor deb belgilash", "Отметить готовым"],
		stock: [5, 1],
	},
	{
		seller: ["Tayyor", "Готов"],
		buyer: ["Tayyor", "Готов"],
		tone: "info",
		action: ["Topshirilganini belgilash", "Отметить выдачу"],
		stock: [5, 1],
	},
	{
		seller: ["Topshirildi · To‘lov kutilmoqda", "Выдан · Ожидает оплаты"],
		buyer: ["Topshirildi · To‘lov kutilmoqda", "Выдан · Ожидает оплаты"],
		tone: "warning",
		action: ["To‘lovni qabul qilish", "Принять оплату"],
		stock: [4, 0],
	},
	{
		seller: ["Yakunlangan", "Завершён"],
		buyer: ["Yakunlandi", "Завершён"],
		tone: "success",
		stock: [4, 0],
		paid: true,
	},
];

const shirt = {
	backgroundImage: `url(${collection})`,
	backgroundPosition: "left top",
};
const button =
	"flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-[15px] font-semibold text-on-accent hover:bg-accent-hover";

/** One order on the phone of the buyer and in the panel of the seller. */
export function OrderDemo({ i }: { i: 0 | 1 }) {
	// -1 is the product page before the order.
	const [step, setStep] = useState(-1);
	const next = useRef<HTMLButtonElement>(null);
	const moved = useRef(false);
	const stage = stages[step];
	const [onHand, reserved] = stage?.stock ?? [5, 0];
	const currency = ["so‘m", "сум"][i];
	const price = `120 000 ${currency}`;
	// The pressed button is gone, so the focus goes to the next one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: each step has a new button.
	useEffect(() => {
		if (moved.current) next.current?.focus({ preventScroll: false });
	}, [step]);
	function go(to: number) {
		moved.current = true;
		setStep(to);
	}
	return (
		<section
			aria-label={["Buyurtma namoyishi", "Пример заказа"][i]}
			className="grid w-full items-center justify-items-center gap-5 sm:grid-cols-[minmax(0,15.5rem)_minmax(0,1fr)] sm:gap-0"
		>
			<div className="relative z-10 w-full max-w-66 rounded-[2.25rem] border border-divider bg-panel p-3 shadow-pop">
				<div className="flex items-center gap-2.5 px-1 pb-3 pt-1 text-sm">
					<img src={telegram} alt="" className="size-8" />
					<div className="min-w-0">
						<div className="truncate font-semibold">Forma</div>
						<div className="text-xs text-muted">
							{["Telegramdagi do‘kon", "Магазин в Telegram"][i]}
						</div>
					</div>
				</div>
				{stage ? (
					<div className="grid min-h-77 content-start gap-4 rounded-3xl bg-canvas p-4 text-sm">
						<div className="flex items-center gap-3">
							<div
								className="size-14 shrink-0 rounded-xl bg-size-[200%_200%]"
								style={shirt}
							/>
							<div>
								<div className="font-semibold">
									{["Buyurtma", "Заказ"][i]} №1042
								</div>
								<div className="tabular-nums text-muted">{price}</div>
							</div>
						</div>
						<ol className="m-0 grid list-none gap-2.5 p-0">
							{stages.map(({ buyer }, n) => (
								<li
									key={buyer[0]}
									aria-current={n === step ? "step" : undefined}
									className={cn(
										"flex items-start gap-2.5 leading-5",
										n > step ? "text-muted" : "text-ink",
										n === step && "font-semibold",
									)}
								>
									<span
										aria-hidden="true"
										className={cn(
											"mt-0.5 grid size-4 shrink-0 place-items-center rounded-full",
											n > step
												? "border border-border"
												: "bg-accent text-on-accent",
										)}
									>
										{n <= step && <Check size={11} strokeWidth={3} />}
									</span>
									{buyer[i]}
								</li>
							))}
						</ol>
					</div>
				) : (
					<div className="grid min-h-77 content-between gap-3">
						<div
							className="aspect-[5/4] rounded-3xl bg-size-[200%_200%]"
							style={shirt}
						/>
						<div className="px-1">
							<div className="text-sm">
								{["Paxta futbolka", "Хлопковая футболка"][i]}
							</div>
							<div className="text-lg font-bold tabular-nums">{price}</div>
							<div className="text-xs text-muted">
								{["Qora · M", "Чёрный · M"][i]}
							</div>
						</div>
						<button
							ref={next}
							type="button"
							className={button}
							onClick={() => go(0)}
						>
							{["Buyurtma berish", "Оформить заказ"][i]}
						</button>
					</div>
				)}
			</div>
			<div className="w-full min-w-0 rounded-2xl border border-divider bg-panel p-5 shadow-pop max-sm:max-w-100 sm:-ms-8 sm:py-7 sm:pe-6 sm:ps-14">
				<div className="text-sm text-muted">
					{["Boshqaruv paneli", "Панель управления"][i]}
				</div>
				<div
					aria-live="polite"
					className="mt-3 flex min-h-13 flex-wrap items-center justify-between gap-2"
				>
					<strong className="text-lg">
						{stage ? "№1042" : ["Buyurtma hali yo‘q", "Заказов пока нет"][i]}
					</strong>
					{stage && (
						<StatusBadge tone={stage.tone}>{stage.seller[i]}</StatusBadge>
					)}
				</div>
				<dl className="m-0 mt-2 text-sm">
					{(
						[
							[["Omborda bor", "Есть на складе"], onHand],
							[["Band qilingan", "Забронировано"], reserved],
							[["Sotish mumkin", "Можно продать"], onHand - reserved],
						] as [Text, number][]
					).map(([name, value]) => (
						<div
							key={name[0]}
							className="flex justify-between gap-3 border-t border-divider py-2.5"
						>
							<dt className="text-muted">{name[i]}</dt>
							<dd className="m-0 font-semibold tabular-nums">{value}</dd>
						</div>
					))}
					<div className="flex justify-between gap-3 border-t border-divider py-2.5">
						<dt className="text-muted">
							{["Qabul qilingan to‘lovlar", "Полученные оплаты"][i]}
						</dt>
						<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
							{stage?.paid ? price : `0 ${currency}`}
						</dd>
					</div>
				</dl>
				<div className="mt-3 grid min-h-12 items-center">
					{stage?.action ? (
						<button
							key={step}
							ref={next}
							type="button"
							className={button}
							onClick={() => go(step + 1)}
						>
							{stage.action[i]}
						</button>
					) : stage ? (
						<button
							ref={next}
							type="button"
							className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-divider px-4 text-[15px] font-semibold hover:bg-panel-sunken"
							onClick={() => go(-1)}
						>
							<RotateCcw aria-hidden="true" size={16} />
							{["Boshidan ko‘rish", "Посмотреть сначала"][i]}
						</button>
					) : (
						<p className="m-0 flex items-center gap-2 text-sm text-muted">
							<ArrowRight
								aria-hidden="true"
								size={16}
								className="shrink-0 -rotate-90 sm:rotate-180"
							/>
							{
								[
									"Telefonda «Buyurtma berish»ni bosing",
									"Нажмите «Оформить заказ» на телефоне",
								][i]
							}
						</p>
					)}
				</div>
			</div>
		</section>
	);
}
