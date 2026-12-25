import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "./button";
import { controlClass, StatusBadge, type Tone, toneOf } from "./components";
import {
	CourierPanel,
	type CourierTask,
	type CourierOption,
	type CourierCash,
} from "./courier-actions";
import { AddressEditor, DeliveryPoint } from "./delivery-point";
import type { DeliveryLocation } from "./geo";
import { orderNumber, parseMoney } from "./format";
import type { OrderWork, ProductionTask } from "./quote-model";
import { dateTime, Thumb } from "./list";
import { OrderChat } from "./order-chat";
import {
	isPaid,
	OrderPayment,
	type PaymentAction,
	ReceivePayment,
} from "./order-payment";
import {
	handedOverAt,
	type OrderFacts,
	orderHistory,
	orderStage,
} from "./order-state";
import { ApiError, request, requestAll } from "./session";
import { Skeleton } from "./states";
import { stockQuantity } from "./stock-dialog";
import { orderEvents, useStoreEvents } from "./store-events";
import { display, localized } from "./workspace";

// The API completes an order only after the full payment.
type Step = [status: string, uz: string, ru: string];
const steps: Record<string, Step> = {
	pending: ["confirmed", "Buyurtmani tasdiqlash", "Подтвердить заказ"],
	confirmed: ["processing", "Tayyorlashni boshlash", "Начать подготовку"],
	processing: ["ready", "Tayyor deb belgilash", "Отметить готовым"],
	ready: ["completed", "Topshirilganini belgilash", "Отметить выдачу"],
};
/** The main next step of an order. The API decides if the member can take it now. */
export function nextStep(
	order: OrderFacts & {
		/** The steps that the API permits. An older server sends none. */
		next_actions?: string[];
		quick_ready?: boolean;
		courier?: { status: string } | null;
	},
): Step | undefined {
	const { status, next_actions: allowed } = order;
	if (status === "ready") {
		if (handedOverAt(order) || order.courier?.status === "delivered")
			return ["completed", "Buyurtmani yakunlash", "Завершить заказ"];
		if (order.pickup || allowed?.includes("handed_over"))
			return ["handed_over", "Topshirilganini belgilash", "Отметить выдачу"];
	}
	// Ready stock needs no preparation.
	if (
		status === "confirmed" &&
		(allowed ? allowed.includes("ready") : order.quick_ready)
	)
		return steps.processing;
	return steps[status];
}
const paymentStates: Record<string, [string, string, Tone]> = {
	unpaid: ["To‘lanmagan", "Не оплачен", "neutral"],
	pending_review: ["Chek tekshirilmoqda", "Чек проверяется", "warning"],
	partial: ["Qisman to‘langan", "Оплачен частично", "warning"],
	paid: ["To‘langan", "Оплачен", "success"],
	rejected: ["Chek qabul qilinmadi", "Чек не принят", "danger"],
	refunded: ["Pul qaytarilgan", "Деньги возвращены", "neutral"],
};
export function PaymentBadge({ status, ru }: { status?: string; ru: boolean }) {
	const state = paymentStates[status ?? ""];
	if (!state) return <>—</>;
	return <StatusBadge tone={state[2]}>{state[ru ? 1 : 0]}</StatusBadge>;
}
const methods: Record<string, [string, string]> = {
	cash: ["Naqd", "Наличные"],
	transfer: ["Karta yoki hisobga o‘tkazma", "Перевод на карту или счёт"],
	click: ["CLICK", "CLICK"],
	bank: ["Bank", "Банк"],
	fake: ["Sinov to‘lovi", "Тестовая оплата"],
};
type Line = {
	line_no?: number;
	sku: string;
	name: string;
	quantity: string;
	unit: string;
	total_minor?: string;
	product_id?: string | null;
	options?: string[];
	image_url?: string;
};
type OrderDetail = {
	courier?: CourierTask | null;
	external_delivery_state?: "uncertain" | "booked";
	courier_options?: CourierOption[];
	courier_cash?: CourierCash[];
	work?: OrderWork;
	production?: ProductionTask;
	lines: Line[];
	currency: string;
	total_minor: string;
	delivery_minor?: string;
	/** Receipts without refunds. */
	paid_minor: string;
	status: string;
	version: number;
	created_at?: string;
	hold_expires_at?: string | null;
	current_hold_expires_at?: string | null;
	hold_time_zone?: string;
	quick_ready?: boolean;
	next_actions?: string[];
	payment_action?: PaymentAction | null;
	handed_over_at?: string | null;
	pickup?: {
		ready_at: string;
		due_at: string;
		agreed_at?: string | null;
		overdue_at?: string | null;
		handed_at?: string | null;
		cancelled_at?: string | null;
	} | null;
	required_advance_minor?: string;
	payment?: {
		status: string;
		method?: string | null;
		payable_minor?: string;
		return_approved_minor?: string;
		refund_due_minor?: string;
		payment_deadline?: string | null;
		retry_until?: string | null;
		retry_blocked?: boolean;
		retry_verified?: boolean;
		remaining_minor?: string;
		received_minor?: string;
		due_minor?: string;
		stock_review?: boolean;
		provider_pending?: boolean;
		provider_refund_pending?: boolean;
	};
	returns?: {
		id: string;
		line_no: number;
		name: string;
		unit: string;
		quantity: string;
		amount_minor: string;
		reason: string;
		received_at?: string | null;
		good_quantity?: string;
		warehouse_id?: string;
	}[];
	can_receive_returns?: boolean;
	can_refund_returns?: boolean;
	can_confirm_no_money?: boolean;
	history?: { status: string; at: string }[] | null;
	receipts?: {
		id?: string;
		method: string;
		amount_minor: string;
		at: string;
	}[];
	customer_name?: string | null;
	contact?: string;
	recipient_name?: string;
	recipient_phone?: string;
	order_number?: number;
	orderer?: Person;
	recipient?: Person;
	other_recipient?: boolean;
	comment?: string;
	address?: string;
	delivery?: boolean;
	/** Null for a pickup. Missing without the permission to see customers. */
	location?: DeliveryLocation | null;
};
type Person = { name: string; phone: string };
function HoldDeadline({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const [open, setOpen] = useState(false);
	const [hours, setHours] = useState("24");
	const [noMoney, setNoMoney] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const sent = useRef({ body: "", key: "" });
	const retry =
		order.payment?.method === "transfer" &&
		order.payment.status === "rejected" &&
		!["cancelled", "completed"].includes(order.status);
	if (!retry && (!order.current_hold_expires_at || order.status !== "pending"))
		return null;
	const original = retry
		? (order.payment?.retry_until ??
			order.payment?.payment_deadline ??
			new Date().toISOString())
		: order.current_hold_expires_at!;
	const verified = !!order.payment?.retry_verified;
	const number = Number(hours);
	const valid =
		Number.isSafeInteger(number) &&
		number > 0 &&
		number <= 8760 &&
		!!reason.trim() &&
		(!retry || verified || (!!order.can_confirm_no_money && noMoney));
	async function save() {
		if (!valid) return;
		const deadline = new Date(
			(retry
				? Math.max(Date.now(), new Date(original).getTime())
				: new Date(original).getTime()) +
				number * 3600000,
		).toISOString();
		const body = JSON.stringify({
			deadline,
			reason: reason.trim(),
			expected_version: order.version,
			...(retry && !verified && noMoney ? { no_money_confirmed: true } : {}),
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(false);
		try {
			await request(path + "/deadline", {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			await done();
			setOpen(false);
			setReason("");
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Part
			title={
				retry
					? ru
						? "Повторная отправка чека"
						: "Chekni qayta yuborish"
					: ru
						? "Товар забронирован до"
						: "Mahsulot shu vaqtgacha band"
			}
		>
			<p className="m-0">
				{new Date(original).toLocaleString(ru ? "ru-RU" : "uz-UZ", {
					timeZone: order.hold_time_zone || "Asia/Tashkent",
					day: "2-digit",
					month: "2-digit",
					year: "numeric",
					hour: "2-digit",
					minute: "2-digit",
				})}
			</p>
			{retry && !verified && !order.can_confirm_no_money && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Кассир должен проверить поступление денег."
						: "Kassir pul tushganini tekshirishi kerak."}
				</p>
			)}
			{editable &&
				(!retry || verified || order.can_confirm_no_money) &&
				(!open ? (
					<Button
						variant="secondary"
						onClick={() => {
							setHours(retry ? "1" : "24");
							setOpen(true);
						}}
					>
						{retry
							? ru
								? "Разрешить снова"
								: "Yana imkon berish"
							: ru
								? "Продлить"
								: "Uzaytirish"}
					</Button>
				) : (
					<div className="grid gap-2">
						<label className="grid gap-1">
							{ru ? "Добавить часов" : "Qo‘shimcha soat"}
							<input
								className={controlClass}
								type="number"
								min={1}
								max={8760}
								value={hours}
								onChange={(e) => setHours(e.target.value)}
							/>
						</label>
						<label className="grid gap-1">
							{ru ? "Причина" : "Sabab"}
							<input
								className={controlClass}
								maxLength={500}
								value={reason}
								onChange={(e) => setReason(e.target.value)}
							/>
						</label>
						{retry && !verified && (
							<label className="flex items-start gap-2 type-small">
								<input
									type="checkbox"
									checked={noMoney}
									onChange={(e) => setNoMoney(e.target.checked)}
								/>
								<span>
									{ru
										? "Деньги по чеку не поступили, проверено."
										: "Chek bo‘yicha pul tushmaganini tekshirdim."}
								</span>
							</label>
						)}
						{error && (
							<p role="alert" className="m-0 text-danger">
								{ru
									? "Не удалось продлить. Проверьте заказ."
									: "Uzaytirilmadi. Buyurtmani tekshiring."}
							</p>
						)}
						<div className="flex flex-wrap gap-2">
							<Button disabled={!valid || busy} onClick={() => void save()}>
								{ru ? "Сохранить" : "Saqlash"}
							</Button>
							<Button variant="secondary" onClick={() => setOpen(false)}>
								{ru ? "Закрыть без сохранения" : "Saqlamasdan yopish"}
							</Button>
						</div>
					</div>
				))}
		</Part>
	);
}
function PickupPanel({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const [edit, setEdit] = useState(false),
		[when, setWhen] = useState(""),
		[why, setWhy] = useState(""),
		[busy, setBusy] = useState(false),
		[error, setError] = useState(false);
	const sent = useRef({ body: "", key: "" });
	const pickup = order.pickup;
	if (!pickup) return null;
	const displayTime = (value: string) =>
		new Date(value).toLocaleString(ru ? "ru-RU" : "uz-UZ", {
			timeZone: order.hold_time_zone || "Asia/Tashkent",
			day: "2-digit",
			month: "2-digit",
			year: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	const valid =
		Number.isFinite(Date.parse(when)) &&
		Date.parse(when) > Date.now() &&
		!!why.trim();
	async function save() {
		if (!valid) return;
		const body = JSON.stringify({
			expected_version: order.version,
			appointment: new Date(when).toISOString(),
			reason: why.trim(),
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(false);
		try {
			await request(path + "/pickup-time", {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			await done();
			setEdit(false);
			setWhy("");
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Part title={ru ? "Самовывоз" : "Olib ketish"}>
			{pickup.handed_at ? (
				<p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
					<StatusBadge tone="success">
						{localized("handed_over", ru)}
					</StatusBadge>
					<span className="type-small text-muted">
						{dateTime(pickup.handed_at)}
					</span>
				</p>
			) : pickup.cancelled_at ? (
				<StatusBadge tone="neutral">
					{ru ? "Отменён" : "Bekor qilingan"}
				</StatusBadge>
			) : (
				<>
					<p className="m-0">
						{ru ? "Забрать до: " : "Olib ketish muddati: "}
						{displayTime(pickup.due_at)}
					</p>
					{pickup.agreed_at && (
						<p className="m-0 type-small text-muted">
							{ru ? "Согласовано: " : "Kelishilgan vaqt: "}
							{displayTime(pickup.agreed_at)}
						</p>
					)}
					{pickup.overdue_at && (
						<output className="block m-0 text-warning">
							{ru
								? "Срок прошёл. Свяжитесь с клиентом. Товар остаётся забронированным."
								: "Muddat o‘tdi. Mijoz bilan bog‘laning. Mahsulot band bo‘lib turadi."}
						</output>
					)}
					{editable &&
						(!edit ? (
							<Button variant="secondary" onClick={() => setEdit(true)}>
								{ru ? "Согласовать время" : "Vaqtni kelishish"}
							</Button>
						) : (
							<div className="grid gap-2">
								<label className="grid gap-1">
									{ru ? "Время на вашем устройстве" : "Qurilmangizdagi vaqt"}
									<input
										className={controlClass}
										type="datetime-local"
										value={when}
										onChange={(e) => setWhen(e.target.value)}
									/>
								</label>
								<label className="grid gap-1">
									{ru ? "Причина" : "Kelishuv sababi"}
									<input
										className={controlClass}
										maxLength={500}
										value={why}
										onChange={(e) => setWhy(e.target.value)}
									/>
								</label>
								{error && (
									<p role="alert" className="m-0 text-danger">
										{ru ? "Не удалось сохранить" : "Saqlanmadi"}
									</p>
								)}
								<div className="flex flex-wrap gap-2">
									<Button disabled={!valid || busy} onClick={() => void save()}>
										{ru ? "Сохранить" : "Saqlash"}
									</Button>
									<Button variant="secondary" onClick={() => setEdit(false)}>
										{ru ? "Закрыть без сохранения" : "Saqlamasdan yopish"}
									</Button>
								</div>
							</div>
						))}
				</>
			)}
		</Part>
	);
}
/** The payment is the main action, or undefined when another step comes first. */
const takesMoney = (order: OrderDetail, payable: boolean) =>
	(payable && order.currency === "UZS" && order.payment_action) || undefined;
/** Moves an order to its next status, takes the money for it or cancels it. */
function OrderActions({
	order,
	path,
	ru,
	payable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	payable: boolean;
	done: () => Promise<unknown>;
}) {
	const [busy, setBusy] = useState(false);
	const [cancelling, setCancelling] = useState(false);
	const [reason, setReason] = useState("");
	const [error, setError] = useState<number>();
	const [errorCode, setErrorCode] = useState("");
	const [unfinished, setUnfinished] = useState(false);
	// The paid amount at the opening of the form. A new receipt closes the form.
	const [paying, setPaying] = useState<string>();
	// A retry after a lost answer repeats the key, so the change applies once.
	const sent = useRef({ body: "", key: "" });
	const newPickup = order.status === "ready" && !!order.pickup;
	const handed = !!order.pickup?.handed_at;
	const step = nextStep(order);
	const allowed = order.next_actions;
	async function move(status: string, why: string) {
		const body = JSON.stringify({
			expected_version: order.version,
			status,
			reason: why,
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(undefined);
		setErrorCode("");
		try {
			await request(path + "/transitions", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			setCancelling(false);
			await done();
		} catch (e) {
			setError(e instanceof ApiError ? e.status : 500);
			setErrorCode(e instanceof ApiError ? (e.code ?? "") : "");
		} finally {
			setBusy(false);
		}
	}
	if (!step) return null;
	const payment = takesMoney(order, payable);
	const receiving = !!payment && paying === order.paid_minor;
	const overpaid = BigInt(order.payment?.refund_due_minor ?? "0") > 0n;
	const unpaid = order.status === "ready" && !isPaid(order);
	const courierPending =
		order.status === "ready" &&
		!!order.courier &&
		order.courier.status !== "delivered";
	const cannotFinish = (unpaid && (!newPickup || handed)) || courierPending;
	const advance = order.required_advance_minor ?? "0";
	const needsAdvance = BigInt(advance) > BigInt(order.paid_minor);
	const notPrepared =
		step[0] === "ready" &&
		!!order.production &&
		order.production.status !== "ready";
	const cancellable = allowed
		? allowed.includes("cancelled")
		: !handed &&
			(!order.courier ||
				["assigned", "failed", "returning", "returned"].includes(
					order.courier.status,
				));
	const needsTransfer =
		order.status === "pending" &&
		["transfer", "click"].includes(order.payment?.method ?? "") &&
		BigInt(order.paid_minor) <
			(BigInt(advance) > 0n ? BigInt(advance) : BigInt(order.total_minor));
	return (
		<div className="grid gap-3">
			{order.status === "pending" && needsAdvance && (
				<p className="m-0 type-small text-muted">
					{ru ? "Нужна предоплата: " : "Oldindan to‘lov kerak: "}
					{display(
						String(BigInt(advance) - BigInt(order.paid_minor)),
						"required_advance_minor",
						order.currency,
						ru,
					)}
				</p>
			)}
			{needsTransfer && (
				<p className="m-0 type-small text-muted">
					{order.payment?.status === "pending_review"
						? ru
							? "Сначала проверьте чек."
							: "Avval chekni tekshiring."
						: payable
							? ru
								? "Сначала примите оплату."
								: "Avval to‘lovni qabul qiling."
							: ru
								? "Оплату записывает кассир или владелец магазина."
								: "To‘lovni kassir yoki do‘kon egasi yozadi."}
				</p>
			)}
			{unfinished && isPaid(order) && (
				<output className="block m-0 text-warning">
					{ru
						? "Оплата сохранена, но заказ не завершён. Завершите его кнопкой ниже."
						: "To‘lov saqlandi, lekin buyurtma yakunlanmadi. Uni pastdagi tugma bilan yakunlang."}
				</output>
			)}
			{unpaid && !overpaid && handedOverAt(order) && (
				<p className="m-0 type-small text-muted">
					{!payable
						? ru
							? "Заказ у клиента. Оплату записывает кассир или владелец магазина, затем заказ можно завершить."
							: "Buyurtma mijozda. To‘lovni kassir yoki do‘kon egasi yozadi, keyin buyurtmani yakunlash mumkin."
						: payment === "complete"
							? ru
								? "Заказ у клиента. После полной оплаты он завершится."
								: "Buyurtma mijozda. To‘liq to‘langach yakunlanadi."
							: ru
								? "Заказ выдан. Примите оплату, затем завершите заказ."
								: "Buyurtma topshirildi. To‘lovni qabul qiling, keyin buyurtmani yakunlang."}
					{payment &&
						order.courier?.cash_authorized &&
						(ru
							? " Если наличные взял курьер, он записывает их сам."
							: " Naqd pulni kuryer olgan bo‘lsa, uni o‘zi yozadi.")}
				</p>
			)}
			{unpaid && (overpaid || !handedOverAt(order)) && (
				<p className="m-0 type-small text-muted">
					{overpaid
						? ru
							? "Клиент заплатил больше. Верните лишние деньги, затем завершите заказ."
							: "Mijoz ko‘proq to‘lagan. Ortiqcha pulni qaytaring, keyin buyurtmani yakunlang."
						: order.courier
							? order.courier.status === "delivered"
								? ru
									? "Заказ доставлен. Примите оплату, затем завершите заказ."
									: "Buyurtma yetkazildi. To‘lovni qabul qiling, keyin buyurtmani yakunlang."
								: ru
									? "Передача курьеру — это ещё не оплата. Отметьте деньги, когда получите их."
									: "Kuryerga berish hali to‘lov emas. Pulni qo‘lingizga olganda belgilang."
							: newPickup
								? ru
									? "Отметьте выдачу, когда клиент заберёт товар. Оплата отмечается отдельно."
									: "Mijoz mahsulotni olgandan keyin belgilang. To‘lov alohida belgilanadi."
								: order.delivery && order.payment?.method === "cash"
									? ru
										? "Примите наличные при вручении или назначьте своего курьера."
										: "Naqd pulni topshirishda qabul qiling yoki o‘z kuryeringizni biriktiring."
									: ru
										? "Заказ можно выдать после полной оплаты."
										: "Buyurtma to‘liq to‘langandan keyin topshiriladi."}
				</p>
			)}
			{notPrepared && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Сначала завершите проверку в разделе подготовки."
						: "Avval «Tayyorlash» bo‘limida tekshiruvni yakunlang."}
				</p>
			)}
			{error !== undefined && (
				<p role="alert" className="m-0 text-danger">
					{errorCode === "AGREED_DATE_PASSED"
						? ru
							? "Согласованный срок истёк. Свяжитесь с клиентом, не начинайте работу по старой дате."
							: "Kelishilgan muddat o‘tgan. Mijoz bilan bog‘laning, eski sana bo‘yicha ishni boshlamang."
						: errorCode === "PRODUCTION_NOT_READY"
							? ru
								? "Сначала завершите проверку подготовки."
								: "Avval tayyorlash tekshiruvini yakunlang."
							: error === 409
								? ru
									? "Не выполнено. Заказ уже изменён, время бронирования закончилось или нет предоплаты."
									: "Bajarilmadi. Buyurtma o‘zgargan, band qilish vaqti tugagan yoki oldindan to‘lov kiritilmagan."
								: error === 403
									? ru
										? "Нет доступа"
										: "Ruxsat yo‘q"
									: ru
										? "Не удалось сохранить. Повторите."
										: "Saqlanmadi. Qayta urining."}
				</p>
			)}
			{cancelling ? (
				<form
					className="grid gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						void move("cancelled", reason.trim());
					}}
				>
					<label className="type-small font-semibold">
						{ru ? "Причина отмены" : "Bekor qilish sababi"}
						<input
							required
							pattern=".*\S.*"
							maxLength={200}
							className={controlClass}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
					</label>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" variant="danger" disabled={busy}>
							{ru ? "Отменить заказ" : "Buyurtmani bekor qilish"}
						</Button>
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => setCancelling(false)}
						>
							{ru ? "Назад" : "Orqaga"}
						</Button>
					</div>
				</form>
			) : (
				<div className="flex flex-wrap gap-2">
					{payment && (
						<div className={receiving ? "w-full" : undefined}>
							<ReceivePayment
								order={order}
								path={path}
								ru={ru}
								action={payment}
								main
								open={receiving}
								setOpen={(next) =>
									setPaying(next ? order.paid_minor : undefined)
								}
								done={done}
								unfinished={() => setUnfinished(true)}
							/>
						</div>
					)}
					{!courierPending && !payment && (
						<Button
							disabled={
								busy ||
								cannotFinish ||
								needsTransfer ||
								notPrepared ||
								allowed?.includes(step[0]) === false
							}
							onClick={() => void move(step[0], "Admin panel")}
						>
							{step[ru ? 2 : 1]}
						</Button>
					)}
					{order.status === "confirmed" &&
						step[0] === "ready" &&
						allowed?.includes("processing") !== false && (
							<Button
								variant="secondary"
								disabled={busy}
								onClick={() => void move("processing", "Admin panel")}
							>
								{steps.confirmed[ru ? 2 : 1]}
							</Button>
						)}
					{cancellable && !receiving && (
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => setCancelling(true)}
						>
							{ru ? "Отменить заказ" : "Buyurtmani bekor qilish"}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
function Part({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="grid min-w-0 content-start gap-3">
			<h3 className="m-0 type-body-strong text-ink">{title}</h3>
			{children}
		</section>
	);
}
const productionLabels: Record<string, [string, string]> = {
	queued: ["Kutmoqda", "В очереди"],
	active: ["Tayyorlanmoqda", "В работе"],
	review: ["Tekshiruvda", "На проверке"],
	ready: ["Tayyor", "Готово"],
};
function WorkPanel({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const task = order.production,
		work = order.work;
	const [busy, setBusy] = useState(false),
		[error, setError] = useState(false),
		[rework, setRework] = useState(false),
		[reason, setReason] = useState("");
	const label = (status: string) =>
		productionLabels[status]?.[ru ? 1 : 0] ?? status;
	const can =
		!!task && editable && ["confirmed", "processing"].includes(order.status);
	if (!task && !work) return null;
	async function move(status: string, why: string) {
		if (!task || busy || !can) return;
		setBusy(true);
		setError(false);
		try {
			await request(
				path.split("/orders/")[0] +
					"/production-tasks/" +
					encodeURIComponent(task.id) +
					"/transitions",
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						expected_version: task.version,
						status,
						reason: why,
					}),
				},
			);
			setRework(false);
			setReason("");
			await done();
		} catch {
			setError(true);
			await done().catch(() => {});
		} finally {
			setBusy(false);
		}
	}
	return (
		<Part title={ru ? "Подготовка" : "Tayyorlash"}>
			{work?.requested_date && (
				<p className="m-0 type-small">
					{ru ? "День, к которому нужен заказ:" : "Mijozga kerak bo‘lgan kun:"}{" "}
					<strong>{work.requested_date.split("-").reverse().join(".")}</strong>
				</p>
			)}
			{work?.ready_at && (
				<p className="m-0 type-small">
					{ru ? "Согласованные день и время:" : "Kelishilgan kun va vaqt:"}{" "}
					<strong>
						{new Intl.DateTimeFormat(ru ? "ru-RU" : "uz-UZ", {
							dateStyle: "medium",
							timeStyle: "short",
							timeZone: "Asia/Tashkent",
						}).format(new Date(work.ready_at))}
					</strong>
				</p>
			)}
			{work && (
				<p className="m-0 type-small text-muted">
					{work.scheduled
						? ru
							? "Место в календаре занято для этого заказа."
							: "Kalendarda bu buyurtma uchun joy band qilingan."
						: ru
							? "День согласован, место в календаре не занято."
							: "Kun kelishilgan, kalendarda joy band qilinmagan."}
				</p>
			)}
			{!task && order.status === "pending" && (
				<p className="m-0 text-muted type-small">
					{ru
						? "Задача появится после подтверждения заказа и получения необходимой предоплаты."
						: "Kerakli to‘lov va buyurtma tasdiqlangach tayyorlash vazifasi ochiladi."}
				</p>
			)}
			{task && (
				<>
					<div className="flex justify-between items-center gap-2">
						<StatusBadge tone={task.status === "ready" ? "success" : "neutral"}>
							{label(task.status)}
						</StatusBadge>
						<span className="type-caption text-muted">
							{ru ? "Этап" : "Bosqich"}{" "}
							{["queued", "active", "review", "ready"].indexOf(task.status) + 1}
							/4
						</span>
					</div>
					{can && task.status === "queued" && (
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => void move("active", "")}
						>
							{ru ? "Начать работу" : "Ishni boshlash"}
						</Button>
					)}
					{can && task.status === "active" && (
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => void move("review", "")}
						>
							{ru ? "Передать на проверку" : "Tekshiruvga yuborish"}
						</Button>
					)}
					{can && task.status === "review" && !rework && (
						<div className="flex flex-wrap gap-2">
							<Button disabled={busy} onClick={() => void move("ready", "")}>
								{ru ? "Проверка пройдена" : "Tekshiruvdan o‘tdi"}
							</Button>
							<Button
								variant="secondary"
								disabled={busy}
								onClick={() => setRework(true)}
							>
								{ru ? "На доработку" : "Qayta ishlash"}
							</Button>
						</div>
					)}
					{can && rework && (
						<form
							className="grid gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								if (reason.trim()) void move("active", reason.trim());
							}}
						>
							<label className="type-small">
								{ru ? "Причина доработки" : "Qayta ishlash sababi"}
								<textarea
									className={controlClass}
									required
									maxLength={500}
									value={reason}
									onChange={(e) => setReason(e.target.value)}
								/>
							</label>
							<div className="flex flex-wrap gap-2">
								<Button disabled={busy || !reason.trim()} type="submit">
									{ru ? "Вернуть в работу" : "Qayta ishlashga yuborish"}
								</Button>
								<Button
									type="button"
									variant="secondary"
									onClick={() => setRework(false)}
								>
									{ru ? "Закрыть без сохранения" : "Saqlamasdan yopish"}
								</Button>
							</div>
						</form>
					)}
					{task.status === "ready" && order.status === "processing" && (
						<p className="type-small m-0">
							{ru
								? "Работа проверена. Отметьте заказ готовым для клиента."
								: "Ish tekshirildi. Buyurtmani mijoz uchun tayyor deb belgilang."}
						</p>
					)}
					{error && (
						<p role="alert" className="text-danger m-0 type-small">
							{ru
								? "Не удалось сохранить. Состояние обновлено, проверьте ещё раз."
								: "Saqlanmadi. Holatni qayta tekshiring."}
						</p>
					)}
					<details className="type-small">
						<summary className="cursor-pointer">
							{ru ? "История подготовки" : "Tayyorlash tarixi"}
						</summary>
						<ol className="list-none m-0 p-0 grid gap-1 mt-2">
							{task.history.map((h) => (
								<li key={h.version}>
									<span>
										{label(h.status)} · {dateTime(h.at)}
									</span>
									{h.reason && h.reason !== "order_confirmed" && (
										<p className="m-0 text-muted break-words">{h.reason}</p>
									)}
									{h.legacy_snapshot && (
										<span className="text-muted">
											{" "}
											· {ru ? "Предыдущее состояние" : "Avvalgi holat"}
										</span>
									)}
								</li>
							))}
						</ol>
					</details>
				</>
			)}
		</Part>
	);
}
function Lines({ order, ru }: { order: OrderDetail; ru: boolean }) {
	const money = (minor: string) =>
		display(minor, "total_minor", order.currency, ru);
	const delivery = BigInt(order.delivery_minor ?? "0");
	return (
		<Part title={ru ? "Товары" : "Mahsulotlar"}>
			<ul className="m-0 list-none divide-y divide-divider rounded-md border border-divider p-0">
				{order.lines?.map((line, i) => (
					<li
						key={[line.sku, i].join("-")}
						className="flex items-center gap-3 p-3"
					>
						<Thumb url={line.image_url} className="size-14" />
						<span className="grid min-w-0 flex-1 gap-0.5">
							{line.product_id ? (
								<Link
									to={"/products/" + encodeURIComponent(line.product_id)}
									className="font-semibold break-words text-link underline-offset-4 hover:underline"
								>
									{line.name}
								</Link>
							) : (
								<span className="font-semibold break-words">{line.name}</span>
							)}
							<span className="type-small text-muted">
								{line.options?.join(" ")}
							</span>
						</span>
						<span className="grid shrink-0 justify-items-end gap-0.5 tabular-nums">
							<strong>{stockQuantity(line.quantity, line.unit, ru)}</strong>
							{line.total_minor && (
								<span className="type-small text-muted">
									{money(line.total_minor)}
								</span>
							)}
						</span>
					</li>
				))}
				{order.work?.custom_lines?.map((line, i) => (
					<li
						// biome-ignore lint/suspicious/noArrayIndexKey: immutable ordered custom-line snapshot, duplicate names are allowed
						key={"work-" + i}
						className="flex items-center gap-2 justify-between p-3"
					>
						<span className="min-w-0 break-words font-semibold">
							{line.name}
						</span>
						<span className="grid shrink-0 justify-items-end type-small">
							<strong>{stockQuantity(line.quantity, line.unit, ru)}</strong>
							<span className="text-muted">{money(line.total_minor)}</span>
						</span>
					</li>
				))}
			</ul>
			{delivery > 0n && (
				<div className="flex justify-between gap-4 text-muted tabular-nums">
					<span>{ru ? "Доставка" : "Yetkazish"}</span>
					{money(String(delivery))}
				</div>
			)}
			<strong className="type-heading tabular-nums">
				{ru ? "Итого" : "Jami"} · {money(order.total_minor)}
			</strong>
		</Part>
	);
}
function ReturnPanel({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const [line, setLine] = useState("");
	const [qty, setQty] = useState("1");
	const [reason, setReason] = useState("");
	const [receive, setReceive] = useState("");
	const [warehouse, setWarehouse] = useState("");
	const [good, setGood] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [open, setOpen] = useState(false);
	const sent = useRef({ body: "", key: "" });
	const rows = order.returns ?? [];
	const warehouses = useQuery({
		queryKey: [path, "return-warehouses"],
		enabled: !!receive && !!order.can_receive_returns,
		queryFn: ({ signal }) =>
			requestAll<{ id: string; name: string; branch_name: string }>(
				path.split("/orders/")[0] + "/inventory/warehouses",
				signal,
			),
		retry: false,
	});
	if (
		!rows.length &&
		(!editable ||
			!(
				order.status === "completed" ||
				order.pickup?.handed_at ||
				["returning", "delivered"].includes(order.courier?.status ?? "")
			))
	)
		return null;
	const money = (minor: string) =>
		display(minor, "amount_minor", order.currency, ru);
	async function save(endpoint: string, body: object) {
		const raw = JSON.stringify(body);
		if (sent.current.body !== endpoint + raw)
			sent.current = { body: endpoint + raw, key: crypto.randomUUID() };
		setBusy(true);
		setError(false);
		try {
			await request(endpoint, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body: raw,
			});
			sent.current = { body: "", key: "" };
			setOpen(false);
			setReceive("");
			setReason("");
			setQty("1");
			await done();
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<Part title={ru ? "Возврат товара" : "Mahsulotni qaytarish"}>
			{rows.map((r) => (
				<div
					key={r.id}
					className="grid gap-2 rounded-md border border-divider p-3"
				>
					<div className="flex flex-wrap justify-between gap-2">
						<strong>
							{r.name} · {stockQuantity(r.quantity, r.unit, ru)}
						</strong>
						<span>{money(r.amount_minor)}</span>
					</div>
					<span className="type-small text-muted">{r.reason}</span>
					{r.received_at ? (
						<span className="type-small">
							{ru ? "Принято на склад: " : "Omborga qabul qilindi: "}
							{r.good_quantity}
						</span>
					) : (
						<>
							<span className="type-small text-muted">
								{ru
									? "Товар ещё не вернулся на склад"
									: "Mahsulot hali omborga qaytmagan"}
							</span>
							{order.can_receive_returns && (
								<Button
									variant="secondary"
									disabled={busy}
									onClick={() => {
										setReceive(r.id);
										setGood(r.quantity);
										setWarehouse("");
										setOpen(false);
									}}
								>
									{ru
										? "Принять товар на склад"
										: "Mahsulotni omborga qabul qilish"}
								</Button>
							)}
						</>
					)}
					{receive === r.id && (
						<form
							className="grid gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								void save(path + "/returns/" + r.id + "/receive", {
									warehouse_id: warehouse,
									good_quantity: good,
								});
							}}
						>
							<label>
								{ru ? "Склад" : "Ombor"}
								<select
									className={controlClass}
									required
									value={warehouse}
									onChange={(e) => setWarehouse(e.target.value)}
								>
									<option value="">
										{ru ? "Выберите склад" : "Omborni tanlang"}
									</option>
									{warehouses.data?.map((w) => (
										<option key={w.id} value={w.id}>
											{w.branch_name} · {w.name}
										</option>
									))}
								</select>
							</label>
							<label>
								{ru
									? "Годное количество (0, если всё повреждено)"
									: "Sotishga yaroqli miqdor (hammasi shikastlangan bo‘lsa 0)"}
								<input
									className={controlClass}
									inputMode="decimal"
									required
									value={good}
									onChange={(e) => setGood(e.target.value)}
								/>
							</label>
							<Button type="submit" disabled={busy || !warehouse}>
								{ru ? "Подтвердить приём" : "Qabul qilishni tasdiqlash"}
							</Button>
							<Button variant="secondary" onClick={() => setReceive("")}>
								{ru ? "Закрыть без сохранения" : "Saqlamasdan yopish"}
							</Button>
						</form>
					)}
				</div>
			))}
			{editable &&
				(order.status === "completed" ||
					order.pickup?.handed_at ||
					["returning", "delivered"].includes(order.courier?.status ?? "")) &&
				(!open ? (
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => {
							setOpen(true);
							setReceive("");
							setLine(String(order.lines?.[0]?.line_no ?? ""));
						}}
					>
						{ru ? "Оформить возврат товара" : "Mahsulotni qaytarib olish"}
					</Button>
				) : (
					<form
						className="grid gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							void save(path + "/returns", {
								line_no: Number(line),
								quantity: qty,
								reason,
							});
						}}
					>
						<label>
							{ru ? "Товар" : "Mahsulot"}
							<select
								className={controlClass}
								required
								value={line}
								onChange={(e) => setLine(e.target.value)}
							>
								{order.lines
									.filter((l) => l.line_no)
									.map((l) => (
										<option key={l.line_no} value={l.line_no}>
											{l.name} · {l.quantity} {l.unit}
										</option>
									))}
							</select>
						</label>
						<label>
							{ru ? "Количество" : "Miqdor"}
							<input
								className={controlClass}
								inputMode="decimal"
								required
								value={qty}
								onChange={(e) => setQty(e.target.value)}
							/>
						</label>
						<label>
							{ru ? "Причина" : "Sabab"}
							<input
								className={controlClass}
								required
								maxLength={500}
								value={reason}
								onChange={(e) => setReason(e.target.value)}
							/>
						</label>
						<p className="m-0 type-small text-muted">
							{ru
								? "Сумма рассчитывается по исходной цене со скидкой. Деньги и товар возвращаются отдельно."
								: "Summa asl chegirmali narxdan hisoblanadi. Pul va mahsulot alohida qaytariladi."}
						</p>
						<Button
							type="submit"
							className="py-2 whitespace-normal"
							disabled={busy || !line || !reason.trim()}
						>
							{ru
								? "Подтвердить возврат товара"
								: "Mahsulot qaytarilishini tasdiqlash"}
						</Button>
						<Button variant="secondary" onClick={() => setOpen(false)}>
							{ru ? "Закрыть без сохранения" : "Saqlamasdan yopish"}
						</Button>
					</form>
				))}
			{error && (
				<p role="alert" className="m-0 text-danger">
					{ru
						? "Не сохранено. Проверьте сумму, доступ или обновите заказ."
						: "Saqlanmadi. Miqdor va ruxsatni tekshiring yoki buyurtmani yangilang."}
				</p>
			)}
		</Part>
	);
}
function RefundPanel({
	order,
	path,
	ru,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const [open, setOpen] = useState(false);
	const [payment, setPayment] = useState("");
	const [amount, setAmount] = useState("");
	const [reason, setReason] = useState("");
	const [hold, setHold] = useState<{
		endpoint: string;
		key: string;
		body: string;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const pending = useRef({ endpoint: "", key: "", body: "" });
	const due = BigInt(order.payment?.refund_due_minor ?? "0");
	const receipts =
		order.receipts?.filter(
			(r) => r.id && ["cash", "bank"].includes(r.method),
		) ?? [];
	if (!order.can_refund_returns || (!hold && (due <= 0n || !receipts.length)))
		return null;
	async function action(kind: "reserve" | "confirm" | "cancel") {
		const minor = parseMoney(amount);
		if (
			kind === "reserve" &&
			(!minor ||
				BigInt(minor) <= 0n ||
				BigInt(minor) > due ||
				!payment ||
				!reason.trim())
		) {
			setError(true);
			return;
		}
		const endpoint =
			path.split("/orders/")[0] + "/payments/" + payment + "/refunds";
		const body = JSON.stringify({
			currency: order.currency,
			amount_minor: minor,
			reason: reason.trim(),
		});
		if (
			kind === "reserve" &&
			(pending.current.endpoint !== endpoint || pending.current.body !== body)
		)
			pending.current = { endpoint, body, key: crypto.randomUUID() };
		const data = kind === "reserve" ? pending.current : hold;
		if (!data) return;
		setBusy(true);
		setError(false);
		try {
			await request(data.endpoint + (kind === "reserve" ? "" : "/" + kind), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": data.key,
				},
				body: data.body,
			});
			if (kind === "reserve") {
				setHold(data);
			} else {
				setHold(null);
				setOpen(false);
				pending.current = { endpoint: "", body: "", key: "" };
				await done();
			}
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="grid gap-2">
			{hold ? (
				<>
					<p className="m-0 type-small text-muted">
						{ru
							? "Деньги отложены на 15 минут. Верните их клиенту, затем нажмите «Деньги возвращены»."
							: "Pul 15 daqiqaga ajratildi. Uni mijozga qaytaring, keyin «Pul qaytarildi» tugmasini bosing."}
					</p>
					<Button disabled={busy} onClick={() => void action("confirm")}>
						{ru ? "Деньги возвращены" : "Pul qaytarildi"}
					</Button>
					<Button
						variant="secondary"
						className="py-2 whitespace-normal"
						disabled={busy}
						onClick={() => void action("cancel")}
					>
						{ru
							? "Убрать из отложенных (деньги не переданы)"
							: "Pul ajratishni bekor qilish (pul berilmagan)"}
					</Button>
				</>
			) : open ? (
				<form
					className="grid gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						void action("reserve");
					}}
				>
					<label>
						{ru ? "Исходный платёж" : "Asl to‘lov"}
						<select
							className={controlClass}
							required
							value={payment}
							onChange={(e) => setPayment(e.target.value)}
						>
							<option value="">
								{ru ? "Выберите платёж" : "To‘lovni tanlang"}
							</option>
							{receipts.map((r) => (
								<option key={r.id} value={r.id}>
									{methods[r.method]?.[ru ? 1 : 0]} ·{" "}
									{display(r.amount_minor, "amount_minor", order.currency, ru)}{" "}
									· {dateTime(r.at)}
								</option>
							))}
						</select>
					</label>
					<label>
						{ru ? "Сумма (сум)" : "Summa (so‘m)"}
						<input
							className={controlClass}
							inputMode="decimal"
							required
							value={amount}
							onChange={(e) => setAmount(e.target.value)}
						/>
					</label>
					<label>
						{ru ? "Причина" : "Sabab"}
						<input
							className={controlClass}
							maxLength={128}
							required
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
					</label>
					<Button type="submit" disabled={busy}>
						{ru
							? "Отложить деньги для возврата"
							: "Qaytariladigan pulni ajratish"}
					</Button>
					<Button variant="secondary" onClick={() => setOpen(false)}>
						{ru ? "Назад" : "Orqaga"}
					</Button>
				</form>
			) : (
				<Button variant="secondary" onClick={() => setOpen(true)}>
					{ru ? "Вернуть деньги" : "Pulni qaytarish"}
				</Button>
			)}
			{error && (
				<p role="alert" className="m-0 text-danger">
					{ru
						? "Не подтверждено. Проверьте сумму и повторите ту же операцию."
						: "Tasdiqlanmadi. Summani tekshiring va aynan shu amalni qayta urining."}
				</p>
			)}
		</div>
	);
}
function Payments({ order, ru }: { order: OrderDetail; ru: boolean }) {
	const method = methods[order.payment?.method ?? ""];
	if (!order.payment && !order.receipts?.length) return null;
	return (
		<>
			{order.payment && (
				<div className="flex flex-wrap items-center gap-2">
					<PaymentBadge status={order.payment.status} ru={ru} />
					{method && (
						<span className="type-small text-muted">{method[ru ? 1 : 0]}</span>
					)}
				</div>
			)}
			{!!order.receipts?.length && (
				<ul className="m-0 grid list-none gap-1.5 p-0 type-small">
					{order.receipts.map((receipt) => (
						<li
							key={receipt.at + receipt.amount_minor}
							className="flex flex-wrap justify-between gap-x-4"
						>
							<span className="text-muted">
								{methods[receipt.method]?.[ru ? 1 : 0] ?? receipt.method} ·{" "}
								{dateTime(receipt.at)}
							</span>
							<span className="tabular-nums">
								+
								{display(
									receipt.amount_minor,
									"amount_minor",
									order.currency,
									ru,
								)}
							</span>
						</li>
					))}
				</ul>
			)}
		</>
	);
}
function History({ order, ru }: { order: OrderDetail; ru: boolean }) {
	const events = orderHistory(order);
	if (!events.length) return null;
	return (
		<Part title={ru ? "История статусов" : "Holatlar tarixi"}>
			<ol className="m-0 list-none p-0">
				{events.reverse().map((event) => (
					<li
						key={event.at + event.status}
						className="relative pb-4 ps-6 before:absolute before:start-[5px] before:top-1.5 before:size-2.5 before:rounded-full before:border-2 before:border-border before:bg-panel after:absolute after:start-[9.5px] after:top-5 after:bottom-0 after:w-px after:bg-divider first:before:border-accent first:before:bg-accent last:pb-0 last:after:hidden"
					>
						<span className="block font-semibold">
							{localized(event.status, ru)}
						</span>
						<time className="type-small text-muted" dateTime={event.at}>
							{dateTime(event.at)}
						</time>
					</li>
				))}
			</ol>
		</Part>
	);
}
function Customer({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: OrderDetail;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const text = (person?: Person) =>
		[person?.name, person?.phone].filter(Boolean).join(", ");
	const orderer = text(order.orderer) || order.contact || order.customer_name;
	const facts = [
		[ru ? "Клиент" : "Mijoz", orderer],
		[
			ru ? "Профиль клиента" : "Mijoz profili",
			order.customer_name === order.orderer?.name ||
			order.customer_name === orderer
				? ""
				: order.customer_name,
		],
		[
			ru ? "Получатель" : "Qabul qiluvchi",
			order.other_recipient
				? text(order.recipient)
				: orderer && (ru ? "Сам клиент" : "Mijozning o‘zi"),
		],
		[ru ? "Адрес" : "Manzil", order.address],
		[ru ? "Комментарий" : "Izoh", order.comment],
	].filter(([, value]) => value);
	if (!facts.length) return null;
	return (
		<Part title={ru ? "Клиент и доставка" : "Mijoz va yetkazish"}>
			<dl className="m-0 grid gap-2">
				{facts.map(([label, value]) => (
					<div key={label}>
						<dt className="type-small text-muted">{label}</dt>
						<dd className="m-0 break-words">{value}</dd>
					</div>
				))}
			</dl>
			<DeliveryPoint location={order.location} ru={ru} />
			{order.delivery &&
				order.status === "ready" &&
				!order.courier &&
				!order.external_delivery_state &&
				editable && (
					<p className="m-0 type-small text-muted">
						{ru
							? "Карта нужна для проверки маршрута. Курьер не вызван. Подтвердите заказ в выбранной службе самостоятельно и завершите заказ только после фактической доставки."
							: "Xarita yo‘nalishni tekshirish uchun. Kuryer chaqirilmagan. Yetkazuvchi xizmatida chaqiruvni o‘zingiz tasdiqlang, buyurtmani esa mijoz olgandan keyin yakunlang."}
					</p>
				)}
			{/* The API changes the address only before the confirmation. */}
			{editable && order.delivery && order.status === "pending" && (
				<AddressEditor
					key={order.version}
					path={path}
					version={order.version}
					address={order.address ?? ""}
					location={order.location}
					ru={ru}
					done={done}
				/>
			)}
		</Part>
	);
}
/**
 * The last answer stays on the screen when a refresh fails. It goes away only
 * when the member lost the access or the record.
 */
export function shown<T>(query: { data?: T; error: unknown }) {
	const { error } = query;
	return error instanceof ApiError &&
		[401, 403, 404, 409].includes(error.status)
		? undefined
		: query.data;
}
/** Says that the page shows older data. */
export function StaleNote({ ru, retry }: { ru: boolean; retry: () => void }) {
	return (
		<div
			role="alert"
			className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md bg-warning-soft px-3 py-2 type-small text-warning"
		>
			{ru
				? "Не удалось обновить. Показаны прежние данные."
				: "Yangilab bo‘lmadi. Avvalgi ma’lumot ko‘rsatilmoqda."}
			<Button variant="secondary" size="sm" onClick={retry}>
				{ru ? "Повторить" : "Qayta urinish"}
			</Button>
		</div>
	);
}
type DrawerProps = {
	id: string;
	/** The number that the caller shows, until the order loads. */
	number?: number | null;
	path: string;
	ru: boolean;
	/** The status that the list shows, if it shows one. */
	status?: string;
	editable: boolean;
	/** The user can record payments. */
	payable: boolean;
};
/** The order beside the page. The main action stays in view at the bottom. */
export function OrderDrawer({
	id,
	number,
	path,
	ru,
	status,
	editable,
	payable,
	open,
	onOpenChange,
	children,
}: DrawerProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The trigger, when the drawer has one of its own. */
	children?: ReactNode;
}) {
	const moved = useRef(false);
	const client = useQueryClient();
	const address = path + "/" + encodeURIComponent(id);
	const detail = useQuery({
		queryKey: [path, id],
		enabled: open,
		retry: false,
		gcTime: 0,
		// The events cover the return to the page. A member of one branch gets none.
		refetchOnWindowFocus: false,
		refetchInterval: 30_000,
		queryFn: ({ signal }) => request<OrderDetail>(address, { signal }),
	});
	useStoreEvents(
		open ? decodeURIComponent(path.split("/")[1]) : undefined,
		orderEvents,
		() => void detail.refetch(),
	);
	const order = shown(detail);
	const done = () => {
		moved.current = true;
		return detail.refetch();
	};
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				onOpenChange(next);
				// Show a changed status in the list. Refreshing it earlier would close this window.
				if (
					!next &&
					(moved.current || (status && order && order.status !== status))
				) {
					moved.current = false;
					for (const key of ["orders", "dashboard", "reservations", "delivery"])
						void client.invalidateQueries({ queryKey: [key] });
				}
			}}
		>
			{children}
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-y-0 end-0 z-50 flex w-full max-w-2xl flex-col bg-panel text-ink shadow-pop [overflow-wrap:anywhere]">
					<div className="flex items-center gap-3 border-b border-divider px-4 py-3 pt-[max(0.75rem,var(--tg-safe-top,0px))] sm:px-6">
						<div className="grid min-w-0 flex-1 gap-0.5">
							<div className="flex flex-wrap items-center gap-2">
								<Dialog.Title className="m-0 type-title">
									{ru ? "Заказ" : "Buyurtma"}{" "}
									{orderNumber(order?.order_number ?? number, id)}
								</Dialog.Title>
								{order?.status && (
									<StatusBadge tone={toneOf(orderStage(order))}>
										{localized(orderStage(order), ru)}
									</StatusBadge>
								)}
							</div>
							<Dialog.Description className="m-0 min-h-5 type-small text-muted">
								{order?.created_at && dateTime(order.created_at)}
							</Dialog.Description>
						</div>
						<Dialog.Close
							render={
								<Button
									variant="secondary"
									className="size-(--size-tap) shrink-0 p-0"
								/>
							}
						>
							<X aria-hidden="true" size={18} />
							<span className="sr-only">{ru ? "Закрыть" : "Yopish"}</span>
						</Dialog.Close>
					</div>
					<div className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto p-4 sm:p-6">
						{detail.isError && order && (
							<StaleNote ru={ru} retry={() => void detail.refetch()} />
						)}
						{detail.isError && !order ? (
							<div role="alert" className="grid justify-items-start gap-3">
								{detail.error instanceof ApiError && detail.error.status === 403
									? ru
										? "У вас нет доступа к этому заказу. Обратитесь к владельцу магазина."
										: "Bu buyurtmani ko‘rishga ruxsatingiz yo‘q. Do‘kon egasidan so‘rang."
									: ru
										? "Заказ не загрузился. Проверьте интернет и повторите."
										: "Buyurtma yuklanmadi. Internetni tekshirib, qayta urining."}
								<Button
									variant="secondary"
									onClick={() => void detail.refetch()}
								>
									{ru ? "Повторить" : "Qayta urinish"}
								</Button>
							</div>
						) : !order ? (
							<output className="grid gap-4">
								<span className="sr-only">
									{ru ? "Загрузка…" : "Yuklanmoqda…"}
								</span>
								<Skeleton className="h-20" />
								<Skeleton className="h-20" />
								<Skeleton className="w-1/2" />
							</output>
						) : (
							<>
								<Lines order={order} ru={ru} />
								<WorkPanel
									order={order}
									path={address}
									ru={ru}
									editable={!!editable}
									done={done}
								/>
								<ReturnPanel
									order={order}
									path={address}
									ru={ru}
									editable={editable}
									done={done}
								/>
								{order.delivery && !order.external_delivery_state && (
									<CourierPanel
										key={order.version}
										path={address.replace("/orders/", "/deliveries/")}
										version={order.version}
										status={order.status}
										task={order.courier}
										options={order.courier_options}
										cash={order.courier_cash}
										cashMethod={order.payment?.method === "cash"}
										cashRequired={
											order.payment?.method === "cash" &&
											BigInt(order.paid_minor) <
												BigInt(
													order.payment?.payable_minor ?? order.total_minor,
												)
										}
										canFinance={payable}
										editable={editable}
										currency={order.currency}
										ru={ru}
										done={done}
									/>
								)}
								<PickupPanel
									order={order}
									path={address}
									ru={ru}
									editable={!!editable}
									done={done}
								/>
								<HoldDeadline
									order={order}
									path={address}
									ru={ru}
									editable={!!editable}
									done={done}
								/>
								<Part title={ru ? "Оплата" : "To‘lov"}>
									<Payments order={order} ru={ru} />
									{order.can_refund_returns &&
										BigInt(order.payment?.refund_due_minor ?? "0") > 0n &&
										order.receipts?.some((r) => r.method === "click") &&
										!order.payment?.provider_refund_pending && (
											<p className="m-0 type-small text-warning">
												{ru
													? "Возврат по CLICK требует отдельной проверки. Не подтверждайте его как наличный или банковский возврат."
													: "CLICK orqali qaytarish alohida tekshiruvni talab qiladi. Uni naqd yoki bank qaytarishi sifatida tasdiqlamang."}
											</p>
										)}
									<RefundPanel
										order={order}
										path={address}
										ru={ru}
										done={done}
									/>
									<OrderPayment
										order={order}
										path={address}
										ru={ru}
										editable={payable}
										taken={editable && !!takesMoney(order, payable)}
										done={done}
									/>
								</Part>
								<div className="grid gap-6 sm:grid-cols-2">
									<Customer
										order={order}
										path={address}
										ru={ru}
										editable={editable}
										done={done}
									/>
									<History order={order} ru={ru} />
								</div>
								{/* The API sends the contact only to a member who can read customers. */}
								{order.contact !== undefined && (
									<OrderChat
										path={address + "/chat"}
										number={order.order_number}
										ru={ru}
									/>
								)}
							</>
						)}
					</div>
					{editable && order && steps[order.status] && (
						<div className="max-h-[75dvh] overflow-y-auto border-t border-divider bg-panel px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] sm:px-6">
							{order.external_delivery_state ? (
								<output className="block type-small text-warning">
									{ru
										? "Тестовый внешний вызов ещё не завершён. Не вызывайте другого курьера, пока не проверен исходный запрос."
										: "Tashqi kuryer sinov so‘rovi yakunlanmagan. Asl so‘rov tekshirilmaguncha boshqa kuryer chaqirmang."}
								</output>
							) : (
								<OrderActions
									key={order.version}
									order={order}
									path={address}
									ru={ru}
									payable={payable}
									done={done}
								/>
							)}
						</div>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
/** The order number. It opens the order beside the page. */
export function OrderLink(props: DrawerProps) {
	const [open, setOpen] = useState(false);
	return (
		<OrderDrawer {...props} open={open} onOpenChange={setOpen}>
			<Dialog.Trigger
				className="cursor-pointer font-semibold text-link underline-offset-4 hover:underline"
				title={props.id}
			>
				{orderNumber(props.number, props.id)}
			</Dialog.Trigger>
		</OrderDrawer>
	);
}
