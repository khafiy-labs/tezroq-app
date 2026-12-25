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

type Text = [uz: string, ru: string];
/** The button, the question before the action, and what the history of the order keeps. */
const moves: Record<string, { button: Text; question: Text; done: Text }> = {
	dispatch: {
		button: ["Kuryerga berildi deb belgilash", "Отметить передачу курьеру"],
		question: [
			"Mahsulotni kuryerga berdingizmi? U ombordan bir marta chiqadi.",
			"Вы передали товар курьеру? Он спишется со склада один раз.",
		],
		done: ["Kuryerga berildi", "Передано курьеру"],
	},
	deliver: {
		button: ["Yetkazilganini belgilash", "Отметить доставку"],
		question: ["Mijoz buyurtmani oldimi?", "Клиент получил заказ?"],
		done: ["Mijozga topshirildi", "Вручено клиенту"],
	},
	returning: {
		button: ["Do‘konga qaytishini belgilash", "Отметить возврат в магазин"],
		question: [
			"Mahsulot do‘konga qaytyaptimi?",
			"Товар возвращается в магазин?",
		],
		done: ["Do‘konga qaytmoqda", "Возвращается в магазин"],
	},
	collect_cash: {
		button: ["Olingan naqd pulni yozish", "Записать полученные наличные"],
		question: [
			"Mijozdan qancha naqd pul oldingiz?",
			"Сколько наличных вы получили от клиента?",
		],
		done: ["Naqd pul olindi", "Получены наличные"],
	},
};
const failLabel: Text = [
	"Yetkazilmaganini belgilash",
	"Отметить, что не доставлен",
];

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
	const i = ru ? 1 : 0;
	const move = moves[action];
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
										? "Заказ ещё не оплачен, поэтому это разрешение обязательно."
										: "Buyurtma hali to‘lanmagan, shuning uchun bu ruxsat kerak."
									: ru
										? "Заказ ещё не оплачен. Курьера назначит сотрудник, который ведёт учёт денег."
										: "Buyurtma hali to‘lanmagan. Kuryerni pul hisobini yuritadigan xodim biriktiradi."}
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
								{ru ? "Закрыть" : "Yopish"}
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
						<p className="m-0 type-small">{move.question[i]}</p>
						<div className="flex flex-wrap gap-2">
							<Button
								disabled={busy}
								onClick={async () => {
									if (await act(action, move.done[i])) setConfirm(undefined);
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
							{move.button[i]}
						</Button>
						{task.status === "on_road" && (
							<Button variant="secondary" onClick={() => setFailure(true)}>
								{failLabel[i]}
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
						: "Mahsulot omborda qabul qilinib tekshirilgach sotuvga qaytadi."}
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
											? "Вы получили эти деньги от курьера? Второе поступление не запишется."
											: "Bu pulni kuryerdan oldingizmi? Kirim ikkinchi marta yozilmaydi."}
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
	const i = ru ? 1 : 0;
	const move = moves[action];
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
						? "Магазин ещё не передал вам товар."
						: "Do‘kon mahsulotni hali sizga bermadi."}
				</p>
			)}
			{action && !failure && (
				<>
					{confirm === action ? (
						<>
							<p className="m-0 type-small">
								{move.question[i]}
								{action === "collect_cash" && (
									<strong className="block">
										{ru ? "Нужно получить: " : "Olish kerak: "}
										{display(due, "amount_minor", currency, ru)}
									</strong>
								)}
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
												? "Введите сумму не больше той, что нужно получить."
												: "Olish kerak bo‘lgan summadan oshirmang."}
										</span>
									)}
								</label>
							)}
							<Button
								disabled={busy || (action === "collect_cash" && !valid)}
								onClick={() =>
									void act(
										action,
										move.done[i],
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
								{move.button[i]}
								{action === "collect_cash"
									? " · " + display(due, "amount_minor", currency, ru)
									: ""}
							</Button>
							{task.status === "on_road" && (
								<Button variant="secondary" onClick={() => setFailure(true)}>
									{failLabel[i]}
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
