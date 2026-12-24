import { useRef, useState } from "react";
import { Button } from "./button";
import { controlClass, StatusBadge } from "./components";
import { moneyText, parseMoney } from "./format";
import { ApiError, request } from "./session";
import { display, localized } from "./workspace";

export type CourierTask = {
	status: string;
	assignee: string;
	cash_authorized: boolean;
};
export type CourierOption = { id: string; name: string };
export type CourierCash = {
	payment_id: string;
	amount_minor: string;
	name: string;
	settled: boolean;
};

export function useCourierAction(
	path: string,
	version: number,
	done: () => Promise<unknown>,
) {
	const sent = useRef({ body: "", key: "" });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<number>();
	async function act(action: string, reason: string, extra: object = {}) {
		const body = JSON.stringify({
			action,
			reason,
			expected_version: version,
			...extra,
		});
		if (body !== sent.current.body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(undefined);
		try {
			await request(path + "/actions", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			await done();
			return true;
		} catch (e) {
			const status = e instanceof ApiError ? e.status : 500;
			setError(status);
			if (status === 404) await done();
			return false;
		} finally {
			setBusy(false);
		}
	}
	return { act, busy, error };
}
function ErrorText({ error, ru }: { error?: number; ru: boolean }) {
	if (!error) return null;
	return (
		<p role="alert" className="m-0 type-small text-danger">
			{error === 404
				? ru
					? "Задание недоступно или передано другому курьеру."
					: "Vazifa sizga biriktirilmagan yoki o‘zgargan."
				: error === 403
					? ru
						? "Нет разрешения на это действие."
						: "Bu amal uchun ruxsat yo‘q."
					: error === 409
						? ru
							? "Условия или статус изменились. Обновите заказ и проверьте оплату."
							: "Holat yoki shart o‘zgargan. Buyurtmani yangilang, to‘lovni tekshiring."
						: ru
							? "Не удалось сохранить. Повторите."
							: "Saqlanmadi. Qayta urining."}
		</p>
	);
}
export function CourierPanel({
	path,
	version,
	status,
	task,
	options,
	cash,
	cashMethod,
	cashRequired,
	canFinance,
	editable,
	currency,
	ru,
	done,
}: {
	path: string;
	version: number;
	status: string;
	task?: CourierTask | null;
	options?: CourierOption[];
	cash?: CourierCash[];
	cashMethod: boolean;
	cashRequired: boolean;
	canFinance: boolean;
	editable: boolean;
	currency: string;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const { act, busy, error } = useCourierAction(path, version, done);
	const [select, setSelect] = useState(false);
	const [assignee, setAssignee] = useState(task?.assignee ?? "");
	const [authorized, setAuthorized] = useState(!!task?.cash_authorized);
	const [failure, setFailure] = useState(false);
	const [reason, setReason] = useState("");
	const [confirm, setConfirm] = useState<string>();
	const canAssign =
		editable &&
		status === "ready" &&
		(!task || ["assigned", "on_road"].includes(task.status));
	const action =
		task?.status === "assigned"
			? "dispatch"
			: task?.status === "on_road"
				? "deliver"
				: task?.status === "failed"
					? "returning"
					: "";
	const label =
		action === "dispatch"
			? ru
				? "Передано курьеру"
				: "Kuryerga berildi"
			: action === "deliver"
				? ru
					? "Вручено клиенту"
					: "Mijozga topshirildi"
				: ru
					? "Возвращается"
					: "Qaytmoqda";
	const name = options?.find((o) => o.id === task?.assignee)?.name;
	if (!task && !canAssign && !cash?.length) return null;
	return (
		<section className="grid gap-3 border-b border-divider pb-4">
			<h3 className="m-0 type-heading text-ink">
				{ru ? "Свой курьер" : "O‘z kuryerimiz"}
			</h3>
			{task && (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>
						{name ?? (ru ? "Назначен курьер" : "Kuryer biriktirilgan")}
					</span>
					<StatusBadge
						tone={
							task.status === "delivered"
								? "success"
								: task.status === "failed"
									? "danger"
									: "neutral"
						}
					>
						{localized(task.status, ru)}
					</StatusBadge>
				</div>
			)}
			{canAssign &&
				(!options?.length ? (
					<p className="m-0 type-small text-muted">
						{ru
							? "Нет активных курьеров. Добавьте сотрудника с ролью «Курьер»."
							: "Faol kuryer yo‘q. Xodimlar bo‘limida kuryer qo‘shing."}
					</p>
				) : select ? (
					<form
						className="grid gap-2"
						onSubmit={async (e) => {
							e.preventDefault();
							if (
								await act("assign", ru ? "Назначение" : "Biriktirish", {
									assignee,
									cash_authorized: cashMethod && canFinance && authorized,
								})
							)
								setSelect(false);
						}}
					>
						<label className="grid gap-1 type-small">
							{ru ? "Курьер" : "Kuryer"}
							<select
								required
								className={controlClass}
								value={assignee}
								onChange={(e) => setAssignee(e.target.value)}
							>
								<option value="">{ru ? "Выберите" : "Tanlang"}</option>
								{options.map((o) => (
									<option key={o.id} value={o.id}>
										{o.name}
									</option>
								))}
							</select>
						</label>
						{cashMethod && canFinance && (
							<label className="flex items-center gap-2 type-small">
								<input
									type="checkbox"
									checked={authorized}
									onChange={(e) => setAuthorized(e.target.checked)}
								/>
								{ru
									? "Разрешить принять наличные клиента"
									: "Mijozdan naqd pul olishga ruxsat berish"}
							</label>
						)}
						{cashRequired && (
							<p className="m-0 type-small text-muted">
								{canFinance
									? ru
										? "Разрешение обязательно, если заказ не оплачен."
										: "Naqd qoldiq uchun pul olish ruxsati zarur."
									: ru
										? "Попросите администратора с правом учёта денег назначить курьера."
										: "Naqd qoldiq bor. Kuryerni to‘lov vakolatli administrator biriktirishi kerak."}
							</p>
						)}
						<div className="flex flex-wrap gap-2">
							<Button
								type="submit"
								disabled={
									busy ||
									!assignee ||
									(cashRequired && (!canFinance || !authorized))
								}
							>
								{ru ? "Назначить" : "Biriktirish"}
							</Button>
							<Button
								type="button"
								variant="secondary"
								onClick={() => setSelect(false)}
							>
								{ru ? "Отмена" : "Bekor qilish"}
							</Button>
						</div>
					</form>
				) : (
					<Button variant="secondary" onClick={() => setSelect(true)}>
						{task
							? ru
								? "Сменить курьера"
								: "Kuryerni almashtirish"
							: ru
								? "Назначить курьера"
								: "Kuryerni biriktirish"}
					</Button>
				))}
			{editable &&
				task &&
				action &&
				!failure &&
				(confirm === action ? (
					<div className="grid gap-2">
						<p className="m-0 type-small">
							{action === "dispatch"
								? ru
									? "Подтвердите фактическую передачу. Товар спишется один раз."
									: "Mahsulotni haqiqatan kuryerga berdingizmi? Ombordan bir marta chiqadi."
								: label + "?"}
						</p>
						<div className="flex flex-wrap gap-2">
							<Button
								disabled={busy}
								onClick={async () => {
									if (await act(action, label)) setConfirm(undefined);
								}}
							>
								{ru ? "Подтвердить" : "Tasdiqlash"}
							</Button>
							<Button variant="secondary" onClick={() => setConfirm(undefined)}>
								{ru ? "Назад" : "Orqaga"}
							</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-wrap gap-2">
						<Button disabled={busy} onClick={() => setConfirm(action)}>
							{label}
						</Button>
						{task.status === "on_road" && (
							<Button variant="secondary" onClick={() => setFailure(true)}>
								{ru ? "Не доставлено" : "Yetkazilmadi"}
							</Button>
						)}
					</div>
				))}
			{failure && (
				<form
					className="grid gap-2"
					onSubmit={async (e) => {
						e.preventDefault();
						if (await act("fail", reason.trim())) setFailure(false);
					}}
				>
					<label className="grid gap-1 type-small">
						{ru ? "Причина" : "Sababi"}
						<input
							required
							className={controlClass}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
							maxLength={200}
						/>
					</label>
					<Button disabled={busy || !reason.trim()} type="submit">
						{ru ? "Подтвердить" : "Tasdiqlash"}
					</Button>
					<Button
						type="button"
						variant="secondary"
						onClick={() => setFailure(false)}
					>
						{ru ? "Назад" : "Orqaga"}
					</Button>
				</form>
			)}
			{task?.status === "returning" && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Товар вернётся в остаток только после фактического приёма и проверки на складе."
						: "Tovar omborda qabul qilinib tekshirilgachgina sotuvga qaytadi."}
				</p>
			)}
			{!!cash?.length && (
				<div className="grid gap-2">
					<h4 className="m-0 font-semibold">
						{ru ? "Наличные у курьера" : "Kuryerdagi naqd pul"}
					</h4>
					{cash.map((c) => (
						<div
							key={c.payment_id}
							className="grid gap-1 rounded-md border border-divider p-2"
						>
							<span>
								{c.name} ·{" "}
								{display(c.amount_minor, "amount_minor", currency, ru)}
							</span>
							{c.settled ? (
								<span className="type-small text-muted">
									{ru ? "Принято в кассу" : "Kassaga qabul qilingan"}
								</span>
							) : confirm === c.payment_id ? (
								<div className="grid gap-2">
									<p className="m-0 type-small">
										{ru
											? "Подтвердите фактический приём наличных. Повторного дохода не будет."
											: "Pul kassaga haqiqatan tushdimi? Takroriy kirim yozilmaydi."}
									</p>
									<Button
										disabled={busy}
										onClick={() =>
											void act(
												"settle_cash",
												ru ? "Принято в кассу" : "Kassaga qabul qilindi",
												{ payment_id: c.payment_id },
											)
										}
									>
										{ru ? "Подтвердить" : "Tasdiqlash"}
									</Button>
									<Button
										variant="secondary"
										onClick={() => setConfirm(undefined)}
									>
										{ru ? "Назад" : "Orqaga"}
									</Button>
								</div>
							) : (
								<Button
									variant="secondary"
									onClick={() => setConfirm(c.payment_id)}
								>
									{ru ? "Принять в кассу" : "Kassaga qabul qilish"}
								</Button>
							)}
						</div>
					))}
				</div>
			)}
			<ErrorText error={error} ru={ru} />
		</section>
	);
}

export function CourierSelfActions({
	path,
	version,
	task,
	due,
	currency,
	ru,
	done,
}: {
	path: string;
	version: number;
	task: CourierTask;
	due?: string;
	currency?: string;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const { act, busy, error } = useCourierAction(path, version, done);
	const [failure, setFailure] = useState(false);
	const [reason, setReason] = useState("");
	const [confirm, setConfirm] = useState<string>();
	const money = Number(due ?? "0");
	const [amount, setAmount] = useState(() =>
		money > 0 && Number.isSafeInteger(money) ? moneyText(String(money)) : "",
	);
	const minor = Number(parseMoney(amount) ?? "0");
	const valid = minor > 0 && Number.isSafeInteger(minor) && minor <= money;
	const action =
		task.status === "on_road"
			? "deliver"
			: task.status === "failed"
				? "returning"
				: task.status === "delivered" &&
						task.cash_authorized &&
						money > 0 &&
						Number.isSafeInteger(money)
					? "collect_cash"
					: "";
	const label =
		action === "deliver"
			? ru
				? "Вручено клиенту"
				: "Mijozga topshirildi"
			: action === "returning"
				? ru
					? "Возвращаю товар"
					: "Tovar qaytmoqda"
				: ru
					? "Получены наличные"
					: "Naqd pul olindi";
	return (
		<div className="grid gap-3">
			<StatusBadge tone={task.status === "delivered" ? "success" : "neutral"}>
				{localized(task.status, ru)}
			</StatusBadge>
			{task.cash_authorized &&
				money > 0 &&
				["assigned", "on_road"].includes(task.status) && (
					<div className="grid gap-1">
						<span className="type-small text-muted">
							{ru ? "Получить наличными" : "Olinadigan naqd pul"}
						</span>
						<strong>{display(due, "amount_minor", currency, ru)}</strong>
					</div>
				)}
			{task.status === "assigned" && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Ожидайте передачи товара продавцом."
						: "Sotuvchi mahsulotni topshirishini kuting."}
				</p>
			)}
			{action && !failure && (
				<>
					{confirm === action ? (
						<>
							<p className="m-0 type-small">
								{label}
								{action === "collect_cash"
									? " · " + display(due, "amount_minor", currency, ru)
									: ""}
								?
							</p>
							{action === "collect_cash" && (
								<label className="grid gap-1 type-small">
									{ru
										? "Фактически получено, сум"
										: "Haqiqatan olingan summa, so‘m"}
									<input
										className={controlClass}
										inputMode="decimal"
										value={amount}
										onChange={(e) => setAmount(e.target.value)}
									/>
									{!valid && (
										<span className="text-danger">
											{ru
												? "Введите сумму не больше остатка."
												: "Qoldiqdan oshmagan summani kiriting."}
										</span>
									)}
								</label>
							)}
							<Button
								disabled={busy || (action === "collect_cash" && !valid)}
								onClick={() =>
									void act(
										action,
										label,
										action === "collect_cash" ? { amount_minor: minor } : {},
									)
								}
							>
								{ru ? "Подтвердить" : "Tasdiqlash"}
							</Button>
							<Button variant="secondary" onClick={() => setConfirm(undefined)}>
								{ru ? "Назад" : "Orqaga"}
							</Button>
						</>
					) : (
						<>
							<Button onClick={() => setConfirm(action)} disabled={busy}>
								{label}
								{action === "collect_cash"
									? " · " + display(due, "amount_minor", currency, ru)
									: ""}
							</Button>
							{task.status === "on_road" && (
								<Button variant="secondary" onClick={() => setFailure(true)}>
									{ru ? "Не доставлено" : "Yetkazilmadi"}
								</Button>
							)}
						</>
					)}
				</>
			)}
			{failure && (
				<form
					className="grid gap-2"
					onSubmit={async (e) => {
						e.preventDefault();
						if (await act("fail", reason.trim())) setFailure(false);
					}}
				>
					<label className="grid gap-1 type-small">
						{ru ? "Причина" : "Sababi"}
						<input
							className={controlClass}
							required
							value={reason}
							onChange={(e) => setReason(e.target.value)}
							maxLength={200}
						/>
					</label>
					<Button type="submit" disabled={busy || !reason.trim()}>
						{ru ? "Подтвердить" : "Tasdiqlash"}
					</Button>
					<Button
						type="button"
						variant="secondary"
						onClick={() => setFailure(false)}
					>
						{ru ? "Назад" : "Orqaga"}
					</Button>
				</form>
			)}
			<ErrorText error={error} ru={ru} />
		</div>
	);
}
