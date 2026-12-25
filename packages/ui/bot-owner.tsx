// What only the owner of the store does with its bot: connect, replace, disconnect and test.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import type { DraftOf } from "./opening/draft";
import {
	type BotPreview,
	NewBotSteps,
	Outside,
	TokenForm,
} from "./bot-connect";
import { Button } from "./button";
import { ConfirmDialog, controlClass, FormField } from "./components";
import { formatMoney } from "./format";
import { Card } from "./product-form";
import { ApiError, request, type Store } from "./session";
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

export function Token({
	store,
	ru,
	...props
}: {
	store: Store;
	ru: boolean;
	submit: string;
	requireConsent?: boolean;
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
	managed = false,
	typed,
}: {
	store: Store;
	cleaned?: boolean;
	ru: boolean;
	managed?: boolean;
	/** The opening flow keeps the choice and the names. It never gets the token. */
	typed?: DraftOf<"telegram">;
}) {
	const t = translate(ru);
	const mode = typed?.value.mode;
	const [manual, setManual] = useState(
		mode ? mode === "existing" : !managed && !typed,
	);
	const choose = (mode: "new" | "existing") => {
		setManual(mode === "existing");
		typed?.set({ mode });
	};
	return (
		<Card
			title={t("Botingizni ulang", "Подключите своего бота")}
			hint={t(
				"Mijozlar do‘koningizni shu bot orqali ochadi. Do‘kon va mahsulotlar botsiz ham saqlanadi.",
				"Клиенты откроют магазин через этого бота. Магазин и товары сохраняются и без бота.",
			)}
		>
			<div className="grid gap-3">
				{cleaned === false && (
					<Notice
						tone="warning"
						title={t(
							"Bot uzildi, lekin Telegram buni tasdiqlamadi",
							"Бот отключён, но Telegram это не подтвердил",
						)}
					>
						<span>
							{t(
								"Botda do‘konni ochadigan eski tugma qolgan bo‘lishi mumkin. Uni BotFather’da o‘chiring.",
								"В боте могла остаться старая кнопка магазина. Удалите её в BotFather.",
							)}
						</span>
					</Notice>
				)}
				{(managed || typed) && (
					<div className="flex flex-wrap gap-2">
						<Button
							variant={manual ? "secondary" : "primary"}
							onClick={() => choose("new")}
						>
							{t("Yangi bot yaratish", "Создать нового бота")}
						</Button>
						<Button
							variant={manual ? "primary" : "secondary"}
							onClick={() => choose("existing")}
						>
							{t("Mavjud botni ulash", "Подключить существующего")}
						</Button>
					</div>
				)}
				{managed && !manual ? (
					<ManagedCreate store={store} ru={ru} typed={typed} />
				) : (
					<>
						{!manual || !typed ? (
							<>
								{typed && (
									<ManualIdentity store={store} ru={ru} typed={typed} />
								)}
								<NewBotSteps ru={ru} />
							</>
						) : (
							<p className="m-0 type-small text-muted">
								{t(
									"BotFather’dan mavjud bot kalitini nusxalang.",
									"Скопируйте ключ существующего бота из BotFather.",
								)}
							</p>
						)}
						<Token
							store={store}
							ru={ru}
							requireConsent={!!typed}
							submit={t("Ulash", "Подключить")}
						/>
					</>
				)}
			</div>
		</Card>
	);
}

