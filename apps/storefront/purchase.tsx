import {
	ChevronRight,
	Quantity,
	ReceiptText,
	ShoppingCart,
	Trash2,
} from "@tezroq/ui/buyer-controls";
import { formatMoney } from "@tezroq/ui/format";
import { BottomBar, PageTitle, useShopShell } from "@tezroq/ui/shop-shell";
import { Action, Message, ProductImage } from "@tezroq/ui/storefront";
import { webApp } from "@tezroq/ui/telegram";
import { useEffect, useState } from "react";
import { BuyerError, canOrder, readShop, type Shop } from "./buyer";
import { ChatInquiry, useQuestion } from "./chat";
import { Checkout, pickupPoint } from "./checkout";
import { Confirm } from "./confirm";
import { OrderHistory, OrderStatus } from "./order";
import type { AddressPin } from "./point";
import type { Profile } from "./profile";
import { BuyerQuoteInbox } from "./quote-offers";

export type Line = {
	id: string;
	variant: string;
	name: string;
	option: string;
	price: string;
	qty: number;
};
/** The first image of each product, by product ID, and the time of its URL. */
type Images = Record<string, { url?: string; at: number }>;
/** After this time a visit loads the page again. The image URLs expire later. */
export const freshFor = 5 * 60_000;
type Draft = { time: number; lines: Line[]; delivery: boolean };
/** Column of one page of the purchase. */
export const column = "mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3";
export const panel = "grid min-w-0 rounded-lg bg-panel p-4";
export const row = "flex justify-between gap-4";
export const amount = "shrink-0 tabular-nums whitespace-nowrap";
export const heading = "m-0 font-display text-lg/6 font-normal";
export const total = (lines: Line[]) =>
	lines.reduce((sum, line) => sum + BigInt(line.price) * BigInt(line.qty), 0n);
export const money = (v: bigint, ru: boolean) =>
	formatMoney({ amount_minor: String(v), currency: "UZS" }, ru ? "ru" : "uz");
/**
 * Reads public JSON, or null when it does not exist (404). A stalled
 * connection fails after 20 seconds, so the buyer can retry. Status 0 of the
 * error means that no answer came.
 */
export const load = (path: string, init: RequestInit = {}) =>
	path.startsWith("/api/v1/shop/")
		? readShop((access) => request(path, { ...init, ...access }))
		: request(path, init);
async function request(path: string, init: RequestInit) {
	const limit = new AbortController();
	const stop = () => limit.abort();
	const timer = setTimeout(stop, 20_000);
	if (init.signal?.aborted) stop();
	init.signal?.addEventListener("abort", stop);
	try {
		const response = await fetch(path, {
			credentials: "omit",
			redirect: "error",
			...init,
			signal: limit.signal,
		});
		if (response.status === 404) return null;
		if (!response.ok) throw new BuyerError(response.status);
		return await response.json();
	} catch (e) {
		// Without an answer there is no connection.
		throw e instanceof BuyerError || e instanceof SyntaxError
			? e
			: new BuyerError(0);
	} finally {
		clearTimeout(timer);
		init.signal?.removeEventListener("abort", stop);
	}
}
// Telegram drops sessionStorage when the Mini App closes. Keep the basket on the
// device, apart for each Telegram account. Without an account it stays for the visit.
const account = webApp()?.initDataUnsafe?.user?.id;
const kept = account ? "localStorage" : "sessionStorage";
export const place = account
	? { uz: "shu qurilmada", ru: "на этом устройстве" }
	: { uz: "shu oynada", ru: "в этой вкладке" };
