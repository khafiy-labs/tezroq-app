// Connects a bot by its token. The platform panel and the seller admin use it.
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "./button";
import { controlClass, FormField } from "./components";
import { initials } from "./format";
import { ApiError } from "./session";
import { Notice } from "./states";

type BotTexts = Record<
	| "name_uz"
	| "name_ru"
	| "short_uz"
	| "short_ru"
	| "description_uz"
	| "description_ru"
	| "menu_text",
	string
>;
/** A bot that is not connected yet, and what the store data gives it. */
export type BotPreview = {
	username: string;
	/** This store already has the bot, so only the token and a foreign webhook change. */
	connected: boolean;
	/** The bot worked before. The API then needs a confirmation. */
	in_use: boolean;
	has_webhook: boolean;
	/** Another service gets the updates. An older API does not send these three. */
	foreign_webhook?: boolean;
	webhook_host?: string;
	/** Names this state. The connection sends it back. */
	revision?: string;
	current: BotTexts & { has_photo: boolean; photo_data?: string };
	defaults: BotTexts & {
		photo: "logo" | "initials" | "";
		photo_url: string;
	};
};

/** Refusals of the API with an Uzbek and a Russian text. */
export const connectProblems: Record<string, [string, string] | undefined> = {
	BOT_TOKEN_INVALID: [
		"Kalit noto‘g‘ri yoki eskirgan. BotFather’dan yangisini nusxalab, qayta qo‘ying.",
		"Ключ неверный или устарел. Скопируйте новый в BotFather и вставьте снова.",
	],
	BOT_TAKEN: [
		"Bu bot boshqa do‘konga ulangan yoki Tijoratchining umumiy boti. Boshqa bot yarating.",
		"Этот бот подключён к другому магазину или это общий бот Tijoratchi. Создайте другого бота.",
	],
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta urining.",
		"Telegram не ответил. Повторите чуть позже.",
	],
	BOT_RATE_LIMITED: [
		"Telegram juda ko‘p urinish uchun vaqtincha chekladi. Bir necha daqiqadan keyin qayta urining.",
		"Попыток слишком много, и Telegram временно их ограничил. Повторите через несколько минут.",
	],
	BOT_IN_USE: [
		"Bot sozlamalari shu orada o‘zgardi. Kalitni qayta qo‘yib, yana tekshiring.",
		"Настройки бота за это время изменились. Вставьте ключ снова и проверьте ещё раз.",
	],
};

const text = (ru: boolean) => (uz: string, russian: string) =>
	ru ? russian : uz;

export function NewBotSteps({ ru }: { ru: boolean }) {
	const t = text(ru);
	return (
		<ol className="m-0 grid gap-1 ps-5">
			<li>
				{t("Telegram’da oching:", "Откройте в Telegram:")}{" "}
				<Outside href="https://t.me/BotFather">@BotFather</Outside>
			</li>
			<li>
				<code className="type-code">/newbot</code>{" "}
				{t(
					"buyrug‘ini yuboring. Bot nomini, keyin bot foydalanuvchi nomini (username) yozing. U «bot» bilan tugaydi, masalan: atlas_bot.",
					"— отправьте эту команду. Введите название бота, затем имя пользователя бота (username). Оно заканчивается на «bot», например: atlas_bot.",
				)}
			</li>
			<li>
				{t(
					"BotFather javobida bot kalitini yuboradi: raqamlar, ikki nuqta va harflar. Kalitni to‘liq nusxalang.",
					"BotFather пришлёт ключ бота: цифры, двоеточие и буквы. Скопируйте ключ целиком.",
				)}
			</li>
		</ol>
	);
}

