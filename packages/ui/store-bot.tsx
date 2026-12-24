import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot as BotIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, FormField, StatusBadge } from "./components";
import { initials } from "./format";
import { ImagePicker, useOneImage } from "./image-picker";
import { useLoading } from "./loader";
import { Card } from "./product-form";
import { ApiError, request, type Store } from "./session";
import { canEditStore, changed, LinkActions, SaveBar } from "./settings";
import { EmptyState, LockedNotice, Notice } from "./states";
import { Failure } from "./stores";

type Values = {
	name_uz: string;
	name_ru: string;
	short_uz: string;
	short_ru: string;
	description_uz: string;
	description_ru: string;
	welcome_uz: string;
	welcome_ru: string;
	menu_text: string;
	photo_media: string;
};
type Text = Exclude<keyof Values, "photo_media">;
export type Bot = Values & {
	bot_id: string;
	username: string;
	app_url: string;
	/** Telegram opens t.me links with startapp only for such a bot. */
	has_main_app: boolean;
	version: number;
	photo_url: string;
	/** The last successful contact with Telegram. */
	synced_at: string | null;
	sync_error: string;
	retry_at: string | null;
	/** Items that Telegram does not have yet. */
	pending: string[];
	/** Fields with a value from the store data. The others are custom. */
	default_fields?: string[];
	/** What the store data gives now. An older API does not send it. */
	defaults?: Values & { photo: "logo" | "initials" | ""; photo_url: string };
};
type Answer = { bot?: Bot | null };
type Change = Partial<Values> & { default_photo?: true; apply?: string[] };
type Comparison = {
	current: Omit<Values, "photo_media" | "welcome_uz" | "welcome_ru">;
	/** Items that Telegram has with another value. */
	differs: string[];
};

const botPath = (store: Store) =>
	`stores/${encodeURIComponent(store.store_id)}/bot`;
const botKey = (store: Store) => ["store-bot", store.store_id];

export function useStoreBot(store: Store, enabled = true) {
	return useQuery({
		queryKey: botKey(store),
		queryFn: ({ signal }) => request<Answer>(botPath(store), { signal }),
		enabled,
	});
}

/** Link to the store or to one product in its own bot, or empty when the bot cannot open links. */
export function botLink(
	bot: Bot | null | undefined,
	slug: string | undefined,
	product = "",
) {
	if (!bot?.has_main_app || !slug) return "";
	return `https://t.me/${bot.username}?startapp=${slug}${product && `_${product}`}`;
}

/** Limits in characters, as on the server. The first field is for everybody, the second for Russian. */
const pairs = [
	{
		fields: ["name_uz", "name_ru"],
		limit: 64,
		rows: 0,
		label: ["Bot nomi", "Имя бота"],
	},
	{
		fields: ["short_uz", "short_ru"],
		limit: 120,
		rows: 2,
		label: ["Qisqa tavsif", "Краткое описание"],
		hint: ["Bot profilida ko‘rinadi", "Видно в профиле бота"],
	},
	{
		fields: ["description_uz", "description_ru"],
		limit: 512,
		rows: 5,
		label: ["Tavsif", "Описание"],
		hint: [
			"Xaridor botni birinchi marta ochganda ko‘radi",
			"Видно, когда покупатель открывает бота впервые",
		],
	},
] as const;
const welcome = {
	fields: ["welcome_uz", "welcome_ru"],
	limit: 1000,
	rows: 5,
	label: ["/start xabari", "Сообщение на /start"],
	hint: [
		"Bo‘sh qoldirsangiz, maydonda ko‘ringan matn yuboriladi",
		"Если оставить пустым, бот отправит текст, который виден в поле",
	],
} as const;
type Pair = (typeof pairs)[number] | typeof welcome;
const maxMenu = 32;
const required: Text[] = ["name_uz", "menu_text"];