function CopyIdentity({
	value,
	label,
	ru,
}: {
	value: string;
	label: string;
	ru: boolean;
}) {
	const [copiedValue, setCopiedValue] = useState("");
	return (
		<Button
			variant="secondary"
			size="sm"
			disabled={!value.trim()}
			onClick={() =>
				void navigator.clipboard
					.writeText(value)
					.then(() => setCopiedValue(value))
					.catch(() => setCopiedValue(""))
			}
		>
			{copiedValue && copiedValue === value
				? ru
					? "Скопировано"
					: "Nusxalandi"
				: label}
		</Button>
	);
}
function ManualIdentity({
	store,
	ru,
	typed,
}: {
	store: Store;
	ru: boolean;
	typed: DraftOf<"telegram">;
}) {
	const t = translate(ru);
	const name = typed.value.name ?? store.name.slice(0, 64);
	const username =
		typed.value.username ??
		((store.slug ?? "shop").replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 24) ||
			"shop") + "_bot";
	return (
		<div className="grid gap-3">
			<FormField label={t("Bot nomi", "Название бота")}>
				{(props) => (
					<input
						{...props}
						className={controlClass}
						maxLength={64}
						value={name}
						onChange={(e) => typed.set({ name: e.target.value })}
					/>
				)}
			</FormField>
			<CopyIdentity
				value={name}
				label={t("Nomni nusxalash", "Скопировать название")}
				ru={ru}
			/>
			<FormField label={t("Bot foydalanuvchi nomi", "Имя пользователя бота")}>
				{(props) => (
					<input
						{...props}
						className={controlClass}
						maxLength={33}
						value={username}
						onChange={(e) => typed.set({ username: e.target.value })}
					/>
				)}
			</FormField>
			<CopyIdentity
				value={username}
				label={t(
					"Bot foydalanuvchi nomini nusxalash",
					"Скопировать имя пользователя",
				)}
				ru={ru}
			/>
		</div>
	);
}

type ManagedRequest = {
	id: string;
	state:
		| "awaiting"
		| "ready"
		| "candidate"
		| "connected"
		| "cancelled"
		| "expired";
	suggested_username: string;
	candidate_id?: string;
	candidate_username?: string;
	expires_at: string;
	link?: string;
	command?: string;
};
type ManagedAnswer = { enabled: boolean; request: ManagedRequest | null };

