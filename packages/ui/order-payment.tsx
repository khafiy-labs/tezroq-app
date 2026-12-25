import { useRef, useState } from "react";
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

/** Shows the paid amount of an order and records a cash or bank receipt. */
export function OrderPayment({
	order,
	path,
	ru,
	editable,
	done,
}: {
	order: Balance;
	path: string;
	ru: boolean;
	editable: boolean;
	done: () => Promise<unknown>;
}) {
	const [open, setOpen] = useState(false);
	const [actual, setActual] = useState(false);
	const [actualReason, setActualReason] = useState("");
	const [received, setReceived] = useState(false);
	const [amount, setAmount] = useState("");
	const [method, setMethod] = useState("cash");
	const [reference, setReference] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	// A retry after a lost answer repeats the key, so the receipt is recorded once.
	const sent = useRef({ input: "", key: "" });
	// The API records receipts in UZS only.
	if (order.currency !== "UZS") return null;

	const paid = BigInt(order.paid_minor);
	const left = BigInt(order.payment?.payable_minor ?? order.total_minor) - paid;
	const advance = BigInt(order.required_advance_minor ?? "0") - paid;
	const due = order.status === "pending" && advance > 0n ? advance : left;
	const money = (minor: bigint) =>
		formatMoney(
			{ amount_minor: String(minor), currency: "UZS" },
			ru ? "ru" : "uz",
		);

	async function save() {
		const minor = parseMoney(amount);
		if (!minor || BigInt(minor) <= 0n || (!actual && BigInt(minor) > left)) {
			setError(
				ru
					? `Введите сумму до ${money(left)}.`
					: `${money(left)} dan oshmagan summani kiriting.`,
			);
			return;
		}
		if (actual && (!actualReason.trim() || !received)) {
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
			minor,
			method,
			reference.trim(),
			actual ? actualReason.trim() : "",
		]);
		if (sent.current.input !== input)
			sent.current = { input, key: crypto.randomUUID() };
		const { key } = sent.current;
		setBusy(true);
		setError(undefined);
		try {
			await request(path + "/payments", {
				method: "POST",
				headers: { "Content-Type": "application/json", "Idempotency-Key": key },
				body: JSON.stringify({
					amount_minor: minor,
					currency: "UZS",
					method,
					// The API needs a unique reference, and cash has no receipt number.
					reference: method === "bank" ? reference.trim() : key,
					confirmed: true,
					...(actual ? { actual_reason: actualReason.trim() } : {}),
				}),
			});
			// The next receipt can have the same amount.
			sent.current = { input: "", key: "" };
			setOpen(false);
			setActual(false);
			setReceived(false);
			setActualReason("");
			await done();
		} catch (e) {
			const status = e instanceof ApiError ? e.status : 500;
			setError(
				status === 409
					? ru
						? "Не сохранено. Неоплаченная сумма изменилась, или этот номер перевода уже записан."
						: "Saqlanmadi. To‘lanmagan summa o‘zgargan yoki bu o‘tkazma raqami avval yozilgan."
					: status === 403
						? ru
							? "Нет доступа"
							: "Ruxsat yo‘q"
						: ru
							? "Не удалось сохранить. Повторите."
							: "Saqlanmadi. Qayta urining.",
			);
			if (status === 409) await done();
		} finally {
			setBusy(false);
		}
	}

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
			{editable &&
				!order.payment?.provider_pending &&
				order.payment?.status !== "pending_review" &&
				(!closed.includes(order.status) || actual || !open) &&
				order.status !== "draft" &&
				(open ? (
					<form
						noValidate
						className="grid gap-3"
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
										if (actual) setReceived(false);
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
										if (actual) setReceived(false);
									}}
								>
									<option value="cash">{ru ? "Наличные" : "Naqd"}</option>
									<option value="bank">{ru ? "Банк" : "Bank"}</option>
								</Select>
							)}
						</FormField>
						{method === "bank" && (
							<FormField
								label={
									ru ? "Номер банковского перевода" : "Bank o‘tkazmasi raqami"
								}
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
											if (actual) setReceived(false);
										}}
									/>
								)}
							</FormField>
						)}
						{actual && (
							<>
								<FormField
									label={
										ru ? "Почему записываете вручную" : "Nega qo‘lda yozyapsiz"
									}
								>
									{(props) => (
										<input
											{...props}
											className={controlClass}
											maxLength={500}
											required
											value={actualReason}
											onChange={(e) => setActualReason(e.target.value)}
										/>
									)}
								</FormField>
								<label className="flex items-start gap-2 type-small">
									<input
										type="checkbox"
										checked={received}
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
						{error && (
							<p role="alert" className="m-0 text-danger">
								{error}
							</p>
						)}
						<div className="flex flex-wrap gap-2">
							<Button type="submit" disabled={busy}>
								{ru ? "Сохранить оплату" : "To‘lovni saqlash"}
							</Button>
							<Button
								variant="secondary"
								disabled={busy}
								onClick={() => setOpen(false)}
							>
								{ru ? "Назад" : "Orqaga"}
							</Button>
						</div>
					</form>
				) : (
					<div className="flex flex-wrap gap-2">
						{!closed.includes(order.status) && left > 0n && (
							<Button
								variant="secondary"
								onClick={() => {
									setActual(false);
									setAmount(moneyText(String(due)));
									setReference("");
									setError(undefined);
									setOpen(true);
								}}
							>
								{ru ? "Принять оплату" : "To‘lovni qabul qilish"}
							</Button>
						)}
						<Button
							variant="secondary"
							className="py-2 whitespace-normal"
							onClick={() => {
								setActual(true);
								setReceived(false);
								setActualReason("");
								setAmount("");
								setMethod("bank");
								setReference("");
								setError(undefined);
								setOpen(true);
							}}
						>
							{ru
								? "Записать полученные деньги вручную"
								: "Kelgan pulni qo‘lda yozish"}
						</Button>
					</div>
				))}
		</section>
	);
}
