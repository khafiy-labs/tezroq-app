import { Action, quietAction } from "@tezroq/ui/storefront";
import { webApp } from "@tezroq/ui/telegram";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { asError, type BuyerError, buyerRequest } from "./buyer";
import { problemText, questionText, takesNoQuestions } from "./problems";

type Chat = { enabled: boolean; state: string };

const label =
	"grid scroll-mt-[calc(var(--tg-safe-top,0px)+0.75rem)] gap-1 text-sm";

/** Opens the bot for this order. A bot cannot write to a buyer who did not open it. */
export function ChatLink({
	slug,
	order,
	ru,
}: {
	slug: string;
	order?: string;
	ru: boolean;
}) {
	const [chat, setChat] = useState<Chat>();
	const [error, setError] = useState<BuyerError>();
	const [busy, setBusy] = useState(false);
	const path = "shop/" + slug + "/me/chat";
	useEffect(() => {
		let live = true;
		const read = () => {
			if (document.visibilityState !== "visible") return;
			// The order stays usable without the chat, so an error only hides it.
			buyerRequest<Chat>(path)
				.then((c) => live && setChat(c))
				.catch(() => {});
		};
		read();
		// The buyer comes back from the bot to this page.
		document.addEventListener("visibilitychange", read);
		return () => {
			live = false;
			document.removeEventListener("visibilitychange", read);
		};
	}, [path]);
	if (!chat?.enabled) return null;
	const linked = chat.state === "linked";
	async function open() {
		setBusy(true);
		setError(undefined);
		try {
			const { url } = await buyerRequest<{ url: string }>(path, {
				body: JSON.stringify({ order_id: order || "" }),
			});
			const app = webApp();
			if (app?.openTelegramLink) app.openTelegramLink(url);
			else window.location.assign(url);
		} catch (e) {
			setError(asError(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="grid gap-2.5 border-t border-divider pt-4">
			{!linked && (
				<p className="m-0 text-[15px]/5.5 text-muted">
					{chat.state === "blocked"
						? ru
							? "Вы заблокировали бота, поэтому магазин не может вам написать."
							: "Siz botni bloklagansiz, shuning uchun do‘kon sizga yoza olmaydi."
						: ru
							? "Откройте бота, чтобы магазин мог вам написать."
							: "Do‘kon sizga yoza olishi uchun botni oching."}
				</p>
			)}
			{error && (
				<p role="alert" className="m-0 text-danger">
					{problemText(error, ru)}
				</p>
			)}
			<Action className={quietAction} busy={busy} onClick={() => void open()}>
				{linked
					? ru
						? "Написать магазину"
						: "Do‘konga yozish"
					: ru
						? "Открыть бота"
						: "Botni ochish"}
			</Action>
		</div>
	);
}

/**
 * The question that the buyer writes. It lives as long as the open Mini App, so
 * another page or a stopped service does not erase it.
 */
export function useQuestion() {
	const [text, setText] = useState("");
	const [date, setDate] = useState("");
	/** The store refused this question, because it takes none now. */
	const [stopped, setStopped] = useState(false);
	const pending = useRef<{ body: string; key: string } | null>(null);
	return { text, setText, date, setDate, stopped, setStopped, pending };
}

/** Buyer can ask without paying or reserving anything; retry keeps the same key. */
export function ChatInquiry({
	slug,
	ru,
	lines,
	question,
	available,
	onSent,
	onStoreChange,
	primary = false,
	quote = false,
	industry,
	askDate = true,
}: {
	slug: string;
	ru: boolean;
	lines: { variant: string; qty: number }[];
	question: ReturnType<typeof useQuestion>;
	/** The store takes a new question now. An open form stays without it. */
	available: boolean;
	onSent: (id: string) => void;
	/** The store does not take questions as this page knew it. */
	onStoreChange: () => void;
	primary?: boolean;
	quote?: boolean;
	industry?: string;
	askDate?: boolean;
}) {
	const { text, setText, date, setDate, stopped, setStopped, pending } =
		question;
	const dateQuestion =
		industry === "confectionery"
			? ru
				? "На какой день нужен торт?"
				: "Tort qaysi kunga kerak?"
			: industry === "flowers"
				? ru
					? "На какой день нужны цветы?"
					: "Gullar qaysi kunga kerak?"
				: industry === "furniture"
					? ru
						? "К какому дню нужна мебель?"
						: "Mebelni qaysi kunga yetkazish kerak?"
					: ru
						? "На какой день нужен заказ?"
						: "Buyurtma qaysi kunga kerak?";

	// The catalog shows a refused question again. In the cart the order goes first.
	const [expanded, setExpanded] = useState(stopped && !lines.length);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<BuyerError>();
	const [sent, setSent] = useState(false);
	const sending = useRef(false);
	const field = useRef<HTMLTextAreaElement>(null);
	const section = useRef<HTMLElement>(null);
	const asked = useRef(false);
	useLayoutEffect(() => {
		if (!expanded || !asked.current) return;
		asked.current = false;
		field.current?.focus({ preventScroll: true });
		section.current?.scrollIntoView({ block: "nearest" });
	}, [expanded]);
	useEffect(() => {
		const view = window.visualViewport;
		let height = view?.height ?? 0;
		// The keyboard takes a part of the screen after the focus.
		const fit = () => {
			const next = view?.height ?? 0;
			const active = document.activeElement;
			if (next < height && section.current?.contains(active))
				active?.closest("label")?.scrollIntoView({ block: "start" });
			height = next;
		};
		view?.addEventListener("resize", fit);
		return () => view?.removeEventListener("resize", fit);
	}, []);
	async function send() {
		if (sending.current) return;
		sending.current = true;
		setBusy(true);
		setError(undefined);
		const body = JSON.stringify({
			text: text.trim(),
			...(quote && askDate && date ? { requested_date: date } : {}),
			lines: lines.map((l) => ({
				variant_id: l.variant,
				quantity: String(l.qty),
			})),
		});
		if (pending.current?.body !== body)
			pending.current = { body, key: crypto.randomUUID() };
		try {
			const result = await buyerRequest<{ id: string }>(
				"shop/" + slug + "/me/chat/inquiries",
				pending.current,
			);
			onSent(result.id);
			setSent(true);
			setText("");
			setDate("");
			setStopped(false);
			pending.current = null;
			if (!available) onStoreChange();
		} catch (e) {
			const problem = asError(e);
			setError(problem);
			if (takesNoQuestions(problem)) {
				setStopped(true);
				onStoreChange();
			}
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	const open = primary ? available || stopped || sent : expanded;
	if (!open && !available)
		return primary ? (
			<output className="block rounded-md bg-warning-soft px-4 py-3 text-[15px]/5.5 font-medium text-warning">
				{ru
					? "Магазин сейчас не принимает вопросы. Загляните позже."
					: "Do‘kon hozir savol qabul qilmayapti. Keyinroq kirib ko‘ring."}
			</output>
		) : null;
	if (!open)
		return (
			<Action
				className={quietAction + " border border-divider"}
				onClick={() => {
					asked.current = true;
					setExpanded(true);
				}}
			>
				{ru ? "Задать вопрос" : "Savol berish"}
			</Action>
		);
	return (
		<section
			ref={section}
			// The shell hides its bottom bar, so nothing covers the form. The bar
			// keeps its place, because a moved page can lose the click on a button.
			data-question={sent ? undefined : primary ? "" : "open"}
			className="grid scroll-my-3 gap-3 rounded-lg bg-panel p-4"
		>
			<strong>
				{quote
					? ru
						? "Запросить цену"
						: "Narxni kelishish"
					: ru
						? "Вопрос магазину"
						: "Do‘konga savol"}
			</strong>
			{sent ? (
				<>
					<output className="block m-0 text-success">
						{ru
							? "Вопрос отправлен. Откройте бота, чтобы получить ответ."
							: "Savol yuborildi. Javob olish uchun Telegram botni oching."}
					</output>
					<ChatLink slug={slug} ru={ru} />
					<Action className={quietAction} onClick={() => setSent(false)}>
						{ru ? "Задать ещё вопрос" : "Yana savol berish"}
					</Action>
				</>
			) : (
				<>
					<p className="m-0 text-sm text-muted">
						{ru
							? "Это не заказ. Деньги сейчас не списываются, и товар не бронируется."
							: "Bu buyurtma emas. Hozir pul yechilmaydi va mahsulot band qilinmaydi."}
					</p>
					<label className={label}>
						{ru ? "Ваш вопрос" : "Savolingiz"}
						<textarea
							ref={field}
							rows={3}
							maxLength={2000}
							value={text}
							onChange={(e) => setText(e.target.value)}
							className="min-w-0 rounded-md border border-divider bg-panel p-3"
							placeholder={
								ru
									? "Например, когда будет готово?"
									: "Masalan, qachon tayyor bo‘ladi?"
							}
						/>
					</label>
					{quote && askDate && (
						<label className={label}>
							{dateQuestion} {ru ? "(необязательно)" : "(ixtiyoriy)"}
							<span className="type-small text-muted">
								{ru
									? "День получения или доставки подтверждает магазин."
									: "Olish yoki yetkazish kunini do‘kon tasdiqlaydi."}
							</span>
							<input
								type="date"
								aria-label={
									dateQuestion + " " + (ru ? "(необязательно)" : "(ixtiyoriy)")
								}
								value={date}
								min={new Date(Date.now() + 5 * 3600000)
									.toISOString()
									.slice(0, 10)}
								onChange={(e) => setDate(e.target.value)}
								className="min-w-0 w-full rounded-md border border-divider bg-panel p-3"
							/>
							<span className="text-xs text-muted">
								{ru
									? "Магазин подтвердит день в предложении цены."
									: "Do‘kon kunni narx taklifida tasdiqlaydi."}
							</span>
						</label>
					)}
					{(error || stopped) && (
						<p role="alert" className="m-0 text-danger">
							{questionText(
								error ?? { code: "CHAT_DISABLED", status: 409 },
								ru,
							)}
						</p>
					)}
					<Action
						busy={busy}
						disabled={!text.trim() && !lines.length}
						onClick={() => void send()}
					>
						{stopped
							? ru
								? "Отправить снова"
								: "Qayta yuborish"
							: ru
								? "Отправить вопрос"
								: "Savolni yuborish"}
					</Action>
					{!primary && (
						<Action
							className={quietAction}
							onClick={() => {
								setStopped(false);
								setError(undefined);
								setExpanded(false);
							}}
						>
							{ru ? "Закрыть" : "Yopish"}
						</Action>
					)}
				</>
			)}
		</section>
	);
}