function valid(line: Line) {
	return (
		line &&
		/^[a-z0-9-]+$/i.test(line.id) &&
		typeof line.variant === "string" &&
		typeof line.name === "string" &&
		typeof line.option === "string" &&
		/^\d+$/.test(line.price) &&
		Number.isInteger(line.qty) &&
		line.qty > 0 &&
		line.qty <= 99
	);
}
function restore(shop: string): {
	lines: Line[];
	drafts: Draft[];
	inquiry?: string;
} {
	try {
		const data = JSON.parse(window[kept].getItem(shop) ?? "null");
		if (
			data &&
			Array.isArray(data.lines) &&
			data.lines.every(valid) &&
			Array.isArray(data.drafts) &&
			data.drafts.every(
				(d: Draft) => Number.isFinite(d.time) && d.lines.every(valid),
			)
		)
			return {
				...data,
				inquiry: typeof data.inquiry === "string" ? data.inquiry : undefined,
			};
	} catch {
		/* Storage can be blocked in embedded browsers. */
	}
	return { lines: [], drafts: [] };
}
export type Form = typeof emptyForm;
const emptyForm = {
	name: "",
	phone: "",
	delivery: false,
	address: "",
	zone: "",
	/** The confirmed point on the map. The device never stores it. */
	pin: null as AddressPin | null,
	other: false,
	recipient: "",
	recipientPhone: "",
	comment: "",
	/** The buyer wants to keep these values for the next order. */
	save: false,
};
type Refused = { phone?: string; recipientPhone?: string };
export function useBasket(slug: string) {
	const key = "tezroq:basket:" + slug + (account ? ":" + account : "");
	const [initial] = useState(() => restore(key));
	const [lines, setLines] = useState(initial.lines);
	const [inquiry, setInquiry] = useState<string | undefined>(initial.inquiry);
	const [drafts, setDrafts] = useState(initial.drafts);
	const [selected, select] = useState<number>();
	const [form, setForm] = useState(emptyForm);
	// Undefined until the server answers, null when it does not.
	const [profile, setProfile] = useState<Profile | null>();
	const [checked, setChecked] = useState(false);
	/** Phones that the server refused. The checkout marks them until they change. */
	const [refused, setRefused] = useState<Refused>({});
	const [volatile, setVolatile] = useState(false);
	// Image URLs expire, so the device does not keep them with the lines.
	const [images, setImages] = useState<Images>({});
	const question = useQuestion();
	useEffect(() => {
		if (!slug) return;
		try {
			window[kept].setItem(key, JSON.stringify({ lines, drafts, inquiry }));
		} catch {
			setVolatile(true);
		}
	}, [lines, drafts, inquiry, key, slug]);
	function replace(next: Line[]) {
		setChecked(false);
		// A changed price does not change the question's original selection.
		const selection = (list: Line[]) =>
			list
				.map((l) => l.variant + ":" + l.qty)
				.sort()
				.join("|");
		if (selection(next) !== selection(lines)) setInquiry(undefined);
		setLines(next);
	}
	function keepImage(id: string, url?: string) {
		setImages((old) => ({ ...old, [id]: { url, at: Date.now() } }));
	}
	function add(line: Line, image?: string) {
		keepImage(line.id, image);
		const old = lines.find((l) => l.variant === line.variant);
		replace(
			old
				? lines.map((l) =>
						l === old ? { ...line, qty: Math.min(99, l.qty + line.qty) } : l,
					)
				: [...lines, line],
		);
	}
	function save() {
		const time = Date.now();
		setDrafts(
			[{ time, lines, delivery: form.delivery }, ...drafts].slice(0, 20),
		);
		select(time);
		clear();
	}
	function clear(ordered = false) {
		// The checkout ID can advance only after the empty persisted basket
		// exists. Avoid a crash window between clearing the key and the basket.
		let persisted = false;
		if (ordered) {
			try {
				window[kept].setItem(key, JSON.stringify({ lines: [], drafts }));
				persisted = true;
			} catch {
				setVolatile(true);
			}
		}
		replace([]);
		setForm(emptyForm);
		setRefused({});
		// The next order reads what this one saved.
		setProfile(undefined);
		return persisted;
	}
	return {
		lines,
		inquiry,
		setInquiry,
		question,
		replace,
		add,
		drafts,
		selected,
		select,
		form,
		setForm,
		profile,
		setProfile,
		refused,
		setRefused,
		checked,
		setChecked,
		resetContact: () => {
			setForm(emptyForm);
			setProfile(undefined);
			setRefused({});
			setChecked(false);
		},
		save,
		clear,
		volatile,
		images,
		keepImage,
	};
}
/** Loads the missing and old images of the lines on this page, one by one. */
function useImages(
	{ images, keepImage }: ReturnType<typeof useBasket>,
	slug: string,
	page: string,
	lines: Line[],
) {
	const ids = [...new Set(lines.map((l) => l.id))].join();
	// biome-ignore lint/correctness/useExhaustiveDependencies: a loaded image must not start the load again
	useEffect(() => {
		const old = ids
			.split(",")
			.filter((id) => id && Date.now() - (images[id]?.at ?? 0) > freshFor);
		const controller = new AbortController();
		const { signal } = controller;
		async function refresh() {
			for (const id of old) {
				try {
					const product: { image_urls?: string[] } | null = await load(
						`/api/v1/shop/${slug}/products/${id}`,
						{ signal },
					);
					if (!signal.aborted) keepImage(id, product?.image_urls?.[0]);
				} catch {
					// The page works without the image. The next page tries again.
				}
				if (signal.aborted) return;
			}
		}
		void refresh();
		return () => controller.abort();
	}, [slug, page, ids]);
}
export type Props = {
	basket: ReturnType<typeof useBasket>;
	slug: string;
	page: string;
	ru: boolean;
	go: (path: string, replace?: boolean) => void;
	/** Rules of the store, or undefined when they are unknown. */
	store?: Shop;
	/** Reads the rules again after the server refused the known ones. */
	reloadStore: () => void;
	shopName?: string;
	selectedQuote?: string;
};

