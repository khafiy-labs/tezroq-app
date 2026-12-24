import { Action, quietAction } from "@tezroq/ui/storefront";
import { webApp } from "@tezroq/ui/telegram";
import { useEffect, useState } from "react";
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
	order: string;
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
				body: JSON.stringify({ order_id: order }),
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
