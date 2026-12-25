import {
	Banknote,
	Copy,
	CopyCheck,
	CreditCard,
	Hourglass,
	ImagePlus,
	imageTypes,
	Trash2,
} from "@tezroq/ui/buyer-controls";
import { formatSize } from "@tezroq/ui/format";
import { shrinkImage } from "@tezroq/ui/image-shrink";
import { PhotoViewer } from "@tezroq/ui/photo-viewer";
import { BottomBar } from "@tezroq/ui/shop-shell";
import { Action } from "@tezroq/ui/storefront";
import { haptic } from "@tezroq/ui/telegram";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
	asError,
	type BuyerError,
	type OrderPayment,
	type PaymentAttempt,
	type PaymentDetails,
	type PaymentOption,
	receiptLinks,
	sendReceipt,
	startPayment,
} from "./buyer";
import { problemText } from "./problems";
import { amount, heading, money, panel, row, shortTime } from "./purchase";

export const methodName = (method: string, ru: boolean) =>
	method === "transfer"
		? ru
			? "Перевод на карту или счёт"
			: "Karta yoki hisobga o‘tkazma"
		: method === "click"
			? "CLICK"
			: ru
				? "Наличными"
				: "Naqd pul";

const states: Record<
	OrderPayment["status"],
	[tone: "warning" | "success" | "danger" | "muted", uz: string, ru: string]
> = {
	unpaid: ["warning", "To‘lanmagan", "Не оплачен"],
	pending_review: ["warning", "Chek tekshirilmoqda", "Чек проверяется"],
	partial: ["warning", "Qisman to‘langan", "Оплачен частично"],
	paid: ["success", "To‘langan", "Оплачен"],
	rejected: ["danger", "Chek qabul qilinmadi", "Чек не принят"],
	refunded: ["muted", "Pul qaytarilgan", "Деньги возвращены"],
};
/** Short payment state of a transfer order. Cash orders have none. */
export function paymentChip(
	payment: Pick<OrderPayment, "method" | "status"> | undefined,
	order: string,
	ru: boolean,
) {
	if (payment?.method !== "transfer") return;
	const settled = payment.status === "paid" || payment.status === "refunded";
	if (order === "cancelled" && !settled) return;
	const [tone, uz, russian] = states[payment.status];
	return { tone, text: ru ? russian : uz };
}

const note = "m-0 text-[15px]/5.5 text-muted";