const lineTotal = (line: Line) => BigInt(line.price) * BigInt(line.qty);
/** Order lines without controls. */
export function LineList({
	lines,
	images,
	ru,
}: {
	lines: Line[];
	images: Images;
	ru: boolean;
}) {
	return (
		<section className={panel + " divide-y divide-divider px-3.5 py-1"}>
			{lines.map((line) => (
				<div key={line.variant} className="flex items-center gap-3 py-3">
					<ProductImage
						src={images[line.id]?.url}
						className="size-14 rounded-[14px]"
					/>
					<div className="min-w-0 flex-1">
						<div className="leading-snug font-medium">{line.name}</div>
						<div className="text-sm text-muted">
							{(line.option + " × " + line.qty).trim()}
						</div>
					</div>
					<span className={amount + " font-semibold"}>
						{money(lineTotal(line), ru)}
					</span>
				</div>
			))}
		</section>
	);
}

function Cart({ basket, ru, go, slug, store, reloadStore }: Props) {
	const { lines } = basket;
	const onlyQuestion =
		store?.sales_path === "quote" ||
		(!store?.test && store?.state === "inquiries_only");
	const update = (line: Line, qty: number) =>
		basket.replace(
			lines.flatMap((l) => (l !== line ? [l] : qty ? [{ ...l, qty }] : [])),
		);
	return (
		<>
			<section className={panel + " divide-y divide-divider px-3.5 py-1"}>
				{lines.map((line) => (
					<div key={line.variant} className="flex gap-3.5 py-3.5">
						<ProductImage
							src={basket.images[line.id]?.url}
							className="size-19 rounded-md"
						/>
						<div className="grid min-w-0 flex-1 gap-1">
							<div className="flex justify-between gap-1">
								<span className="leading-snug font-medium">{line.name}</span>
								<button
									type="button"
									aria-label={(ru ? "Удалить: " : "O‘chirish: ") + line.name}
									className="-m-2.5 ml-0 grid size-(--size-tap) shrink-0 cursor-pointer place-items-center rounded-[14px] text-muted"
									onClick={() => update(line, 0)}
								>
									<Trash2 aria-hidden="true" size={20} strokeWidth={1.75} />
								</button>
							</div>
							<span className="text-sm text-muted">{line.option}</span>
							<div className="flex flex-wrap items-center justify-between gap-2 pt-1">
								<span className={amount + " font-bold"}>
									{money(lineTotal(line), ru)}
								</span>
								<Quantity
									ru={ru}
									value={line.qty}
									onChange={(qty) => update(line, qty)}
								/>
							</div>
						</div>
					</div>
				))}
			</section>
			<section className={panel + " gap-2.5"}>
				<div className={row}>
					<span className="text-muted">
						{ru ? "Количество товаров" : "Mahsulotlar soni"}
					</span>
					<span className={amount}>
						{lines.reduce((n, l) => n + l.qty, 0)} {ru ? "шт." : "ta"}
					</span>
				</div>
				<>
					{!onlyQuestion && (
						<>
							<div className={row}>
								<span className="text-muted">
									{ru ? "Получение" : "Qabul qilish"}
								</span>
								<span className="text-end">
									{ru ? "На следующем шаге" : "Keyingi bosqichda"}
								</span>
							</div>
							<div
								className={row + " border-t border-divider pt-2.5 font-bold"}
							>
								{ru ? "Итого за товары" : "Mahsulotlar jami"}
								<span className={amount}>{money(total(lines), ru)}</span>
							</div>
						</>
					)}
				</>
			</section>
			{!canOrder && (
				<p className="m-0 px-1 text-[15px]/5.5 text-muted">
					{ru
						? "Аккаунт Telegram не определён, поэтому можно сохранить только черновик. Чтобы заказать, снова откройте ссылку магазина в Telegram."
						: "Telegram akkauntingiz aniqlanmadi, shuning uchun faqat qoralama saqlanadi. Buyurtma berish uchun do‘kon havolasini Telegramda qayta oching."}
				</p>
			)}
			{canOrder && !store?.test && (
				<ChatInquiry
					industry={store?.industry}
					askDate={store?.ask_date}
					slug={slug}
					ru={ru}
					lines={lines}
					question={basket.question}
					available={!!store?.inquiries}
					onStoreChange={reloadStore}
					primary={onlyQuestion}
					quote={
						store?.sales_path === "quote" && store?.state !== "inquiries_only"
					}
					onSent={basket.setInquiry}
				/>
			)}
			{!onlyQuestion && (
				<BottomBar>
					<Action onClick={() => go("/checkout")}>
						{ru ? "Перейти к оформлению" : "Rasmiylashtirish"}
						<span aria-hidden="true">→</span>
					</Action>
				</BottomBar>
			)}
		</>
	);
}