export function Outside({
	href,
	children,
}: {
	href: string;
	children: ReactNode;
}) {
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

/** Shows the bot of a token first. `Answer` is what the connection returns. */
export function TokenForm<Answer>({
	ru,
	submit,
	preview,
	connect: run,
	explain,
	onConnected,
	onRefused,
	onDone,
	onCancel,
	requireConsent = false,
}: {
	ru: boolean;
	requireConsent?: boolean;
	/** The button that connects the bot after the preview. */
	submit: string;
	preview: (token: string) => Promise<BotPreview>;
	connect: (
		token: string,
		choice: Choice,
		/** The state that the preview showed. An older API does not send it. */
		revision?: string,
	) => Promise<Answer>;
	explain: (error: Error) => string;
	onConnected: (answer: Answer) => Promise<void> | void;
	onRefused?: () => void;
	onDone?: () => void;
	onCancel?: () => void;
}) {
	const t = text(ru);
	const [token, setToken] = useState("");
	// The mutation cache keeps the variables of a mutation, so the token must not be one.
	const secret = useRef("");
	const forget = () => {
		secret.current = "";
	};
	const [choice, setChoice] = useState(nothing);
	const connect = useMutation({
		// Without a network the request must fail now. A paused one would keep the token.
		networkMode: "always",
		mutationFn: ({ choice, revision }: { choice: Choice; revision?: string }) =>
			run(secret.current, choice, revision),
		onSuccess: onConnected,
		onError: onRefused,
	});
	const check = useMutation({
		networkMode: "always",
		mutationFn: () => preview(secret.current),
		onSuccess: (found) => {
			// A new token of the same bot replaces nothing.
			if (found.connected && !found.foreign_webhook && !requireConsent) {
				save(found, nothing);
				return;
			}
			const fresh = !found.in_use && !found.connected;
			setChoice({
				texts: fresh,
				photo: fresh && !!found.defaults.photo,
				confirm: false,
			});
		},
		onError: forget,
	});
	const save = (found: BotPreview, choice: Choice) =>
		connect.mutate(
			{ choice, revision: found.revision },
			{
				onSuccess: onDone,
				onError: () => check.reset(),
				onSettled: forget,
			},
		);
	const busy = check.isPending || connect.isPending;
	const failed = check.error ?? connect.error;
	const wrongToken =
		failed instanceof ApiError &&
		["BOT_TOKEN_INVALID", "BOT_TAKEN"].includes(failed.code ?? "");
	// The form drops the key after each check, so the seller must paste it again.
	const pasteAgain =
		failed instanceof ApiError &&
		(failed.status === 0 ||
			["BOT_UNAVAILABLE", "BOT_RATE_LIMITED"].includes(failed.code ?? ""));
	const found = check.data;
	if (found && (requireConsent || !(found.connected && !found.foreign_webhook)))
		return (
			<Review
				requireConsent={requireConsent}
				ru={ru}
				found={found}
				choice={choice}
				onChoice={setChoice}
				submit={submit}
				busy={busy}
				onConfirm={() => save(found, choice)}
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
				label={t("Bot kaliti", "Ключ бота")}
				hint={t(
					"BotFather bergan kalitni nusxalab, shu yerga qo‘ying. Uni boshqalarga bermang.",
					"Скопируйте ключ от BotFather и вставьте сюда. Не передавайте его другим.",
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
			<p className="m-0 type-small text-muted">
				{t(
					"Bu botdan boshqa xizmat foydalanayotgan bo‘lsa, ulangach u xizmat bot xabarlarini olmay qoladi. Ulashdan oldin buni yana ko‘rsatamiz.",
					"Если этим ботом пользуется другой сервис, после подключения он перестанет получать сообщения бота. Перед подключением мы покажем это ещё раз.",
				)}
			</p>
			{failed && (
				<p role="alert" className="m-0 type-small text-danger">
					{explain(failed)}
					{pasteAgain &&
						t(
							" Kalit saqlanmadi, uni qayta qo‘ying.",
							" Ключ не сохранён, вставьте его снова.",
						)}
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
						{t("Yopish", "Закрыть")}
					</Button>
				)}
			</div>
		</form>
	);
}

export type Choice = { texts: boolean; photo: boolean; confirm: boolean };
const nothing: Choice = { texts: false, photo: false, confirm: false };

/** Shows what Telegram has now and what the store data gives, before anything changes. */
function Review({
	ru,
	found,
	choice,
	onChoice,
	submit,
	busy,
	onConfirm,
	onCancel,
	requireConsent,
}: {
	ru: boolean;
	requireConsent: boolean;
	found: BotPreview;
	choice: Choice;
	onChoice: (choice: Choice) => void;
	submit: string;
	busy: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const t = text(ru);
	const { current, defaults, connected } = found;
	const foreign = found.foreign_webhook ?? found.has_webhook;
	const risky = connected ? foreign : found.in_use;
	const host = found.webhook_host ? ` (${found.webhook_host})` : "";
	const rows = [
		[t("Nomi", "Название"), "name_uz"],
		[t("Nomi (ruscha)", "Название (русское)"), "name_ru"],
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
			{risky && (
				<Notice
					tone="warning"
					title={
						foreign
							? t(
									"Bu botdan boshqa xizmat foydalanmoqda",
									"Этим ботом пользуется другой сервис",
								)
							: t("Bu bot oldin ishlatilgan", "Этот бот уже использовался")
					}
				>
					<span>
						{foreign
							? t(
									`Bot hozir boshqa xizmatga ulangan${host}. Shu yerga ulasangiz, bot xabarlari Tijoratchiga keladi va o‘sha xizmat ularni olmay qoladi.`,
									`Бот сейчас подключён к другому сервису${host}. После подключения сообщения бота будут приходить в Tijoratchi, а тот сервис перестанет их получать.`,
								)
							: t(
									"Botda eski sozlamalar bor. Belgilanmagan matn va rasm o‘zgarmaydi.",
									"У бота есть старые настройки. Тексты и фото без отметки не изменятся.",
								)}
					</span>
				</Notice>
			)}
			{!connected && (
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
						<dd className="m-0 flex items-center gap-3 type-small">
							{current.photo_data?.startsWith("data:image/jpeg;base64,") && (
								<img
									src={current.photo_data}
									alt={t("Botning hozirgi rasmi", "Текущее фото бота")}
									className="size-14 rounded-full object-cover"
								/>
							)}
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
							{t(
								"Do‘konni ochadigan tugma",
								"Кнопка, которая открывает магазин",
							)}
						</dt>
						<dd className="m-0">{defaults.menu_text}</dd>
					</div>
				</dl>
			)}
			<div className="grid gap-3">
				{!connected &&
					option(
						"texts",
						t(
							"Nom va tavsiflarni do‘kon ma’lumotidan qo‘yish",
							"Взять название и описания из данных магазина",
						),
					)}
				{!connected &&
					defaults.photo &&
					option(
						"photo",
						t(
							"Rasmni do‘kon ma’lumotidan qo‘yish",
							"Взять фото из данных магазина",
						),
					)}
				{(risky || requireConsent) &&
					option(
						"confirm",
						(foreign
							? t(
									"Bot xabarlari Tijoratchiga kelishiga roziman. Oldingi xizmat ularni olmay qoladi, menyu tugmasi ham almashadi.",
									"Разрешаю получать сообщения бота в Tijoratchi. Прежний сервис перестанет их получать, кнопка меню тоже изменится.",
								)
							: t(
									"Bot xabarlari Tijoratchiga kelishiga va menyu tugmasi almashishiga roziman.",
									"Разрешаю получать сообщения бота в Tijoratchi и изменить кнопку меню.",
								)) +
							(connected
								? ""
								: t(
										" Belgilangan nom, tavsif va rasm ham almashadi.",
										" Отмеченные название, описания и фото тоже изменятся.",
									)),
					)}
			</div>
			<div className="flex flex-wrap gap-2">
				<Button
					disabled={busy || ((risky || requireConsent) && !choice.confirm)}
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
