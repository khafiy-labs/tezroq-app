import { Action, quietAction } from "@tezroq/ui/storefront";
import { webApp } from "@tezroq/ui/telegram";
import { useEffect, useRef, useState } from "react";
import { asError, type BuyerError, buyerRequest } from "./buyer";
import { problemText } from "./problems";

type Chat = { enabled: boolean; state: string };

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
						? "Написать продавцу"
						: "Sotuvchiga yozish"
					: ru
						? "Открыть бота"
						: "Botni ochish"}
			</Action>
		</div>
	);
}

/** Buyer can ask without paying or reserving anything; retry keeps the same key. */
export function ChatInquiry({
	slug,
	ru,
	lines,
	onSent,
	primary = false,
	quote = false,
}: {
	slug: string;
	ru: boolean;
	lines: { variant: string; qty: number }[];
	onSent: (id: string) => void;
	primary?: boolean;
	quote?: boolean;
}) {
	const [expanded, setExpanded] = useState(primary);
	const [text, setText] = useState("");
	const [requestedDate, setRequestedDate] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<BuyerError>();
	const [sent, setSent] = useState(false);
	const pending = useRef<{ body: string; key: string } | null>(null);
	const sending = useRef(false);
	async function send() {
		if (sending.current) return;
		sending.current = true;
		setBusy(true);
		setError(undefined);
		const body = JSON.stringify({
			text: text.trim(),
			...(quote && requestedDate ? { requested_date: requestedDate } : {}),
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
			setRequestedDate("");
			pending.current = null;
		} catch (e) {
			setError(asError(e));
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	if (!expanded && !primary)
		return (
			<Action
				className={quietAction + " border border-divider"}
				onClick={() => setExpanded(true)}
			>
				{ru ? "Задать вопрос" : "Savol berish"}
			</Action>
		);
	return (
		<section className="grid gap-3 rounded-lg bg-panel p-4">
			<strong>
				{quote
					? ru
						? "Запросить цену"
						: "Narxni kelishish"
					: ru
						? "Вопрос продавцу"
						: "Sotuvchiga savol"}
			</strong>
			{sent ? (
				<>
					<output className="block m-0 text-success">
						{ru
							? "Запрос отправлен. Откройте бота, чтобы получить ответ."
							: "So‘rov yuborildi. Javob olish uchun Telegram botni oching."}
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
							? "Это не заказ. Оплата и резерв не создаются."
							: "Bu buyurtma emas. Hozir pul yechilmaydi va mahsulot band qilinmaydi."}
					</p>
					<label className="grid gap-1 text-sm">
						{ru ? "Ваш вопрос" : "Savolingiz"}
						<textarea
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
					{quote && (
						<label className="grid gap-1 text-sm">
							{ru
								? "Желаемая дата (необязательно)"
								: "Xohlagan sana (ixtiyoriy)"}
							<input
								type="date"
								value={requestedDate}
								min={new Date(Date.now() + 5 * 3600000)
									.toISOString()
									.slice(0, 10)}
								onChange={(e) => setRequestedDate(e.target.value)}
								className="min-w-0 w-full rounded-md border border-divider bg-panel p-3"
							/>
							<span className="text-xs text-muted">
								{ru
									? "Магазин подтвердит срок отдельно."
									: "Do‘kon muddatni taklifda alohida tasdiqlaydi."}
							</span>
						</label>
					)}
					{error && (
						<p role="alert" className="m-0 text-danger">
							{problemText(error, ru)}
						</p>
					)}
					<Action
						busy={busy}
						disabled={!text.trim() && !lines.length}
						onClick={() => void send()}
					>
						{ru ? "Отправить запрос" : "So‘rov yuborish"}
					</Action>
					{!primary && (
						<Action className={quietAction} onClick={() => setExpanded(false)}>
							{ru ? "Отмена" : "Bekor qilish"}
						</Action>
					)}
				</>
			)}
		</section>
	);
}
