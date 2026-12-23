import { Button } from "@tezroq/ui/button";
import { Check, ChevronRight, ShoppingBag } from "@tezroq/ui/buyer-controls";
import { StatusBadge, toneOf } from "@tezroq/ui/components";
import { PriceBreakdown } from "@tezroq/ui/order";
import { haptic } from "@tezroq/ui/telegram";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	BuyerError,
	buyerRequest,
	openedOrder,
	openOrder,
	placeOrder,
} from "./buyer";
import { bar, money, panel, row, type useBasket } from "./purchase";

type Basket = ReturnType<typeof useBasket>;
type Common = { slug: string; ru: boolean; go: (path: string) => void };
type Line = {
	variant_id: string;
	name: string;
	options: string[];
	quantity: string;
	total_minor: string;
};
type Order = {
	order_id: string;
	status: string;
	total_minor: string;
	created_at: string;
	lines: Line[] | null;
};
type Detail = Omit<Order, "created_at"> & {
	delivery: boolean;
	delivery_minor: string;
	advance_minor: string;
	address: string | null;
	comment?: string | null;
	history: { status: string; at: string }[] | null;
};
type Quote = {
	pricing_revision: string;
	merchandise_minor: string;
	delivery_minor: string;
	total_minor: string;
	advance_minor: string;
};

const statuses: Record<string, [string, string]> = {
	pending: ["Do‘kon tasdig‘i kutilmoqda", "Ожидает подтверждения"],
	confirmed: ["Tasdiqlandi", "Подтверждён"],
	processing: ["Tayyorlanmoqda", "Готовится"],
	ready: ["Tayyor", "Готов"],
	completed: ["Yakunlandi", "Выполнен"],
	cancelled: ["Bekor qilindi", "Отменён"],
};
const statusText = (status: string, ru: boolean) =>
	statuses[status]?.[ru ? 1 : 0] ?? status;
const time = (value: string, ru: boolean) =>
	new Date(value).toLocaleString(ru ? "ru" : "uz");
const uzs = (amount_minor: string) => ({
	amount_minor,
	currency: "UZS" as const,
});

const problems: Record<string, [string, string]> = {
	STORE_CLOSED: [
		"Do‘kon hozir buyurtma qabul qilmayapti.",
		"Магазин сейчас не принимает заказы.",
	],
	PRICE_CHANGED: [
		"Narx yoki do‘kon shartlari o‘zgardi. Yangi summani tekshiring.",
		"Цена или условия магазина изменились. Проверьте новую сумму.",
	],
	PRODUCT_UNAVAILABLE: [
		"Mahsulotlardan biri sotuvda yo‘q. Savatchani tekshiring.",
		"Одного из товаров нет в продаже. Проверьте корзину.",
	],
	INSUFFICIENT_STOCK: [
		"Mahsulot yetarli emas. Savatchadagi sonini kamaytiring.",
		"Товара не хватает. Уменьшите количество в корзине.",
	],
	INVALID_FIELD: [
		"Kontakt yoki yetkazish ma’lumotini tekshiring.",
		"Проверьте контакт и данные доставки.",
	],
	TOO_MANY_ORDERS: [
		"Tasdiqlanmagan buyurtmalaringiz ko‘p. Do‘kon javobini kuting.",
		"У вас много неподтверждённых заказов. Дождитесь ответа магазина.",
	],
};
function problemText(error: BuyerError, ru: boolean) {
	const known = problems[error.code];
	if (known) return known[ru ? 1 : 0];
	if (error.status === 401)
		return ru
			? "Сессия закончилась. Закройте Mini App и откройте ссылку снова."
			: "Sessiya tugadi. Mini App’ni yopib, havolani qayta oching.";
	if (error.status === 0)
		return ru
			? "Нет ответа. Проверьте интернет и повторите."
			: "Javob kelmadi. Internetni tekshirib, qayta urining.";
	return ru
		? "Не удалось выполнить запрос. Повторите чуть позже."
		: "So‘rov bajarilmadi. Birozdan keyin qayta urining.";
}
const asError = (e: unknown) =>
	e instanceof BuyerError ? e : new BuyerError(500);

function Problem({
	error,
	ru,
	retry,
	children,
}: {
	error: BuyerError;
	ru: boolean;
	retry?: () => void;
	children?: React.ReactNode;
}) {
	return (
		<div
			role="alert"
			className="grid gap-3 rounded-md bg-danger-soft p-4 text-danger"
		>
			{problemText(error, ru)}
			{children}
			{retry && (
				<Button variant="secondary" onClick={retry}>
					{ru ? "Повторить" : "Qayta urinish"}
				</Button>
			)}
		</div>
	);
}

