import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@tezroq/ui/button";
import {
	ConfirmDialog,
	controlClass,
	FormField,
	StatusBadge,
} from "@tezroq/ui/components";
import { initials } from "@tezroq/ui/format";
import { ApiError, request } from "@tezroq/ui/session";
import { Notice, Skeleton } from "@tezroq/ui/states";
import { type ReactNode, useRef, useState } from "react";
import {
	type Bot,
	type BotAnswer,
	type BotPreview,
	dateTime,
	failure,
	send,
	type Text,
	useText,
} from "./data";
import { Card } from "./parts";

function botFailure(error: Error, t: Text) {
	switch (error instanceof ApiError ? error.code : undefined) {
		case "BOT_TOKEN_INVALID":
			return t(
				"Telegram bu tokenni tanimadi. Uni BotFather’dan to‘liq nusxalab, qayta kiriting",
				"Telegram не принял этот токен. Скопируйте его из BotFather целиком и вставьте ещё раз",
			);
		case "BOT_TAKEN":
			return t(
				"Bu bot band: u boshqa do‘konga ulangan yoki Tezroqning umumiy boti. Boshqa bot yarating",
				"Этот бот занят: он подключён к другому магазину или это общий бот Tezroq. Создайте другого бота",
			);
		case "BOTS_DISABLED":
			return t(
				"Serverda do‘kon botlari yoqilmagan. Avval serverda bot kaliti va HTTPS manzilini sozlang",
				"На сервере боты магазинов не включены. Сначала настройте на сервере ключ ботов и HTTPS-адрес",
			);
		case "BOT_UNAVAILABLE":
			return t(
				"Telegram javob bermadi. Birozdan keyin qayta urining",
				"Telegram не ответил. Повторите попытку чуть позже",
			);
		case "BOT_RATE_LIMITED":
			return t(
				"Telegram so‘rovlarni vaqtincha chekladi. Bir necha daqiqadan keyin qayta urining",
				"Telegram временно ограничил запросы. Повторите через несколько минут",
			);
		case "BOT_IN_USE":
			return t(
				"Bot sozlamalari shu orada o‘zgardi. Tokenni qayta kiriting va yana tekshiring",
				"Настройки бота за это время изменились. Введите токен снова и проверьте ещё раз",
			);
		case "BOT_NOT_FOUND":
			return t("Bot allaqachon uzilgan", "Бот уже отключён");
	}
	return failure(error, t);
}

function syncProblem(bot: Bot, t: Text) {
	switch (bot.sync_error) {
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
	const { t } = useText();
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
					<ol className="m-0 grid gap-1 ps-5">
						<li>
							{t("Telegram’da oching:", "Откройте в Telegram:")}{" "}
							<Outside href="https://t.me/BotFather">@BotFather</Outside>
						</li>
						<li>
							<code className="type-code">/newbot</code>{" "}
							{t(
								"buyrug‘ini yuboring, bot nomi va username’ini kiriting",
								"— отправьте эту команду, введите имя и username бота",
							)}
						</li>
						<li>
							{t(
								"Berilgan tokenni nusxalab, shu yerga qo‘ying",
								"Скопируйте полученный токен и вставьте сюда",
							)}
						</li>
					</ol>
					<TokenForm id={id} submit={t("Ulash", "Подключить")} />
				</div>
			)}
		</Card>
	);
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer"
			className="font-semibold text-link"
		>
			{children}
		</a>
	);
}

