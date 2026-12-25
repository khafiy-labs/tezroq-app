import { Link } from "@tanstack/react-router";
import {
	ArrowUpRight,
	ChartLine,
	Check,
	ClipboardList,
	type LucideIcon,
	Plus,
	ShoppingBag,
	Users,
	Warehouse,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import collection from "./assets/forma.webp?url";
import mark from "./assets/tijoratchi-symbol.svg";
import logoLight from "./assets/tijoratchi-wordmark-primary.svg";
import logoDark from "./assets/tijoratchi-wordmark-reverse.svg";
import { cn } from "./cn";
import { initials } from "./format";
import { NavIcon } from "./icons";

/** Texts are pairs: Uzbek, then Russian. */
type Text = [string, string];

const colors: { name: Text; hex: string; on: string }[] = [
	{ name: ["Olovrang", "Оранжевый"], hex: "#ff6a3a", on: "#15161a" },
	{ name: ["Yashil", "Зелёный"], hex: "#166a57", on: "#ffffff" },
	{ name: ["Ko‘k", "Синий"], hex: "#1f5fd6", on: "#ffffff" },
	{ name: ["Binafsha", "Фиолетовый"], hex: "#6b3fd4", on: "#ffffff" },
	{ name: ["Sariq", "Жёлтый"], hex: "#f5b81f", on: "#15161a" },
];
const goods: { name: Text; price: string; position: string }[] = [
	{
		name: ["Paxta futbolka", "Футболка"],
		price: "120 000",
		position: "left top",
	},
	{ name: ["Krossovka", "Кроссовки"], price: "480 000", position: "right top" },
	{ name: ["Kepka", "Кепка"], price: "120 000", position: "left bottom" },
	{ name: ["Ryukzak", "Рюкзак"], price: "260 000", position: "right bottom" },
];
const sections: [string, Text][] = [
	["qadamlar", ["Qanday ishlaydi", "Как это работает"]],
	["imkoniyatlar", ["Imkoniyatlar", "Возможности"]],
	["savollar", ["Savollar", "Вопросы"]],
];
const steps: [Text, Text][] = [
	[
		["Do‘kon oching", "Откройте магазин"],
		[
			"Nomini yozing, logotip yuklang va o‘z rangingizni tanlang.",
			"Введите название, загрузите логотип и выберите свой цвет.",
		],
	],
	[
		["Mahsulot qo‘shing", "Добавьте товары"],
		[
			"Rasm, narx va variantlarni kiriting: rang, o‘lcham va boshqalar.",
			"Укажите фото, цену и варианты: цвет, размер и другие.",
		],
	],
	[
		["Havolani ulashing", "Поделитесь ссылкой"],
		[
			"Kanal, guruh yoki shaxsiy xabarda yuboring. Do‘kon Telegram ichida ochiladi.",
			"Отправьте её в канал, группу или личное сообщение. Магазин откроется внутри Telegram.",
		],
	],
];
const track: Text[] = [
	["Tasdiqlandi", "Подтверждён"],
	["Tayyorlanmoqda", "Готовится"],
	["Tayyor", "Готов"],
	["Yakunlandi", "Завершён"],
];
const zones: [Text, string][] = [
	[["Sergeli tumani", "Сергелийский район"], "15 000"],
	[["Toshkent shahri", "Город Ташкент"], "25 000"],
	[["Toshkent viloyati", "Ташкентская область"], "40 000"],
];
const panel: [LucideIcon, Text][] = [
	[ClipboardList, ["Buyurtmalar", "Заказы"]],
	[Warehouse, ["Ombor", "Склад"]],
	[Users, ["Mijozlar", "Клиенты"]],
	[ChartLine, ["Hisobotlar", "Отчёты"]],
];
const questions: [Text, Text][] = [
	[
		[
			"Xaridor biror narsa o‘rnatadimi?",
			"Нужно ли покупателю что-то устанавливать?",
		],
		[
			"Yo‘q. Do‘kon Telegramning o‘zida ochiladi, havolani bosish kifoya.",
			"Нет. Магазин открывается в самом Telegram, достаточно нажать на ссылку.",
		],
	],
	[
		["To‘lov qanday olinadi?", "Как принимается оплата?"],
		[
			"Ilovada to‘lov olinmaydi. Buyurtma kelgach, to‘lov usulini xaridor bilan o‘zingiz kelishasiz.",
			"В приложении оплата не принимается. После заказа вы сами согласуете способ оплаты с покупателем.",
		],
	],
	[
		["Dasturchi kerakmi?", "Нужен ли программист?"],
		[
			"Yo‘q. Do‘kon nomi, rangi, mahsulot va narxlarni o‘zingiz kiritasiz va istagan payt o‘zgartirasiz.",
			"Нет. Название, цвет, товары и цены вы вводите сами и меняете в любое время.",
		],
	],
	[
		[
			"Narxini aytmasdan mahsulot qo‘ysam bo‘ladimi?",
			"Можно ли добавить товар без цены?",
		],
		[
			"Ha. Bunday mahsulotda “Narx so‘rov bo‘yicha” deb yoziladi.",
			"Да. У такого товара будет надпись «Цена по запросу».",
		],
	],
];

const wide = "mx-auto w-full max-w-324 px-5 sm:px-8";
const section = "py-16 sm:py-24";
const title =
	"font-bold tracking-[-0.045em] text-3xl/[1.12] text-balance sm:text-[2.75rem]";
const cardTitle =
	"font-bold tracking-[-0.045em] text-[1.625rem]/[1.12] text-balance";
const card = "rounded-3xl p-6 sm:p-9";
const move = "transition-colors duration-300 motion-reduce:transition-none";
// The brand colors of the page need their own focus ring.
const onDark = "[&_:focus-visible]:outline-orange-500";
const onLight =
	"[&_:focus-visible]:outline-gray-950 dark:[&_:focus-visible]:outline-orange-500";
const quietText = "text-gray-700 dark:text-gray-300";
const line = "border-gray-200 dark:border-gray-800";

function Logo({ className }: { className: string }) {
	return (
		<>
			<img
				src={logoLight}
				alt="Tijoratchi"
				className={cn("h-auto dark:hidden", className)}
			/>
			<img
				src={logoDark}
				alt="Tijoratchi"
				className={cn("hidden h-auto dark:block", className)}
			/>
		</>
	);
}

function OpenStore({ children }: { children: ReactNode }) {
	return (
		<Link
			// Without a session this page opens the login first and then comes back.
			to="/open"
			className="relative inline-flex min-h-14 items-center justify-center gap-4 rounded-full bg-orange-500 px-7 font-bold text-gray-950 transition-[background-color,scale] hover:bg-orange-400 motion-safe:active:scale-97"
		>
			{children} <ArrowUpRight aria-hidden="true" size={21} />
		</Link>
	);
}

/** The store of the visitor on a phone. */
function Phone({
	name,
	color,
	i,
}: {
	name: string;
	color: (typeof colors)[number];
	i: 0 | 1;
}) {
	const paint = { background: color.hex, color: color.on };
	const currency = ["so‘m", "сум"][i];
	return (
		<div
			role="img"
			aria-label={
				[
					"Do‘koningizning Telegramdagi ko‘rinishi: mahsulotlar, narxlar va savatcha",
					"Ваш магазин в Telegram: товары, цены и корзина",
				][i]
			}
			className="relative w-[74%] max-w-66 rotate-[7deg] rounded-[2.3rem] border-2 border-gray-600 bg-[#121212] p-1.5 shadow-[4px_2px_0_#242021,12px_16px_18px_#58180055,52px_48px_45px_#66190088] sm:w-66"
		>
			<div className="rounded-[1.85rem] bg-white px-3 pb-3 pt-2 text-[11px]/tight text-gray-950">
				<div className="relative mb-4 flex items-center justify-between px-2 text-[10px] font-bold">
					9:41{" "}
					<span className="absolute left-1/2 h-4 w-17 -translate-x-1/2 rounded-full bg-black" />
					<span className="h-2 w-4 rounded-sm border border-white bg-black ring-1 ring-black" />
				</div>
				<div className="mb-3 flex items-center gap-2">
					<div
						className={cn(
							"grid size-9 shrink-0 place-items-center rounded-xl text-sm font-bold",
							move,
						)}
						style={paint}
					>
						{initials(name)}
					</div>
					<div className="min-w-0">
						<div className="truncate text-base font-bold tracking-tight">
							{name}
						</div>
						<div className="text-gray-600">
							{["4 ta mahsulot", "4 товара"][i]}
						</div>
					</div>
				</div>
				<div className="grid grid-cols-2 gap-x-2 gap-y-3">
					{goods.map((item) => (
						<div key={item.name[0]}>
							<div
								className="mb-1.5 aspect-square rounded-xl bg-size-[200%_200%]"
								style={{
									backgroundImage: `url(${collection})`,
									backgroundPosition: item.position,
								}}
							/>
							<div>{item.name[i]}</div>
							<div className="mt-0.5 font-bold">
								{item.price} {currency}
							</div>
						</div>
					))}
				</div>
				<div
					className={cn(
						"mt-4 flex items-center justify-between rounded-xl px-2.5 py-3 font-bold",
						move,
					)}
					style={paint}
				>
					<span className="flex items-center gap-1">
						<ShoppingBag size={13} />
						{["Savatcha", "Корзина"][i]} · 2
					</span>
					<span>240 000 {currency}</span>
				</div>
			</div>
		</div>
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
	const [name, setName] = useState("");
	const [color, setColor] = useState(colors[0]);
	const [sample, setSample] = useState<0 | 1>(0);
	const i = ru ? 1 : 0;
	const t = (uz: string, rus: string) => (ru ? rus : uz);
	const open = t("Do‘kon ochish", "Открыть магазин");
	const quiet =
		"inline-flex min-h-11.5 cursor-pointer items-center rounded-full px-4 font-semibold whitespace-nowrap transition-colors sm:px-5";
	const hover = "hover:bg-gray-100 dark:hover:bg-gray-800";
	return (
		<div className="min-h-dvh overflow-x-clip bg-[#fcfbf8] text-lg/[1.55] text-gray-950 dark:bg-gray-950 dark:text-gray-100">
			<div className={cn("pt-(--tg-safe-top)", onLight)}>
				<header
					className={cn(
						wide,
						"flex h-18 items-center justify-between gap-2 border-b text-base sm:h-22",
						line,
					)}
				>
					{/* The wordmark must not be narrower than 90px. */}
					<img
						src={mark}
						alt="Tijoratchi"
						className="size-9 min-[356px]:hidden"
					/>
					<span className="max-[355px]:hidden">
						<Logo className="w-26.5 sm:w-44" />
					</span>
					<nav
						aria-label={t("Sahifa bo‘limlari", "Разделы страницы")}
						className="hidden gap-9 font-medium lg:flex"
					>
						{sections.map(([id, text]) => (
							<a
								key={id}
								href={`#${id}`}
								className="underline-offset-5 hover:underline"
							>
								{text[i]}
							</a>
						))}
					</nav>
					<div className="flex items-center gap-1 sm:gap-2">
						<button
							type="button"
							lang={ru ? "uz-Latn" : "ru"}
							aria-label={ru ? "O‘zbekcha" : "Русский"}
							className={cn(quiet, hover, "px-3 sm:px-3")}
							onClick={() => setLang(ru ? "uz-Latn" : "ru")}
						>
							{ru ? "UZ" : "RU"}
						</button>
						<button
							type="button"
							aria-label={t("Qorong‘i rejim", "Тёмный режим")}
							aria-pressed={dark}
							className={cn(quiet, hover, "px-3 sm:px-3")}
							onClick={() => setDark(!dark)}
						>
							<NavIcon name={dark ? "sun" : "moon"} />
						</button>
						<Link
							to="/sign-in"
							className={cn(
								quiet,
								hover,
								"max-sm:bg-gray-100 dark:max-sm:bg-gray-800",
							)}
						>
							{t("Kirish", "Войти")}
						</Link>
						<Link
							to="/open"
							className={cn(
								quiet,
								"dark:bg-gray-100 dark:text-gray-950 dark:hover:bg-white bg-gray-950 text-white hover:bg-gray-800 max-sm:hidden sm:px-6",
							)}
						>
							{open}
						</Link>
					</div>
				</header>
				<main
					className={cn(
						wide,
						"grid grid-cols-1 items-stretch gap-6 py-10 sm:py-14 md:grid-cols-2 md:gap-7 lg:gap-12",
					)}
				>
					<div className="flex min-w-0 flex-col items-start justify-center gap-6 max-md:contents md:py-8">
						<h1 className="text-[clamp(2.25rem,10.4vw,4.5rem)]/[1.02] font-extrabold tracking-[-0.065em] text-balance md:text-[clamp(2.55rem,5.35vw,4.375rem)]">
							{t(
								"Do‘koningiz endi Telegramda",
								"Ваш магазин теперь в Telegram",
							)}
							<span
								aria-hidden="true"
								className="ms-1 inline-block size-[0.14em] rounded-[20%] bg-orange-500"
							/>
						</h1>
						<p className={cn("max-w-120 text-lg sm:text-xl", quietText)}>
							{t(
								"Mahsulotlaringizni joylang, do‘kon havolasini ulashing va buyurtmalarni bir joyda boshqaring.",
								"Добавьте товары, поделитесь ссылкой на магазин и управляйте заказами в одном месте.",
							)}
						</p>
						<div className="grid justify-items-start gap-3">
							<OpenStore>{open}</OpenStore>
							<p className={cn("max-w-100 text-base", quietText)}>
								{t(
									"Avval hisobingizga kirasiz. Birinchi kirishda hisob o‘zi ochiladi.",
									"Сначала войдите в аккаунт. При первом входе он создаётся сам.",
								)}
							</p>
						</div>
						<div
							className={cn(
								"mt-3 grid min-w-0 w-full max-md:order-last max-md:mt-0 max-w-125 gap-3 border-t pt-6",
								line,
							)}
						>
							<label className="grid min-w-0 gap-2 text-base font-semibold">
								{t(
									"Sinab ko‘ring — do‘koningizga nom bering",
									"Попробуйте — дайте название магазину",
								)}
								<input
									type="text"
									maxLength={28}
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="Forma"
									className="h-12 min-w-0 rounded-xl border border-gray-300 bg-white px-4 font-normal text-gray-950 placeholder:text-gray-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-400"
								/>
							</label>
							<fieldset
								aria-label={t("Do‘kon rangi", "Цвет магазина")}
								className="flex min-w-0 flex-wrap items-center gap-1 lg:gap-2"
							>
								<span className="pe-2 text-base font-semibold">
									{t("Rangi", "Цвет")}
								</span>
								{colors.map((item) => (
									<button
										key={item.hex}
										type="button"
										aria-label={item.name[i]}
										aria-pressed={item === color}
										className="size-11.5 cursor-pointer rounded-full border-2 border-transparent p-1.5 aria-pressed:border-gray-950 dark:aria-pressed:border-gray-100"
										onClick={() => setColor(item)}
									>
										<span
											className="block size-full rounded-full"
											style={{ background: item.hex }}
										/>
									</button>
								))}
							</fieldset>
						</div>
					</div>
					<div className="relative isolate flex min-w-0 items-center justify-center overflow-hidden rounded-3xl bg-[linear-gradient(125deg,#ff884c,#f45418_48%,#aa2a08)] pt-10 pb-21 sm:pt-14 sm:pb-24">
						<div
							aria-hidden="true"
							className="absolute -bottom-1/4 -left-1/4 -z-10 h-2/5 w-[150%] -rotate-6 bg-[linear-gradient(110deg,#ffb078,#ff682c_55%,#b8310c)] shadow-[0_-1px_0_#ffffff66]"
						/>
						<Phone name={name.trim() || "Forma"} color={color} i={i} />
						<div
							aria-hidden="true"
							className="absolute right-4 bottom-4 flex items-center gap-3 rounded-2xl bg-white px-4 py-3 text-sm text-gray-950 shadow-xl sm:right-[5%] sm:bottom-6"
						>
							<Check className="size-8 rounded-full bg-emerald-700 p-1.5 text-white" />
							<div>
								<div className="font-bold">
									{t("Yangi buyurtma", "Новый заказ")}
								</div>
								<div className="text-gray-600">480 000 {t("so‘m", "сум")}</div>
							</div>
						</div>
					</div>
				</main>
			</div>

			<section
				id="qadamlar"
				className={cn(wide, section, "flex flex-col gap-12")}
			>
				<h2 className={cn(title, "max-w-160")}>
					{t("Uch qadamda savdoga tayyor", "Готов к продажам за три шага")}
				</h2>
				<ol className="grid gap-9 md:grid-cols-3">
					{steps.map(([head, text], n) => (
						<li
							key={head[0]}
							className="flex flex-col gap-3.5 border-t border-gray-300 pt-6 dark:border-gray-700"
						>
							<span
								aria-hidden="true"
								className="font-bold tracking-[-0.045em] text-[2.5rem]/none text-orange-500"
							>
								0{n + 1}
							</span>
							<h3 className="font-bold tracking-[-0.045em] text-2xl/[1.12]">
								{head[i]}
							</h3>
							<p className={quietText}>{text[i]}</p>
						</li>
					))}
				</ol>
			</section>

			<section
				id="imkoniyatlar"
				className={cn("bg-gray-100 dark:bg-gray-900", onLight)}
			>
				<div className={cn(wide, section, "flex flex-col gap-12")}>
					<h2 className={cn(title, "max-w-180")}>
						{t(
							"Buyurtma, ombor va mijozlar bitta joyda",
							"Заказы, склад и клиенты в одном месте",
						)}
					</h2>
					<div className="grid gap-5 lg:grid-cols-12">
						<div
							className={cn(
								card,
								"flex justify-between gap-8 bg-gray-950 text-white max-sm:flex-col lg:col-span-7",
							)}
						>
							<div className="flex min-w-0 flex-1 flex-col gap-3">
								<h3 className={cardTitle}>
									{t(
										"Xaridor buyurtmasini kuzatib boradi",
										"Покупатель следит за своим заказом",
									)}
								</h3>
								<p className="text-gray-300">
									{t(
										"Siz holatni o‘zgartirasiz, xaridor uni o‘sha ilovada ko‘radi.",
										"Вы меняете статус, а покупатель видит его в том же приложении.",
									)}
								</p>
							</div>
							<ol className="flex shrink-0 flex-col text-[1.0625rem] font-medium sm:w-52.5">
								{track.map((text, n) => (
									<li key={text[0]} className="flex gap-3.5">
										<span
											aria-hidden="true"
											className="flex w-5.5 shrink-0 flex-col items-center"
										>
											<span
												className={cn(
													"size-5.5 rounded-full",
													n < 1
														? "bg-white"
														: n === 1
															? "border-6 border-orange-500"
															: "border-2 border-gray-500",
												)}
											/>
											{n < 3 && (
												<span
													className={cn(
														"w-0.5 flex-1",
														n < 1 ? "bg-white" : "bg-gray-700",
													)}
												/>
											)}
										</span>
										<span
											className={cn(
												"leading-5.5",
												n < 3 && "pb-13",
												n > 1 && "text-gray-400",
											)}
										>
											{text[i]}
										</span>
									</li>
								))}
							</ol>
						</div>
						<div
							className={cn(
								card,
								"flex flex-col gap-6 bg-white dark:bg-gray-800 lg:col-span-5",
							)}
						>
							<div className="flex flex-col gap-3">
								<h3 className={cardTitle}>
									{t(
										"Yetkazish narxini o‘zingiz belgilaysiz",
										"Цену доставки назначаете вы",
									)}
								</h3>
								<p className={quietText}>
									{t(
										"Har bir hududga alohida narx. Olib ketish ham bor.",
										"Своя цена для каждой зоны. Есть и самовывоз.",
									)}
								</p>
							</div>
							<dl className="mt-auto text-[1.0625rem]">
								{zones.map(([zone, price]) => (
									<div
										key={zone[0]}
										className="flex justify-between gap-4 border-t border-gray-200 py-3 dark:border-gray-700"
									>
										<dt>{zone[i]}</dt>
										<dd className="font-semibold whitespace-nowrap tabular-nums">
											{price} {t("so‘m", "сум")}
										</dd>
									</div>
								))}
							</dl>
						</div>
						<div
							className={cn(
								card,
								"flex flex-col justify-between gap-7 bg-[#ffdfcf] text-gray-950 lg:col-span-5",
							)}
						>
							<div className="flex flex-col gap-3">
								<h3 className={cardTitle}>
									{t("O‘zbek va rus tilida", "На узбекском и русском")}
								</h3>
								<p>
									{t(
										"Xaridor tilni o‘zi tanlaydi. Yozuvlar darhol almashadi.",
										"Покупатель сам выбирает язык. Тексты меняются сразу.",
									)}
								</p>
							</div>
							<fieldset
								aria-label={t("Til namunasi", "Пример языка")}
								className="flex min-w-0 self-start rounded-[1.125rem] bg-gray-950 p-1.25"
							>
								{(["O‘zbekcha", "Русский"] as const).map((text, n) => (
									<button
										key={text}
										type="button"
										lang={n ? "ru" : "uz-Latn"}
										aria-pressed={sample === n}
										className="min-h-11.5 cursor-pointer rounded-[0.8125rem] px-4 text-base font-semibold text-white aria-pressed:bg-white aria-pressed:text-gray-950 sm:px-5"
										onClick={() => setSample(n ? 1 : 0)}
									>
										{text}
									</button>
								))}
							</fieldset>
							<div
								lang={sample ? "ru" : "uz-Latn"}
								aria-live="polite"
								className="text-xl font-bold"
							>
								{["Savatchaga qo‘shish", "Добавить в корзину"][sample]}
							</div>
						</div>
						<div
							className={cn(
								card,
								"flex justify-between gap-8 bg-white dark:bg-gray-800 max-sm:flex-col sm:items-center lg:col-span-7",
							)}
						>
							<div className="flex min-w-0 flex-1 flex-col gap-3 self-start">
								<h3 className={cardTitle}>
									{t(
										"Savdoni telefondan boshqaring",
										"Управляйте продажами с телефона",
									)}
								</h3>
								<p className={quietText}>
									{t(
										"Yangi buyurtma, ombordagi qoldiq, mijozlar va hisobotlar bitta panelda.",
										"Новые заказы, остатки на складе, клиенты и отчёты в одной панели.",
									)}
								</p>
							</div>
							<ul className="flex shrink-0 flex-col gap-2 text-[1.0625rem] font-semibold sm:w-62.5">
								{panel.map(([Icon, text]) => (
									<li
										key={text[0]}
										className="flex min-h-13.5 items-center gap-3.5 rounded-2xl bg-gray-100 px-4 dark:bg-gray-700"
									>
										<Icon aria-hidden="true" size={22} strokeWidth={1.75} />
										{text[i]}
									</li>
								))}
							</ul>
						</div>
					</div>
				</div>
			</section>

			<section
				id="savollar"
				className={cn(
					wide,
					section,
					onLight,
					"grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] lg:gap-16",
				)}
			>
				<h2 className={title}>
					{t("Ko‘p so‘raladigan savollar", "Частые вопросы")}
				</h2>
				<div className={cn("border-b", line)}>
					{questions.map(([question, answer], n) => (
						<details
							key={question[0]}
							open={n === 0}
							className={cn("group border-t", line)}
						>
							<summary className="flex min-h-19 cursor-pointer list-none items-center justify-between gap-5 py-4 text-xl/[1.35] font-semibold [&::-webkit-details-marker]:hidden">
								{question[i]}
								<Plus
									aria-hidden="true"
									size={22}
									className="shrink-0 group-open:rotate-45 motion-safe:transition-[rotate]"
								/>
							</summary>
							<p className={cn("pe-12 pb-6.5", quietText)}>{answer[i]}</p>
						</details>
					))}
				</div>
			</section>

			<section className={cn(wide, onDark, "pb-8")}>
				<div className="relative flex flex-col items-start gap-6 overflow-hidden rounded-[2.25rem] bg-gray-950 px-6 dark:bg-gray-900 py-10 text-white sm:p-18">
					<svg
						aria-hidden="true"
						viewBox="-34.2 -700 756.1 700"
						className="absolute top-1/2 right-20 hidden w-74.5 -translate-y-1/2 lg:block"
					>
						<path
							d="M9.76 -607.74Q9.76 -587.73 22.94 -574.79Q36.12 -561.85 56.14 -561.85H273.85V-280H457.88V-561.85H675.59Q695.61 -561.85 708.79 -574.79Q721.97 -587.73 721.97 -607.74V-653.63Q721.97 -673.64 708.79 -686.82Q695.61 -700 675.59 -700H56.14Q36.12 -700 22.94 -686.82Q9.76 -673.64 9.76 -653.63Z"
							className="fill-white"
						/>
						<path
							d="M457.88 -244C457.88 -97.6 353.08 0 195.88 0H9.83C-14.47 0 -34.17 -19.7 -34.17 -44V-92C-34.17 -116.3 -14.47 -136 9.83 -136H155.85C229.01 -136 273.85 -177.04 273.85 -244Z"
							className="fill-orange-500"
						/>
					</svg>
					<h2 className="relative max-w-140 font-bold tracking-[-0.045em] text-3xl/[1.12] text-balance sm:text-5xl/[1.12]">
						{t("Do‘koningizni bugun oching", "Откройте свой магазин сегодня")}
					</h2>
					<p className="relative max-w-110 text-xl text-gray-300">
						{t(
							"Birinchi mahsulotni qo‘shing va havolani mijozlaringizga yuboring.",
							"Добавьте первый товар и отправьте ссылку своим клиентам.",
						)}
					</p>
					<OpenStore>{open}</OpenStore>
				</div>
			</section>

			<footer
				className={cn(
					wide,
					onLight,
					"flex flex-wrap items-center justify-between gap-4 pt-6 pb-12 text-base",
					quietText,
				)}
			>
				<Logo className="w-44" />
				<a
					href="https://tijoratchi.uz"
					className="inline-flex min-h-11 items-center font-medium underline-offset-5 hover:underline"
				>
					tijoratchi.uz
				</a>
			</footer>
		</div>
	);
}