/** Shows the server total and sends the order. `ready` means the basket prices are current. */
export function Submit({
	basket,
	slug,
	ru,
	go,
	ready,
}: Common & { basket: Basket; ready: boolean }) {
	const { lines, form } = basket;
	const [quote, setQuote] = useState<Quote>();
	const [error, setError] = useState<BuyerError>();
	const [attempt, setAttempt] = useState(0);
	const [busy, setBusy] = useState(false);
	const sending = useRef(false);
	const order = useMemo(
		() => ({
			lines: lines.map((l) => ({
				variant_id: l.variant,
				quantity: String(l.qty),
			})),
			name: form.name,
			phone: form.phone,
			delivery: form.delivery
				? { address: form.address, zone: form.zone }
				: undefined,
			recipient: form.other
				? { name: form.recipient, phone: form.recipientPhone }
				: undefined,
			comment: form.comment.trim() || undefined,
		}),
		[lines, form],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the preview
	useEffect(() => {
		if (!ready) return;
		let live = true;
		setQuote(undefined);
		buyerRequest<Quote>("shop/" + slug + "/checkout/preview", {
			body: JSON.stringify(order),
		})
			.then((q) => live && setQuote(q))
			.catch((e) => live && setError(asError(e)));
		return () => {
			live = false;
		};
	}, [ready, order, slug, attempt]);
	async function submit() {
		// A second tap can come before the button is disabled.
		if (!quote || sending.current) return;
		sending.current = true;
		setBusy(true);
		setError(undefined);
		try {
			await placeOrder(
				slug,
				JSON.stringify({ ...order, pricing_revision: quote.pricing_revision }),
			);
			haptic.success();
			basket.clear();
			go("/status");
		} catch (e) {
			haptic.error();
			setError(asError(e));
			// Only a lost answer may be repeated as it is.
			if (asError(e).status !== 0) setQuote(undefined);
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	const short = error?.fields.flatMap((f) => {
		const line = lines.find((l) => l.variant === f.variant_id);
		return line ? [{ line, available: f.available ?? "0" }] : [];
	});
	return (
		<>
			{quote ? (
				<PriceBreakdown
					locale={ru ? "ru" : "uz"}
					lines={[
						{
							label: ru ? "Товары" : "Mahsulotlar",
							amount: uzs(quote.merchandise_minor),
						},
						{
							label: ru ? "Доставка" : "Yetkazish",
							amount: uzs(quote.delivery_minor),
							sign: "+",
						},
					]}
					totalLabel={ru ? "Итого" : "Jami"}
					total={uzs(quote.total_minor)}
					split={
						quote.advance_minor === "0"
							? undefined
							: [
									{
										label: ru ? "Предоплата" : "Avans",
										amount: uzs(quote.advance_minor),
									},
								]
					}
				/>
			) : (
				ready &&
				!error && (
					<output>{ru ? "Расчёт суммы…" : "Summa hisoblanmoqda…"}</output>
				)
			)}
			{error && (
				<Problem
					error={error}
					ru={ru}
					retry={
						quote || error.status === 401
							? undefined
							: () => {
									setError(undefined);
									setAttempt((n) => n + 1);
								}
					}
				>
					{short?.map(({ line, available }) => (
						<span key={line.variant}>
							{line.name} · {line.option} ·{" "}
							{ru ? "доступно " + available : available + " dona bor"}
						</span>
					))}
				</Problem>
			)}
			<p className="rounded-md bg-accent-soft p-4 type-small text-link">
				{ru
					? "Оплата в приложении не производится. Магазин подтвердит заказ и согласует оплату."
					: "Ilovada to‘lov olinmaydi. Do‘kon buyurtmani tasdiqlaydi va to‘lovni kelishadi."}
			</p>
			<div className={bar}>
				<Button
					size="block"
					disabled={!ready || !quote || busy}
					aria-busy={busy}
					onClick={() => void submit()}
				>
					<Check size={19} />
					{busy
						? ru
							? "Отправка…"
							: "Yuborilmoqda…"
						: ru
							? "Отправить заказ"
							: "Buyurtma berish"}
				</Button>
			</div>
		</>
	);
}

function Badge({ status, ru }: { status: string; ru: boolean }) {
	return (
		<StatusBadge tone={toneOf(status)}>{statusText(status, ru)}</StatusBadge>
	);
}

export function OrderHistory({ slug, ru, go }: Common) {
	const [orders, setOrders] = useState<Order[]>();
	const [next, setNext] = useState<string | null>(null);
	const [error, setError] = useState<BuyerError>();
	const [busy, setBusy] = useState(false);
	async function read(cursor: string | null) {
		setBusy(true);
		setError(undefined);
		try {
			const page = await buyerRequest<{
				items: Order[];
				next_cursor: string | null;
			}>(
				"shop/" +
					slug +
					"/me/orders" +
					(cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
			);
			setOrders((old) => [...((cursor && old) || []), ...page.items]);
			setNext(page.next_cursor);
		} catch (e) {
			setError(asError(e));
		} finally {
			setBusy(false);
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: read the first page once for the store
	useEffect(() => {
		void read(null);
	}, [slug]);
	return (
		<>
			{orders?.map((order) => (
				<button
					type="button"
					key={order.order_id}
					className={panel + " cursor-pointer text-start hover:border-accent"}
					onClick={() => {
						openOrder(order.order_id);
						go("/status");
					}}
				>
					<span className={row}>
						<Badge status={order.status} ru={ru} />
						<ChevronRight size={19} />
					</span>
					<span className="line-clamp-2">
						{order.lines?.map((l) => l.name + " × " + l.quantity).join(", ")}
					</span>
					<span className={row}>
						<span className="type-small text-muted">
							{time(order.created_at, ru)}
						</span>
						<strong>{money(BigInt(order.total_minor), ru)}</strong>
					</span>
				</button>
			))}
			{orders?.length === 0 && (
				<p className={panel}>
					{ru ? "Заказов пока нет." : "Hali buyurtma yo‘q."}
				</p>
			)}
			{error ? (
				<Problem
					error={error}
					ru={ru}
					retry={() => void read(orders ? next : null)}
				/>
			) : !orders ? (
				<output>{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
			) : (
				next && (
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => void read(next)}
					>
						{ru ? "Показать ещё" : "Yana ko‘rsatish"}
					</Button>
				)
			)}
		</>
	);
}

const refreshEvery = 15_000;
export function OrderStatus({ slug, ru }: Omit<Common, "go">) {
	const [id] = useState(openedOrder);
	const [order, setOrder] = useState<Detail>();
	const [error, setError] = useState<BuyerError>();
	const [attempt, setAttempt] = useState(0);
	const done = order && ["completed", "cancelled"].includes(order.status);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the request
	useEffect(() => {
		if (!id || done) return;
		let live = true;
		const read = () =>
			buyerRequest<Detail>("shop/" + slug + "/me/orders/" + id)
				.then((o) => {
					if (!live) return;
					setOrder(o);
					setError(undefined);
				})
				.catch((e) => live && setError(asError(e)));
		void read();
		// The seller confirms while this page is open. Do not poll in the background.
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") void read();
		}, refreshEvery);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [id, slug, done, attempt]);
	if (!id || error?.status === 404)
		return (
			<section className={panel + " justify-items-center py-10 text-center"}>
				<ShoppingBag size={28} />
				<strong>{ru ? "Заказ не найден" : "Buyurtma topilmadi"}</strong>
			</section>
		);
	return (
		<>
			{error && (
				<Problem error={error} ru={ru} retry={() => setAttempt((n) => n + 1)} />
			)}
			{!order ? (
				!error && <output>{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
			) : (
				<>
					<section className={panel}>
						<div className={row}>
							<strong>
								{ru ? "Заказ" : "Buyurtma"} #{order.order_id.slice(-8)}
							</strong>
							<Badge status={order.status} ru={ru} />
						</div>
						<ol className="m-0 grid list-none gap-2 p-0">
							{order.history?.map((h) => (
								<li key={h.status + h.at} className={row + " type-small"}>
									{statusText(h.status, ru)}
									<span className="text-muted">{time(h.at, ru)}</span>
								</li>
							))}
						</ol>
						{order.status === "pending" && order.advance_minor !== "0" && (
							<p className="m-0 type-small text-muted">
								{ru
									? "Магазин подтвердит заказ после предоплаты: "
									: "Do‘kon buyurtmani avansdan keyin tasdiqlaydi: "}
								{money(BigInt(order.advance_minor), ru)}
							</p>
						)}
					</section>
					<section className={panel}>
						{order.lines?.map((l) => (
							<div key={l.variant_id} className={row}>
								<span className="min-w-0">
									<strong className="block">{l.name}</strong>
									<span className="type-small text-muted">
										{(l.options.join(" · ") + " × " + l.quantity).trim()}
									</span>
								</span>
								<strong className="shrink-0 tabular-nums">
									{money(BigInt(l.total_minor), ru)}
								</strong>
							</div>
						))}
						<div className={row + " type-small text-muted"}>
							<span>
								{order.delivery
									? ru
										? "Доставка"
										: "Yetkazish"
									: ru
										? "Самовывоз"
										: "Olib ketish"}
							</span>
							{order.delivery && (
								<span className="text-end">
									{order.address} · {money(BigInt(order.delivery_minor), ru)}
								</span>
							)}
						</div>
						{order.comment && (
							<p className="m-0 type-small wrap-anywhere whitespace-pre-wrap text-muted">
								{ru ? "Комментарий" : "Izoh"}: {order.comment}
							</p>
						)}
						<div className={row + " border-t border-divider pt-3 type-heading"}>
							{ru ? "Итого" : "Jami"}
							<strong className="tabular-nums">
								{money(BigInt(order.total_minor), ru)}
							</strong>
						</div>
					</section>
				</>
			)}
		</>
	);
}
