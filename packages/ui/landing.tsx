import { Link } from "@tanstack/react-router";
import { ArrowRight, Moon, Plus, Sun } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Logo } from "./brand";
import { cn } from "./cn";
import { NavIcon } from "./icons";
import { OrderDemo } from "./landing-order";
import { LandingPlans } from "./landing-plans";

/** Texts are pairs: Uzbek, then Russian. */
type Text = [string, string];

const sections: [string, Text][] = [
	["imkoniyatlar", ["Imkoniyatlar", "Возможности"]],
	["qadamlar", ["Qanday boshlanadi", "Как начать"]],
	["tariflar", ["Tariflar", "Тарифы"]],
	["savollar", ["Savollar", "Вопросы"]],
];
/** The three answers to the question about the purchase in the first step. */
const ways: { name: Text; text: Text; fits: Text }[] = [
	{
		name: ["Mijoz o‘zi buyurtma beradi", "Клиент заказывает сам"],
		text: [
			"Narx va qoldiq aniq. Mijoz savatni rasmiylashtiradi, siz tasdiqlaysiz.",
			"Цена и остаток известны. Клиент оформляет корзину, вы подтверждаете.",
		],
		fits: ["Kiyim, kosmetika", "Одежда, косметика"],
	},
	{
		name: ["Avval kelishasiz", "Сначала договариваетесь"],
		text: [
			"Mijoz istagini yozadi. Siz narx, muddat va oldindan to‘lovni taklif qilasiz.",
			"Клиент пишет, что ему нужно. Вы предлагаете цену, срок и предоплату.",
		],
		fits: ["Tort, mebel", "Торты, мебель"],
	},
	{
		name: ["Buyurtma ham, savol ham", "И заказ, и вопрос"],
		text: [
			"Mijoz darhol buyurtma beradi yoki avval savol yozib, savatiga qaytadi.",
			"Клиент заказывает сразу или сначала спрашивает и возвращается к корзине.",
		],
		fits: ["Gullar, tayyor shirinliklar", "Цветы, готовые сладости"],
	},
];
const track: Text[] = [
	["Tasdiqlandi", "Подтверждён"],
	["Tayyorlanmoqda", "Готовится"],
	["Tayyor", "Готов"],
	["Topshirildi", "Выдан"],
];
const zones: [Text, string][] = [
	[["Sergeli tumani", "Сергелийский район"], "15 000"],
	[["Toshkent shahri", "Город Ташкент"], "25 000"],
	[["Toshkent viloyati", "Ташкентская область"], "40 000"],
];
const abilities: { icon: string; name: Text; text: Text }[] = [
	{
		icon: "products",
		name: ["Mahsulotlar", "Товары"],
		text: [
			"Rang va o‘lchamning har biriga alohida narx va qoldiq. Ko‘p mahsulotni Excel fayldan yuklaysiz.",
			"Отдельная цена и остаток для каждого цвета и размера. Много товаров загружаются из файла Excel.",
		],
	},
	{
		icon: "inventory",
		name: ["Ombor", "Склад"],
		text: [
			"Buyurtma tushishi bilan mahsulot band qilinadi. Oxirgi donani ikki kishi sotib ololmaydi.",
			"Товар бронируется сразу после заказа. Последнюю штуку не купят двое.",
		],
	},
	{
		icon: "payments",
		name: ["To‘lov", "Оплата"],
		text: [
			"Naqd yoki kartangizga o‘tkazma. Mijoz chekni yuboradi, siz pul kelganini tekshirib tasdiqlaysiz.",
			"Наличные или перевод на вашу карту. Клиент отправляет чек, вы проверяете деньги и подтверждаете.",
		],
	},
	{
		icon: "messages",
		name: ["Xabarlar", "Сообщения"],
		text: [
			"Mijoz do‘kon botiga yozadi, siz paneldan javob berasiz. Suhbat buyurtma yonida turadi.",
			"Клиент пишет боту магазина, вы отвечаете из панели. Переписка остаётся рядом с заказом.",
		],
	},
	{
		icon: "staff",
		name: ["Xodimlar", "Сотрудники"],
		text: [
			"Sotuvchi, omborchi va kuryerni taklif qilasiz. Har kim faqat o‘z ishini ko‘radi.",
			"Приглашайте продавца, кладовщика и курьера. Каждый видит только свою работу.",
		],
	},
	{
		icon: "reports",
		name: ["Moliya va hisobotlar", "Финансы и отчёты"],
		text: [
			"Savdo, qabul qilingan to‘lovlar, xarajat va qaytarilgan pul alohida ko‘rinadi.",
			"Продажи, полученные оплаты, расходы и возвраты денег видны отдельно.",
		],
	},
];
/** The steps of docs/store-onboarding.md. */
const steps: [Text, Text][] = [
	[
		["Do‘kon", "Магазин"],
		[
			"Nomini yozing va nima sotishingizni tanlang. Kategoriyalar tayyor holda chiqadi.",
			"Введите название и выберите, что продаёте. Категории появятся готовыми.",
		],
	],
	[
		["Mahsulot", "Товар"],
		[
			"Bitta mahsulot yetarli: rasm, narx va qoldiq.",
			"Достаточно одного товара: фото, цена и остаток.",
		],
	],
	[
		["Olish va to‘lov", "Получение и оплата"],
		[
			"Olib ketish yoki yetkazish, naqd yoki o‘tkazma. Keyin o‘zgartirsa bo‘ladi.",
			"Самовывоз или доставка, наличные или перевод. Потом можно изменить.",
		],
	],
	[
		["Telegram", "Telegram"],
		[
			"O‘z botingizni ulang va do‘kon havolasini mijozlarga yuboring.",
			"Подключите своего бота и отправьте клиентам ссылку на магазин.",
		],
	],
];
const questions: [Text, Text][] = [
	[
		[
			"Mijoz biror narsa o‘rnatadimi?",
			"Нужно ли клиенту что-то устанавливать?",
		],
		[
			"Yo‘q. Do‘kon Telegramning o‘zida ochiladi, havolani bosish kifoya.",
			"Нет. Магазин открывается в самом Telegram, достаточно нажать на ссылку.",
		],
	],
	[
		["Pul kimga tushadi?", "Кому приходят деньги?"],
		[
			"To‘g‘ridan-to‘g‘ri sizga: naqd yoki o‘zingiz ko‘rsatgan karta va hisob raqamiga. Selgo mijoz pulini o‘zida saqlamaydi. Karta orqali onlayn to‘lov hozircha yo‘q.",
			"Напрямую вам: наличными или на карту и счёт, которые вы указали. Selgo не хранит деньги клиентов. Онлайн-оплаты картой пока нет.",
		],
	],
	[
		["Bot qanday ulanadi?", "Как подключить бота?"],
		[
			"Telegramdagi @BotFather orqali bot yaratasiz va u bergan kalitni panelga qo‘yasiz. Botning nomi, rasmi va salomlashish xabarini paneldan o‘zgartirasiz.",
			"Создайте бота через @BotFather в Telegram и вставьте полученный ключ в панель. Название, фото и приветствие бота меняются в панели.",
		],
	],
	[
		[
			"Oylik buyurtma limiti tugasa, nima bo‘ladi?",
			"Что будет, если закончится лимит заказов на месяц?",
		],
		[
			"Eski buyurtmalar, to‘lovlar va mahsulotlaringiz saqlanadi, ular bilan ishlayverasiz. Limit har oyning birinchi kuni yangilanadi yoki paneldan boshqa tarif so‘raysiz.",
			"Прежние заказы, оплаты и товары сохранятся, работа с ними продолжится. Лимит обновляется первого числа каждого месяца, или запросите другой тариф в панели.",
		],
	],
	[
		["Dasturchi kerakmi?", "Нужен ли программист?"],
		[
			"Yo‘q. Do‘kon nomi, rangi, mahsulot va narxlarni o‘zingiz kiritasiz va istagan payt o‘zgartirasiz.",
			"Нет. Название, цвет, товары и цены вы вводите сами и меняете в любое время.",
		],
	],
];

