import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type BotPreview,
	connectProblems,
	NewBotSteps,
	Outside,
	TokenForm,
} from "@tezroq/ui/bot-connect";
import { Button } from "@tezroq/ui/button";
import { ConfirmDialog, StatusBadge } from "@tezroq/ui/components";
import { ApiError, request } from "@tezroq/ui/session";
import { Notice, Skeleton } from "@tezroq/ui/states";
import { useState } from "react";
import {
	type Bot,
	type BotAnswer,
	dateTime,
	failure,
	send,
	type Text,
	useText,
} from "./data";
import { Card } from "./parts";

function botFailure(error: Error, t: Text) {
	const code = error instanceof ApiError ? error.code : undefined;
	const known = connectProblems[code ?? ""];
	if (known) return t(...known);
	switch (code) {
		case "BOTS_DISABLED":
			return t(
				"Serverda do‘kon botlari yoqilmagan. Avval serverda bot kaliti va HTTPS manzilini sozlang",
				"На сервере боты магазинов не включены. Сначала настройте на сервере ключ ботов и HTTPS-адрес",
			);
		case "BOT_NOT_FOUND":
			return t("Bot allaqachon uzilgan", "Бот уже отключён");
	}
	return failure(error, t);
}

function syncProblem(bot: Bot, t: Text) {
	switch (bot.foreign_webhook ? "BOT_WEBHOOK_FOREIGN" : bot.sync_error) {
		case "":
			return "";
		case "BOT_TOKEN_REVOKED":
			return t(
				"Token bekor qilingan, bot ishlamayapti. BotFather’dan yangi token oling va uni shu yerda almashtiring.",
				"Токен отозван, бот не работает. Получите новый токен в BotFather и замените его здесь.",
			);
		case "BOT_RATE_LIMITED":
			return bot.retry_at
				? t(
						`Telegram so‘rovlarni vaqtincha chekladi. ${dateTime(bot.retry_at)} dan keyin qayta tekshiring.`,
						`Telegram временно ограничил запросы. Проверьте снова после ${dateTime(bot.retry_at)}.`,
					)
				: t(
						"Telegram so‘rovlarni vaqtincha chekladi. Birozdan keyin qayta tekshiring.",
						"Telegram временно ограничил запросы. Проверьте снова чуть позже.",
					);
		case "BOT_WEBHOOK_FOREIGN":
			return t(
				"Botning webhook’ini boshqa xizmat egallagan. Uni qaytarish uchun tokenni qayta kiriting va almashtirishni tasdiqlang.",
				"Webhook бота занял другой сервис. Чтобы вернуть его, введите токен снова и подтвердите замену.",
			);
		case "BOT_REJECTED":
			return t(
				"Telegram ayrim ma’lumotlarni qabul qilmadi.",
				"Telegram не принял часть данных.",
			);
		case "BOT_UNAVAILABLE":
			return t(
				"Telegram javob bermadi. Birozdan keyin qayta tekshiring.",
				"Telegram не ответил. Проверьте снова чуть позже.",
			);
	}
	return t("Noma’lum xato yuz berdi.", "Произошла неизвестная ошибка.");
}

function pendingText(item: string, t: Text) {
	switch (item) {
		case "webhook":
			return t("xabarlarni qabul qilish", "приём сообщений");
		case "menu":
			return t("menyu tugmasi", "кнопка меню");
		case "name_uz":
			return t("nom (o‘zbekcha)", "название (узбекское)");
		case "name_ru":
			return t("nom (ruscha)", "название (русское)");
		case "short_uz":
			return t("qisqa tavsif (o‘zbekcha)", "краткое описание (узбекское)");
		case "short_ru":
			return t("qisqa tavsif (ruscha)", "краткое описание (русское)");
		case "description_uz":
			return t("tavsif (o‘zbekcha)", "описание (узбекское)");
		case "description_ru":
			return t("tavsif (ruscha)", "описание (русское)");
		case "photo":
			return t("rasm", "фото");
	}
	return item;
}

function useBotChange(id: string, run: () => Promise<BotAnswer>) {
	const client = useQueryClient();
	const queryKey = ["platform-bot", id];
	return useMutation({
		// Without a network the request must fail now. A paused one would keep the token.
		networkMode: "always",
		mutationFn: run,
		onSuccess: async ({ bot }) => {
			await client.cancelQueries({ queryKey });
			client.setQueryData<BotAnswer>(queryKey, { bot });
		},
		onError: () => void client.invalidateQueries({ queryKey }),
	});
}