/** Methods that the store takes for this order. One method shows without a choice. */
export function MethodPicker({
	methods,
	value,
	total,
	locked,
	ru,
	onChange,
}: {
	methods: PaymentOption[];
	/** Undefined until the buyer selects one of several methods. */
	value?: PaymentOption;
	total: bigint;
	/** The order may exist already, so its content must not change. */
	locked: boolean;
	ru: boolean;
	onChange: (option: string) => void;
}) {
	const title = useId();
	const due = BigInt(value?.due_minor ?? "0");
	const name = (choice: PaymentOption) => {
		const Icon = choice.type === "cash" ? Banknote : CreditCard;
		return (
			<>
				<Icon aria-hidden="true" size={24} strokeWidth={1.75} />
				<span className="min-w-0 flex-1 font-medium">
					{methodName(choice.type, ru)}
				</span>
			</>
		);
	};
	return (
		<section className={panel + " gap-3"}>
			<h2 id={title} className={heading}>
				{ru ? "Способ оплаты" : "To‘lov usuli"}
			</h2>
			{methods.length === 1 ? (
				<div className="flex min-h-(--size-tap) items-center gap-3">
					{name(methods[0])}
				</div>
			) : (
				<div role="radiogroup" aria-labelledby={title} className="grid">
					{methods.map((choice) => (
						<label
							key={choice.option_id}
							className="flex min-h-13 cursor-pointer items-center gap-3 border-b border-divider py-2 last:border-b-0 has-disabled:cursor-default"
						>
							<input
								type="radio"
								name="payment"
								value={choice.option_id}
								checked={choice.option_id === value?.option_id}
								disabled={locked}
								className="peer sr-only"
								onChange={() => onChange(choice.option_id)}
							/>
							<span
								aria-hidden="true"
								className="size-6 shrink-0 rounded-full border-2 border-border peer-checked:border-8 peer-checked:border-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
							/>
							{name(choice)}
						</label>
					))}
				</div>
			)}
			{value?.type === "transfer" && value.details && (
				<Details details={value.details} ru={ru} />
			)}
			{value?.instruction && (
				<p className="m-0 whitespace-pre-wrap">{value.instruction}</p>
			)}
			{value && (
				<div className="grid gap-2 border-t border-divider pt-3">
					<div className={row + " font-semibold"}>
						{value.type === "transfer"
							? ru
								? "Перевести после заказа"
								: "Buyurtmadan keyin o‘tkazasiz"
							: due > 0n
								? ru
									? "Предоплата"
									: "Oldindan to‘lov"
								: ru
									? "К оплате при получении"
									: "Olganda to‘laysiz"}
						<span className={amount}>{money(due > 0n ? due : total, ru)}</span>
					</div>
					{due > 0n && due < total && (
						<div className={row + " text-muted"}>
							{ru ? "К оплате позже" : "Keyin to‘lanadi"}
							<span className={amount}>{money(total - due, ru)}</span>
						</div>
					)}
				</div>
			)}
			{value?.type === "transfer" && (
				<p className={note}>
					{ru
						? "Полный номер откроется после заказа. Затем вы отправите фото чека."
						: "To‘liq raqam buyurtmadan keyin ochiladi. So‘ng chek rasmini yuborasiz."}
				</p>
			)}
		</section>
	);
}

/** Copies in browsers of messengers that block the clipboard too. */
async function copyText(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const area = document.createElement("textarea");
		area.value = text;
		area.readOnly = true;
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.append(area);
		area.select();
		const done = document.execCommand("copy");
		area.remove();
		return done;
	}
}

function Fact({
	name,
	copy,
	ru,
	children,
}: {
	name: string;
	/** Text for the clipboard. */
	copy?: string;
	ru: boolean;
	children: ReactNode;
}) {
	const [state, setState] = useState<"copied" | "failed">();
	useEffect(() => {
		if (!state) return;
		const timer = setTimeout(() => setState(undefined), 2500);
		return () => clearTimeout(timer);
	}, [state]);
	const Icon = state === "copied" ? CopyCheck : Copy;
	return (
		<div className="flex items-center justify-between gap-3">
			<div className="min-w-0">
				<div className="text-sm text-muted">{name}</div>
				<div className="font-semibold tabular-nums">{children}</div>
			</div>
			{copy && (
				<button
					type="button"
					aria-label={(ru ? "Скопировать: " : "Nusxalash: ") + name}
					className="flex min-h-(--size-tap) shrink-0 cursor-pointer items-center gap-2 rounded-[14px] bg-panel-sunken px-3.5 text-[15px] font-semibold"
					onClick={async () => {
						const done = await copyText(copy);
						if (done) haptic.success();
						setState(done ? "copied" : "failed");
					}}
				>
					<Icon aria-hidden="true" size={18} />
					{/* A narrow phone needs the place for the whole card number. */}
					<span aria-live="polite" className="max-[420px]:sr-only">
						{state === "copied"
							? ru
								? "Скопировано"
								: "Nusxalandi"
							: state === "failed"
								? ru
									? "Не скопировано"
									: "Nusxalanmadi"
								: ru
									? "Копировать"
									: "Nusxalash"}
					</span>
				</button>
			)}
		</div>
	);
}