const draftTime = (value: number) => shortTime(new Date(value));
/** Day and time without seconds: 23.12.2026, 13:05. */
export function shortTime(at: Date) {
	const two = (n: number) => String(n).padStart(2, "0");
	return `${two(at.getDate())}.${two(at.getMonth() + 1)}.${at.getFullYear()}, ${two(at.getHours())}:${two(at.getMinutes())}`;
}
const chips = {
	warning: "bg-warning-soft text-warning",
	success: "bg-success-soft text-success",
	danger: "bg-danger-soft text-danger",
	muted: "bg-neutral-soft text-muted",
	plain: "bg-neutral-soft text-ink",
};
/** One order or draft in a list. */
export function OrderCard({
	title,
	tone,
	status,
	extra,
	names,
	date,
	sum,
	onOpen,
}: {
	/** The number of the order. A draft has none. */
	title?: string;
	tone: keyof typeof chips;
	status: string;
	/** Second state, for example of the payment. */
	extra?: { tone: keyof typeof chips; text: string };
	names: string;
	date: string;
	sum: string;
	onOpen: () => void;
}) {
	return (
		<button
			type="button"
			className="flex w-full cursor-pointer items-center gap-3 rounded-lg bg-panel p-4 text-start motion-safe:transition-[scale] motion-safe:duration-200 motion-safe:active:scale-98"
			onClick={onOpen}
		>
			<span className="grid min-w-0 flex-1 justify-items-start gap-2">
				{title && <span className="font-bold tabular-nums">{title}</span>}
				<span className="flex flex-wrap gap-1.5">
					{[{ tone, text: status }, ...(extra ? [extra] : [])].map((chip) => (
						<span
							key={chip.text}
							className={
								"rounded-[10px] px-2.5 py-1 text-sm font-semibold " +
								chips[chip.tone]
							}
						>
							{chip.text}
						</span>
					))}
				</span>
				<span className="line-clamp-2 leading-snug">{names}</span>
				<span className="flex w-full flex-wrap items-baseline justify-between gap-x-4">
					<span className="text-sm text-muted tabular-nums">{date}</span>
					<span className={amount + " font-bold"}>{sum}</span>
				</span>
			</span>
			<ChevronRight
				aria-hidden="true"
				size={20}
				className="shrink-0 text-muted"
			/>
		</button>
	);
}
/** "Futbolka × 2, Kepka" */
export const namesOf = (lines: { name: string; quantity: string }[]) =>
	lines
		.map((l) => (l.quantity === "1" ? l.name : l.name + " × " + l.quantity))
		.join(", ");

