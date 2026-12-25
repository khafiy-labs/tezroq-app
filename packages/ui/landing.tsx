import { Link } from "@tanstack/react-router";
import {
	ArrowRight,
	BatteryFull,
	CircleCheck,
	PackageCheck,
	Moon,
	Sun,
	Palette,
	Signal,
	Store,
	Wifi,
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
import hero from "./assets/selgo-hero.svg";
import logoLight from "./assets/selgo-wordmark-primary.svg";
import logoDark from "./assets/selgo-wordmark-reverse.svg";
import telegram from "./assets/telegram.svg";
import { cn } from "./cn";
import { initials } from "./format";

/** Texts are pairs: Uzbek, then Russian. */
type Text = [string, string];

const colors: { name: Text; hex: string; on: string }[] = [
	{ name: ["Indigo", "Индиго"], hex: "var(--selgo-600)", on: "#ffffff" },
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
			"Rasm va narxni kiriting. Kerak bo‘lsa, rang va o‘lchamlarni qo‘shing.",
			"Добавьте фото и цену. При необходимости укажите цвета и размеры.",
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
			"Mijoz biror narsa o‘rnatadimi?",
			"Нужно ли клиенту что-то устанавливать?",
		],
		[
			"Yo‘q. Do‘kon Telegramning o‘zida ochiladi, havolani bosish kifoya.",
			"Нет. Магазин открывается в самом Telegram, достаточно нажать на ссылку.",
		],
	],
	[
		["To‘lov qanday olinadi?", "Как принимается оплата?"],
		[
			"Do‘koningizda naqd to‘lov yoki o‘tkazmani yoqishingiz mumkin. O‘tkazma qilinsa, tushumni tekshirib, to‘lovni tasdiqlaysiz.",
			"Можно включить оплату наличными или переводом. При переводе вы проверяете поступление денег и подтверждаете оплату.",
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

const wide = "mx-auto w-full max-w-304 px-5 sm:px-8";
const section = "scroll-mt-16 py-16 sm:py-24";
const title =
	"font-bold tracking-[-0.028em] text-3xl/[1.12] text-balance sm:text-[2.625rem]";
const cardTitle =
	"font-bold tracking-[-0.028em] text-[1.5rem]/[1.18] text-balance";
const card = "rounded-3xl p-6 sm:p-9";
const move = "transition-colors duration-300 motion-reduce:transition-none";
// The phone preview has fixed colors; the surrounding page follows the selected theme.
const onDark = "[&_:focus-visible]:outline-selgo-300";
const onLight =
	"[&_:focus-visible]:outline-gray-950 dark:[&_:focus-visible]:outline-selgo-300";

function OpenStore({ children }: { children: ReactNode }) {
	return (
		<Link
			to="/open"
			className="relative inline-flex min-h-13 items-center justify-center gap-3 rounded-full bg-selgo-600 px-7 text-base font-semibold shadow-[0_6px_18px_#3415c926] text-white transition-[background-color,scale] hover:bg-selgo-700 motion-safe:active:scale-97"
		>
			{children} <ArrowRight aria-hidden="true" size={18} />
		</Link>
	);
}

/** The store of the visitor on a phone. */
const tour: [LucideIcon, Text][] = [
	[Store, ["Vitrina", "Витрина"]],
	[ShoppingBag, ["Savat", "Корзина"]],
	[PackageCheck, ["Buyurtma", "Заказ"]],
];
const order = [goods[0], goods[2]];
const surface =
	"rounded-3xl border border-gray-200/80 bg-white p-5 text-left dark:border-divider dark:bg-panel dark:text-ink shadow-[0_14px_44px_-16px_#231b6526,0_3px_8px_-4px_#231b6514]";

function Phone({
	view,
	name,
	color,
	i,
}: {
	view: number;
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
			className="relative w-full max-w-77 rounded-[2.75rem] bg-gray-950 p-[7px] shadow-[0_26px_50px_-14px_#1b0e623d,0_5px_14px_#1b0e6214] ring-1 ring-gray-700"
		>
			<div className="flex min-h-130 flex-col rounded-[2.35rem] bg-white px-3.5 pb-3 pt-2 text-xs/tight text-gray-950">
				<div className="relative mb-5 flex h-5 items-center justify-between px-3 text-[11px] font-bold">
					9:41
					<span className="absolute left-1/2 h-5 w-19 -translate-x-1/2 rounded-full bg-black" />
					<span className="flex items-center gap-1">
						<Signal size={13} />
						<Wifi size={13} />
						<BatteryFull size={16} />
					</span>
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
							{view === 0 ? ["4 ta mahsulot", "4 товара"][i] : tour[view][1][i]}
						</div>
					</div>
				</div>
				{view === 0 ? (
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
				) : (
					<div className="mt-2 flex flex-col gap-4">
						<div className="flex items-center justify-between border-t border-gray-200 pt-4 text-base font-semibold">
							{view === 1
								? ["Savat", "Корзина"][i]
								: ["Buyurtma", "Заказ"][i] + " #1042"}
							{view === 1 ? (
								<ShoppingBag size={18} />
							) : (
								<PackageCheck size={18} />
							)}
						</div>
						{order.map((item) => (
							<div key={item.name[0]} className="flex items-center gap-3">
								<div
									className="size-14 rounded-xl bg-size-[200%_200%]"
									style={{
										backgroundImage: "url(" + collection + ")",
										backgroundPosition: item.position,
									}}
								/>
								<div className="grid gap-1">
									<span>{item.name[i]}</span>
									<strong>
										{item.price} {currency}
									</strong>
								</div>
								<span className="ms-auto">× 1</span>
							</div>
						))}
						{view === 1 ? (
							<div className="space-y-3 border-t border-gray-200 pt-4">
								<p className="flex justify-between">
									<span>{["Olib ketish", "Самовывоз"][i]}</span>
									<strong>0 {currency}</strong>
								</p>
								<p className="flex justify-between">
									<span>{["To‘lov", "Оплата"][i]}</span>
									<strong>{["Naqd", "Наличными"][i]}</strong>
								</p>
							</div>
						) : (
							<ol className="grid gap-3 border-t border-gray-200 pt-4">
								{track.map((status, n) => (
									<li
										key={status[0]}
										className={cn(
											"flex items-center gap-2",
											n > 1 && "text-gray-500",
										)}
									>
										<span
											className="grid size-4 place-items-center rounded-full bg-gray-100"
											style={n <= 1 ? paint : undefined}
										>
											{n === 0 ? (
												<Check size={11} />
											) : n === 1 ? (
												<span className="size-1.5 rounded-full bg-current" />
											) : null}
										</span>
										{status[i]}
									</li>
								))}
							</ol>
						)}
					</div>
				)}
				<div className="mt-auto pt-4">
					<div
						className={cn(
							"flex items-center justify-between rounded-xl px-3 py-3.5 font-semibold",
							move,
						)}
						style={paint}
					>
						<span className="flex items-center gap-1.5">
							{view === 0 ? (
								<>
									<ShoppingBag size={15} />
									{["Savatcha", "Корзина"][i]} · 2
								</>
							) : (
								["Jami", "Итого"][i]
							)}
						</span>
						<span>240 000 {currency}</span>
					</div>
					<div className="mx-auto mt-2.5 h-1 w-22 rounded-full bg-gray-950" />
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
	const [view, setView] = useState(0);
	const [name, setName] = useState("");
	const [color, setColor] = useState(colors[0]);
	const [sample, setSample] = useState<0 | 1>(0);
	const i = ru ? 1 : 0;
	const t = (uz: string, rus: string) => (ru ? rus : uz);
	const open = t("Do‘kon ochish", "Открыть магазин");
	const quiet =
		"inline-flex min-h-11 cursor-pointer items-center rounded-full px-3 font-medium whitespace-nowrap transition-colors sm:px-4";
	return (
		<div className="min-h-dvh overflow-x-clip bg-white text-base/[1.6] text-gray-950 dark:bg-canvas dark:text-ink">
			<div className={cn("pt-(--tg-safe-top)", onLight)} id="top">
				<div className="sticky top-0 z-30 border-b border-gray-200/80 bg-white/95 backdrop-blur-md dark:border-divider dark:bg-panel/95">
					<header
						className={cn(
							wide,
							"relative flex h-16 items-center justify-between gap-2 text-sm sm:h-18",
						)}
					>
						<img
							src={logoLight}
							alt="Selgo"
							className="h-auto w-25 sm:w-29 dark:hidden"
						/>
						<img
							src={logoDark}
							alt="Selgo"
							className="hidden h-auto w-25 sm:w-29 dark:block"
						/>
						<nav
							aria-label={t("Sahifa bo‘limlari", "Разделы страницы")}
							className="absolute left-1/2 hidden -translate-x-1/2 gap-8 font-medium text-gray-600 dark:text-gray-300 lg:flex"
						>
							{sections.map(([id, text]) => (
								<a
									key={id}
									href={`#${id}`}
									className="transition-colors hover:text-selgo-600 dark:hover:text-selgo-300"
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
								className={cn(
									quiet,
									"px-3 hover:bg-gray-100 dark:hover:bg-gray-800 sm:px-3",
								)}
								onClick={() => setLang(ru ? "uz-Latn" : "ru")}
							>
								{ru ? "UZ" : "RU"}
							</button>
							<button
								type="button"
								aria-label={t("Qorong‘i rejim", "Тёмный режим")}
								aria-pressed={dark}
								className={cn(
									quiet,
									"!px-2 hover:bg-gray-100 dark:hover:bg-gray-800",
								)}
								onClick={() => setDark(!dark)}
							>
								{dark ? (
									<Sun aria-hidden="true" size={19} />
								) : (
									<Moon aria-hidden="true" size={19} />
								)}
							</button>
							<Link
								to="/sign-in"
								className={cn(
									quiet,
									"max-sm:bg-gray-100 dark:max-sm:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-800 dark:text-ink",
								)}
							>
								{t("Kirish", "Войти")}
							</Link>
							<Link
								to="/open"
								className={cn(
									quiet,
									"min-h-10 bg-gray-950 text-white hover:bg-gray-800 dark:bg-selgo-600 dark:hover:bg-selgo-700 max-sm:hidden sm:px-5",
								)}
							>
								{open}
							</Link>
						</div>
					</header>
				</div>
				<main>
					<div
						className={cn(
							wide,
							"flex flex-col items-center pt-11 text-center sm:pt-16",
						)}
					>
						<h1 className="text-balance text-[clamp(2.25rem,9.8vw,4.25rem)]/[1.06] font-[670] tracking-[-0.033em]">
							{t("Do‘koningiz endi", "Ваш магазин теперь")}{" "}
							<span className="block text-selgo-600 dark:text-selgo-300">
								{ru && "в "}
								<img
									className="me-[0.17em] inline-block size-[0.85em] align-[-0.04em]"
									alt=""
									src={telegram}
								/>
								{t("Telegramda", "Telegram")}
							</span>
						</h1>
						<p className="mt-5 max-w-145 text-balance text-[17px]/[1.55] text-gray-600 dark:text-gray-300 sm:text-xl/[1.55]">
							{t(
								"Mijozlar Telegramda buyurtma beradi. Siz buyurtmalarni qabul qilasiz va ombordagi qoldiqni bir joyda ko‘rasiz.",
								"Клиенты выбирают товары и оформляют заказы в Telegram. Вы управляете продажами и складом в одной панели.",
							)}
						</p>
						<div className="mt-7">
							<OpenStore>{open}</OpenStore>
						</div>
						<p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
							{t(
								"Birinchi kirishda hisob o‘zi ochiladi.",
								"При первом входе он создаётся сам.",
							)}
						</p>
					</div>
					<div className="relative isolate mt-10 pb-14 sm:mt-11 sm:pb-23">
						<div
							aria-hidden="true"
							className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_54%,var(--selgo-100),transparent_70%)] dark:opacity-15"
						/>
						<fieldset
							aria-label={t("Do‘kon namoyishi", "Обзор магазина")}
							className="mx-auto mb-6 flex w-fit max-w-full items-center rounded-full border border-gray-200 bg-white p-1 shadow-sm dark:border-divider dark:bg-panel"
						>
							{tour.map(([Icon, labels], n) => (
								<button
									type="button"
									key={labels[0]}
									aria-pressed={n === view}
									onClick={() => setView(n)}
									className="flex min-h-11 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-gray-600 dark:text-gray-300 transition-colors hover:text-selgo-600 dark:hover:text-selgo-300 aria-pressed:bg-selgo-50 aria-pressed:text-selgo-600 dark:aria-pressed:bg-accent-soft dark:aria-pressed:text-accent sm:px-4 sm:text-sm"
								>
									<Icon
										aria-hidden="true"
										size={16}
										className="max-[360px]:hidden"
									/>
									{labels[i]}
								</button>
							))}
						</fieldset>
						<div className="mx-auto grid max-w-265 grid-cols-1 items-center justify-items-center gap-7 px-5 lg:grid-cols-[1fr_308px_1fr] lg:gap-12">
							<div className="flex w-full justify-center lg:col-start-2 lg:row-start-1">
								<Phone
									name={name.trim() || "Forma"}
									color={color}
									i={i}
									view={view}
								/>
							</div>
							<div
								className={cn(
									surface,
									"grid w-full max-w-77 gap-4 lg:col-start-1 lg:row-start-1 lg:mt-16 lg:max-w-68 lg:self-start lg:justify-self-end",
								)}
							>
								<label className="grid min-w-0 gap-3 text-sm font-semibold">
									<span className="flex items-center gap-2">
										<Palette
											size={17}
											className="text-selgo-600 dark:text-selgo-300"
											aria-hidden="true"
										/>
										{t("Sinab ko‘ring", "Попробуйте")}
									</span>
									<span className="text-xs font-medium text-gray-600 dark:text-gray-300">
										{t("Do‘kon nomi", "Название магазина")}
									</span>
									<input
										type="text"
										maxLength={28}
										value={name}
										onChange={(e) => setName(e.target.value)}
										placeholder="Forma"
										className="h-11 min-w-0 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 text-base font-medium text-gray-950 dark:border-divider dark:bg-panel-sunken dark:text-ink placeholder:text-gray-600 dark:placeholder:text-gray-400"
									/>
								</label>
								<fieldset className="min-w-0">
									<legend className="text-xs font-medium text-gray-600 dark:text-gray-300">
										{t("Do‘kon rangi", "Цвет магазина")}
									</legend>
									<div className="mt-1 flex justify-between">
										{colors.map((item) => (
											<button
												key={item.hex}
												type="button"
												aria-label={item.name[i]}
												aria-pressed={item === color}
												onClick={() => setColor(item)}
												className="group grid size-11 place-items-center rounded-full"
											>
												<span
													className="grid size-7 place-items-center rounded-full group-aria-pressed:ring-1 group-aria-pressed:ring-gray-400 group-aria-pressed:ring-offset-3"
													style={{ background: item.hex, color: item.on }}
												>
													{item === color && (
														<Check
															aria-hidden="true"
															size={16}
															strokeWidth={2.5}
														/>
													)}
												</span>
											</button>
										))}
									</div>
								</fieldset>
							</div>
							<div
								aria-hidden="true"
								className="hidden w-full max-w-67 gap-4 self-center justify-self-start lg:grid"
							>
								<div className={cn(surface, "flex items-center gap-3 p-4")}>
									<img src={telegram} alt="" className="size-10" />
									<div className="min-w-0 flex-1 text-sm">
										<div className="truncate font-semibold">
											{name.trim() || "Forma"}
										</div>
										<div className="text-gray-600 dark:text-gray-300">
											{t("Yangi buyurtma", "Новый заказ")} #1042
										</div>
									</div>
								</div>
								<div className={cn(surface, "grid gap-4 text-sm")}>
									<div className="flex items-center justify-between">
										<strong>#1042</strong>
										<span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-800">
											<CircleCheck size={14} />
											{track[0][i]}
										</span>
									</div>
									{order.map((item) => (
										<div key={item.name[0]} className="flex items-center gap-2">
											<div
												className="size-9 rounded-lg bg-size-[200%_200%]"
												style={{
													backgroundImage: "url(" + collection + ")",
													backgroundPosition: item.position,
												}}
											/>
											<span className="flex-1 text-[13px]">{item.name[i]}</span>
											<span className="tabular-nums">{item.price}</span>
										</div>
									))}
									<div className="flex justify-between border-t border-gray-200 dark:border-divider pt-3 font-semibold">
										<span>{t("Jami", "Итого")}</span>
										<span>240 000 {t("so‘m", "сум")}</span>
									</div>
								</div>
							</div>
						</div>
					</div>
					<section
						id="qadamlar"
						className={cn(
							wide,
							section,
							"flex flex-col gap-12 border-t border-gray-200 dark:border-divider",
						)}
					>
						<h2 className={cn(title, "mx-auto text-center")}>
							{t("Uch qadamda savdoga tayyor", "Готов к продажам за три шага")}
						</h2>
						<ol className="grid gap-9 md:grid-cols-3">
							{steps.map(([head, text], n) => (
								<li key={head[0]} className="flex flex-col gap-3.5 pt-1">
									<span
										aria-hidden="true"
										className="mb-2 grid size-11 place-items-center rounded-2xl bg-selgo-50 text-base font-semibold text-selgo-600"
									>
										0{n + 1}
									</span>
									<h3 className="font-bold tracking-[-0.028em] text-2xl/[1.12]">
										{head[i]}
									</h3>
									<p className="text-gray-700 dark:text-gray-300">{text[i]}</p>
								</li>
							))}
						</ol>
					</section>

					<section
						id="imkoniyatlar"
						className={cn(
							"scroll-mt-16 bg-gray-50 dark:bg-panel-sunken",
							onLight,
						)}
					>
						<div
							className={cn(
								wide,
								section,
								"flex flex-col gap-12 border-t border-gray-200 dark:border-divider",
							)}
						>
							<h2 className={cn(title, "mx-auto max-w-175 text-center")}>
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
												"Mijoz buyurtmasini kuzatib boradi",
												"Клиент следит за своим заказом",
											)}
										</h3>
										<p className="text-gray-300">
											{t(
												"Siz holatni o‘zgartirasiz, mijoz uni o‘sha ilovada ko‘radi.",
												"Вы меняете статус, а клиент видит его в том же приложении.",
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
																	? "border-6 border-selgo-300"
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
										"flex flex-col gap-6 bg-white dark:bg-panel lg:col-span-5",
									)}
								>
									<div className="flex flex-col gap-3">
										<h3 className={cardTitle}>
											{t(
												"Yetkazish narxini o‘zingiz belgilaysiz",
												"Цену доставки назначаете вы",
											)}
										</h3>
										<p className="text-gray-700 dark:text-gray-300">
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
												className="flex justify-between gap-4 border-t border-gray-200 dark:border-divider py-3"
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
										"flex flex-col justify-between gap-7 bg-selgo-100 dark:bg-selgo-950 lg:col-span-5",
									)}
								>
									<div className="flex flex-col gap-3">
										<h3 className={cardTitle}>
											{t("O‘zbek va rus tilida", "На узбекском и русском")}
										</h3>
										<p>
											{t(
												"Mijoz tilni o‘zi tanlaydi. Yozuvlar darhol almashadi.",
												"Клиент сам выбирает язык. Тексты меняются сразу.",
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
										"flex justify-between gap-8 bg-white dark:bg-panel max-sm:flex-col sm:items-center lg:col-span-7",
									)}
								>
									<div className="flex min-w-0 flex-1 flex-col gap-3 self-start">
										<h3 className={cardTitle}>
											{t(
												"Savdoni telefondan boshqaring",
												"Управляйте продажами с телефона",
											)}
										</h3>
										<p className="text-gray-700 dark:text-gray-300">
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
												className="flex min-h-13.5 items-center gap-3.5 rounded-2xl bg-gray-100 dark:bg-panel-raised px-4"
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
						<div className="border-b border-gray-200 dark:border-divider">
							{questions.map(([question, answer], n) => (
								<details
									key={question[0]}
									open={n === 0}
									className="group border-t border-gray-200 dark:border-divider"
								>
									<summary className="flex min-h-19 cursor-pointer list-none items-center justify-between gap-5 py-4 text-lg/[1.35] font-semibold [&::-webkit-details-marker]:hidden">
										{question[i]}
										<Plus
											aria-hidden="true"
											size={22}
											className="shrink-0 group-open:rotate-45 motion-safe:transition-[rotate]"
										/>
									</summary>
									<p className="pe-12 pb-6.5 text-gray-700 dark:text-gray-300">
										{answer[i]}
									</p>
								</details>
							))}
						</div>
					</section>

					<section className={cn(wide, onDark, "pb-8")}>
						<div className="relative flex flex-col items-start gap-6 overflow-hidden rounded-[2.25rem] bg-selgo-950 px-6 py-10 text-white sm:p-18">
							<img
								src={hero}
								alt=""
								className="absolute top-1/2 right-[7%] hidden w-[26%] -translate-y-1/2 lg:block"
							/>
							<h2 className="relative max-w-140 lg:max-w-[56%] font-bold tracking-[-0.028em] text-3xl/[1.12] text-balance sm:text-5xl/[1.12]">
								{t(
									"Do‘koningizni bugun oching",
									"Откройте свой магазин сегодня",
								)}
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
				</main>
			</div>
			<footer
				className={cn(
					wide,
					onLight,
					"flex flex-wrap items-center justify-between gap-4 pt-6 pb-12 text-base text-gray-700 dark:text-gray-300",
				)}
			>
				<img src={logoLight} alt="Selgo" className="h-auto w-29 dark:hidden" />
				<img
					src={logoDark}
					alt="Selgo"
					className="hidden h-auto w-29 dark:block"
				/>
				<a
					href="#top"
					className="inline-flex min-h-11 items-center font-medium transition-colors hover:text-selgo-600 dark:hover:text-selgo-300"
				>
					{t("Yuqoriga", "Наверх")}
				</a>
			</footer>
		</div>
	);
}
