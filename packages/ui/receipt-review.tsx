import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "./button";
import { controlClass } from "./components";
import { formatMoney, moneyText, orderNumber, parseMoney } from "./format";
import { ApiError, request } from "./session";

type Row = {
	attempt_id: string;
	order_id: string;
	order_number?: number;
	customer: string;
	amount_minor: string;
	currency: string;
	submitted_at: string;
	review_due_at?: string | null;
	review_overdue_at?: string | null;
	total_minor: string;
	advance_minor: string;
	due_minor: string;
	order_status: string;
};
type Queue = { items: Row[]; pending: number };
type Result = {
	attempt_id: string;
	status: "accepted" | "rejected";
	stock_review: boolean;
	retry_until?: string | null;
	no_money_confirmed?: boolean;
};
const msg = (ru: boolean, uz: string, rus: string) => (ru ? rus : uz);

export function ReceiptQueue({ store, ru }: { store: string; ru: boolean }) {
	const client = useQueryClient();
	const path = "stores/" + encodeURIComponent(store) + "/payment-receipts";
	const [notice, setNotice] = useState("");
	const selected =
		new URLSearchParams(location.search).get("receipt_order") ?? "";
	const list = useQuery({
		queryKey: ["receipt-queue", store],
		queryFn: ({ signal }) =>
			request<Queue>(path, { signal, cache: "no-store" }),
		retry: false,
		gcTime: 0,
		refetchInterval: 30_000,
	});
	async function done(result: Result) {
		setNotice(
			result.stock_review
				? msg(
						ru,
						"To‘lov yozildi. Mahsulot qoldig‘ini tekshiring.",
						"Оплата записана. Проверьте остаток товара.",
					)
				: result.status === "accepted"
					? msg(
							ru,
							"To‘lov yozildi. Buyurtma holatini tekshiring.",
							"Оплата записана. Проверьте статус заказа.",
						)
					: msg(
							ru,
							result.retry_until
								? "Chek rad etildi. Mijozga yangi chek yuborish uchun vaqt berildi."
								: "Chek rad etildi. Mijoz yangi chek yuborishi uchun avval pul kelmaganini tekshirish kerak.",
							result.retry_until
								? "Чек отклонён. Клиенту дано время отправить новый чек."
								: "Чек отклонён. Чтобы клиент отправил новый чек, сначала проверьте, что деньги не поступили.",
						),
		);
		await Promise.all([
			list.refetch(),
			client.invalidateQueries({ queryKey: ["transactions"] }),
			client.invalidateQueries({ queryKey: ["orders"] }),
		]);
	}
	return (
		<section className="grid gap-3 rounded-md border border-divider bg-panel p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="m-0 type-heading">
					{msg(ru, "Tekshirilayotgan cheklar", "Чеки на проверке")}
					{list.data && Number.isInteger(list.data.pending)
						? " · " + list.data.pending
						: ""}
				</h2>
				<Button
					variant="secondary"
					size="sm"
					disabled={list.isFetching}
					onClick={() => void list.refetch()}
				>
					{msg(ru, "Yangilash", "Обновить")}
				</Button>
			</div>
			{notice && (
				<output className="m-0 rounded-sm bg-neutral-soft p-3 text-ink">
					{notice}
				</output>
			)}
			{list.isError ? (
				<p role="alert" className="m-0 text-danger">
					{msg(ru, "Cheklar yuklanmadi.", "Не удалось загрузить чеки.")}
				</p>
			) : list.isPending ? (
				<p className="m-0 text-muted">{msg(ru, "Yuklanmoqda…", "Загрузка…")}</p>
			) : !Array.isArray(list.data.items) ? (
				<p role="alert" className="m-0 text-danger">
					{msg(ru, "Cheklar yuklanmadi.", "Не удалось загрузить чеки.")}
				</p>
			) : list.data.items.length === 0 ? (
				<p className="m-0 text-muted">
					{msg(ru, "Tekshirish uchun chek yo‘q.", "Нет чеков на проверке.")}
				</p>
			) : (
				<div className="grid gap-2">
					{[...list.data.items]
						.sort(
							(a, b) =>
								Number(b.order_id === selected) -
								Number(a.order_id === selected),
						)
						.map((row) => (
							<ReceiptRow
								key={row.attempt_id}
								row={row}
								selected={row.order_id === selected}
								path={path}
								ru={ru}
								done={done}
							/>
						))}
				</div>
			)}
			{list.data && list.data.pending > 50 && (
				<p className="m-0 type-small text-muted">
					{msg(
						ru,
						"Birinchi 50 ta eski chek ko‘rsatiladi.",
						"Показаны первые 50 чеков.",
					)}
				</p>
			)}
		</section>
	);
}