export function BotCard({ id }: { id: string }) {
	const { ru, t } = useText();
	const query = useQuery({
		queryKey: ["platform-bot", id],
		queryFn: ({ signal }) =>
			request<BotAnswer>(`platform/stores/${encodeURIComponent(id)}/bot`, {
				signal,
			}),
	});
	const remove = useBotChange(id, () => send(`stores/${id}/bot`, "DELETE"));
	const bot = query.data?.bot;
	return (
		<Card title={t("Telegram bot", "Telegram-бот")}>
			{!query.data ? (
				query.error ? (
					<div className="grid justify-items-start gap-3">
						<p role="alert" className="m-0 type-small text-danger">
							{botFailure(query.error, t)}
						</p>
						<Button variant="secondary" onClick={() => void query.refetch()}>
							{t("Qayta urinish", "Повторить")}
						</Button>
					</div>
				) : (
					<output className="grid gap-3">
						<span className="sr-only">{t("Yuklanmoqda…", "Загрузка…")}</span>
						<Skeleton className="w-2/3" />
						<Skeleton className="h-11 w-full" />
					</output>
				)
			) : bot ? (
				<Connected key={bot.bot_id} id={id} bot={bot} remove={remove} />
			) : (
				<div className="grid gap-3">
					{remove.data?.cleaned === false && (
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
					<p className="m-0 text-muted">
						{t(
							"Do‘konga o‘z boti ulanmagan. Xaridorlar umumiy botdan foydalanadi.",
							"У магазина нет своего бота. Покупатели пользуются общим.",
						)}
					</p>
					<NewBotSteps ru={ru} />
					<Token id={id} submit={t("Ulash", "Подключить")} />
				</div>
			)}
		</Card>
	);
}

function Token({
	id,
	...props
}: {
	id: string;
	submit: string;
	onDone?: () => void;
	onCancel?: () => void;
}) {
	const { ru, t } = useText();
	const client = useQueryClient();
	const queryKey = ["platform-bot", id];
	return (
		<TokenForm<BotAnswer>
			{...props}
			ru={ru}
			explain={(error) => botFailure(error, t)}
			preview={(token) =>
				send<BotPreview>(`stores/${id}/bot/preview`, "POST", { token })
			}
			connect={(token, choice, revision) =>
				send(`stores/${id}/bot`, "PUT", { token, ...choice, revision })
			}
			onConnected={async ({ bot }) => {
				await client.cancelQueries({ queryKey });
				client.setQueryData<BotAnswer>(queryKey, { bot });
			}}
			onRefused={() => void client.invalidateQueries({ queryKey })}
		/>
	);
}

function Connected({
	id,
	bot,
	remove,
}: {
	id: string;
	bot: Bot;
	remove: ReturnType<typeof useBotChange>;
}) {
	const { t } = useText();
	const sync = useBotChange(id, () => send(`stores/${id}/bot/sync`));
	const [replacing, setReplacing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const problem = syncProblem(bot, t);
	const revoked = bot.sync_error === "BOT_TOKEN_REVOKED";
	const unfinished = bot.pending.length > 0;
	return (
		<div className="grid gap-4">
			<dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
				<dt className="text-muted">{t("Bot", "Бот")}</dt>
				<dd className="m-0">
					<Outside href={`https://t.me/${bot.username}`}>
						@{bot.username}
					</Outside>
				</dd>
				<dt className="text-muted">{t("Holati", "Состояние")}</dt>
				<dd className="m-0">
					<StatusBadge
						tone={
							revoked ? "danger" : problem || unfinished ? "warning" : "success"
						}
					>
						{revoked
							? t("Ishlamayapti", "Не работает")
							: problem
								? t("Xato bor", "Есть ошибка")
								: unfinished
									? t("Yakunlanmagan", "Не завершено")
									: t("Ishlayapti", "Работает")}
					</StatusBadge>
				</dd>
				<dt className="text-muted">
					{t("Oxirgi tekshiruv", "Последняя проверка")}
				</dt>
				<dd className="m-0 tabular-nums">
					{bot.synced_at ? dateTime(bot.synced_at) : "—"}
				</dd>
			</dl>
			{(problem || unfinished) && (
				<Notice
					tone={revoked ? "danger" : "warning"}
					title={
						problem
							? t("Telegram bilan xato", "Ошибка связи с Telegram")
							: t("Sozlash yakunlanmagan", "Настройка не завершена")
					}
				>
					{problem && <span>{problem}</span>}
					{unfinished && (
						<span>
							{t("Telegram’ga hali yetmagan", "Ещё не передано в Telegram")}:{" "}
							{bot.pending.map((item) => pendingText(item, t)).join(", ")}.
						</span>
					)}
				</Notice>
			)}
			{!bot.has_main_app && <MainApp url={bot.app_url} />}
			{replacing ? (
				<Token
					id={id}
					submit={t("Almashtirish", "Заменить")}
					onDone={() => setReplacing(false)}
					onCancel={() => setReplacing(false)}
				/>
			) : (
				<div className="flex flex-wrap gap-2">
					<Button
						variant="secondary"
						disabled={sync.isPending}
						onClick={() => sync.mutate()}
					>
						{sync.isPending
							? t("Tekshirilmoqda…", "Проверка…")
							: t("Qayta tekshirish", "Проверить снова")}
					</Button>
					<Button
						variant="secondary"
						disabled={sync.isPending}
						onClick={() => {
							sync.reset();
							setReplacing(true);
						}}
					>
						{t("Tokenni almashtirish", "Заменить токен")}
					</Button>
					<Button
						variant="danger-soft"
						disabled={sync.isPending}
						onClick={() => {
							remove.reset();
							setRemoving(true);
						}}
					>
						{t("Uzish", "Отключить")}
					</Button>
				</div>
			)}
			{sync.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{botFailure(sync.error, t)}
				</p>
			)}
			{sync.isSuccess && !problem && !unfinished && (
				<output className="type-small text-success">
					{t("Tekshirildi, hammasi joyida", "Проверено, всё в порядке")}
				</output>
			)}
			{removing && (
				<ConfirmDialog
					title={t("Bot uzilsinmi?", "Отключить бота?")}
					text={t(
						`Xaridorlar @${bot.username} orqali do‘konni ocholmaydi. Botning bu yerdagi token, matn va rasmi o‘chadi. Umumiy bot ishlayveradi.`,
						`Покупатели не смогут открыть магазин через @${bot.username}. Токен, тексты и фото бота здесь удалятся. Общий бот продолжит работать.`,
					)}
					tone="danger"
					cancel={t("Bekor qilish", "Отмена")}
					confirm={t("Uzish", "Отключить")}
					busy={remove.isPending}
					error={remove.error ? botFailure(remove.error, t) : undefined}
					onCancel={() => {
						setRemoving(false);
						remove.reset();
					}}
					onConfirm={() => remove.mutate()}
				/>
			)}
		</div>
	);
}

function MainApp({ url }: { url: string }) {
	const { t } = useText();
	const [copied, setCopied] = useState(false);
	return (
		<div className="grid gap-2 rounded-sm border border-dashed border-border p-3">
			<strong className="type-body-strong">
				{t("Main Mini App yoqilmagan", "Main Mini App не включён")}
			</strong>
			<span className="type-small text-muted">
				{t(
					"Menyu tugmasi usiz ham ishlaydi. Bot profilidagi ilovani ochish tugmasi va do‘kon havolalari uchun shu sozlama kerak.",
					"Кнопка меню работает и без него. Он нужен для кнопки запуска в профиле бота и для ссылок на магазин.",
				)}
			</span>
			<span className="type-small">
				{t(
					"BotFather’da botni tanlang, Main Mini App’ni yoqing va shu manzilni kiriting. Keyin “Qayta tekshirish”ni bosing.",
					"В BotFather выберите бота, включите Main Mini App и укажите этот адрес. Затем нажмите «Проверить снова».",
				)}
			</span>
			<div className="flex flex-wrap items-center gap-2">
				<code className="min-w-0 flex-[1_1_12rem] type-code wrap-anywhere select-all">
					{url}
				</code>
				<Button
					variant="secondary"
					size="sm"
					onClick={() =>
						void navigator.clipboard?.writeText(url).then(
							() => setCopied(true),
							() => {},
						)
					}
				>
					<span aria-live="polite">
						{copied
							? t("Nusxalandi", "Скопировано")
							: t("Nusxalash", "Копировать")}
					</span>
				</Button>
			</div>
		</div>
	);
}