function TokenForm({
	id,
	submit,
	onDone,
	onCancel,
}: {
	id: string;
	/** The button that connects the bot after the preview. */
	submit: string;
	onDone?: () => void;
	onCancel?: () => void;
}) {
	const { t } = useText();
	const [token, setToken] = useState("");
	// The mutation cache keeps the variables of a mutation, so the token must not be one.
	const secret = useRef("");
	const forget = () => {
		secret.current = "";
	};
	const [choice, setChoice] = useState({
		texts: false,
		photo: false,
		confirm: false,
	});
	const connect = useBotChange(id, () =>
		send(`stores/${id}/bot`, "PUT", { token: secret.current, ...choice }),
	);
	const check = useMutation({
		networkMode: "always",
		mutationFn: () =>
			request<BotPreview>(
				`platform/stores/${encodeURIComponent(id)}/bot/preview`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ token: secret.current }),
				},
			),
		onSuccess: (found) => {
			if (found.connected) {
				save();
				return;
			}
			setChoice({
				texts: !found.in_use,
				photo: !found.in_use && !!found.defaults.photo,
				confirm: false,
			});
		},
		onError: forget,
	});
	const save = () =>
		connect.mutate(undefined, {
			onSuccess: onDone,
			onError: () => check.reset(),
			onSettled: forget,
		});
	const busy = check.isPending || connect.isPending;
	const failed = check.error ?? connect.error;
	const wrongToken =
		failed instanceof ApiError &&
		["BOT_TOKEN_INVALID", "BOT_TAKEN"].includes(failed.code ?? "");
	if (check.data && !check.data.connected)
		return (
			<Review
				found={check.data}
				choice={choice}
				onChoice={setChoice}
				submit={submit}
				busy={busy}
				onConfirm={save}
				onCancel={() => {
					forget();
					check.reset();
				}}
			/>
		);
	return (
		<form
			noValidate
			className="grid gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				if (!token.trim() || busy) return;
				secret.current = token.trim();
				setToken("");
				connect.reset();
				check.mutate();
			}}
		>
			<FormField
				label={t("Bot tokeni", "Токен бота")}
				hint={t(
					"Bot boshqa xizmatda ishlatilayotgan bo‘lsa, ulash u yerdagi webhook’ni almashtiradi va u xizmat xabar olmay qoladi.",
					"Если бот уже работает в другом сервисе, подключение заменит его webhook, и тот сервис перестанет получать сообщения.",
				)}
			>
				{(props) => (
					<input
						{...props}
						aria-invalid={wrongToken}
						type="password"
						autoComplete="off"
						value={token}
						onChange={(e) => setToken(e.target.value)}
						className={controlClass}
					/>
				)}
			</FormField>
			{failed && (
				<p role="alert" className="m-0 type-small text-danger">
					{botFailure(failed, t)}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={!token.trim() || busy}>
					{busy
						? t("Tekshirilmoqda…", "Проверка…")
						: t("Botni tekshirish", "Проверить бота")}
				</Button>
				{onCancel && (
					<Button variant="secondary" disabled={busy} onClick={onCancel}>
						{t("Bekor qilish", "Отмена")}
					</Button>
				)}
			</div>
		</form>
	);
}

type Choice = { texts: boolean; photo: boolean; confirm: boolean };

