import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createContext, useContext } from "react";
import { Button } from "./button";
import { StatusBadge } from "./components";
import { NavIcon } from "./icons";
import { ApiError, request } from "./session";

type Chat = { enabled: boolean; state: string };
type Check = { state: string; sent: boolean; error: string };

/** True when the member can write to buyers and the page is not the chat itself. */
export const ChatAccess = createContext(false);

export const states: Record<string, [string, string, string, string]> = {
	no_telegram: [
		"Telegram yo‘q",
		"Нет Telegram",
		"Mijoz bu buyurtmani Telegramdagi do‘kondan bermagan. U bilan telefon orqali bog‘laning.",
		"Клиент оформил этот заказ не в магазине в Telegram. Свяжитесь с ним по телефону.",
	],
	not_started: [
		"Bot ochilmagan",
		"Бот не открыт",
		"Bot birinchi bo‘lib yoza olmaydi. Mijoz Telegramdagi do‘konda, buyurtma sahifasida «Botni ochish» tugmasini bosishi kerak.",
		"Бот не может написать первым. Клиент должен нажать «Открыть бота» на странице заказа в магазине в Telegram.",
	],
	linked: ["Bot ulangan", "Бот подключён", "", ""],
	blocked: [
		"Bot bloklangan",
		"Бот заблокирован",
		"Mijoz botni bloklagan, xabar jo‘natilmaydi. Telefon orqali bog‘laning.",
		"Клиент заблокировал бота, сообщения не отправляются. Свяжитесь по телефону.",
	],
};
const failures: Record<string, [string, string]> = {
	BOT_BLOCKED: ["Mijoz botni bloklagan.", "Клиент заблокировал бота."],
	BOT_TOKEN_REVOKED: [
		"Bot kaliti ishlamayapti. Bot sahifasida yangi kalitni qo‘ying.",
		"Ключ бота не работает. Вставьте новый на странице бота.",
	],
	BOT_RATE_LIMITED: [
		"Telegram xabar yuborishni vaqtincha chekladi. Keyinroq urining.",
		"Telegram временно ограничил отправку. Повторите позже.",
	],
};

/** Shows whether a bot can write to the buyer. It never claims that a message was read. */
export function OrderChat({
	path,
	number,
	ru,
}: {
	path: string;
	number?: number;
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const navigate = useNavigate();
	const allowed = useContext(ChatAccess);
	const open = useMutation({
		mutationFn: () =>
			request<{ conversation_id: string }>(path, { method: "POST" }),
		onSuccess: ({ conversation_id }) =>
			navigate({
				to: "/messages",
				search: {
					chat: conversation_id,
					// The path is "stores/{id}/orders/{id}/chat".
					order: decodeURIComponent(path.split("/")[3]),
					number,
				},
			}),
	});
	const chat = useQuery({
		queryKey: [path],
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) => request<Chat>(path, { signal }),
	});
	const check = useMutation({
		mutationFn: () => request<Check>(path + "/check", { method: "POST" }),
		onSuccess: ({ state }) =>
			client.setQueryData<Chat>([path], { enabled: true, state }),
	});
	const state = chat.data?.enabled ? states[chat.data.state] : undefined;
	if (!state) return null;
	const linked = chat.data?.state === "linked";
	const failed = check.isError || check.data?.sent === false;
	const code = check.data?.error ?? "";
	return (
		<section className="grid gap-2 rounded-md border border-divider p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-muted">Telegram</span>
				<StatusBadge
					tone={
						linked
							? "success"
							: chat.data?.state === "blocked"
								? "danger"
								: "warning"
					}
				>
					{state[i]}
				</StatusBadge>
			</div>
			{state[i + 2] && (
				<p className="m-0 type-small text-muted">{state[i + 2]}</p>
			)}
			{failed && (
				<p role="alert" className="m-0 type-small text-danger">
					{ru ? "Не отправлено. " : "Jo‘natilmadi. "}
					{failures[code]?.[i] ??
						(check.error instanceof ApiError && check.error.status === 403
							? ru
								? "Нет доступа."
								: "Ruxsat yo‘q."
							: ru
								? "Повторите чуть позже."
								: "Birozdan keyin qayta urining.")}
				</p>
			)}
			{check.data?.sent && linked && (
				<output className="type-small text-muted">
					{ru
						? "Telegram подтвердил: бот может написать клиенту."
						: "Telegram tasdiqladi: bot mijozga yoza oladi."}
				</output>
			)}
			{allowed && (linked || chat.data?.state === "blocked") && (
				<Button disabled={open.isPending} onClick={() => open.mutate()}>
					<NavIcon name="messages" />
					{linked
						? ru
							? "Написать клиенту"
							: "Mijozga yozish"
						: ru
							? "Открыть переписку"
							: "Yozishmani ochish"}
				</Button>
			)}
			{open.isError && (
				<p role="alert" className="m-0 type-small text-danger">
					{ru
						? "Переписка не открылась. Повторите."
						: "Yozishma ochilmadi. Qayta urining."}
				</p>
			)}
			{(linked || chat.data?.state === "blocked") && (
				<Button
					variant="secondary"
					size="sm"
					disabled={check.isPending}
					onClick={() => check.mutate()}
				>
					{check.isPending
						? ru
							? "Проверка…"
							: "Tekshirilmoqda…"
						: ru
							? "Проверить связь"
							: "Aloqani tekshirish"}
				</Button>
			)}
		</section>
	);
}