export function ManagedCreate({
	store,
	ru,
	typed,
}: {
	store: Store;
	ru: boolean;
	typed?: DraftOf<"telegram">;
}) {
	const t = translate(ru);
	const client = useQueryClient();
	const path = `${botPath(store)}/managed`;
	const queryKey = ["managed-bot", store.store_id];
	const [name, setName] = useState(
		typed?.value.name ?? store.name.slice(0, 64),
	);
	const [username, setUsername] = useState(
		() =>
			typed?.value.username ??
			(store.slug ?? store.name)
				.toLowerCase()
				.replace(/[^a-z0-9_]/g, "_")
				.slice(0, 25)
				.replace(/^_+|_+$/g, "") + "_bot",
	);
	// The short-lived link and proof stay in this component, not storage or
	// a mutation cache. A reload can cancel and create a fresh request.
	const [proof, setProof] = useState<ManagedRequest>();
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	const [copied, setCopied] = useState(false);
	const stateQuery = useQuery({
		queryKey,
		queryFn: ({ signal }) => request<ManagedAnswer>(path, { signal }),
		refetchInterval: (query) => {
			const current = query.state.data?.request?.state;
			return current === "awaiting" ||
				current === "ready" ||
				current === "candidate"
				? 3000
				: false;
		},
	});
	const current = stateQuery.data?.request;
	useEffect(() => {
		if (current?.state && current.state !== "awaiting") setProof(undefined);
	}, [current?.state]);
	const active =
		current && ["awaiting", "ready", "candidate"].includes(current.state);
	const errorText = (err: unknown) => {
		if (err instanceof ApiError) {
			switch (err.code) {
				case "MANAGED_PENDING":
					return t(
						"Avvalgi so‘rov hali tugamagan. Uni davom ettiring yoki bekor qiling.",
						"Предыдущий запрос ещё не завершён. Продолжите или отмените его.",
					);
				case "MANAGED_EXPIRED":
					return t(
						"So‘rov vaqti tugagan yoki boshqa bot yaratilgan. Qaytadan boshlang.",
						"Время запроса истекло или создан другой бот. Начните заново.",
					);
				case "MANAGED_UNAVAILABLE":
					return t(
						"Botni shu yerdan yaratib bo‘lmaydi. BotFather’da bot yarating va uni kaliti bilan ulang.",
						"Создать бота отсюда сейчас нельзя. Создайте бота в BotFather и подключите его по ключу.",
					);
				case "BOT_IN_USE":
					return t(
						"Bot yoki do‘kon sozlamasi shu orada o‘zgardi, bot ulanmadi. Holatni tekshirib, qayta urining.",
						"Настройки бота или магазина за это время изменились, бот не подключён. Проверьте состояние и повторите.",
					);
			}
		}
		return t(
			"Amal bajarilmadi. Internetni tekshirib, qayta urining.",
			"Действие не выполнено. Проверьте интернет и повторите.",
		);
	};
	async function action(kind: "start" | "cancel" | "confirm") {
		if (busy) return;
		setBusy(true);
		setProblem("");
		try {
			if (kind === "start") {
				const result = await send<ManagedAnswer>(path, "POST", {
					name: name.trim(),
					username: username.trim(),
				});
				setProof(result.request ?? undefined);
				setCopied(false);
				// The cached status contains no proof or link.
				const safe = result.request
					? { ...result.request, link: undefined, command: undefined }
					: null;
				client.setQueryData(queryKey, {
					enabled: result.enabled,
					request: safe,
				});
			} else if (kind === "cancel") {
				await send<ManagedAnswer>(path, "DELETE");
				setProof(undefined);
				client.setQueryData(queryKey, { enabled: true, request: null });
			} else if (current?.candidate_id) {
				const result = await send<Answer>(`${path}/confirm`, "POST", {
					id: current.id,
					bot_id: current.candidate_id,
				});
				setProof(undefined);
				client.setQueryData(botKey(store), result);
			}
			void client.invalidateQueries({ queryKey });
		} catch (err) {
			setProblem(errorText(err));
			void client.invalidateQueries({ queryKey });
		} finally {
			setBusy(false);
		}
	}
	if (stateQuery.isPending)
		return (
			<p className="m-0 type-small text-muted">
				{t("Holat tekshirilmoqda…", "Проверяем состояние…")}
			</p>
		);
	if (!stateQuery.data?.enabled)
		return (
			<p className="m-0 type-small text-muted">
				{t(
					"Botni shu yerdan yaratib bo‘lmaydi. BotFather’da bot yarating va uni kaliti bilan ulang.",
					"Создать бота отсюда сейчас нельзя. Создайте бота в BotFather и подключите его по ключу.",
				)}
			</p>
		);
	return (
		<div className="grid gap-3">
			{!active ? (
				<>
					<p className="m-0 type-small text-muted">
						{t(
							"Botni Telegram’da yaratasiz. Bot kalitini nusxalash shart emas.",
							"Создайте бота в Telegram. Копировать ключ бота не нужно.",
						)}
					</p>
					<FormField label={t("Bot nomi", "Название бота")}>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								value={name}
								maxLength={64}
								onChange={(e) => {
									setName(e.target.value);
									typed?.set({ name: e.target.value });
								}}
							/>
						)}
					</FormField>
					<FormField
						label={t("Bot foydalanuvchi nomi", "Имя пользователя бота")}
						hint={t(
							"Lotin harflari, raqam yoki _ belgisi. Oxiri «bot» bilan tugasin.",
							"Латинские буквы, цифры или _. В конце должно быть «bot».",
						)}
					>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								value={username}
								maxLength={33}
								placeholder="atlas_bot"
								onChange={(e) => {
									setUsername(e.target.value);
									typed?.set({ username: e.target.value });
								}}
							/>
						)}
					</FormField>
					<div className="flex flex-wrap gap-2">
						<CopyIdentity
							value={name}
							label={t("Nomni nusxalash", "Скопировать название")}
							ru={ru}
						/>
						<CopyIdentity
							value={username}
							label={t(
								"Bot foydalanuvchi nomini nusxalash",
								"Скопировать имя пользователя",
							)}
							ru={ru}
						/>
					</div>
					<Button
						disabled={
							busy ||
							!name.trim() ||
							!/^@?[A-Za-z0-9_]{2,29}bot$/i.test(username.trim())
						}
						onClick={() => void action("start")}
					>
						{t("Telegram’da yaratishni boshlash", "Начать создание в Telegram")}
					</Button>
				</>
			) : (
				<>
					<p className="m-0 font-semibold">@{current.suggested_username}</p>
					{current.state === "awaiting" && (
						<>
							{proof?.id === current.id && proof.link && proof.command ? (
								<>
									<p className="m-0 type-small text-muted">
										{t(
											"1. Buyruqni nusxalang. Boshqalarga bermang.",
											"1. Скопируйте команду. Не передавайте её другим.",
										)}
									</p>
									<code className="block break-all rounded-sm bg-surface p-2 type-code">
										{proof.command}
									</code>
									<Button
										variant="secondary"
										onClick={() => {
											void navigator.clipboard
												?.writeText(proof.command ?? "")
												.then(
													() => setCopied(true),
													() => setCopied(false),
												);
										}}
									>
										{copied
											? t("Nusxalandi", "Скопировано")
											: t("Buyruqni nusxalash", "Скопировать команду")}
									</Button>
									<p className="m-0 type-small text-muted">
										{t(
											"2. Telegram’ni ochib, buyruqni yuboring.",
											"2. Откройте Telegram и отправьте команду.",
										)}
									</p>
									<Outside href={proof.link}>
										{t("Telegram botini ochish", "Открыть Telegram-бота")}
									</Outside>
								</>
							) : (
								<p className="m-0 type-small text-muted">
									{t(
										"Bir martalik kod avval ko‘rsatilgan. Kod sizda yo‘q bo‘lsa, so‘rovni bekor qilib, yangisini yarating.",
										"Одноразовый код уже был показан. Если его нет, отмените запрос и создайте новый.",
									)}
								</p>
							)}
						</>
					)}
					{current.state === "ready" && (
						<p className="m-0 type-small text-muted">
							{t(
								"Telegram’da yaratish tugmasini bosing. Bot foydalanuvchi nomi aynan yuqoridagidek bo‘lsin.",
								"Нажмите кнопку создания в Telegram. Имя пользователя бота должно совпадать с указанным выше.",
							)}
						</p>
					)}
					{current.state === "candidate" && (
						<>
							<p className="m-0">
								{t(
									"Telegram bot yaratildi. Aynan shu botni do‘konga ulaysizmi?",
									"Бот создан в Telegram. Подключить именно его к магазину?",
								)}
							</p>
							<p className="m-0 font-semibold">@{current.candidate_username}</p>
							<p className="m-0 type-small text-muted">
								{t(
									"Bot do‘kon nomi, tavsifi va rasmini oladi. Savdo avtomatik ochilmaydi.",
									"Бот получит название, описание и фото магазина. Продажи автоматически не откроются.",
								)}
							</p>
							<Button disabled={busy} onClick={() => void action("confirm")}>
								{t("Shu botni ulash", "Подключить этого бота")}
							</Button>
						</>
					)}
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => void action("cancel")}
					>
						{t("So‘rovni bekor qilish", "Отменить запрос")}
					</Button>
					<p className="m-0 type-small text-muted">
						{t(
							"Bekor qilish Telegram’da yaratilgan botni o‘chirmaydi. Do‘kon ma’lumotlari saqlanadi.",
							"Отмена не удалит уже созданного бота в Telegram. Данные магазина сохранятся.",
						)}
					</p>
				</>
			)}
			{problem && (
				<p role="alert" className="m-0 type-small text-danger">
					{problem}
				</p>
			)}
		</div>
	);
}