function Drafts({ basket, ru, go }: Props) {
	return (
		<>
			<h2 className={heading + " pt-1.5"}>
				{ru ? "Черновики" : "Qoralamalar"}
			</h2>
			{basket.drafts.map((d) => (
				<OrderCard
					key={d.time}
					tone="plain"
					status={ru ? "Черновик" : "Qoralama"}
					names={namesOf(
						d.lines.map((l) => ({ name: l.name, quantity: String(l.qty) })),
					)}
					date={draftTime(d.time)}
					sum={money(total(d.lines), ru)}
					onOpen={() => {
						basket.select(d.time);
						go("/status");
					}}
				/>
			))}
		</>
	);
}
function DraftStatus({ draft, basket, ru, go }: Props & { draft: Draft }) {
	return (
		<>
			<section className={panel + " gap-2.5 p-5"}>
				<span className="text-[15px] text-muted tabular-nums">
					{draftTime(draft.time)}
				</span>
				<h1 className="m-0 font-display text-2xl/7.5 font-normal">
					{ru ? "Черновик" : "Qoralama"}
				</h1>
				<p className="m-0 text-muted">
					{ru
						? "Заказ не отправлен, товары не забронированы. Чтобы отправить его, снова откройте ссылку магазина в Telegram."
						: "Buyurtma yuborilmagan, mahsulotlar band qilinmagan. Yuborish uchun do‘kon havolasini Telegramda qayta oching."}
				</p>
			</section>
			<LineList lines={draft.lines} images={basket.images} ru={ru} />
			<section className={panel + " gap-2.5"}>
				<div className={row}>
					<span className="text-muted">
						{ru ? "Получение" : "Qabul qilish"}
					</span>
					<span className="text-end">
						{draft.delivery
							? ru
								? "Доставка"
								: "Yetkazish"
							: ru
								? "Самовывоз"
								: "Olib ketish"}
					</span>
				</div>
				<div className={row + " border-t border-divider pt-2.5 font-bold"}>
					{ru ? "Итого за товары" : "Mahsulotlar jami"}
					<span className={amount}>{money(total(draft.lines), ru)}</span>
				</div>
			</section>
			<BottomBar>
				<Action
					onClick={() => {
						const merged = [...basket.lines];
						for (const line of draft.lines) {
							if (!merged.some((l) => l.variant === line.variant))
								merged.push(line);
						}
						basket.replace(merged);
						go("/cart");
					}}
				>
					{ru ? "Вернуть в корзину" : "Savatchaga qaytarish"}
				</Action>
			</BottomBar>
		</>
	);
}

