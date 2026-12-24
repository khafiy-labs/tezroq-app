// What only the owner of the store does with its bot: connect, replace, disconnect and test.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { type BotPreview, NewBotSteps, TokenForm } from "./bot-connect";
import { Button } from "./button";
import { ConfirmDialog } from "./components";
import { formatMoney } from "./format";
import { Card } from "./product-form";
import { request, type Store } from "./session";
import { LinkActions } from "./settings";
import { Notice } from "./states";
import {
	type Answer,
	type Bot,
	botKey,
	botPath,
	refusalText,
} from "./store-bot";

type Text = (uz: string, ru: string) => string;
const translate =
	(ru: boolean): Text =>
	(uz, russian) =>
		ru ? russian : uz;

const send = <T,>(path: string, method: string, body?: object) =>
	request<T>(path, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body && JSON.stringify(body),
	});

function Token({
	store,
	ru,
	...props
}: {
	store: Store;
	ru: boolean;
	submit: string;
	onDone?: () => void;
	onCancel?: () => void;
}) {
	const client = useQueryClient();
	const queryKey = botKey(store);
	return (
		<TokenForm<Answer>
			{...props}
			ru={ru}
			explain={(error) => refusalText(error, ru)}
			preview={(token) =>
				send<BotPreview>(`${botPath(store)}/preview`, "POST", { token })
			}
			connect={(token, { texts, photo }, revision) =>
				send(botPath(store), "PUT", { token, texts, photo, revision })
			}
			onConnected={async (answer) => {
				await client.cancelQueries({ queryKey });
				client.setQueryData(queryKey, answer);
				void client.invalidateQueries({ queryKey: trialKey(store) });
			}}
			onRefused={() => void client.invalidateQueries({ queryKey })}
		/>
	);
}

/** A store without a bot. `cleaned` is false when Telegram did not confirm the last cleanup. */
export function ConnectBot({
	store,
	cleaned,
	ru,
}: {
	store: Store;
	cleaned?: boolean;
	ru: boolean;
}) {
	const t = translate(ru);
	return (
		<Card
			title={t("Botingizni ulang", "Подключите своего бота")}
			hint={t(
				"Xaridorlar do‘koningizni shu bot orqali ochadi. Do‘kon va mahsulotlar botsiz ham saqlanadi.",
				"Покупатели откроют магазин через этого бота. Магазин и товары сохраняются и без бота.",
			)}
		>
			<div className="grid gap-3">
				{cleaned === false && (
					<Notice
						tone="warning"
						title={t(
							"Bot uzildi, lekin Telegram tozalashni tasdiqlamadi",
							"Бот отключён, но Telegram не подтвердил очистку",
						)}
					>
						<span>
							{t(
								"Botda eski menyu tugmasi qolgan bo‘lishi mumkin. Uni BotFather’da o‘chiring.",
								"В боте могла остаться старая кнопка меню. Удалите её в BotFather.",
							)}
						</span>
					</Notice>
				)}
				<NewBotSteps ru={ru} />
				<Token store={store} ru={ru} submit={t("Ulash", "Подключить")} />
			</div>
		</Card>
	);
}

