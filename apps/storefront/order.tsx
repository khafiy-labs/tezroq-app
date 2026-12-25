import {
	handedOverAt,
	handedStages,
	orderHistory,
	orderStage,
} from "@tezroq/ui/order-state";
import type { OrderWork } from "@tezroq/ui/quote-model";
import { ReceiptText, WifiOff } from "@tezroq/ui/buyer-controls";
import { orderNumber } from "@tezroq/ui/format";
import { PageTitle } from "@tezroq/ui/shop-shell";
import { Skeleton } from "@tezroq/ui/states";
import {
	Action,
	Message,
	quietAction,
	TextSkeleton,
} from "@tezroq/ui/storefront";
import { onReturn } from "@tezroq/ui/telegram";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	asError,
	type BuyerError,
	buyerRequest,
	type OrderPayment,
	openedOrder,
	openOrder,
	type PickupPoint,
} from "./buyer";
import { ChatLink } from "./chat";
import { pointText } from "./checkout";
import { paymentChip, TransferPayment } from "./payment";
import { problemText } from "./problems";
import {
	amount,
	heading,
	money,
	namesOf,
	OrderCard,
	panel,
	row,
	shortTime,
} from "./purchase";

type Common = { slug: string; ru: boolean; go: (path: string) => void };
type Line = {
	variant_id: string;
	name: string;
	options: string[];
	quantity: string;
	total_minor: string;
};
type Person = { name: string; phone: string };
type Order = {
	order_id: string;
	order_number?: number;
	status: string;
	total_minor: string;
	created_at: string;
	lines: Line[] | null;
	/** The time when the buyer received the order. An older server sends none. */
	handed_over_at?: string | null;
	payment?: Pick<OrderPayment, "method" | "status" | "remaining_minor">;
};
type Detail = Omit<Order, "created_at" | "payment"> & {
	work?: OrderWork;
	payment?: OrderPayment;
	delivery: boolean;
	delivery_status?: string;
	delivery_minor: string;
	advance_minor: string;
	address: string | null;
	/** An older server sends none of these three. */
	orderer?: Person;
	recipient?: Person;
	other_recipient?: boolean;
	/** Null for a pickup. An older server sends none. */
	location?: { status: string } | null;
	/** The point that the buyer confirmed. Null for a delivery or an older order. */
	pickup_point?: PickupPoint | null;
	current_hold_expires_at?: string | null;
	hold_time_zone?: string;
	/** Ready stock needs no preparation. */
	quick_ready?: boolean;
	pickup?: {
		due_at: string;
		agreed_at?: string | null;
		handed_at?: string | null;
		cancelled_at?: string | null;
	} | null;
	comment?: string | null;
	history: { status: string; at: string }[] | null;
};