export function Flow(props: Props) {
	const { basket, ru, page, go, slug } = props;
	const { home } = useShopShell();
	const { lines, drafts } = basket;
	const draft = drafts.find((d) => d.time === basket.selected) ?? drafts[0];
	const online = canOrder && slug;
	const shown =
		page === "history"
			? []
			: page === "status"
				? online
					? []
					: (draft?.lines ?? [])
				: lines;
	useImages(basket, slug, page, shown);
	// A reload loses the contact, so the last step needs the form again.
	const unchecked = page === "confirm" && !basket.checked && lines.length > 0;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `go` changes on every render
	useEffect(() => {
		if (unchecked) go("/checkout", true);
	}, [unchecked]);
	const shop = (
		<Action className="mt-1.5 px-7" onClick={home}>
			{ru ? "В магазин" : "Do‘konga"}
		</Action>
	);
	const orders = ru ? "Мои заказы" : "Buyurtmalarim";
	if (page === "history" && props.store?.test)
		return (
			<div className={column}>
				<Message
					icon={ReceiptText}
					title={
						ru
							? "Тестовые заказы не сохраняются в истории"
							: "Sinov buyurtmalari tarixga tushmaydi"
					}
					text={
						ru
							? "Результат видит владелец магазина в настройках."
							: "Natijani do‘kon egasi sozlamalarda ko‘radi."
					}
					action={shop}
				/>
			</div>
		);
	if (page === "history")
		return (
			<div className={column}>
				{online ? (
					<>
						{" "}
						{(props.store?.sales_path === "quote" || props.selectedQuote) && (
							<BuyerQuoteInbox
								slug={slug}
								ru={ru}
								selected={props.selectedQuote}
								onOrder={() => go("/status")}
							/>
						)}
						<OrderHistory slug={slug} ru={ru} go={go} home={shop} />
					</>
				) : drafts.length ? (
					<>
						<PageTitle>{orders}</PageTitle>
						<Drafts {...props} />
					</>
				) : (
					<Message
						icon={ReceiptText}
						title={ru ? "Заказов пока нет." : "Hali buyurtma yo‘q."}
						text={
							ru
								? "Ваш первый заказ появится здесь."
								: "Birinchi buyurtmangiz shu yerda ko‘rinadi."
						}
						action={shop}
					/>
				)}
			</div>
		);
	if (page === "status")
		return (
			<div className={column}>
				{online ? (
					<OrderStatus
						slug={slug}
						ru={ru}
						go={go}
						shopName={props.shopName}
						point={pickupPoint(props.store)}
					/>
				) : draft ? (
					<DraftStatus {...props} draft={draft} />
				) : (
					<Message
						icon={ReceiptText}
						title={ru ? "Черновик не найден" : "Qoralama topilmadi"}
						text={
							ru ? "Откройте список заказов." : "Buyurtmalar ro‘yxatini oching."
						}
						action={
							<Action className="mt-1.5 px-7" onClick={() => go("/history")}>
								{orders}
							</Action>
						}
					/>
				)}
			</div>
		);
	if (
		!lines.length &&
		online &&
		!props.store?.test &&
		(props.store?.inquiries || basket.question.stopped) &&
		(props.store?.sales_path === "quote" ||
			props.store?.state === "inquiries_only")
	)
		return (
			<div className={column}>
				<PageTitle>{ru ? "Вопрос магазину" : "Do‘konga savol"}</PageTitle>
				<ChatInquiry
					industry={props.store?.industry}
					askDate={props.store?.ask_date}
					slug={slug}
					ru={ru}
					lines={[]}
					question={basket.question}
					available={!!props.store.inquiries}
					onStoreChange={props.reloadStore}
					primary
					quote={
						props.store?.sales_path === "quote" &&
						props.store?.state !== "inquiries_only"
					}
					onSent={() => {}}
				/>
				{shop}
			</div>
		);
	if (!lines.length)
		return (
			<div className={column}>
				<Message
					icon={ShoppingCart}
					title={ru ? "Корзина пуста" : "Savatcha bo‘sh"}
					text={
						ru
							? "Добавьте понравившийся товар, он появится здесь."
							: "Yoqqan mahsulotni qo‘shing, u shu yerda turadi."
					}
					action={shop}
				/>
			</div>
		);
	const onlyQuestion =
		props.store?.sales_path === "quote" ||
		(!props.store?.test && props.store?.state === "inquiries_only");
	const [title, step] =
		page === "cart" || onlyQuestion
			? [ru ? "Корзина" : "Savatcha", <Cart key="cart" {...props} />]
			: page === "checkout" || unchecked
				? [
						ru ? "Оформление" : "Rasmiylashtirish",
						<Checkout key="checkout" {...props} />,
					]
				: [
						ru ? "Подтверждение" : "Tasdiqlash",
						<Confirm key="confirm" {...props} />,
					];
	return (
		<div className={column}>
			<PageTitle>{title}</PageTitle>
			{basket.volatile && (
				<p
					role="alert"
					className="m-0 rounded-md bg-warning-soft px-4 py-3.5 text-warning"
				>
					{ru
						? "Данные исчезнут при перезагрузке."
						: "Sahifa yangilansa ma’lumotlar yo‘qoladi."}
				</p>
			)}
			{step}
		</div>
	);
}