const items: Record<string, [string, string]> = {
	webhook: ["/start xabariga javob", "Ответ на сообщение /start"],
	menu: ["Menyu tugmasi", "Кнопка меню"],
	name_uz: ["Bot nomi (o‘zbekcha)", "Имя бота (на узбекском)"],
	name_ru: ["Bot nomi (ruscha)", "Имя бота (на русском)"],
	short_uz: ["Qisqa tavsif (o‘zbekcha)", "Краткое описание (на узбекском)"],
	short_ru: ["Qisqa tavsif (ruscha)", "Краткое описание (на русском)"],
	description_uz: ["Tavsif (o‘zbekcha)", "Описание (на узбекском)"],
	description_ru: ["Tavsif (ruscha)", "Описание (на русском)"],
	photo: ["Bot rasmi", "Фото бота"],
};
const reasons: Record<string, [string, string]> = {
	BOT_TOKEN_REVOKED: [
		"Bot tokeni ishlamayapti. Uni yangilash uchun Tezroq bilan bog‘laning.",
		"Токен бота не работает. Чтобы обновить его, свяжитесь с Tezroq.",
	],
	BOT_RATE_LIMITED: [
		"Telegram tez-tez o‘zgartirishni vaqtincha chekladi.",
		"Telegram временно ограничил частые изменения.",
	],
	BOT_REJECTED: [
		"Telegram bu ma’lumotlarni qabul qilmadi. Ularni o‘zgartirib, qayta saqlang.",
		"Telegram не принял эти данные. Измените их и сохраните снова.",
	],
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta yuboring.",
		"Telegram не ответил. Отправьте ещё раз немного позже.",
	],
};
const refusals: Record<string, [string, string]> = {
	BOT_TOKEN_REVOKED: reasons.BOT_TOKEN_REVOKED,
	BOT_RATE_LIMITED: reasons.BOT_RATE_LIMITED,
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta urining.",
		"Telegram не ответил. Повторите чуть позже.",
	],
	BOT_NOT_FOUND: [
		"Bot bu do‘kondan uzilgan",
		"Бот больше не подключён к магазину",
	],
	STORE_SUSPENDED: ["Do‘kon to‘xtatilgan", "Магазин приостановлен"],
	BOTS_DISABLED: [
		"Botlar hozircha o‘chirilgan. Keyinroq urinib ko‘ring",
		"Боты временно отключены. Попробуйте позже",
	],
};

/** A request without new values sends saved items to Telegram again. */
const sendsAgain = (body: Change) =>
	Object.keys(body).every((key) => key === "apply");

/** The server counts characters, and `length` counts an emoji as two. */
const size = (text: string) => [...text].length;
const moment = (value: string, ru: boolean) =>
	new Date(value).toLocaleString(ru ? "ru" : "uz", {
		dateStyle: "short",
		timeStyle: "short",
	});

/** Mount it with the store ID as the key. */
export function StoreBotPage({ store, ru }: { store: Store; ru: boolean }) {
	const editable = canEditStore(store.permissions);
	const query = useStoreBot(store, editable);
	useLoading(editable && query.isPending);
	if (!editable)
		return (
			<LockedNotice>
				{ru
					? "Эту страницу открывают сотрудники, которые могут менять настройки магазина."
					: "Bu sahifani do‘kon sozlamalarini o‘zgartira oladigan xodimlar ochadi."}
			</LockedNotice>
		);
	if (query.data?.bot)
		return (
			<Fields
				// A new bot starts with its own texts.
				key={query.data.bot.bot_id}
				store={store}
				bot={query.data.bot}
				reload={async () => (await query.refetch()).isSuccess}
				ru={ru}
			/>
		);
	if (query.error)
		return (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		);
	if (!query.data) return null;
	return (
		<Card title="Telegram bot">
			<EmptyState
				icon={<BotIcon size={24} strokeWidth={1.8} />}
				title={
					ru
						? "К вашему магазину не подключён бот"
						: "Do‘koningizga bot ulanmagan"
				}
				text={
					ru
						? "Чтобы подключить его, свяжитесь с Tezroq."
						: "Ulash uchun Tezroq bilan bog‘laning."
				}
			/>
		</Card>
	);
}