function Details({ details: d, ru }: { details: PaymentDetails; ru: boolean }) {
	return (
		<div className="grid gap-3">
			<Fact
				ru={ru}
				copy={d.account}
				name={
					d.kind === "card"
						? ru
							? "Номер карты"
							: "Karta raqami"
						: ru
							? "Номер счёта"
							: "Hisob raqami"
				}
			>
				{d.account?.replace(/(.{4})(?=.)/g, "$1 ") ?? d.account_mask}
			</Fact>
			<Fact ru={ru} name={ru ? "Получатель" : "Pul oluvchi"}>
				{d.holder}
			</Fact>
			{d.bank && (
				<Fact ru={ru} name={ru ? "Банк" : "Bank"}>
					{d.bank}
				</Fact>
			)}
			{d.bank_code && (
				<Fact ru={ru} name={ru ? "МФО" : "MFO"} copy={d.account && d.bank_code}>
					{d.bank_code}
				</Fact>
			)}
		</div>
	);
}

const maxBytes = 10 * 1024 * 1024;
type Picked = { file: File; url: string };

/** The transfer of an own order: where to pay, the receipt and its state. */
export function TransferPayment({
	slug,
	order,
	status,
	total,
	payment,
	ru,
	reload,
	onSent,
}: {
	slug: string;
	order: string;
	/** Status of the order. */
	status: string;
	total: bigint;
	payment: OrderPayment;
	ru: boolean;
	/** Reads the order again. */
	reload: () => Promise<unknown>;
	/** The server has the receipt. */
	onSent: (attempt: PaymentAttempt) => void;
}) {
	const [picked, setPicked] = useState<Picked>();
	const [wrong, setWrong] = useState("");
	const [error, setError] = useState<BuyerError>();
	const [busy, setBusy] = useState(false);
	const [shown, setShown] = useState("");
	const sending = useRef(false);
	const input = useRef<HTMLInputElement>(null);
	// A repeat after a lost answer uses the same key.
	const key = useRef("");
	const due = BigInt(payment.due_minor);
	const paid = BigInt(payment.paid_minor);
	const rest = total - paid;
	const chip = paymentChip(payment, status, ru);
	const [now, setNow] = useState(Date.now);
	const deadline = payment.retry_until ?? payment.payment_deadline;
	useEffect(() => {
		if (!deadline || payment.status === "pending_review") return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [deadline, payment.status]);
	const expired =
		!!payment.payment_expired ||
		(!!payment.retry_until &&
			payment.status !== "pending_review" &&
			payment.status !== "paid" &&
			new Date(payment.retry_until).getTime() <= now) ||
		(!!payment.payment_deadline &&
			status === "pending" &&
			payment.status !== "pending_review" &&
			paid === 0n &&
			new Date(payment.payment_deadline).getTime() <= now);
	const seconds = Math.max(
		0,
		Math.ceil(((deadline ? new Date(deadline).getTime() : now) - now) / 1000),
	);
	const countdown =
		seconds >= 3600
			? `${Math.floor(seconds / 3600)} ${ru ? "ч" : "soat"} ${Math.floor((seconds % 3600) / 60)} ${ru ? "мин" : "daq"}`
			: Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
	const open =
		due > 0n &&
		!!payment.details?.account &&
		payment.status !== "pending_review" &&
		!expired &&
		!payment.retry_blocked;
	useEffect(
		() => () => {
			if (picked) URL.revokeObjectURL(picked.url);
		},
		[picked],
	);
	// A refresh can bring the result of a sent receipt whose answer was lost.
	const waiting = payment.status === "pending_review";
	useEffect(() => {
		if (!waiting) return;
		setPicked(undefined);
		setWrong("");
		setError(undefined);
		key.current = "";
	}, [waiting]);
	if (!chip) return null;

	function pick(file?: File) {
		setError(undefined);
		setWrong("");
		if (!file) return;
		if (!imageTypes.includes(file.type))
			return setWrong(
				ru
					? "Подходит только фото в формате JPG, PNG или WebP."
					: "Faqat JPG, PNG yoki WebP rasm mos keladi.",
			);
		if (file.size > maxBytes)
			return setWrong(
				ru
					? `Фото занимает ${formatSize(file.size, "ru")}. Можно не больше 10 МБ.`
					: `Rasm hajmi ${formatSize(file.size)}. 10 MB dan oshmasin.`,
			);
		setPicked({ file, url: URL.createObjectURL(file) });
	}
	async function submit() {
		// A second tap can come before the button is disabled.
		if (!picked || sending.current || expired || payment.retry_blocked) return;
		sending.current = true;
		setBusy(true);
		setWrong("");
		setError(undefined);
		try {
			key.current ||= crypto.randomUUID();
			const attempt = await startPayment(slug, order, key.current);
			// The buyer paid the amount on the screen, so a new amount needs a new look.
			if (attempt.amount_minor !== payment.due_minor) {
				await reload();
				setWrong(
					ru
						? "Сумма изменилась. Проверьте её и отправьте чек снова."
						: "To‘lov summasi o‘zgardi. Uni tekshirib, chekni qayta yuboring.",
				);
				return;
			}
			const sent = await sendReceipt(
				slug,
				order,
				attempt.attempt_id,
				await shrinkImage(picked.file),
			);
			haptic.success();
			onSent(sent);
		} catch (e) {
			haptic.error();
			const problem = asError(e);
			setError(problem);
			// Only a lost answer may be repeated as it is.
			if (problem.status !== 0) key.current = "";
			if (problem.status === 409) await reload();
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	async function view() {
		if (!payment.attempt) return;
		setError(undefined);
		try {
			const links = await receiptLinks(slug, order, payment.attempt.attempt_id);
			setShown(links.url);
		} catch (e) {
			setError(asError(e));
		}
	}
	const failed = (wrong || error) && (
		<p
			role="alert"
			className="m-0 rounded-[14px] bg-danger-soft px-3.5 py-3 text-[15px]/5.5 text-danger"
		>
			{wrong || (error && problemText(error, ru))}
			{error?.status === 0 &&
				picked &&
				(ru
					? " Повторная отправка не создаст второй платёж."
					: " Qayta yuborsangiz, ikkinchi to‘lov ochilmaydi.")}
		</p>
	);
	const viewer = shown && (
		<PhotoViewer
			photos={[shown]}
			start={0}
			name={ru ? "Чек" : "Chek"}
			ru={ru}
			onClose={() => setShown("")}
		/>
	);
	const receiptButton = payment.attempt?.submitted_at && (
		<button
			type="button"
			className="-my-1.5 min-h-(--size-tap) cursor-pointer justify-self-start font-semibold underline underline-offset-3"
			onClick={() => void view()}
		>
			{ru ? "Посмотреть отправленный чек" : "Yuborilgan chekni ko‘rish"}
		</button>
	);
	if (!open)
		return (
			<section className={panel + " gap-3"}>
				<h2 className={heading}>
					{expired
						? ru
							? "Срок оплаты истёк"
							: "To‘lov muddati tugadi"
						: chip.text}
				</h2>
				{expired && (
					<p className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-warning">
						{ru
							? "Не переводите деньги повторно. Если уже оплатили, свяжитесь с магазином."
							: "Pulni qayta o‘tkazmang. Agar to‘lagan bo‘lsangiz, do‘konga murojaat qiling."}
					</p>
				)}
				{payment.status === "rejected" && payment.retry_blocked && !expired && (
					<div className="grid gap-1 rounded-[14px] bg-warning-soft px-3.5 py-3 text-warning">
						{payment.attempt?.reason && (
							<span>
								{ru ? "Причина: " : "Sabab: "}
								{payment.attempt.reason}
							</span>
						)}
						<span>
							{ru
								? "Магазин должен проверить поступление денег и разрешить повторную отправку. Не переводите повторно."
								: "Do‘kon pul kelganini tekshirib, qayta yuborishga ruxsat berishi kerak. Pulni qayta o‘tkazmang."}
						</span>
					</div>
				)}
				{payment.status === "pending_review" ? (
					<div className="flex gap-3 rounded-[14px] bg-warning-soft px-3.5 py-3 text-[15px]/5.5 text-warning">
						<Hourglass aria-hidden="true" size={20} className="shrink-0" />
						<p className="m-0">
							{ru
								? "Магазин проверит, что деньги пришли, и подтвердит оплату. Второй раз переводить не нужно."
								: "Do‘kon pul tushganini tekshirib, to‘lovni tasdiqlaydi. Pulni ikkinchi marta o‘tkazmang."}
						</p>
					</div>
				) : null}
				{payment.attempt?.status === "pending_review" ? (
					<>
						<div className={row}>
							{ru ? "Сумма" : "Summa"}
							<span className={amount + " font-semibold"}>
								{money(BigInt(payment.attempt.amount_minor), ru)}
							</span>
						</div>
						{payment.attempt.review_due_at && (
							<div className={row}>
								{ru ? "Проверка до" : "Tekshiruv muddati"}
								<span className={amount}>
									{shortTime(new Date(payment.attempt.review_due_at))}
								</span>
							</div>
						)}
						{payment.attempt.review_overdue_at && (
							<p className="m-0 text-warning">
								{ru
									? "Проверка задерживается. Повторно платить не нужно."
									: "Tekshiruv kechikmoqda. Qayta to‘lash shart emas."}
							</p>
						)}
						{payment.attempt.submitted_at && (
							<div className={row}>
								{ru ? "Чек отправлен" : "Chek yuborildi"}
								<span className={amount}>
									{shortTime(new Date(payment.attempt.submitted_at))}
								</span>
							</div>
						)}
					</>
				) : (
					paid > 0n && (
						<div className={row}>
							{ru ? "Оплачено" : "To‘langan"}
							<span className={amount + " font-semibold"}>
								{money(paid, ru)}
							</span>
						</div>
					)
				)}
				{status === "pending" &&
					paid > 0n &&
					due === 0n &&
					payment.status !== "pending_review" &&
					!expired && (
						<p className="m-0 text-muted">
							{ru
								? "Предоплата получена. Магазин подтвердит заказ. Сейчас платить больше не нужно."
								: "Oldindan to‘lov olindi. Do‘kon buyurtmani tasdiqlashini kuting. Hozir boshqa to‘lov kerak emas."}
						</p>
					)}
				{failed}
				{receiptButton}
				{viewer}
			</section>
		);
	return (
		<>
			<section className={panel + " gap-3.5"}>
				<h2 className={heading}>
					{ru ? "Переведите и отправьте чек" : "Pulni o‘tkazib, chek yuboring"}
				</h2>
				{deadline && (paid === 0n || !!payment.retry_until) && (
					<div className="flex justify-between gap-2 type-small text-muted">
						<span>
							{ru
								? payment.retry_until
									? "Осталось для повторной отправки"
									: "Осталось до окончания оплаты"
								: payment.retry_until
									? "Chekni qayta yuborish uchun"
									: "To‘lov uchun qolgan vaqt"}
						</span>
						<strong className="tabular-nums">{countdown}</strong>
					</div>
				)}
				{payment.status === "rejected" && (
					<div
						role="alert"
						className="grid gap-1 rounded-[14px] bg-danger-soft px-3.5 py-3 text-[15px]/5.5 text-danger"
					>
						<strong>{chip.text}</strong>
						{payment.attempt?.reason && (
							<span className="whitespace-pre-wrap">
								{ru ? "Причина: " : "Sabab: "}
								{payment.attempt.reason}
							</span>
						)}
						<span>
							{ru
								? "Проверьте перевод и отправьте другой чек."
								: "O‘tkazmani tekshirib, boshqa chek yuboring."}
						</span>
					</div>
				)}
				<Fact
					ru={ru}
					// A bank app takes the number without spaces or a currency.
					copy={money(due, false).replace(/[^\d,]/g, "")}
					name={
						due < rest
							? ru
								? "Сумма предоплаты"
								: "Oldindan to‘lov summasi"
							: paid > 0n
								? ru
									? "Остаток к оплате"
									: "Qolgan to‘lov"
								: ru
									? "Сумма перевода"
									: "To‘lov summasi"
					}
				>
					<span className="text-lg/6">{money(due, ru)}</span>
				</Fact>
				{payment.details && <Details details={payment.details} ru={ru} />}
				{payment.instruction && (
					<p className="m-0 whitespace-pre-wrap rounded-[14px] bg-panel-sunken px-3.5 py-3 text-[15px]/5.5">
						{payment.instruction}
					</p>
				)}
				{(paid > 0n || due < rest) && (
					<div className="grid gap-2 border-t border-divider pt-3 text-muted">
						{paid > 0n && (
							<div className={row}>
								{ru ? "Оплачено" : "To‘langan"}
								<span className={amount}>{money(paid, ru)}</span>
							</div>
						)}
						{due < rest && (
							<div className={row}>
								{ru ? "К оплате позже" : "Keyin to‘lanadi"}
								<span className={amount}>{money(rest - due, ru)}</span>
							</div>
						)}
					</div>
				)}
			</section>
			<section className={panel + " gap-3"}>
				<h2 className={heading}>{ru ? "Чек" : "Chek"}</h2>
				<input
					ref={input}
					type="file"
					hidden
					accept={imageTypes.join(",")}
					aria-label={ru ? "Фото чека" : "Chek rasmi"}
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						pick(file);
					}}
				/>
				{picked ? (
					<div className="flex items-center gap-3.5">
						<button
							type="button"
							aria-label={ru ? "Открыть фото чека" : "Chek rasmini ochish"}
							className="h-28 w-21 shrink-0 cursor-pointer overflow-hidden rounded-md bg-panel-sunken"
							onClick={() => setShown(picked.url)}
						>
							<img
								src={picked.url}
								alt=""
								className="size-full object-cover"
								onError={() => {
									setPicked(undefined);
									setWrong(
										ru
											? "Не удалось открыть фото. Выберите другое."
											: "Rasm ochilmadi. Boshqasini tanlang.",
									);
								}}
							/>
						</button>
						<div className="grid min-w-0 flex-1 gap-2">
							<span className="truncate text-[15px]/5.5">
								{picked.file.name}
							</span>
							<div className="flex flex-wrap gap-2">
								<button
									type="button"
									disabled={busy}
									className="min-h-(--size-tap) cursor-pointer rounded-[14px] bg-panel-sunken px-3.5 text-[15px] font-semibold disabled:cursor-default disabled:text-muted"
									onClick={() => input.current?.click()}
								>
									{ru ? "Заменить" : "Almashtirish"}
								</button>
								<button
									type="button"
									disabled={busy}
									aria-label={ru ? "Убрать фото" : "Rasmni olib tashlash"}
									className="grid size-(--size-tap) cursor-pointer place-items-center rounded-[14px] bg-panel-sunken disabled:cursor-default disabled:text-muted"
									onClick={() => {
										setPicked(undefined);
										setError(undefined);
									}}
								>
									<Trash2 aria-hidden="true" size={20} strokeWidth={1.75} />
								</button>
							</div>
						</div>
					</div>
				) : (
					<button
						type="button"
						className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-[18px] border-[1.5px] border-dashed border-border px-4 font-semibold"
						onClick={() => input.current?.click()}
					>
						<ImagePlus aria-hidden="true" size={26} strokeWidth={1.75} />
						{ru ? "Выбрать фото чека" : "Chek rasmini tanlash"}
					</button>
				)}
				<p className={note}>
					{ru
						? "Скриншот перевода или фото чека. JPG, PNG или WebP до 10 МБ."
						: "O‘tkazma skrinshoti yoki chek surati. JPG, PNG yoki WebP, 10 MB gacha."}
				</p>
				{failed}
				{viewer}
			</section>
			<BottomBar>
				<Action busy={busy} disabled={!picked} onClick={() => void submit()}>
					{busy
						? ru
							? "Отправляем чек…"
							: "Chek yuborilmoqda…"
						: ru
							? "Отправить чек"
							: "Chekni yuborish"}
				</Action>
			</BottomBar>
		</>
	);
}