const statuses: Record<string, [string, string]> = {
	pending: ["Do‘kon tasdig‘i kutilmoqda", "Ожидает подтверждения магазина"],
	confirmed: ["Tasdiqlandi", "Подтверждён"],
	processing: ["Tayyorlanmoqda", "Готовится"],
	ready: ["Tayyor", "Готов"],
	handed_over: [handedStages.handed_over[0], handedStages.handed_over[1]],
	handed_over_unpaid: [
		handedStages.handed_over_unpaid[0],
		handedStages.handed_over_unpaid[1],
	],
	completed: ["Yakunlandi", "Завершён"],
	cancelled: ["Bekor qilindi", "Отменён"],
};
const deliveryStates: Record<string, [string, string, string, string]> = {
	assigned: [
		"Yetkazishga tayyor",
		"Готов к доставке",
		"Kuryer biriktirildi. Mahsulot unga berilishi kutilmoqda.",
		"Курьер назначен. Ожидается передача товара.",
	],
	on_road: [
		"Yo‘lda",
		"В пути",
		"Buyurtmangiz manzilingizga yetkazilmoqda.",
		"Ваш заказ доставляется по адресу.",
	],
	delivered: [
		"Topshirildi",
		"Доставлен",
		"Buyurtma topshirildi. Hisob-kitob yakunlanishi kutilmoqda.",
		"Заказ доставлен. Ожидаем завершения расчёта.",
	],
	failed: [
		"Yetkazilmadi",
		"Не доставлен",
		"Do‘kon bilan bog‘lanib keyingi qadamni kelishing.",
		"Свяжитесь с магазином, чтобы согласовать дальнейшие действия.",
	],
	returning: [
		"Qaytmoqda",
		"Возвращается",
		"Mahsulot do‘konga qaytmoqda.",
		"Товар возвращается в магазин.",
	],
	returned: [
		"Qaytarildi",
		"Возвращён",
		"Mahsulot do‘konga qaytarildi.",
		"Товар возвращён в магазин.",
	],
};
const hints: Record<string, [string, string]> = {
	pending: [
		"Do‘kon buyurtmani ko‘rib chiqadi va siz bilan bog‘lanadi.",
		"Магазин рассмотрит заказ и свяжется с вами.",
	],
	confirmed: ["Do‘kon buyurtmani qabul qildi.", "Магазин принял заказ."],
	processing: [
		"Do‘kon buyurtmangizni yig‘yapti.",
		"Магазин собирает ваш заказ.",
	],
	ready: ["Buyurtmani olib ketishingiz mumkin.", "Заказ можно забрать."],
	handed_over: [
		"Buyurtma topshirildi. Hisob-kitob yakunlanishi kutilmoqda.",
		"Заказ выдан. Ожидаем завершения расчёта.",
	],
	handed_over_unpaid: [
		"Buyurtma sizga topshirildi. Do‘kon to‘lovni hali tasdiqlamagan.",
		"Заказ у вас. Магазин ещё не подтвердил оплату.",
	],
	completed: ["Xaridingiz uchun rahmat.", "Спасибо за покупку."],
	cancelled: [
		"Savol bo‘lsa, do‘kon bilan bog‘laning.",
		"Если есть вопросы, свяжитесь с магазином.",
	],
};
const flow = ["pending", "confirmed", "processing", "ready", "completed"];
const tones: Record<string, "warning" | "muted" | "danger"> = {
	pending: "warning",
	handed_over_unpaid: "warning",
	completed: "muted",
	cancelled: "danger",
};
const statusText = (status: string, ru: boolean) =>
	statuses[status]?.[ru ? 1 : 0] ?? status;
const time = (value: string) => shortTime(new Date(value));