/** Shows what Telegram has now and what the store data gives, before anything changes. */
function Review({
	found,
	choice,
	onChoice,
	submit,
	busy,
	onConfirm,
	onCancel,
}: {
	found: BotPreview;
	choice: Choice;
	onChoice: (choice: Choice) => void;
	submit: string;
	busy: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const { t } = useText();
	const { current, defaults } = found;
	const rows = [
		[t("Nomi", "Имя"), "name_uz"],
		[t("Nomi (ruscha)", "Имя (русское)"), "name_ru"],
		[t("Qisqa tavsif", "Краткое описание"), "short_uz"],
		[t("Qisqa tavsif (ruscha)", "Краткое описание (русское)"), "short_ru"],
		[t("Tavsif", "Описание"), "description_uz"],
		[t("Tavsif (ruscha)", "Описание (русское)"), "description_ru"],
	] as const;
	const option = (key: keyof Choice, text: string) => (
		<label className="flex items-start gap-3">
			<input
				type="checkbox"
				className="mt-0.5 size-5 shrink-0 accent-accent"
				checked={choice[key]}
				disabled={busy}
				onChange={(e) => onChoice({ ...choice, [key]: e.target.checked })}
			/>
			<span>{text}</span>
		</label>
	);
	return (
		<div className="grid gap-4">
			<strong className="type-body-strong">@{found.username}</strong>
			{found.in_use && (
				<Notice
					tone="warning"
					title={t("Bu bot oldin ishlatilgan", "Этот бот уже использовался")}
				>
					<span>
						{found.has_webhook
							? t(
									"Bot hozir boshqa xizmatga ulangan. Ulash u yerdagi webhook’ni almashtiradi va u xizmat xabar olmay qoladi.",
									"Бот сейчас подключён к другому сервису. Подключение заменит его webhook, и тот сервис перестанет получать сообщения.",
								)
							: t(
									"Botda eski sozlamalar bor. Belgilanmagan matn va rasm o‘zgarmaydi.",
									"У бота есть старые настройки. Тексты и фото без отметки не изменятся.",
								)}
					</span>
				</Notice>
			)}
			<dl className="m-0 grid gap-3">
				{rows
					.filter(([, key]) => current[key] || defaults[key])
					.map(([label, key]) => (
						<div key={key} className="grid min-w-0 gap-0.5">
							<dt className="type-small text-muted">{label}</dt>
							<dd className="m-0 type-small wrap-anywhere">
								{t("Hozir: ", "Сейчас: ")}
								{current[key] || "—"}
							</dd>
							<dd className="m-0 wrap-anywhere">
								{t("Do‘kondan: ", "Из магазина: ")}
								{defaults[key] || "—"}
							</dd>
						</div>
					))}
				<div className="grid min-w-0 gap-1">
					<dt className="type-small text-muted">{t("Rasm", "Фото")}</dt>
					<dd className="m-0 type-small">
						{current.has_photo
							? t("Hozir: rasm bor", "Сейчас: фото есть")
							: t("Hozir: rasm yo‘q", "Сейчас: фото нет")}
					</dd>
					<dd className="m-0 flex items-center gap-3">
						{t("Do‘kondan: ", "Из магазина: ")}
						{defaults.photo ? (
							<span
								aria-hidden="true"
								className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-full bg-accent-soft font-semibold text-link"
							>
								{defaults.photo_url ? (
									<img
										src={defaults.photo_url}
										alt=""
										referrerPolicy="no-referrer"
										className="size-full object-cover"
									/>
								) : (
									initials(defaults.name_uz)
								)}
							</span>
						) : (
							"—"
						)}
						{defaults.photo === "logo" && t("logotip", "логотип")}
						{defaults.photo === "initials" && t("bosh harflar", "инициалы")}
					</dd>
				</div>
				<div className="grid min-w-0 gap-0.5">
					<dt className="type-small text-muted">
						{t("Menyu tugmasi", "Кнопка меню")}
					</dt>
					<dd className="m-0">{defaults.menu_text}</dd>
				</div>
			</dl>
			<div className="grid gap-3">
				{option(
					"texts",
					t(
						"Nom va tavsiflarni do‘kon ma’lumotidan qo‘yish",
						"Взять имя и описания из данных магазина",
					),
				)}
				{defaults.photo &&
					option(
						"photo",
						t(
							"Rasmni do‘kon ma’lumotidan qo‘yish",
							"Взять фото из данных магазина",
						),
					)}
				{found.in_use &&
					option(
						"confirm",
						t(
							"Webhook, menyu tugmasi va belgilangan ma’lumotlar almashishiga roziman",
							"Согласен, что webhook, кнопка меню и отмеченные данные заменятся",
						),
					)}
			</div>
			<div className="flex flex-wrap gap-2">
				<Button
					disabled={busy || (found.in_use && !choice.confirm)}
					onClick={onConfirm}
				>
					{busy ? t("Ulanmoqda…", "Подключение…") : submit}
				</Button>
				<Button variant="secondary" disabled={busy} onClick={onCancel}>
					{t("Orqaga", "Назад")}
				</Button>
			</div>
		</div>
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
				<TokenForm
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
