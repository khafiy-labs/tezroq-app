import { Link } from "@tanstack/react-router";
import {
	ChartLine,
	ClipboardList,
	type LucideIcon,
	Plus,
	Users,
	Warehouse,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import logoLight from "./assets/tijoratchi-wordmark-primary.svg";
import logo from "./assets/tijoratchi-wordmark-reverse.svg";
import { cn } from "./cn";
import { initials } from "./settings";

/** Texts are pairs: Uzbek, then Russian. */
type Text = [string, string];

const colors: { name: Text; hex: string; on: string }[] = [
	{ name: ["Olovrang", "Оранжевый"], hex: "#ff6a3a", on: "#15161a" },
	{ name: ["Yashil", "Зелёный"], hex: "#166a57", on: "#ffffff" },
	{ name: ["Ko‘k", "Синий"], hex: "#1f5fd6", on: "#ffffff" },
	{ name: ["Binafsha", "Фиолетовый"], hex: "#6b3fd4", on: "#ffffff" },
	{ name: ["Sariq", "Жёлтый"], hex: "#f5b81f", on: "#15161a" },
];
const goods: {
	name: Text;
	price: string;
	ground: string;
	/** Path and fill of each part of the drawing. */
	parts: [string, string][];
}[] = [
	{
		name: ["Paxta futbolka", "Хлопковая футболка"],
		price: "120 000",
		ground: "#dfe6ee",
		parts: [
			[
				"M70 45 40 60 24 96 48 107 56 92v68h88V92l8 15 24-11-16-36-30-15c-8 15-52 15-60 0Z",
				"#2b2f3a",
			],
			["M70 45c8 15 52 15 60 0l-8-3c-8 10-36 10-44 0Z", "#454b5a"],
		],
	},
	{
		name: ["Yugurish krossovkasi", "Беговые кроссовки"],
		price: "480 000",
		ground: "#f3dfd6",
		parts: [
			[
				"M28 128V90c12 9 27 7 33-7l36 21c16 12 44 10 64 18 12 4 16 10 16 18H28Z",
				"#e4572e",
			],
			["M24 138h154c2 12-4 18-14 18H36c-8 0-12-6-12-18Z", "#ffffff"],
			["M84 97l-9 15 8 4 9-15ZM101 107l-9 15 8 4 9-15Z", "#ffffff"],
		],
	},
	{
		name: ["Kepka", "Кепка"],
		price: "120 000",
		ground: "#dcebe3",
		parts: [
			["M46 120c-2-44 26-66 58-66s50 26 48 66Z", "#1f6b4f"],
			["M46 118h76c30 0 54 9 62 22-34-7-94-4-138-10Z", "#17523c"],
			["M98 48h12v8H98Z", "#17523c"],
		],
	},
	{
		name: ["Shahar ryukzagi", "Городской рюкзак"],
		price: "260 000",
		ground: "#e6e0f0",
		parts: [
			[
				"M84 44c0-24 32-24 32 0 20 3 30 14 30 36v70c0 9-5 14-14 14H68c-9 0-14-5-14-14V80c0-22 10-33 30-36Zm8-2h16c0-10-16-10-16 0Z",
				"#5b4a8a",
			],
			["M68 112h64v34c0 4-3 6-6 6H74c-3 0-6-2-6-6Z", "#46386d"],
			["M66 86h68v6H66Z", "#f5b81f"],
		],
	},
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

const wide = "mx-auto w-full max-w-310 px-5 sm:px-8";
const section = "py-18 sm:py-30";
const title = "font-display text-3xl/[1.12] text-balance sm:text-[2.75rem]";
const cardTitle = "font-display text-[1.625rem]/[1.12] text-balance";
const card = "rounded-[1.75rem] p-6 sm:p-9";
const move = "transition-colors duration-300 motion-reduce:transition-none";
// The page has fixed colors, so the focus ring does not follow the theme.
const onDark = "[&_:focus-visible]:outline-orange-500";
const onLight = "[&_:focus-visible]:outline-gray-950";

function OpenStore({ children }: { children: ReactNode }) {
	return (
		<Link
			to="/sign-in"
			className="relative inline-flex min-h-15 items-center justify-center rounded-[1.125rem] bg-orange-500 px-8 font-bold text-gray-950 transition-[background-color,scale] hover:bg-orange-400 motion-safe:active:scale-97"
		>
			{children}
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
			className="relative h-160 w-85 max-w-full rounded-t-[3.25rem] bg-gray-800 px-2.5 pt-2.5 motion-safe:transition-[opacity,translate] motion-safe:duration-900 starting:translate-y-15 starting:opacity-0"
		>
			<div className="flex h-full flex-col gap-3.5 overflow-hidden rounded-t-[2.625rem] bg-gray-100 px-4 pt-6 text-sm/[1.35] text-gray-950">
				<div className="flex items-center gap-3">
					<div
						className={cn(
							"grid size-13.5 shrink-0 place-items-center rounded-[1.0625rem] text-lg font-bold",
							move,
						)}
						style={paint}
					>
						{initials(name)}
					</div>
					<div className="min-w-0">
						<div className="text-lg/[1.2] font-bold wrap-anywhere">{name}</div>
						<div className="text-gray-600">
							{["4 ta mahsulot", "4 товара"][i]}
						</div>
					</div>
				</div>
				<div className="flex gap-1.5 font-semibold">
					<span className={cn("rounded-xl px-3.5 py-2.25", move)} style={paint}>
						{["Hammasi", "Все товары"][i]}
					</span>
					<span className="rounded-xl bg-white px-3.5 py-2.25">
						{["Kiyim", "Одежда"][i]}
					</span>
				</div>
				<div className="grid grid-cols-2 gap-x-2.5 gap-y-3.5">
					{goods.map((item) => (
						<div key={item.name[0]} className="flex min-w-0 flex-col gap-1.5">
							<div
								className="aspect-[1/1.1] overflow-hidden rounded-[1.125rem]"
								style={{ background: item.ground }}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 200 200"
									className="size-full"
								>
									{item.parts.map(([d, fill]) => (
										<path key={d} d={d} fill={fill} />
									))}
								</svg>
							</div>
							<div>{item.name[i]}</div>
							<div className="text-[0.9375rem] font-bold">
								{item.price} {currency}
							</div>
						</div>
					))}
				</div>
			</div>
			<div
				className={cn(
					"absolute inset-x-5.5 bottom-5 flex h-14 items-center justify-between rounded-[1.125rem] px-5 text-base font-semibold shadow-[0_0_0_7px_#fff,0_14px_34px_rgb(21_22_26/0.3)]",
					move,
				)}
				style={paint}
			>
				<span>{["Savatcha", "Корзина"][i]} · 2</span>
				<span>240 000 {currency}</span>
			</div>
		</div>
	);
}

/** The home page of a visitor without a session. */
export function Landing({
	ru,
	setLang,
}: {
	ru: boolean;
	setLang: (lang: "uz-Latn" | "ru") => void;
}) {
	const [name, setName] = useState("");
	const [color, setColor] = useState(colors[0]);
	const [sample, setSample] = useState<0 | 1>(0);
	const i = ru ? 1 : 0;
	const t = (uz: string, rus: string) => (ru ? rus : uz);
	const open = t("Do‘kon ochish", "Открыть магазин");
	const quiet =
		"inline-flex min-h-11.5 cursor-pointer items-center rounded-[0.875rem] px-4 font-semibold whitespace-nowrap transition-colors sm:px-5";
	return (
		<div className="min-h-dvh overflow-x-clip bg-white text-lg/[1.55] text-gray-950">
			<div
				className={cn(
					"overflow-hidden bg-gray-950 pt-(--tg-safe-top) text-white",
					onDark,
				)}
			>
				<header
					className={cn(
						wide,
						"flex h-21 items-center justify-between gap-4 text-base",
					)}
				>
					<img src={logo} alt="Tijoratchi" className="h-auto w-33 sm:w-44" />
					<nav
						aria-label={t("Sahifa bo‘limlari", "Разделы страницы")}
						className="hidden gap-9 font-medium lg:flex"
					>
						{sections.map(([id, text]) => (
							<a
								key={id}
								href={"#" + id}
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
							className={cn(quiet, "px-3 hover:bg-gray-800 sm:px-3")}
							onClick={() => setLang(ru ? "uz-Latn" : "ru")}
						>
							{ru ? "UZ" : "RU"}
						</button>
						<Link
							to="/sign-in"
							className={cn(
								quiet,
								"max-sm:bg-gray-800 hover:bg-gray-800 max-sm:hover:bg-gray-700",
							)}
						>
							{t("Kirish", "Войти")}
						</Link>
						<Link
							to="/sign-in"
							className={cn(
								quiet,
								"bg-gray-800 hover:bg-gray-700 max-sm:hidden",
							)}
						>
							{open}
						</Link>
					</div>
				</header>
				<main
					className={cn(
						wide,
						"grid items-start gap-12 pt-11 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-14 lg:pt-16",
					)}
				>
					<div className="flex min-w-0 flex-col items-start gap-6">
						<h1 className="font-display text-[2.375rem]/[1.12] text-balance sm:text-[3.625rem]">
							{t(
								"Do‘koningiz endi Telegramda",
								"Ваш магазин теперь в Telegram",
							)}
						</h1>
						<p className="max-w-125 text-xl text-gray-300">
							{t(
								"Dasturlashsiz o‘z internet-do‘koningizni oching. Xaridor havolani bosadi, tanlaydi va buyurtma beradi.",
								"Откройте свой интернет-магазин без программирования. Покупатель нажимает на ссылку, выбирает и оформляет заказ.",
							)}
						</p>
						<OpenStore>{open}</OpenStore>
						<div className="mt-2 flex w-full max-w-125 flex-col gap-4.5 border-t border-gray-700 pt-7 sm:mt-7 lg:mb-16">
							<label className="grid gap-2 text-base font-semibold">
								{t(
									"Sinab ko‘ring: do‘koningiz nomini yozing",
									"Попробуйте: введите название магазина",
								)}
								<input
									type="text"
									maxLength={28}
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder={t("Do‘koningiz nomi", "Название магазина")}
									className="h-14 w-full rounded-2xl border-[1.5px] border-gray-500 bg-transparent px-4.5 text-lg font-normal text-white placeholder:text-gray-400"
								/>
							</label>
							<fieldset
								aria-label={t("Do‘kon rangi", "Цвет магазина")}
								className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2"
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
										className="size-11.5 cursor-pointer rounded-[0.9375rem] border-2 border-transparent p-1 aria-pressed:border-white"
										onClick={() => setColor(item)}
									>
										<span
											className="block size-full rounded-[0.5625rem]"
											style={{ background: item.hex }}
										/>
									</button>
								))}
							</fieldset>
						</div>
					</div>
					<div className="relative flex min-w-0 justify-center self-end">
						<svg
							aria-hidden="true"
							viewBox="-34.2 -244 492.1 244"
							className="absolute bottom-10 -left-22.5 h-auto w-180 max-w-none motion-safe:transition-[opacity,translate] motion-safe:duration-1000 starting:translate-x-30 starting:opacity-0"
						>
							<path
								d="M457.88 -244C457.88 -97.6 353.08 0 195.88 0H9.83C-14.47 0 -34.17 -19.7 -34.17 -44V-92C-34.17 -116.3 -14.47 -136 9.83 -136H155.85C229.01 -136 273.85 -177.04 273.85 -244Z"
								className="fill-orange-500"
							/>
						</svg>
						<Phone
							name={name.trim() || t("Sizning do‘koningiz", "Ваш магазин")}
							color={color}
							i={i}
						/>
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
				<ol className="grid gap-10 lg:grid-cols-3">
					{steps.map(([head, text], n) => (
						<li
							key={head[0]}
							className="flex flex-col gap-3.5 border-t-3 border-gray-950 pt-6"
						>
							<span
								aria-hidden="true"
								className="font-display text-[2.5rem]/none text-orange-500"
							>
								{n + 1}
							</span>
							<h3 className="font-display text-2xl/[1.12]">{head[i]}</h3>
							<p className="text-gray-700">{text[i]}</p>
						</li>
					))}
				</ol>
			</section>

			<section id="imkoniyatlar" className={cn("bg-gray-100", onLight)}>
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
							className={cn(card, "flex flex-col gap-6 bg-white lg:col-span-5")}
						>
							<div className="flex flex-col gap-3">
								<h3 className={cardTitle}>
									{t(
										"Yetkazish narxini o‘zingiz belgilaysiz",
										"Цену доставки назначаете вы",
									)}
								</h3>
								<p className="text-gray-700">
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
										className="flex justify-between gap-4 border-t border-gray-200 py-3"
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
								"flex flex-col justify-between gap-7 bg-orange-500 lg:col-span-5",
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
								"flex justify-between gap-8 bg-white max-sm:flex-col sm:items-center lg:col-span-7",
							)}
						>
							<div className="flex min-w-0 flex-1 flex-col gap-3 self-start">
								<h3 className={cardTitle}>
									{t(
										"Savdoni telefondan boshqaring",
										"Управляйте продажами с телефона",
									)}
								</h3>
								<p className="text-gray-700">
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
										className="flex min-h-13.5 items-center gap-3.5 rounded-2xl bg-gray-100 px-4"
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
				<div className="border-b border-gray-200">
					{questions.map(([question, answer], n) => (
						<details
							key={question[0]}
							open={n === 0}
							className="group border-t border-gray-200"
						>
							<summary className="flex min-h-19 cursor-pointer list-none items-center justify-between gap-5 py-4 text-xl/[1.35] font-semibold [&::-webkit-details-marker]:hidden">
								{question[i]}
								<Plus
									aria-hidden="true"
									size={22}
									className="shrink-0 group-open:rotate-45 motion-safe:transition-[rotate]"
								/>
							</summary>
							<p className="pe-12 pb-6.5 text-gray-700">{answer[i]}</p>
						</details>
					))}
				</div>
			</section>

			<section className={cn(wide, onDark, "pb-8")}>
				<div className="relative flex flex-col items-start gap-6 overflow-hidden rounded-[2.25rem] bg-gray-950 px-6 py-10 text-white sm:p-18">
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
					<h2 className="relative max-w-140 font-display text-3xl/[1.12] text-balance sm:text-5xl/[1.12]">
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
					"flex flex-wrap items-center justify-between gap-4 pt-6 pb-12 text-base text-gray-700",
				)}
			>
				<img src={logoLight} alt="Tijoratchi" className="h-auto w-44" />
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