function ReceiptRow({
	row,
	selected,
	path,
	ru,
	done,
}: {
	row: Row;
	selected: boolean;
	path: string;
	ru: boolean;
	done: (result: Result) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [image, setImage] = useState<{ url: string; preview_url: string }>();
	const [previewError, setPreviewError] = useState(false);
	const [confirmed, setConfirmed] = useState(false);
	const [decision, setDecision] = useState<"accepted" | "rejected">("accepted");
	const [reference, setReference] = useState("");
	const [actual, setActual] = useState(moneyText(row.amount_minor));
	const [reason, setReason] = useState("");
	const [noMoney, setNoMoney] = useState(false);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const lock = useRef(false);
	const endpoint = path + "/" + encodeURIComponent(row.attempt_id);
	const money = (minor: string) =>
		row.currency === "UZS"
			? formatMoney({ amount_minor: minor, currency: "UZS" }, ru ? "ru" : "uz")
			: minor + " " + row.currency;
	const conflict =
		row.amount_minor !== row.due_minor ||
		["cancelled", "completed"].includes(row.order_status);
	const actualMinor = parseMoney(actual);
	const actualValid = !!actualMinor && BigInt(actualMinor) > 0n;
	const actualDiff = actualValid && actualMinor !== row.amount_minor;
	async function preview() {
		setOpen(true);
		setPreviewError(false);
		setImage(undefined);
		setConfirmed(false);
		try {
			setImage(await request(endpoint + "/image", { cache: "no-store" }));
		} catch {
			setPreviewError(true);
		}
	}
	async function review() {
		if (
			lock.current ||
			(decision === "accepted" &&
				(!confirmed || !image || !reference.trim() || !actualValid)) ||
			(decision === "rejected" && !reason.trim())
		)
			return;
		lock.current = true;
		setBusy(true);
		setError("");
		try {
			const result = await request<Result>(endpoint + "/review", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					decision,
					reference: decision === "accepted" ? reference.trim() : "",
					reason: decision === "rejected" ? reason.trim() : "",
					...(decision === "accepted" && actualValid
						? { received_minor: actualMinor }
						: {}),
					...(decision === "rejected" && noMoney
						? { no_money_confirmed: true }
						: {}),
				}),
			});
			await done(result);
		} catch (e) {
			setError(
				e instanceof ApiError && e.status === 409
					? msg(
							ru,
							"To‘lov yozilmadi. Bu chek yoki o‘tkazma raqami avval yozilgan, yoxud summa yoki buyurtma holati o‘zgargan. Ro‘yxatni yangilang.",
							"Не записано. Этот чек или номер перевода уже есть, либо изменились сумма или статус заказа. Обновите список.",
						)
					: msg(
							ru,
							"Amal saqlanmadi. Qayta urining.",
							"Не удалось сохранить. Повторите.",
						),
			);
		} finally {
			lock.current = false;
			setBusy(false);
		}
	}
	return (
		<article
			className={
				"grid gap-3 rounded-md border p-3 " +
				(selected ? "border-link bg-accent-soft" : "border-divider")
			}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="min-w-0">
					<strong className="block">
						{msg(ru, "Buyurtma", "Заказ")}{" "}
						{orderNumber(row.order_number, row.order_id)}
					</strong>
					<span className="type-small text-muted">
						{row.customer || msg(ru, "Mijoz", "Клиент")} ·{" "}
						{new Date(row.submitted_at).toLocaleString(ru ? "ru-RU" : "uz-UZ")}
					</span>
				</div>
				{row.review_due_at && (
					<span
						className={
							row.review_overdue_at
								? "type-small text-danger font-semibold"
								: "type-small text-muted"
						}
					>
						{row.review_overdue_at
							? msg(ru, "Tekshiruv kechikdi", "Проверка просрочена")
							: msg(ru, "Tekshirish muddati", "Срок проверки")}{" "}
						·{" "}
						{new Date(row.review_due_at).toLocaleString(ru ? "ru-RU" : "uz-UZ")}
					</span>
				)}
				<strong className="tabular-nums">{money(row.amount_minor)}</strong>
				<Button
					variant="secondary"
					size="sm"
					onClick={() => {
						if (open) {
							setOpen(false);
							setImage(undefined);
						} else void preview();
					}}
				>
					{open
						? msg(ru, "Yopish", "Закрыть")
						: msg(ru, "Chekni ko‘rish", "Посмотреть чек")}
				</Button>
			</div>
			{open && (
				<div className="grid gap-3 border-t border-divider pt-3">
					<div className="grid gap-1 type-small text-muted sm:grid-cols-3">
						<span>
							{msg(ru, "Jami", "Итого")}: {money(row.total_minor)}
						</span>
						<span>
							{msg(ru, "Oldindan to‘lov", "Предоплата")}:{" "}
							{money(row.advance_minor)}
						</span>
						<span>
							{msg(ru, "Hozir to‘lanadi", "К оплате сейчас")}:{" "}
							{money(row.due_minor)}
						</span>
					</div>
					{image && !previewError ? (
						<a
							href={image.url}
							target="_blank"
							rel="noreferrer"
							className="block w-fit"
						>
							<img
								src={image.preview_url}
								referrerPolicy="no-referrer"
								onError={() => {
									setPreviewError(true);
									setConfirmed(false);
								}}
								alt={msg(ru, "Mijoz yuborgan chek", "Чек клиента")}
								className="max-h-72 max-w-full rounded-sm border border-divider object-contain"
							/>
						</a>
					) : (
						<p className="m-0 text-muted">
							{previewError
								? msg(ru, "Rasm ochilmadi.", "Изображение недоступно.")
								: msg(ru, "Rasm yuklanmoqda…", "Загрузка изображения…")}
						</p>
					)}
					<Button
						variant="secondary"
						size="sm"
						className="w-fit"
						onClick={() => void preview()}
					>
						{msg(ru, "Chek havolasini yangilash", "Обновить ссылку на чек")}
					</Button>
					{conflict && (
						<p role="alert" className="m-0 text-danger">
							{msg(
								ru,
								"Summa yoki buyurtma holati o‘zgargan. Faqat bankka haqiqatan kelgan pulni yozing. Yopilgan buyurtma qayta ochilmaydi.",
								"Сумма или статус изменились. Запишите только деньги, которые действительно поступили. Закрытый заказ не откроется.",
							)}
						</p>
					)}
					<div className="flex gap-2">
						<Button
							variant={decision === "accepted" ? "primary" : "secondary"}
							size="sm"
							onClick={() => setDecision("accepted")}
							disabled={busy}
						>
							{msg(ru, "Tasdiqlash", "Подтвердить")}
						</Button>
						<Button
							variant={decision === "rejected" ? "primary" : "secondary"}
							size="sm"
							onClick={() => setDecision("rejected")}
							disabled={busy}
						>
							{msg(ru, "Rad etish", "Отклонить")}
						</Button>
					</div>
					{decision === "accepted" ? (
						<>
							<label className="grid gap-1 type-small">
								{msg(
									ru,
									"Bank o‘tkazmasi raqami",
									"Номер банковского перевода",
								)}
								<input
									className={controlClass}
									value={reference}
									onChange={(e) => {
										setReference(e.target.value);
										setConfirmed(false);
									}}
									maxLength={128}
									disabled={busy}
									required
								/>
							</label>
							<label className="grid gap-1 type-small">
								{msg(
									ru,
									"Bankka haqiqatan kelgan summa (so‘m)",
									"Сумма, которая поступила на счёт (сум)",
								)}
								<input
									className={controlClass}
									inputMode="decimal"
									value={actual}
									disabled={busy}
									onChange={(e) => {
										setActual(e.target.value);
										setConfirmed(false);
									}}
									required
								/>
							</label>
							{(actualDiff || conflict) && (
								<p className="m-0 type-small text-muted">
									{msg(
										ru,
										"Siz yozgan summa hisoblanadi. Kam yoki ortiqcha to‘langani alohida ko‘rinadi.",
										"Будет учтена введённая сумма. Недоплата или переплата будет показана отдельно.",
									)}
								</p>
							)}
							<label className="flex items-start gap-2 type-small">
								<input
									type="checkbox"
									checked={confirmed}
									onChange={(e) => setConfirmed(e.target.checked)}
									disabled={busy || !image || previewError || !actualValid}
								/>
								{msg(
									ru,
									"Bank hisobini tekshirdim: aynan shu summa kelgan.",
									"Счёт проверен: поступила именно эта сумма.",
								)}
							</label>
						</>
					) : (
						<label className="grid gap-1 type-small">
							{msg(ru, "Rad etish sababi", "Причина отклонения")}
							<textarea
								className={controlClass}
								value={reason}
								onChange={(e) => setReason(e.target.value)}
								maxLength={500}
								disabled={busy}
								required
							/>
						</label>
					)}
					{decision === "rejected" && (
						<label className="flex items-start gap-2 type-small">
							<input
								type="checkbox"
								checked={noMoney}
								onChange={(e) => setNoMoney(e.target.checked)}
								disabled={busy}
							/>
							<span>
								{msg(
									ru,
									"Bank hisobini tekshirdim: bu chek bo‘yicha pul kelmagan. Chek birinchi marta rad etilsa, mijozga yangi chek yuborish uchun vaqt beriladi.",
									"Счёт проверен: деньги по этому чеку не поступили. После первого отказа клиент получит время на новый чек.",
								)}
							</span>
						</label>
					)}
					{error && (
						<p role="alert" className="m-0 text-danger">
							{error}
						</p>
					)}
					<Button
						className="w-fit"
						disabled={
							busy ||
							(decision === "accepted"
								? !confirmed ||
									!reference.trim() ||
									!image ||
									previewError ||
									!actualValid
								: !reason.trim())
						}
						onClick={() => void review()}
					>
						{decision === "accepted"
							? msg(ru, "To‘lovni yozish", "Записать оплату")
							: msg(ru, "Chekni rad etish", "Отклонить чек")}
					</Button>
				</div>
			)}
		</article>
	);
}