function LoadError({
	title,
	error,
	ru,
	retry,
}: {
	title: string;
	error: BuyerError;
	ru: boolean;
	retry: () => void;
}) {
	return (
		<Message
			problem
			icon={WifiOff}
			title={title}
			text={problemText(error, ru)}
			action={
				// A new session needs a new start of the Mini App.
				error.status !== 401 && (
					<Action className="mt-1.5 px-7" onClick={retry}>
						{ru ? "Попробовать снова" : "Qayta urinish"}
					</Action>
				)
			}
		/>
	);
}
function Loading({ ru, count }: { ru: boolean; count: number }) {
	const bar = "rounded-full bg-(--placeholder)";
	return (
		<>
			<output className="sr-only">{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
			{Array.from({ length: count }, (_, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: the placeholders never move
				<div key={i} className={panel + " gap-3"}>
					<Skeleton className={bar + " h-6.5 w-[45%]"} />
					<Skeleton className={bar + " h-3.5"} />
					<Skeleton className={bar + " h-3.5 w-3/5"} />
				</div>
			))}
		</>
	);
}

type List = { items: Order[]; next: string | null };
// The next visit shows these at once and refreshes them. They stay in memory only,
// because orders are private.
const keptLists = new Map<string, List>();
const keptOrders = new Map<string, Detail>();

/** Puts the new first page before the older orders that the buyer already loaded. */
function withFirstPage(old: List | undefined, page: List): List {
	const ids = new Set(page.items.map((o) => o.order_id));
	const last = (old?.items ?? [])
		.map((o) => ids.has(o.order_id))
		.lastIndexOf(true);
	const older = last < 0 ? [] : (old?.items.slice(last + 1) ?? []);
	return older.length && old
		? { items: [...page.items, ...older], next: old.next }
		: page;
}

export function OrderHistory({
	slug,
	ru,
	go,
	home,
}: Common & { home: ReactNode }) {
	const [list, setList] = useState(() => keptLists.get(slug));
	const { items: orders, next } = list ?? {};
	const [error, setError] = useState<BuyerError>();
	const [busy, setBusy] = useState(false);
	async function read(cursor: string | null) {
		setBusy(!!cursor);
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
			const got = { items: page.items, next: page.next_cursor };
			const old = keptLists.get(slug);
			const now =
				cursor && old
					? { ...got, items: [...old.items, ...got.items] }
					: withFirstPage(old, got);
			// An empty list must not show for a moment after the first order.
			if (now.items.length) keptLists.set(slug, now);
			setList(now);
		} catch (e) {
			setError(asError(e));
		} finally {
			if (cursor) setBusy(false);
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: read the first page once for the store
	useEffect(() => {
		void read(null);
		return onReturn(() => void read(null));
	}, [slug]);
	if (!orders && error)
		return (
			<LoadError
				title={ru ? "Заказы не загрузились" : "Buyurtmalar yuklanmadi"}
				error={error}
				ru={ru}
				retry={() => void read(null)}
			/>
		);
	if (orders?.length === 0)
		return (
			<Message
				icon={ReceiptText}
				title={ru ? "Заказов пока нет." : "Hali buyurtma yo‘q."}
				text={
					ru
						? "Ваш первый заказ появится здесь."
						: "Birinchi buyurtmangiz shu yerda ko‘rinadi."
				}
				action={home}
			/>
		);
	return (
		<>
			<PageTitle>{ru ? "Мои заказы" : "Buyurtmalarim"}</PageTitle>
			{!orders && (
				<>
					<output className="sr-only">
						{ru ? "Загрузка…" : "Yuklanmoqda…"}
					</output>
					{[1, 2, 3, 4].map((n) => (
						<div key={n} className={panel + " gap-2"}>
							<TextSkeleton className="h-7" bar="h-7 w-28 rounded-[10px]" />
							<TextSkeleton className="h-5.5" bar="w-3/5" />
							<TextSkeleton className="h-6" bar="w-4/5" />
						</div>
					))}
				</>
			)}
			{orders?.map((order) => (
				<OrderCard
					key={order.order_id}
					title={orderNumber(order.order_number, order.order_id)}
					tone={tones[orderStage(order)] ?? "success"}
					status={statusText(orderStage(order), ru)}
					extra={paymentChip(order.payment, order.status, ru)}
					names={namesOf(order.lines ?? [])}
					date={time(order.created_at)}
					sum={money(BigInt(order.total_minor), ru)}
					onOpen={() => {
						openOrder(order.order_id);
						go("/status");
					}}
				/>
			))}
			{error && (
				<p role="alert" className="m-0 px-1 text-danger">
					{problemText(error, ru)}
				</p>
			)}
			{orders && next && (
				<Action
					className={quietAction}
					busy={busy}
					onClick={() => void read(next)}
				>
					{error
						? ru
							? "Попробовать снова"
							: "Qayta urinish"
						: ru
							? "Показать ещё"
							: "Yana ko‘rsatish"}
				</Action>
			)}
		</>
	);
}

/** Past changes with their time, then the steps that are still ahead. */
function Timeline({ order, ru }: { order: Detail; ru: boolean }) {
	const past = orderHistory(order);
	const ahead = flow.includes(order.status)
		? flow
				.slice(flow.indexOf(order.status) + 1)
				.filter((step) => step !== "processing" || !order.quick_ready)
		: [];
	const steps = [
		...past,
		...ahead.map((status) => ({ status, at: undefined })),
	];
	return (
		<ol className="m-0 list-none p-0">
			{steps.map(({ status, at }, i) => {
				const now = i === past.length - 1;
				const last = i === steps.length - 1;
				return (
					<li
						key={status + at}
						aria-current={now ? "step" : undefined}
						className="flex gap-3.5"
					>
						<span
							aria-hidden="true"
							className="flex shrink-0 flex-col items-center"
						>
							<span
								className={
									"size-5.5 rounded-full " +
									(now
										? "border-6 " +
											(status === "cancelled"
												? "border-danger"
												: "border-accent")
										: at
											? "bg-ink"
											: "border-2 border-border")
								}
							/>
							{!last && (
								<span
									className={
										"w-0.5 flex-1 " +
										(i < past.length - 1 ? "bg-ink" : "bg-divider")
									}
								/>
							)}
						</span>
						<span className={"grid flex-1 " + (last ? "" : "pb-3.5")}>
							<span
								className={
									"leading-5.5 " +
									(now ? "font-bold" : "font-medium") +
									(at ? "" : " text-muted")
								}
							>
								{status === "pending" && !now
									? ru
										? "Отправлен"
										: "Yuborildi"
									: statusText(status, ru)}
							</span>
							{at && (
								<span className="text-sm text-muted tabular-nums">
									{time(at)}
								</span>
							)}
						</span>
					</li>
				);
			})}
		</ol>
	);
}

const refreshEvery = 15_000;
export function OrderStatus({
	slug,
	ru,
	go,
	shopName,
	point,
}: Common & {
	shopName?: string;
	/** Current pickup point of the store, for an order without its own copy. */
	point?: string;
}) {
	const [id] = useState(openedOrder);
	const [order, setOrder] = useState(() => keptOrders.get(id));
	const [error, setError] = useState<BuyerError>();
	const [attempt, setAttempt] = useState(0);
	const refresh = useRef<() => Promise<unknown>>(async () => {});
	const done =
		order &&
		(order.status === "completed" ||
			(order.status === "cancelled" &&
				!["failed", "returning"].includes(order.delivery_status ?? "")));
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the request
	useEffect(() => {
		if (!id || done) return;
		let live = true;
		const read = () =>
			buyerRequest<Detail>("shop/" + slug + "/me/orders/" + id)
				.then((o) => {
					keptOrders.set(id, o);
					if (!live) return;
					setOrder(o);
					setError(undefined);
				})
				.catch((e) => live && setError(asError(e)));
		refresh.current = read;
		void read();
		// The seller confirms while this page is open. Do not poll in the background.
		const timer = setInterval(() => {
			if (document.visibilityState === "visible") void read();
		}, refreshEvery);
		const leave = onReturn(() => void read());
		return () => {
			live = false;
			clearInterval(timer);
			leave();
		};
	}, [id, slug, done, attempt]);
	if (!id || error?.status === 404)
		return (
			<Message
				icon={ReceiptText}
				title={ru ? "Заказ не найден" : "Buyurtma topilmadi"}
				text={
					ru
						? "Возможно, ссылка устарела. Откройте список заказов."
						: "Havola eskirgan bo‘lishi mumkin. Buyurtmalar ro‘yxatini oching."
				}
				action={
					<Action className="mt-1.5 px-7" onClick={() => go("/history")}>
						{ru ? "Мои заказы" : "Buyurtmalarim"}
					</Action>
				}
			/>
		);
	if (!order)
		return error ? (
			<LoadError
				title={ru ? "Заказ не загрузился" : "Buyurtma yuklanmadi"}
				error={error}
				ru={ru}
				retry={() => {
					setError(undefined);
					setAttempt((n) => n + 1);
				}}
			/>
		) : (
			<Loading ru={ru} count={2} />
		);
	const transfer =
		order.payment?.method === "transfer" && !order.payment.provider_pending
			? order.payment
			: undefined;
	const courierStatus = order.delivery_status
		? deliveryStates[order.delivery_status]
		: undefined;
	const stage = orderStage(order);
	const handed = !!handedOverAt(order);
	const courierReady = order.status === "ready" && !handed && courierStatus;
	const place = order.delivery
		? order.address
		: pointText(order.pickup_point) || point || shopName;
	const text = (person?: Person) =>
		[person?.name, person?.phone].filter(Boolean).join(", ");
	const people = [
		[ru ? "Вы" : "Siz", text(order.orderer)],
		[
			ru ? "Получатель" : "Qabul qiluvchi",
			order.other_recipient
				? text(order.recipient)
				: text(order.orderer) && (ru ? "Вы" : "O‘zingiz"),
		],
	].filter(([, value]) => value);
	return (
		<>
			{error && (
				<p
					role="alert"
					className="m-0 rounded-md bg-danger-soft px-4 py-3.5 text-danger"
				>
					{problemText(error, ru)}
				</p>
			)}
			<section className={panel + " gap-4 p-5"}>
				<div className="grid gap-2.5">
					<span className="text-[15px] text-muted">
						{ru ? "Заказ" : "Buyurtma"}{" "}
						{orderNumber(order.order_number, order.order_id)}
					</span>
					<h1 className="m-0 font-display text-2xl/7.5 font-normal">
						{courierReady ? courierReady[ru ? 1 : 0] : statusText(stage, ru)}
					</h1>
					<p className="m-0 text-muted">
						{courierReady
							? courierReady[ru ? 3 : 2]
							: stage === "ready" && order.delivery
								? ru
									? "Магазин доставит заказ по вашему адресу."
									: "Do‘kon buyurtmani manzilingizga yetkazadi."
								: transfer && order.status === "pending"
									? ru
										? "Магазин подтвердит заказ, когда проверит оплату."
										: "Do‘kon to‘lovni tekshirgach, buyurtmani tasdiqlaydi."
									: hints[stage]?.[ru ? 1 : 0]}
					</p>
				</div>
				{order.status === "cancelled" && courierStatus && (
					<p className="m-0 text-muted">
						{ru ? "Доставка" : "Yetkazish"}: {courierStatus[ru ? 1 : 0]}
					</p>
				)}
				{order.status === "pending" && order.current_hold_expires_at && (
					<p className="m-0 text-muted">
						{ru
							? "Товар забронирован для вас до: "
							: "Mahsulot siz uchun shu vaqtgacha band: "}
						{new Date(order.current_hold_expires_at).toLocaleString(
							ru ? "ru-RU" : "uz-UZ",
							{
								timeZone: order.hold_time_zone || "Asia/Tashkent",
								day: "2-digit",
								month: "2-digit",
								year: "numeric",
								hour: "2-digit",
								minute: "2-digit",
							},
						)}
					</p>
				)}
				{order.status === "ready" && order.pickup && !handed && (
					<p className="m-0 text-muted">
						{ru ? "Забрать до: " : "Olib ketish muddati: "}
						{new Date(order.pickup.due_at).toLocaleString(
							ru ? "ru-RU" : "uz-UZ",
							{
								timeZone: order.hold_time_zone || "Asia/Tashkent",
								day: "2-digit",
								month: "2-digit",
								year: "numeric",
								hour: "2-digit",
								minute: "2-digit",
							},
						)}
					</p>
				)}
				<Timeline order={order} ru={ru} />
				<ChatLink slug={slug} order={order.order_id} ru={ru} />
				{order.payment?.provider_pending && (
					<output className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-warning">
						{ru
							? "Проверяем оплату. Пока не платите повторно. Если есть вопрос, напишите магазину."
							: "To‘lov tekshirilmoqda. Hozircha qayta to‘lamang. Savolingiz bo‘lsa, do‘konga yozing."}
					</output>
				)}
				{order.payment?.provider_refund_pending && (
					<output className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-warning">
						{ru
							? "Возврат денег проверяется. Напишите магазину, если есть вопрос."
							: "Pul qaytarilishi tekshirilmoqda. Savolingiz bo‘lsa, do‘konga yozing."}
					</output>
				)}
				{!transfer &&
					!order.payment?.provider_pending &&
					order.status === "pending" &&
					order.advance_minor !== "0" && (
						<p className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-[15px]/5.5 text-warning">
							{ru ? "Предоплата: " : "Oldindan to‘lov: "}
							{money(BigInt(order.advance_minor), ru)}
							{ru
								? ". Как её внести, сообщит магазин."
								: ". To‘lash tartibini do‘kon aytadi."}
						</p>
					)}
			</section>
			{BigInt(order.payment?.return_approved_minor ?? "0") > 0n && (
				<section className={panel}>
					<p className="m-0">
						{ru ? "Одобрено к возврату: " : "Tasdiqlangan qaytarish: "}
						{money(BigInt(order.payment?.return_approved_minor ?? "0"), ru)}
					</p>
				</section>
			)}
			{BigInt(order.payment?.refund_due_minor ?? "0") > 0n && (
				<p className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-warning">
					{ru ? "Ожидается возврат: " : "Pul qaytarilishi kutilmoqda: "}
					{money(BigInt(order.payment?.refund_due_minor ?? "0"), ru)}
				</p>
			)}
			{transfer && (
				<TransferPayment
					slug={slug}
					order={order.order_id}
					status={order.status}
					total={BigInt(order.payment?.payable_minor ?? order.total_minor)}
					payment={transfer}
					ru={ru}
					reload={() => refresh.current()}
					onSent={(attempt) => {
						const sent: Detail = {
							...order,
							payment: { ...transfer, status: "pending_review", attempt },
						};
						keptOrders.set(id, sent);
						setOrder(sent);
						void refresh.current();
					}}
				/>
			)}
			<section className={panel + " gap-3"}>
				<h2 className={heading}>{ru ? "Состав заказа" : "Tarkib"}</h2>
				{order.lines?.map((l) => (
					<div key={l.variant_id} className={row}>
						<div className="min-w-0">
							<div className="leading-snug">{l.name}</div>
							<div className="text-sm text-muted">
								{(l.options.join(", ") + " × " + l.quantity).trim()}
							</div>
						</div>
						<span className={amount + " font-semibold"}>
							{money(BigInt(l.total_minor), ru)}
						</span>
					</div>
				))}
				{order.work?.custom_lines?.map((l, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: immutable ordered custom-line snapshot, duplicate names are allowed
					<div key={"work-" + i} className={row}>
						<div className="min-w-0">
							<div className="leading-snug">{l.name}</div>
							<div className="text-sm text-muted">× {l.quantity}</div>
						</div>
						<span className={amount + " font-semibold"}>
							{money(BigInt(l.total_minor), ru)}
						</span>
					</div>
				))}
				{order.work?.ready_at && (
					<div className="grid gap-1 text-sm">
						<span>
							{ru ? "Согласованный срок:" : "Kelishilgan muddat:"}{" "}
							<strong>
								{new Intl.DateTimeFormat(ru ? "ru-RU" : "uz-UZ", {
									dateStyle: "medium",
									timeStyle: "short",
									timeZone: "Asia/Tashkent",
								}).format(new Date(order.work.ready_at))}
							</strong>
						</span>
						{order.work.requested_date && (
							<span className="text-muted">
								{ru ? "Желаемая дата:" : "Siz so‘ragan sana:"}{" "}
								{order.work.requested_date.split("-").reverse().join(".")}
							</span>
						)}
						{!order.work.scheduled && (
							<span className="text-muted">
								{ru
									? "День согласован, место в календаре не занято."
									: "Kun kelishilgan, kalendarda joy band qilinmagan."}
							</span>
						)}
					</div>
				)}
				<div className="grid gap-2.5 border-t border-divider pt-3">
					{people.map(([label, value]) => (
						<div key={label}>
							<div className="text-sm text-muted">{label}</div>
							<div className="wrap-anywhere">{value}</div>
						</div>
					))}
					<div className={row}>
						<div className="min-w-0">
							<div>
								{order.delivery
									? ru
										? "Доставка"
										: "Yetkazish"
									: ru
										? "Самовывоз"
										: "Olib ketish"}
							</div>
							{place && (
								<div className="text-sm whitespace-pre-line text-muted">
									{place}
								</div>
							)}
							{order.location && order.location.status !== "unconfirmed" && (
								<div className="text-sm text-muted">
									{ru ? "Точка на карте отмечена" : "Xaritada belgilangan"}
								</div>
							)}
						</div>
						{order.delivery && (
							<span className={amount}>
								{order.delivery_minor === "0"
									? ru
										? "Бесплатно"
										: "Bepul"
									: money(BigInt(order.delivery_minor), ru)}
							</span>
						)}
					</div>
					{order.comment && (
						<div>
							<div className="text-sm text-muted">
								{ru ? "Комментарий" : "Izoh"}
							</div>
							<div className="whitespace-pre-wrap">{order.comment}</div>
						</div>
					)}
				</div>
				<div
					className={row + " border-t border-divider pt-3 text-lg/6 font-bold"}
				>
					{ru ? "Итого" : "Jami"}
					<span className={amount}>{money(BigInt(order.total_minor), ru)}</span>
				</div>
			</section>
		</>
	);
}