/** The connected bot. The form with the texts is separate, because a form has no other form inside. */
export function ManageBot({
	store,
	bot,
	onRemoved,
	ru,
}: {
	store: Store;
	bot: Bot;
	onRemoved: (answer: Answer) => void;
	ru: boolean;
}) {
	const t = translate(ru);
	const [replacing, setReplacing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const remove = useMutation({
		mutationFn: () => send<Answer>(botPath(store), "DELETE"),
		onSuccess: onRemoved,
	});
	return (
		<>
			<Trial store={store} ru={ru} />
			<Card
				title={t("Botni almashtirish yoki uzish", "Замена и отключение бота")}
				hint={t(
					"Token oshkor bo‘lsa, BotFather’da yangisini oling va shu yerda almashtiring.",
					"Если токен утёк, получите новый в BotFather и замените его здесь.",
				)}
			>
				{replacing ? (
					<Token
						store={store}
						ru={ru}
						submit={t("Almashtirish", "Заменить")}
						onDone={() => setReplacing(false)}
						onCancel={() => setReplacing(false)}
					/>
				) : (
					<div className="flex flex-wrap gap-2">
						<Button variant="secondary" onClick={() => setReplacing(true)}>
							{t("Tokenni almashtirish", "Заменить токен")}
						</Button>
						<Button
							variant="danger-soft"
							onClick={() => {
								remove.reset();
								setRemoving(true);
							}}
						>
							{t("Botni uzish", "Отключить бота")}
						</Button>
					</div>
				)}
			</Card>
			{removing && (
				<ConfirmDialog
					title={t("Bot uzilsinmi?", "Отключить бота?")}
					text={t(
						`Xaridorlar @${bot.username} orqali do‘konni ocholmaydi. Do‘kon, mahsulotlar va buyurtmalar saqlanadi. Botning shu sahifadagi matn va rasmi o‘chadi.`,
						`Покупатели не смогут открыть магазин через @${bot.username}. Магазин, товары и заказы сохранятся. Тексты и фото бота на этой странице удалятся.`,
					)}
					tone="danger"
					cancel={t("Bekor qilish", "Отмена")}
					confirm={t("Uzish", "Отключить")}
					busy={remove.isPending}
					error={remove.error ? refusalText(remove.error, ru) : undefined}
					onCancel={() => setRemoving(false)}
					onConfirm={() => remove.mutate()}
				/>
			)}
		</>
	);
}

type TrialState = {
	testers: { name: string; expires_at: string }[];
	/** The last passed tests. */
	orders: {
		total_minor: string;
		delivery: boolean;
		created_at: string;
	}[];
};
const trialKey = (store: Store) => ["store-bot-test", store.store_id];

function Trial({ store, ru }: { store: Store; ru: boolean }) {
	const t = translate(ru);
	const client = useQueryClient();
	const queryKey = trialKey(store);
	const path = `${botPath(store)}/test`;
	const link = useMutation({
		mutationFn: () => send<{ url: string; expires_at: string }>(path, "POST"),
	});
	const query = useQuery({
		queryKey,
		queryFn: ({ signal }) => request<TrialState>(path, { signal }),
		// The owner opens the link on a phone and looks for the result here.
		refetchInterval: link.data ? 5000 : false,
	});
	const end = useMutation({
		mutationFn: () => send<null>(path, "DELETE"),
		onSuccess: () => {
			link.reset();
			return client.invalidateQueries({ queryKey });
		},
	});
	const { testers = [], orders = [] } = query.data ?? {};
	const time = (value: string) =>
		new Date(value).toLocaleString(ru ? "ru" : "uz", {
			dateStyle: "short",
			timeStyle: "short",
		});
	const error = link.error ?? end.error ?? query.error;
	const list = (title: string, items: ReactNode[]) =>
		items.length > 0 && (
			<div className="grid gap-1">
				<strong className="type-small text-ink">{title}</strong>
				<ul className="m-0 grid list-none gap-1 p-0 type-small text-muted">
					{items}
				</ul>
			</div>
		);
	return (
		<Card
			title={t("Xaridor sifatida sinash", "Проверка в роли покупателя")}
			hint={t(
				"Sinov yopiq do‘konda ham ishlaydi. Haqiqiy buyurtma yaratilmaydi, pul, qoldiq va hisobotlar o‘zgarmaydi.",
				"Проверка работает и в закрытом магазине. Настоящий заказ не создаётся, деньги, остатки и отчёты не меняются.",
			)}
		>
			<div className="grid gap-3">
				{link.data ? (
					<>
						<p className="m-0">
							{t(
								`Havolani o‘z Telegram’ingizda oching. U bir marta ishlaydi, ${time(link.data.expires_at)} gacha.`,
								`Откройте ссылку в своём Telegram. Она сработает один раз, до ${time(link.data.expires_at)}.`,
							)}
						</p>
						<div className="flex flex-wrap gap-2">
							<LinkActions
								href={link.data.url}
								open={t("Botda ochish", "Открыть в боте")}
								ru={ru}
							/>
						</div>
					</>
				) : (
					<Button
						variant="secondary"
						className="justify-self-start"
						disabled={link.isPending}
						onClick={() => link.mutate()}
					>
						{t("Sinov havolasini olish", "Получить ссылку для проверки")}
					</Button>
				)}
				{list(
					t("Sinovchilar", "Тестировщики"),
					testers.map((x) => (
						<li key={x.name + x.expires_at}>
							{x.name || "Telegram"} ·{" "}
							{t(`${time(x.expires_at)} gacha`, `до ${time(x.expires_at)}`)}
						</li>
					)),
				)}
				{list(
					t("Oxirgi muvaffaqiyatli sinovlar", "Последние успешные проверки"),
					orders.map((x) => (
						<li key={x.created_at}>
							{time(x.created_at)} ·{" "}
							{formatMoney(
								{ amount_minor: x.total_minor, currency: "UZS" },
								ru ? "ru" : "uz",
							)}{" "}
							·{" "}
							{x.delivery
								? t("yetkazish", "доставка")
								: t("olib ketish", "самовывоз")}
						</li>
					)),
				)}
				{(testers.length > 0 || link.data) && (
					<Button
						variant="ghost"
						className="justify-self-start"
						disabled={end.isPending}
						onClick={() => end.mutate()}
					>
						{t("Sinovni tugatish", "Завершить проверку")}
					</Button>
				)}
				{error && (
					<p role="alert" className="m-0 type-small text-danger">
						{refusalText(error, ru)}
					</p>
				)}
			</div>
		</Card>
	);
}