function Fields({
	store,
	bot,
	reload,
	ru,
}: {
	store: Store;
	bot: Bot;
	/** Reads the bot again. False means that the request failed. */
	reload: () => Promise<boolean>;
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const [draft, setDraft] = useState<Partial<Record<Text, string>>>({});
	const image = useOneImage(store.store_id);
	const { queue, picture, uploading } = image;
	const [plain, setPlain] = useState(false);
	const [reloading, setReloading] = useState(false);
	const notice = useRef<HTMLDivElement>(null);
	const changes: Change = changed<Values>(bot, {
		...Object.fromEntries(
			Object.entries(draft).map(([key, value]) => [key, value.trim()]),
		),
		...(picture?.media && { photo_media: picture.media }),
	});
	if (plain) changes.default_photo = true;
	const dirty = Object.keys(changes).length > 0 || uploading;
	/** Without changes the server sends only the pending items again. */
	const save = useMutation({
		mutationFn: (body: Change) =>
			request<Answer>(botPath(store), {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ expected_version: bot.version, ...body }),
			}),
		onSuccess: (result, body) => {
			client.setQueryData(botKey(store), result);
			compare.reset();
			if (sendsAgain(body)) return;
			setDraft({});
			setPlain(false);
			queue.clear();
		},
	});
	const compare = useMutation({
		mutationFn: () => request<Comparison>(`${botPath(store)}/telegram`),
	});
	const resent = !!save.variables && sendsAgain(save.variables);
	const refusal = save.error instanceof ApiError ? save.error : undefined;
	const stale = refusal?.code === "STALE_BOT";
	const failure = (refusal?.code && refusals[refusal.code]?.[i]) || save.error;
	const troubled = !!bot.sync_error || bot.pending.length > 0;
	// The save button is at the end of the page, and the notice is at the start.
	useEffect(() => {
		if (save.data || save.error) notice.current?.focus();
	}, [save.data, save.error]);

	function problem(field: Text, limit: number) {
		const value = changes[field];
		if (value !== undefined && !value && required.includes(field))
			return ru ? "Заполните поле" : "Maydonni to‘ldiring";
		if (value !== undefined && size(value) > limit)
			return ru ? `Не больше ${limit} знаков` : `Ko‘pi bilan ${limit} ta belgi`;
		if (refusal?.code === "INVALID_BOT" && refusal.field === field)
			return ru ? "Это значение не подходит" : "Bu qiymat mos emas";
	}
	const valid =
		[...pairs, welcome].every(({ fields, limit }) =>
			fields.every((field) => !problem(field, limit)),
		) && !problem("menu_text", maxMenu);

	const greetings: Partial<Record<Text, string>> = {
		welcome_uz: bot.defaults?.welcome_uz,
		welcome_ru:
			(draft.welcome_uz ?? bot.welcome_uz).trim() || bot.defaults?.welcome_ru,
	};
	/** An empty greeting is the default one, so the store data always fills it. */
	const standard = (field: Text) =>
		bot.defaults &&
		(field.startsWith("welcome") ? "" : bot.defaults[field as Text]);
	function control(
		field: Text,
		label: string,
		limit: number,
		rows: number,
		hint?: string,
	) {
		const value = draft[field] ?? bot[field];
		const base = standard(field);
		const custom = base !== undefined && value.trim() !== base;
		const old =
			custom && !(field in draft) && bot.default_fields?.includes(field);
		const props = {
			name: field,
			value,
			placeholder: greetings[field],
			onChange: (e: { target: { value: string } }) => {
				setDraft({ ...draft, [field]: e.target.value });
				save.reset();
			},
		};
		const input = (
			<FormField
				label={label}
				required={required.includes(field)}
				error={problem(field, limit)}
				hint={[
					hint,
					`${size(value.trim())}/${limit}`,
					base !== undefined &&
						(old
							? ru
								? "Данные магазина изменились"
								: "Do‘kon ma’lumoti o‘zgargan"
							: custom
								? ru
									? "Изменено"
									: "O‘zgartirilgan"
								: ru
									? "Стандартное"
									: "Standart"),
				]
					.filter(Boolean)
					.join(" · ")}
			>
				{(aria) =>
					rows ? (
						<textarea
							{...aria}
							{...props}
							rows={rows}
							className={cn(controlClass, "resize-y")}
						/>
					) : (
						<input {...aria} {...props} className={controlClass} />
					)
				}
			</FormField>
		);
		return (
			<div key={field} className="grid min-w-0 justify-items-stretch gap-1">
				{input}
				{custom && (
					<Button
						variant="ghost"
						size="sm"
						className="justify-self-start"
						aria-description={label}
						onClick={() => {
							setDraft({ ...draft, [field]: base });
							save.reset();
						}}
					>
						{ru ? "Вернуть стандартное" : "Standartga qaytarish"}
					</Button>
				)}
			</div>
		);
	}
	const both = (pair: Pair) => (
		<div
			key={pair.fields[0]}
			className="grid min-w-0 items-start gap-4 md:grid-cols-2"
		>
			{pair.fields.map((field, russian) =>
				control(
					field,
					`${pair.label[i]} ${
						[
							["(o‘zbekcha)", "(на узбекском)"],
							["(ruscha)", "(на русском)"],
						][russian][i]
					}`,
					pair.limit,
					pair.rows,
					russian && pair !== welcome
						? ru
							? "Если пусто, виден узбекский текст"
							: "Bo‘sh bo‘lsa, o‘zbekcha matn chiqadi"
						: "hint" in pair
							? pair.hint[i]
							: undefined,
				),
			)}
		</div>
	);
	const photo =
		picture?.preview ?? (plain ? bot.defaults?.photo_url : bot.photo_url);
	const live = compare.data;
	return (
		<form
			noValidate
			className="min-w-0 max-w-4xl"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty && valid && !uploading) save.mutate(changes);
			}}
		>
			<fieldset
				disabled={save.isPending || reloading}
				className="m-0 grid min-w-0 gap-4 border-0 p-0"
			>
				{stale ? (
					<Notice
						ref={notice}
						tone="warning"
						title={
							ru
								? "Данные бота изменили в другом месте"
								: "Bot ma’lumotlari boshqa joyda o‘zgardi"
						}
						action={
							<Button
								variant="secondary"
								size="sm"
								onClick={async () => {
									setReloading(true);
									if (await reload()) save.reset();
									setReloading(false);
								}}
							>
								{ru ? "Обновить" : "Yangilash"}
							</Button>
						}
					>
						<span>
							{ru
								? "Ваш текст не потерян. Обновите данные, проверьте поля и сохраните снова."
								: "Siz yozgan matn yo‘qolmaydi. Ma’lumotlarni yangilang, maydonlarni tekshiring va qayta saqlang."}
						</span>
					</Notice>
				) : (
					troubled && (
						<Notice
							ref={notice}
							tone="warning"
							title={
								bot.pending.length
									? ru
										? "Сохранено, но не всё дошло до Telegram"
										: "Saqlangan, lekin hammasi Telegramga yetmadi"
									: ru
										? "Нет связи бота с Telegram"
										: "Bot Telegram bilan bog‘lana olmayapti"
							}
							action={
								bot.pending.length > 0 &&
								bot.sync_error !== "BOT_TOKEN_REVOKED" && (
									<Button
										variant="secondary"
										size="sm"
										onClick={() => save.mutate({})}
									>
										{ru ? "Отправить ещё раз" : "Qayta yuborish"}
									</Button>
								)
							}
						>
							{bot.pending.length > 0 && (
								<ul className="m-0 list-disc ps-5">
									{bot.pending.map((item) => (
										<li key={item}>{items[item]?.[i] ?? item}</li>
									))}
								</ul>
							)}
							{reasons[bot.sync_error] && (
								<span>{reasons[bot.sync_error][i]}</span>
							)}
							{bot.retry_at && (
								<span>
									{ru
										? `Повторить можно после ${moment(bot.retry_at, ru)}.`
										: `Qayta yuborish mumkin bo‘ladigan vaqt: ${moment(bot.retry_at, ru)}.`}
								</span>
							)}
							{resent && save.error && (
								<span className="text-danger">
									{typeof failure === "string"
										? failure
										: ru
											? "Не отправлено"
											: "Yuborilmadi"}
								</span>
							)}
						</Notice>
					)
				)}
				<Card
					title={ru ? "Ваш бот" : "Botingiz"}
					hint={
						ru
							? "Имя пользователя меняется только в BotFather."
							: "Username faqat BotFather’da o‘zgaradi."
					}
				>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="grid min-w-0">
							<span className="flex flex-wrap items-center gap-2">
								<strong className="text-ink">@{bot.username}</strong>
								<StatusBadge
									tone={
										bot.sync_error === "BOT_TOKEN_REVOKED"
											? "danger"
											: troubled || live?.differs.length
												? "warning"
												: bot.synced_at
													? "success"
													: "neutral"
									}
								>
									{bot.sync_error === "BOT_TOKEN_REVOKED"
										? ru
											? "Бот не работает"
											: "Bot ishlamayapti"
										: troubled
											? ru
												? "Синхронизация не завершена"
												: "Sinxronlash tugamagan"
											: live?.differs.length
												? ru
													? "В Telegram другие данные"
													: "Telegramda boshqa ma’lumot"
												: bot.synced_at
													? ru
														? "Работает, данные совпадают"
														: "Ishlayapti, ma’lumotlar mos"
													: ru
														? "Ещё не синхронизирован"
														: "Hali sinxronlanmagan"}
								</StatusBadge>
							</span>
							{bot.synced_at && (
								<span className="type-small text-muted">
									{ru
										? "Последняя связь с Telegram: "
										: "Telegram bilan oxirgi aloqa: "}
									{moment(bot.synced_at, ru)}
								</span>
							)}
						</div>
						<div className="flex flex-wrap gap-2">
							<LinkActions
								href={`https://t.me/${bot.username}`}
								open={ru ? "Открыть бота" : "Botni ochish"}
								ru={ru}
							/>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-4 border-t border-divider pt-4">
						<span
							aria-hidden="true"
							className="grid size-22 shrink-0 place-items-center overflow-hidden rounded-full bg-accent-soft type-title font-semibold text-link"
						>
							{photo ? (
								<img
									src={photo}
									alt=""
									referrerPolicy="no-referrer"
									className="size-full object-cover"
								/>
							) : (
								initials(draft.name_uz ?? bot.name_uz)
							)}
						</span>
						<div className="grid min-w-0 flex-[1_1_16rem] gap-2">
							{(store.permissions?.includes("media.write") ?? true) && (
								<ImagePicker
									image={image}
									// A bot photo can be replaced, but not removed.
									shown={plain}
									label={ru ? "Файл фото бота" : "Bot rasmi fayli"}
									hint={
										ru
											? "Квадратный PNG, JPG или WebP."
											: "Kvadrat PNG, JPG yoki WebP."
									}
									ru={ru}
									onSelect={() => {
										setPlain(false);
										save.reset();
									}}
									onRemove={() => {
										setPlain(false);
										save.reset();
									}}
								/>
							)}
							{bot.defaults?.photo && !plain && !picture && (
								<Button
									variant="ghost"
									size="sm"
									className="justify-self-start"
									onClick={() => {
										setPlain(true);
										save.reset();
									}}
								>
									{bot.defaults.photo === "logo"
										? ru
											? "Поставить логотип магазина"
											: "Do‘kon logotipini qo‘yish"
										: ru
											? "Поставить фото с инициалами"
											: "Bosh harfli rasm qo‘yish"}
								</Button>
							)}
							<p className="m-0 type-small text-muted">
								{ru
									? "Здесь видно последнее фото, загруженное через эту страницу. Фото из BotFather здесь не видно."
									: "Bu yerda shu sahifadan yuklangan oxirgi rasm ko‘rinadi. BotFather’da qo‘yilgan rasm ko‘rinmaydi."}
							</p>
							{refusal?.field === "photo_media" && (
								<p role="alert" className="m-0 type-small text-danger">
									{ru
										? "Это фото не подходит. Загрузите другое."
										: "Bu rasm mos emas. Boshqasini yuklang."}
								</p>
							)}
						</div>
					</div>
				</Card>
				<Card
					title={ru ? "Что сейчас в Telegram" : "Telegramda hozir nima bor"}
					hint={
						ru
							? "Имя и тексты можно изменить и в BotFather. Сравните их с сохранёнными здесь."
							: "Nom va matnlarni BotFather’da ham o‘zgartirish mumkin. Ularni shu yerda saqlangani bilan solishtiring."
					}
				>
					<div className="grid gap-3">
						<Button
							variant="secondary"
							className="justify-self-start"
							disabled={compare.isPending}
							onClick={() => compare.mutate()}
						>
							{compare.isPending
								? ru
									? "Проверяем…"
									: "Tekshirilmoqda…"
								: ru
									? "Сравнить с Telegram"
									: "Telegram bilan solishtirish"}
						</Button>
						{compare.error && (
							<p role="alert" className="m-0 type-small text-danger">
								{(compare.error instanceof ApiError &&
									refusals[compare.error.code ?? ""]?.[i]) ||
									(ru ? "Не удалось сравнить" : "Solishtirib bo‘lmadi")}
							</p>
						)}
						{live && !live.differs.length && (
							<output className="type-small text-success">
								{ru ? "Всё совпадает" : "Hammasi mos"}
							</output>
						)}
						{live && live.differs.length > 0 && (
							<>
								<ul className="m-0 grid list-none gap-3 p-0">
									{live.differs.map((item) => (
										<li key={item} className="grid min-w-0 gap-1">
											<strong className="type-small text-ink">
												{items[item]?.[i] ?? item}
											</strong>
											{(item === "menu" || item in live.current) && (
												<span className="type-small wrap-anywhere whitespace-pre-line text-muted">
													{ru ? "В Telegram: " : "Telegramda: "}
													{live.current[
														(item === "menu"
															? "menu_text"
															: item) as keyof Comparison["current"]
													] || "—"}
													{"\n"}
													{ru ? "Здесь: " : "Bu yerda: "}
													{bot[
														item === "menu" ? "menu_text" : (item as Text)
													] || "—"}
												</span>
											)}
										</li>
									))}
								</ul>
								<p className="m-0 type-small text-muted">
									{ru
										? "Telegram получит сохранённые здесь данные. Значения из Telegram заменятся."
										: "Telegram shu yerda saqlangan ma’lumotlarni oladi. Telegramdagi qiymatlar almashadi."}
								</p>
								<Button
									className="justify-self-start"
									onClick={() => save.mutate({ apply: live.differs })}
								>
									{ru ? "Применить в Telegram" : "Telegram’da qo‘llash"}
								</Button>
								{resent && save.error && !troubled && (
									<p role="alert" className="m-0 type-small text-danger">
										{typeof failure === "string"
											? failure
											: ru
												? "Не отправлено"
												: "Yuborilmadi"}
									</p>
								)}
							</>
						)}
						<div className="grid gap-1 border-t border-divider pt-3 type-small text-muted">
							<strong className="text-ink">
								{ru
									? "Настраивается вручную в BotFather"
									: "BotFather’da qo‘lda sozlash kerak"}
							</strong>
							<span>Username</span>
							<span className="wrap-anywhere">
								Main Mini App:{" "}
								{bot.has_main_app
									? ru
										? "включён"
										: "yoqilgan"
									: ru
										? `не включён. Адрес: ${bot.app_url}`
										: `yoqilmagan. Manzil: ${bot.app_url}`}
							</span>
						</div>
					</div>
				</Card>
				<Card title={ru ? "Имя и описание" : "Nomi va tavsifi"}>
					{pairs.map(both)}
				</Card>
				<Card title={ru ? "Сообщение и кнопка" : "Xabar va tugma"}>
					{both(welcome)}
					{control(
						"menu_text",
						ru ? "Текст кнопки меню" : "Menyu tugmasi matni",
						maxMenu,
						0,
						ru ? "Одинаковый для всех языков" : "Hamma tillar uchun bir xil",
					)}
				</Card>
				<SaveBar
					ru={ru}
					dirty={dirty}
					valid={valid}
					wait={
						uploading
							? ru
								? "Фото загружается"
								: "Rasm yuklanmoqda"
							: undefined
					}
					saved={save.isSuccess && !resent}
					error={stale || resent ? undefined : failure}
					onReset={() => {
						setDraft({});
						setPlain(false);
						queue.clear();
						save.reset();
					}}
				/>
			</fieldset>
		</form>
	);
}
