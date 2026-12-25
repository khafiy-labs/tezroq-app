import { useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { controlClass, FormField, MoneyInput, Select } from "./components";
import { formatMoney, groupMoney, moneyText, parseMoney } from "./format";
import { ApiError, request } from "./session";

type Balance = {
	status: string;
	currency: string;
	total_minor: string;
	paid_minor: string;
	required_advance_minor?: string;
	/** Null when another step comes first. An older server sends none. */
	payment_action?: PaymentAction | null;
	payment?: {
		status: string;
		method?: string | null;
		payable_minor?: string;
		refund_due_minor?: string;
		remaining_minor?: string;
		received_minor?: string;
		refunded_minor?: string;
		due_minor?: string;
		stock_review?: boolean;
		provider_pending?: boolean;
		provider_refund_pending?: boolean;
		return_approved_minor?: string;
	};
};
const closed = ["draft", "completed", "cancelled"];

export const isPaid = (order: Balance) =>
	BigInt(order.paid_minor) ===
	BigInt(order.payment?.payable_minor ?? order.total_minor);

/** How the member takes the money that the next step of the order waits for. */
export type PaymentAction = "record" | "complete";

const sums = (order: Balance) => {
	const paid = BigInt(order.paid_minor);
	const left = BigInt(order.payment?.payable_minor ?? order.total_minor) - paid;
	const advance = BigInt(order.required_advance_minor ?? "0") - paid;
	const next = order.status === "pending" && advance > 0n ? advance : left;
	// The server knows the terms of the order, so its amount comes first.
	const due =
		order.payment_action && order.payment?.due_minor
			? BigInt(order.payment.due_minor)
			: next;
	return { paid, left, due };
};
const soum = (minor: bigint, ru: boolean) =>
	formatMoney(
		{ amount_minor: String(minor), currency: "UZS" },
		ru ? "ru" : "uz",
	);

/** The name of the payment button with the amount that the store waits for. */
export const paymentName = (
	due: bigint | string,
	partial: boolean,
	ru: boolean,
) =>
	(partial
		? ru
			? "Принять остаток оплаты"
			: "Qolgan to‘lovni qabul qilish"
		: ru
			? "Принять оплату"
			: "To‘lovni qabul qilish") +
	" · " +
	soum(BigInt(due), ru);

/** Keeps the key of the last request, so a retry after a lost answer records one receipt. */
type Sent = { current: { input: string; key: string } };

/**
 * Records one receipt. "complete" also completes an order that the buyer has.
 * "actual" is the exception for money that came outside the ordinary payment.
 */
function ReceiptForm({
	order,
	path,
	ru,
	mode,
	sent,
	close,
	done,
	unfinished,
}: {
	order: Balance;
	path: string;
	ru: boolean;
	mode: PaymentAction | "actual";
	sent: Sent;
	close: () => void;
	done: () => Promise<unknown>;
	/** The money is recorded, but the order stays open. */
	unfinished?: () => void;
}) {
	const actual = mode === "actual";
	const { left, due } = sums(order);
	const [amount, setAmount] = useState(actual ? "" : moneyText(String(due)));
	const [method, setMethod] = useState(actual ? "bank" : "cash");
	const [reference, setReference] = useState("");
	const [reason, setReason] = useState("");
	const [received, setReceived] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const form = useRef<HTMLFormElement>(null);
	useEffect(() => form.current?.focus(), []);
	const minor = BigInt(parseMoney(amount) ?? "0");
	const completes = mode === "complete" && minor === left;

	async function save() {
		if (busy) return;
		if (minor <= 0n || (!actual && minor > left)) {
			setError(
				actual
					? ru
						? "Введите полученную сумму."
						: "Kelgan summani kiriting."
					: ru
						? `Введите сумму до ${soum(left, ru)}.`
						: `${soum(left, ru)} dan oshmagan summani kiriting.`,
			);
			return;
		}
		if (actual && (!reason.trim() || !received)) {
			setError(
				ru
					? "Отметьте, что деньги пришли, и укажите причину."
					: "Pul kelganini belgilang va sababini yozing.",
			);
			return;
		}
		if (method === "bank" && !reference.trim()) {
			setError(
				ru
					? "Введите номер банковского перевода."
					: "Bank o‘tkazmasi raqamini kiriting.",
			);
			return;
		}
		const input = JSON.stringify([
			String(minor),
			method,
			method === "bank" ? reference.trim() : "",
			actual ? reason.trim() : "",
		]);
		if (sent.current.input !== input)
			sent.current = { input, key: crypto.randomUUID() };
		const { key } = sent.current;
		setBusy(true);
		setError(undefined);
		try {
			const saved = await request<{
				completed?: boolean;
				remaining_minor?: string;
			}>(path + (mode === "complete" ? "/payments/completion" : "/payments"), {
				method: "POST",
				headers: { "Content-Type": "application/json", "Idempotency-Key": key },
				body: JSON.stringify({
					amount_minor: String(minor),
					currency: "UZS",
					method,
					// The API needs a unique reference, and cash has no receipt number.
					reference: method === "bank" ? reference.trim() : key,
					confirmed: true,
					...(actual ? { actual_reason: reason.trim() } : {}),
				}),
			});
			// The next receipt can have the same amount.
			sent.current = { input: "", key: "" };
			if (saved.completed === false && saved.remaining_minor === "0")
				unfinished?.();
			close();
			await done();
		} catch (e) {
			const status = e instanceof ApiError ? e.status : 0;
			setError(
				status === 409
					? ru
						? "Не сохранено. Неоплаченная сумма изменилась, или этот номер перевода уже записан."
						: "Saqlanmadi. To‘lanmagan summa o‘zgargan yoki bu o‘tkazma raqami avval yozilgan."
					: status === 403
						? ru
							? "Нет доступа"
							: "Ruxsat yo‘q"
						: status === 422
							? ru
								? "Не сохранено. Проверьте сумму и номер перевода."
								: "Saqlanmadi. Summa va o‘tkazma raqamini tekshiring."
							: ru
								? "Нет ответа. Повторите: оплата не запишется дважды."
								: "Javob kelmadi. Qayta urining: to‘lov ikki marta yozilmaydi.",
			);
			if (status === 409) await done();
		} finally {
			setBusy(false);
		}
	}

	return (
		<form
			ref={form}
			tabIndex={-1}
			noValidate
			className="grid gap-3 outline-none"
			aria-label={
				actual
					? ru
						? "Записать полученные деньги вручную"
						: "Kelgan pulni qo‘lda yozish"
					: ru
						? "Принять оплату"
						: "To‘lovni qabul qilish"
			}
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<FormField label={ru ? "Сумма" : "Summa"}>
				{(props) => (
					<MoneyInput
						{...props}
						affix={ru ? "сум" : "so‘m"}
						pattern={undefined}
						placeholder="0"
						value={amount}
						disabled={busy}
						onChange={(e) => {
							setAmount(e.target.value);
							setReceived(false);
							setError(undefined);
						}}
						onBlur={(e) => setAmount(groupMoney(e.target.value))}
					/>
				)}
			</FormField>
			<FormField label={ru ? "Способ" : "Usul"}>
				{(props) => (
					<Select
						{...props}
						value={method}
						disabled={busy}
						onChange={(e) => {
							setMethod(e.target.value);
							setReceived(false);
							setError(undefined);
						}}
					>
						<option value="cash">{ru ? "Наличные" : "Naqd"}</option>
						<option value="bank">{ru ? "Банк" : "Bank"}</option>
					</Select>
				)}
			</FormField>
			{method === "bank" && (
				<FormField
					label={ru ? "Номер банковского перевода" : "Bank o‘tkazmasi raqami"}
				>
					{(props) => (
						<input
							{...props}
							className={controlClass}
							maxLength={60}
							value={reference}
							disabled={busy}
							onChange={(e) => {
								setReference(e.target.value);
								setReceived(false);
							}}
						/>
					)}
				</FormField>
			)}
			{actual && (
				<>
					<FormField
						label={ru ? "Почему записываете вручную" : "Nega qo‘lda yozyapsiz"}
					>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								maxLength={500}
								required
								value={reason}
								disabled={busy}
								onChange={(e) => setReason(e.target.value)}
							/>
						)}
					</FormField>
					<label className="flex items-start gap-2 type-small">
						<input
							type="checkbox"
							checked={received}
							disabled={busy}
							onChange={(e) => setReceived(e.target.checked)}
						/>
						{ru ? "Деньги действительно пришли." : "Pul haqiqatan keldi."}
					</label>
					<p className="m-0 type-small text-muted">
						{ru
							? "Это только запись о полученных деньгах. Деньги не списываются, закрытый заказ не откроется."
							: "Bu faqat kelgan pul haqidagi yozuv. Pul yechilmaydi, yopilgan buyurtma ochilmaydi."}
					</p>
				</>
			)}
			{!actual && minor > 0n && minor <= left && (
				<output className="block m-0 type-small text-muted">
					{minor < left
						? ru
							? `Останется оплатить: ${soum(left - minor, ru)}. Заказ пока не завершится.`
							: `Yana to‘lanadi: ${soum(left - minor, ru)}. Buyurtma hozircha yakunlanmaydi.`
						: completes
							? ru
								? "Нажмите, когда деньги у вас. Заказ сразу завершится."
								: "Pul qo‘lingizga tekkach bosing. Buyurtma shu zahoti yakunlanadi."
							: ru
								? "Нажмите, когда деньги у вас."
								: "Pul qo‘lingizga tekkach bosing."}
				</output>
			)}
			{error && (
				<p role="alert" className="m-0 text-danger">
					{error}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button
					type="submit"
					className="py-2 whitespace-normal"
					disabled={busy}
				>
					{completes
						? ru
							? "Сохранить оплату и завершить заказ"
							: "To‘lovni saqlab, buyurtmani yakunlash"
						: ru
							? "Сохранить оплату"
							: "To‘lovni saqlash"}
				</Button>
				<Button variant="secondary" disabled={busy} onClick={close}>
					{ru ? "Назад" : "Orqaga"}
				</Button>
			</div>
		</form>
	);
}

/** The button with the unpaid amount. It opens the form in its place. */
export function ReceivePayment({
	order,
	path,
	ru,
	action,
	main,
	open,
	setOpen,
	done,
	unfinished,
}: {
	order: Balance;
	path: string;
	ru: boolean;
	action: PaymentAction;
	/** The payment is the next step of the order. */
	main?: boolean;
	open: boolean;
	setOpen: (open: boolean) => void;
	done: () => Promise<unknown>;
	unfinished?: () => void;
}) {
	const sent = useRef({ input: "", key: "" });
	const { paid, due } = sums(order);
	if (open)
		return (
			<ReceiptForm
				order={order}
				path={path}
				ru={ru}
				mode={action}
				sent={sent}
				close={() => setOpen(false)}
				done={done}
				unfinished={unfinished}
			/>
		);
	return (
		<Button
			variant={main ? "primary" : "secondary"}
			className="py-2 whitespace-normal"
			onClick={() => setOpen(true)}
		>
			{paymentName(due, paid > 0n, ru)}
		</Button>
	);
}

/**
 * Shows the paid amount of an order. It offers a receipt only when the main
 * action of the order does not take the money.
 */
export function OrderPayment({
	order,
	path,
	ru,
	editable,
	taken,
	done,
}: {
	order: Balance;
	path: string;
	ru: boolean;
	editable: boolean;
	/** The main action of the order takes the money. */
	taken?: boolean;
	done: () => Promise<unknown>;
}) {
	// The value is the paid amount at the opening. A new receipt closes the form,
	// so nobody confirms an amount that another request changed.
	const [open, setOpen] = useState<string>();
	const [actual, setActual] = useState(false);
	const sent = useRef({ input: "", key: "" });
	// The API records receipts in UZS only.
	if (order.currency !== "UZS") return null;

	const { paid, left, due } = sums(order);
	const money = (minor: bigint) => soum(minor, ru);
	const records =
		editable &&
		!order.payment?.provider_pending &&
		order.payment?.status !== "pending_review" &&
		order.status !== "draft";
	const ordinary =
		records && !taken && left > 0n && !closed.includes(order.status);
	const receiving = ordinary && open === order.paid_minor;

	return (
		<section className="grid gap-3 rounded-md border border-divider p-4">
			<dl className="m-0 grid gap-1.5">
				<div className="flex justify-between gap-4">
					<dt className="text-muted">{ru ? "Оплачено" : "To‘langan"}</dt>
					<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
						{money(paid)}
					</dd>
				</div>
				{order.payment?.received_minor !== undefined &&
					BigInt(order.payment.received_minor) !== paid && (
						<>
							<div className="flex justify-between gap-4">
								<dt className="text-muted">
									{ru ? "Полученные оплаты" : "Qabul qilingan to‘lovlar"}
								</dt>
								<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
									{money(BigInt(order.payment.received_minor))}
								</dd>
							</div>
							<div className="flex justify-between gap-4">
								<dt className="text-muted">
									{ru ? "Возврат денег" : "Qaytarilgan pul"}
								</dt>
								<dd className="m-0 whitespace-nowrap tabular-nums">
									{money(BigInt(order.payment.refunded_minor ?? "0"))}
								</dd>
							</div>
						</>
					)}
				{due > 0n && due < left && !closed.includes(order.status) && (
					<div className="flex justify-between gap-4">
						<dt className="text-muted">
							{ru ? "К оплате сейчас" : "Hozir to‘lanadi"}
						</dt>
						<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
							{money(due)}
						</dd>
					</div>
				)}
				{left > 0n && !closed.includes(order.status) && (
					<div className="flex justify-between gap-4">
						<dt className="text-muted">
							{ru ? "Ещё не оплачено" : "Hali to‘lanmagan"}
						</dt>
						<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
							{money(left)}
						</dd>
					</div>
				)}
				{BigInt(order.payment?.refund_due_minor ?? "0") > 0n && (
					<div className="flex justify-between gap-4">
						<dt className="text-muted">
							{ru ? "Нужно вернуть клиенту" : "Mijozga qaytarish kerak"}
						</dt>
						<dd className="m-0 font-semibold whitespace-nowrap tabular-nums">
							{money(BigInt(order.payment?.refund_due_minor ?? "0"))}
						</dd>
					</div>
				)}
			</dl>
			{order.payment?.provider_pending && (
				<output className="m-0 text-warning type-small">
					{ru
						? "Статус оплаты CLICK пока не подтверждён. Не просите клиента платить повторно."
						: "CLICK to‘lovi hali tasdiqlanmadi. Mijozdan qayta to‘lov so‘ramang."}
				</output>
			)}
			{order.payment?.provider_refund_pending && (
				<output className="m-0 text-warning type-small">
					{ru
						? "Возврат через CLICK проверяется. Не отправляйте деньги повторно."
						: "CLICK orqali pul qaytarilishi tekshirilmoqda. Pulni qayta yubormang."}
				</output>
			)}
			{order.payment?.stock_review && (
				<p className="m-0 text-warning type-small">
					{ru
						? "Проверьте оплату и остаток товара. Закрытый заказ не откроется снова."
						: "To‘lov va mahsulot qoldig‘ini tekshiring. Yopilgan buyurtma qayta ochilmaydi."}
				</p>
			)}
			{order.payment?.status === "pending_review" && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Чек ждёт проверки в разделе «Движение денег»."
						: "Chek «Pul harakati» bo‘limida tekshiruvni kutmoqda."}
				</p>
			)}
			{ordinary && !actual && (
				<ReceivePayment
					order={order}
					path={path}
					ru={ru}
					action="record"
					main={!!order.payment_action}
					open={receiving}
					setOpen={(next) => setOpen(next ? order.paid_minor : undefined)}
					done={done}
				/>
			)}
			{records && !receiving && (
				<div className="grid justify-items-start gap-2 border-t border-divider pt-3">
					{actual ? (
						<div className="w-full">
							<ReceiptForm
								order={order}
								path={path}
								ru={ru}
								mode="actual"
								sent={sent}
								close={() => setActual(false)}
								done={done}
							/>
						</div>
					) : (
						<>
							<p className="m-0 type-small text-muted">
								{ru
									? "Деньги пришли поздно, больше нужного или другим путём? Запишите их отдельно. Статус заказа не изменится."
									: "Pul kech, ortiqcha yoki boshqa yo‘l bilan keldimi? Uni alohida yozing. Buyurtma holati o‘zgarmaydi."}
							</p>
							<Button
								variant="secondary"
								size="sm"
								className="py-2 whitespace-normal"
								onClick={() => setActual(true)}
							>
								{ru
									? "Записать полученные деньги вручную"
									: "Kelgan pulni qo‘lda yozish"}
							</Button>
						</>
					)}
				</div>
			)}
		</section>
	);
}