/** The connected bot. The form with the texts is separate, because a form has no other form inside. */
export function ManageBot({
	store,
	bot,
	onRemoved,
	ru,
	practice = true,
}: {
	store: Store;
	bot: Bot;
	onRemoved: (answer: Answer) => void;
	ru: boolean;
	practice?: boolean;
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
			{practice && <Trial store={store} ru={ru} />}
			<Card
				title={t("Botni almashtirish yoki uzish", "Замена и отключение бота")}
				hint={t(
					"Bot kaliti begona odamga tushgan bo‘lsa, BotFather’da yangisini oling va shu yerda almashtiring.",
					"Если ключ бота попал к посторонним, получите новый в BotFather и замените его здесь.",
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
							{t("Bot kalitini almashtirish", "Заменить ключ бота")}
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
						`Mijozlar @${bot.username} orqali do‘konni ocholmaydi. Do‘kon, mahsulotlar va buyurtmalar saqlanadi. Botning shu sahifadagi matn va rasmi o‘chadi.`,
						`Клиенты не смогут открыть магазин через @${bot.username}. Магазин, товары и заказы сохранятся. Тексты и фото бота на этой странице удалятся.`,
					)}
					tone="danger"
					cancel={t("Yopish", "Закрыть")}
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
		id?: string;
		status?: "pending" | "confirmed" | "processing" | "ready" | "completed";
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
	const advance = useMutation({
		mutationFn: ({
			id,
			expected,
			status,
		}: {
			id: string;
			expected: string;
			status: string;
		}) =>
			send(`${path}/orders/${id}`, "POST", {
				expected_status: expected,
				status,
			}),
		onSettled: () => client.invalidateQueries({ queryKey }),
	});
	const stages = {
		pending: {
			label: t("Kutilmoqda", "Ожидает"),
			next: "confirmed",
			action: t("Tasdiqlash", "Подтвердить"),
		},
		confirmed: {
			label: t("Tasdiqlangan", "Подтверждён"),
			next: "processing",
			action: t("Tayyorlashni boshlash", "Начать подготовку"),
		},
		processing: {
			label: t("Tayyorlanmoqda", "Готовится"),
			next: "ready",
			action: t("Tayyor", "Готов"),
		},
		ready: {
			label: t("Tayyor", "Готов"),
			next: "completed",
			action: t("Yakunlash", "Завершить"),
		},
		completed: { label: t("Yakunlangan", "Завершён"), next: "", action: "" },
	};
	const { testers = [], orders = [] } = query.data ?? {};
	const time = (value: string) =>
		new Date(value).toLocaleString(ru ? "ru" : "uz", {
			dateStyle: "short",
			timeStyle: "short",
		});
	const error = link.error ?? end.error ?? advance.error ?? query.error;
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
			title={t("Mijoz sifatida sinash", "Проверка в роли клиента")}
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
						<li
							key={x.id ?? x.created_at}
							className="grid gap-2 rounded-sm bg-panel-sunken p-3"
						>
							<div>
								{time(x.created_at)} ·{" "}
								{formatMoney(
									{ amount_minor: x.total_minor, currency: "UZS" },
									ru ? "ru" : "uz",
								)}{" "}
								·{" "}
								{x.delivery
									? t("yetkazish", "доставка")
									: t("olib ketish", "самовывоз")}
							</div>
							{x.id && x.status && stages[x.status] && (
								<div className="flex flex-wrap items-center justify-between gap-2">
									<span className="font-medium text-ink">
										{stages[x.status].label}
									</span>
									{stages[x.status].next && (
										<Button
											size="sm"
											variant="secondary"
											disabled={advance.isPending}
											onClick={() =>
												advance.mutate({
													id: x.id!,
													expected: x.status!,
													status: stages[x.status!].next,
												})
											}
										>
											{stages[x.status].action}
										</Button>
									)}
								</div>
							)}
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