const wide = "mx-auto w-full max-w-304 px-5 sm:px-8";
const section = "scroll-mt-18 py-16 sm:py-24";
const title =
	"m-0 font-bold tracking-[-0.03em] text-3xl/[1.12] text-balance sm:text-[2.75rem]/[1.08]";
const cardTitle = "m-0 text-xl/[1.25] font-bold tracking-[-0.02em]";

function OpenStore({
	children,
	onBrand,
}: {
	children: ReactNode;
	onBrand?: boolean;
}) {
	return (
		<Link
			to="/open"
			className={cn(
				"relative inline-flex min-h-13 items-center justify-center gap-3 rounded-full px-7 text-base font-semibold no-underline",
				onBrand
					? "bg-white text-selgo-600 hover:bg-selgo-100 focus-visible:outline-white"
					: "bg-accent text-on-accent hover:bg-accent-hover",
			)}
		>
			{children} <ArrowRight aria-hidden="true" size={18} />
		</Link>
	);
}

/** The home page of a visitor without a session. */
export function Landing({
	ru,
	setLang,
	dark,
	setDark,
}: {
	ru: boolean;
	setLang: (lang: "uz-Latn" | "ru") => void;
	dark: boolean;
	setDark: (dark: boolean) => void;
}) {
	const [scrolled, setScrolled] = useState(false);
	useEffect(() => {
		const sync = () => setScrolled(window.scrollY > 12);
		sync();
		window.addEventListener("scroll", sync, { passive: true });
		return () => window.removeEventListener("scroll", sync);
	}, []);
	const i = ru ? 1 : 0;
	const t = (uz: string, rus: string) => (ru ? rus : uz);
	const open = t("Do‘kon ochish", "Открыть магазин");
	const quiet =
		"inline-flex min-h-11 items-center rounded-full px-3 font-medium whitespace-nowrap text-ink no-underline hover:bg-panel-sunken";
	return (
		<div
			id="top"
			className="min-h-dvh overflow-x-clip bg-panel pt-(--tg-safe-top) text-base/[1.6] text-ink dark:bg-canvas"
		>
			<div
				className={cn(
					"sticky top-0 z-30 border-b transition-colors motion-reduce:transition-none",
					scrolled
						? "border-divider bg-panel/95 backdrop-blur-md dark:bg-canvas/95"
						: "border-transparent",
				)}
			>
				<header
					className={cn(
						wide,
						"flex h-16 items-center justify-between gap-2 text-sm max-sm:px-3 sm:h-18",
					)}
				>
					<Logo variant="full" />
					<nav
						aria-label={t("Sahifa bo‘limlari", "Разделы страницы")}
						className="hidden gap-7 font-medium lg:flex"
					>
						{sections.map(([id, text]) => (
							<a
								key={id}
								href={`#${id}`}
								className="text-muted no-underline hover:text-link"
							>
								{text[i]}
							</a>
						))}
					</nav>
					<div className="flex items-center sm:gap-1">
						<button
							type="button"
							lang={ru ? "uz-Latn" : "ru"}
							aria-label={ru ? "O‘zbekcha" : "Русский"}
							className={quiet}
							onClick={() => setLang(ru ? "uz-Latn" : "ru")}
						>
							{ru ? "UZ" : "RU"}
						</button>
						<button
							type="button"
							aria-label={t("Qorong‘i rejim", "Тёмный режим")}
							aria-pressed={dark}
							className={quiet}
							onClick={() => setDark(!dark)}
						>
							{dark ? (
								<Sun aria-hidden="true" size={19} />
							) : (
								<Moon aria-hidden="true" size={19} />
							)}
						</button>
						<Link to="/sign-in" className={quiet}>
							{t("Kirish", "Войти")}
						</Link>
						<Link
							to="/open"
							className="ms-1 inline-flex min-h-11 items-center rounded-full bg-accent px-5 font-semibold whitespace-nowrap text-on-accent no-underline hover:bg-accent-hover max-sm:hidden"
						>
							{open}
						</Link>
					</div>
				</header>
			</div>
			<main className="isolate">
				<div
					className={cn(
						wide,
						"grid items-center gap-x-10 gap-y-12 pt-10 pb-16 sm:pt-16 sm:pb-24 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]",
					)}
				>
					<div>
						<h1 className="m-0 text-balance text-[clamp(2.25rem,9.5vw,3.75rem)]/[1.05] font-bold tracking-[-0.035em]">
							{t("Do‘koningiz endi", "Ваш магазин теперь")}{" "}
							<span className="text-link">{t("Telegramda", "в Telegram")}</span>
						</h1>
						<p className="m-0 mt-5 max-w-125 text-[17px]/[1.6] text-muted sm:text-lg/[1.6]">
							{t(
								"Mijoz Telegramdan chiqmasdan buyurtma beradi. Buyurtma, ombor, to‘lov va yozishmalar sizda bitta panelda turadi.",
								"Клиент заказывает, не выходя из Telegram. Заказы, склад, оплата и переписка у вас в одной панели.",
							)}
						</p>
						<div className="mt-7">
							<OpenStore>{open}</OpenStore>
						</div>
						<p className="m-0 mt-3 text-sm text-muted">
							{t(
								"Bepul tarifda boshlaysiz. Birinchi kirishda hisob o‘zi ochiladi.",
								"Начните с бесплатного тарифа. Аккаунт создаётся при первом входе.",
							)}
						</p>
					</div>
					<div className="relative min-w-0">
						<div
							aria-hidden="true"
							className="pointer-events-none absolute -inset-x-5 -inset-y-14 -z-10 text-selgo-200 sm:-inset-x-8 sm:-inset-y-24 lg:-inset-x-14 lg:-inset-y-36 dark:text-selgo-700 [--pitch:18px] sm:[--pitch:26px]"
							style={{
								background:
									"radial-gradient(circle, currentColor 0 22%, transparent 25%) center / var(--pitch) var(--pitch)",
								maskImage:
									"radial-gradient(ellipse closest-side, black 45%, transparent 100%)",
							}}
						/>
						<OrderDemo i={i} />
					</div>
				</div>

				<section id="imkoniyatlar" className="relative scroll-mt-18">
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 -top-24 bottom-0 -z-20 bg-linear-to-b from-transparent to-canvas to-[12rem] dark:to-panel-sunken"
					/>
					<div className={cn(wide, "py-16 sm:py-24")}>
						<h2 className={cn(title, "max-w-180")}>
							{t(
								"Buyurtmani o‘zingizga qulay usulda qabul qiling",
								"Принимайте заказы так, как удобно вам",
							)}
						</h2>
						<ul className="m-0 mt-10 grid list-none gap-x-10 gap-y-8 p-0 md:grid-cols-3">
							{ways.map(({ name, text, fits }) => (
								<li
									key={name[0]}
									className="flex flex-col gap-2 border-t-2 border-accent pt-5"
								>
									<h3 className={cardTitle}>{name[i]}</h3>
									<p className="m-0 text-muted">{text[i]}</p>
									<p className="m-0 mt-auto pt-2 text-sm font-semibold text-link">
										{fits[i]}
									</p>
								</li>
							))}
						</ul>
						<div className="mt-16 grid gap-5 lg:grid-cols-2">
							<div className="flex justify-between gap-8 rounded-3xl border border-divider bg-panel p-6 max-sm:flex-col sm:p-9">
								<div>
									<h3 className={cardTitle}>
										{t(
											"Mijoz buyurtmasini kuzatib boradi",
											"Клиент следит за своим заказом",
										)}
									</h3>
									<p className="m-0 mt-3 text-muted">
										{t(
											"Siz holatni o‘zgartirasiz, mijoz uni do‘konda ko‘radi. Buyurtma tasdiqlanganda va tayyor bo‘lganda bot xabar beradi.",
											"Вы меняете статус, клиент видит его в магазине. Когда заказ подтверждён и готов, бот пришлёт сообщение.",
										)}
									</p>
								</div>
								<ol className="m-0 flex shrink-0 list-none flex-col p-0 font-medium">
									{track.map((text, n) => (
										<li key={text[0]} className="flex gap-3.5">
											<span
												aria-hidden="true"
												className="flex w-5 shrink-0 flex-col items-center"
											>
												<span
													className={cn(
														"size-5 rounded-full",
														n < 1
															? "bg-accent"
															: n === 1
																? "border-5 border-accent"
																: "border-2 border-divider",
													)}
												/>
												{n < 3 && (
													<span
														className={cn(
															"w-0.5 flex-1",
															n < 1 ? "bg-accent" : "bg-divider",
														)}
													/>
												)}
											</span>
											<span
												className={cn(
													"leading-5",
													n < 3 && "pb-8",
													n > 1 && "text-muted",
												)}
											>
												{text[i]}
											</span>
										</li>
									))}
								</ol>
							</div>
							<div className="rounded-3xl border border-divider bg-panel p-6 sm:p-9">
								<h3 className={cardTitle}>
									{t(
										"Yetkazish narxini o‘zingiz belgilaysiz",
										"Цену доставки назначаете вы",
									)}
								</h3>
								<p className="m-0 mt-3 text-muted">
									{t(
										"Har bir hududga alohida narx. Olib ketish ham bor. Buyurtmani o‘z kuryeringizga biriktirasiz.",
										"Своя цена для каждой зоны. Есть и самовывоз. Заказ передаёте своему курьеру.",
									)}
								</p>
								<dl className="m-0 mt-5">
									{zones.map(([zone, price]) => (
										<div
											key={zone[0]}
											className="flex justify-between gap-4 border-t border-divider py-2.5"
										>
											<dt>{zone[i]}</dt>
											<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
												{price} {t("so‘m", "сум")}
											</dd>
										</div>
									))}
								</dl>
							</div>
						</div>
						<ul className="m-0 mt-14 grid list-none gap-x-10 gap-y-9 p-0 sm:grid-cols-2 lg:grid-cols-3">
							{abilities.map(({ icon, name, text }) => (
								<li key={icon} className="flex gap-4">
									<NavIcon
										name={icon}
										className="mt-0.5 size-6 shrink-0 text-link"
									/>
									<div>
										<h3 className="m-0 text-lg/[1.4] font-semibold">
											{name[i]}
										</h3>
										<p className="m-0 mt-1 text-muted">{text[i]}</p>
									</div>
								</li>
							))}
						</ul>
					</div>
				</section>

				<section id="qadamlar" className={cn(wide, section)}>
					<h2 className={title}>
						{t(
							"To‘rt qadamda savdoga tayyor",
							"Готов к продажам за четыре шага",
						)}
					</h2>
					<ol className="m-0 mt-10 grid list-none gap-x-8 gap-y-8 p-0 sm:grid-cols-2 lg:grid-cols-4">
						{steps.map(([head, text], n) => (
							<li key={head[0]}>
								<span
									aria-hidden="true"
									className="text-4xl font-bold tracking-[-0.04em] text-link tabular-nums"
								>
									{n + 1}
								</span>
								<h3 className={cn(cardTitle, "mt-3")}>{head[i]}</h3>
								<p className="m-0 mt-2 text-muted">{text[i]}</p>
							</li>
						))}
					</ol>
				</section>

				<section
					id="tariflar"
					className="scroll-mt-18 border-t border-divider bg-canvas dark:bg-panel-sunken"
				>
					<div className={cn(wide, "py-16 sm:py-24")}>
						<h2 className={cn(title, "text-center")}>
							{t("Tariflarni solishtiring", "Сравните тарифы")}
						</h2>
						<p className="mx-auto mt-3 mb-8 max-w-2xl text-center text-muted">
							{t(
								"Free muddatsiz. Pullik tarifga paneldan ariza berasiz. Pul avtomatik yechilmaydi.",
								"Free бессрочный. Заявка на платный тариф подаётся в панели без списания денег.",
							)}
						</p>
						<LandingPlans ru={ru} />
					</div>
				</section>

				<section
					id="savollar"
					className={cn(
						wide,
						section,
						"grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] lg:gap-16",
					)}
				>
					<h2 className={title}>
						{t("Ko‘p so‘raladigan savollar", "Частые вопросы")}
					</h2>
					<div className="border-b border-divider">
						{questions.map(([question, answer], n) => (
							<details
								key={question[0]}
								open={n === 0}
								className="group border-t border-divider"
							>
								<summary className="flex min-h-17 cursor-pointer list-none items-center justify-between gap-5 py-4 text-lg/[1.35] font-semibold [&::-webkit-details-marker]:hidden">
									{question[i]}
									<Plus
										aria-hidden="true"
										size={22}
										className="shrink-0 group-open:rotate-45 motion-safe:transition-[rotate]"
									/>
								</summary>
								<p className="m-0 pe-10 pb-6 text-muted">{answer[i]}</p>
							</details>
						))}
					</div>
				</section>

				<section className={cn(wide, "pb-8")}>
					<div className="relative isolate overflow-hidden rounded-[2rem] bg-selgo-600 px-6 py-12 text-white sm:p-16">
						<Logo
							variant="decoration"
							className="absolute top-1/2 right-12 -z-10 hidden w-84 -translate-y-1/2 lg:block"
						/>
						<h2 className={cn(title, "max-w-140")}>
							{t("Do‘koningizni bugun oching", "Откройте свой магазин сегодня")}
						</h2>
						<p className="m-0 mt-4 mb-8 max-w-110 text-lg text-selgo-100">
							{t(
								"Birinchi mahsulotni qo‘shing va havolani mijozlaringizga yuboring.",
								"Добавьте первый товар и отправьте ссылку своим клиентам.",
							)}
						</p>
						<OpenStore onBrand>{open}</OpenStore>
					</div>
				</section>
			</main>
			<footer
				className={cn(
					wide,
					"flex flex-wrap items-center justify-between gap-x-8 gap-y-4 pt-6 pb-12",
				)}
			>
				<Logo variant="full" />
				<ul className="m-0 flex list-none flex-wrap gap-x-6 p-0">
					{sections.map(([id, text]) => (
						<li key={id}>
							<a
								href={`#${id}`}
								className="inline-flex min-h-11 items-center text-muted no-underline hover:text-link"
							>
								{text[i]}
							</a>
						</li>
					))}
				</ul>
			</footer>
		</div>
	);
}
