// What only the owner of the store does with its bot: connect, replace, disconnect and test.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DraftOf } from "./opening/draft";
import { type BotPreview, NewBotSteps, TokenForm } from "./bot-connect";
import { Button, buttonVariants } from "./button";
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
	/**
	 * The opening flow keeps the choice and the names. It never gets the token.
	 * With managed bots the flow asks only for a username.
	 */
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
				{(managed ? !typed : typed) && (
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
				{managed && (typed || !manual) ? (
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
};
type ManagedAnswer = { enabled: boolean; request: ManagedRequest | null };
type UsernameAnswer = {
	username: string;
	status: "available" | "taken" | "invalid" | "unknown";
};
const usernamePattern = /^[a-z0-9_]{2,29}bot$/i;

/** A first username from the address, or from the name while the address is not selected. */
function suggestUsername(store: Store) {
	const source =
		store.slug && !/^store-[0-9a-f]+$/.test(store.slug)
			? store.slug
			: store.name;
	const base = source
		.toLowerCase()
		.replace(/[ʻʼ’‘'`]/g, "")
		.replace(/[^a-z0-9]+/g, "_")
		.slice(0, 25)
		.replace(/^_+|_+$/g, "");
	return base.length < 2 ? "" : `${base}_bot`;
}

/** The owner types a username, and the bot of the platform creates the store bot. */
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
	const [username, setUsername] = useState(
		() => typed?.value.username ?? suggestUsername(store),
	);
	const wanted = username.trim().replace(/^@/, "");
	const valid = usernamePattern.test(wanted);
	const [checked, setChecked] = useState(wanted);
	useEffect(() => {
		const timer = setTimeout(() => setChecked(wanted), 400);
		return () => clearTimeout(timer);
	}, [wanted]);
	// The one-time link stays in this component, not in storage or a cache.
	const [link, setLink] = useState<{ id: string; href: string }>();
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState("");
	const stateQuery = useQuery({
		queryKey,
		queryFn: ({ signal }) => request<ManagedAnswer>(path, { signal }),
		refetchInterval: (query) => {
			const current = query.state.data?.request?.state;
			return current === "awaiting" || current === "ready" ? 3000 : false;
		},
	});
	const current = stateQuery.data?.request;
	const active =
		current && ["awaiting", "ready", "candidate"].includes(current.state);
	const check = useQuery({
		queryKey: [...queryKey, "username", checked.toLowerCase()],
		queryFn: ({ signal }) =>
			request<UsernameAnswer>(
				`${path}/username?username=${encodeURIComponent(checked)}`,
				{ signal },
			),
		enabled:
			stateQuery.data?.enabled === true &&
			!active &&
			valid &&
			checked === wanted,
		retry: false,
	});
	const checking = valid && (checked !== wanted || check.isFetching);
	const status = checking ? undefined : check.data?.status;
	const taken = t(
		"Bu nom band. Boshqasini tanlang.",
		"Это имя занято. Выберите другое.",
	);
	const errorText = (err: unknown) => {
		if (err instanceof ApiError) {
			switch (err.code) {
				case "USERNAME_TAKEN":
					return taken;
				case "MANAGED_PENDING":
					return t(
						"Avvalgi so‘rov hali tugamagan. Uni davom ettiring yoki bekor qiling.",
						"Предыдущий запрос ещё не завершён. Продолжите или отмените его.",
					);
				case "MANAGED_EXPIRED":
					return t(
						"So‘rov vaqti tugagan. Qaytadan boshlang.",
						"Время запроса истекло. Начните заново.",
					);
				case "MANAGED_UNAVAILABLE":
					return t(
						"Bot yaratish xizmati hozir ishlamayapti. Birozdan keyin qayta urining.",
						"Сервис создания ботов сейчас не работает. Повторите чуть позже.",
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
				const { enabled, request: started } = await send<ManagedAnswer>(
					path,
					"POST",
					{ name: store.name.trim().slice(0, 64), username: wanted },
				);
				if (started?.link) setLink({ id: started.id, href: started.link });
				// The cached status contains no link.
				client.setQueryData(queryKey, {
					enabled,
					request: started && { ...started, link: undefined },
				});
			} else if (kind === "cancel") {
				await send<ManagedAnswer>(path, "DELETE");
				setLink(undefined);
				client.setQueryData(queryKey, { enabled: true, request: null });
			} else if (current?.candidate_id) {
				const result = await send<Answer>(`${path}/confirm`, "POST", {
					id: current.id,
					bot_id: current.candidate_id,
				});
				client.setQueryData(botKey(store), result);
			}
		} catch (err) {
			setProblem(errorText(err));
			if (err instanceof ApiError && err.code === "USERNAME_TAKEN")
				void check.refetch();
		} finally {
			void client.invalidateQueries({ queryKey, exact: true });
			setBusy(false);
		}
	}
	// The API matched the Telegram account and the exact username, and the owner
	// asked for this bot here. So the panel connects it without one more question.
	const candidate = current?.state === "candidate" ? current.id : "";
	const tried = useRef("");
	// biome-ignore lint/correctness/useExhaustiveDependencies: one automatic try for each request, also after another action ends.
	useEffect(() => {
		if (!candidate || busy || tried.current === candidate) return;
		tried.current = candidate;
		void action("confirm");
	}, [candidate, busy]);
	if (stateQuery.isPending)
		return (
			<p className="m-0 type-small text-muted">
				{t("Holat tekshirilmoqda…", "Проверяем состояние…")}
			</p>
		);
	if (stateQuery.error && !stateQuery.data)
		return (
			<div className="grid justify-items-start gap-2">
				<p role="alert" className="m-0 type-small text-danger">
					{errorText(stateQuery.error)}
				</p>
				<Button variant="secondary" onClick={() => void stateQuery.refetch()}>
					{t("Qayta urinish", "Повторить")}
				</Button>
			</div>
		);
	const failure = problem && (
		<p role="alert" className="m-0 type-small text-danger">
			{problem}
		</p>
	);
	if (active)
		return (
			<div className="grid justify-items-start gap-3">
				<p className="m-0 type-body-strong">@{current.suggested_username}</p>
				{current.state === "candidate" ? (
					problem ? (
						<Button disabled={busy} onClick={() => void action("confirm")}>
							{t("Botni ulash", "Подключить бота")}
						</Button>
					) : (
						<output className="type-small text-muted">
							{t(
								"Bot yaratildi. Do‘koningizga ulanmoqda…",
								"Бот создан. Подключаем к магазину…",
							)}
						</output>
					)
				) : link?.id === current.id ? (
					<>
						<p className="m-0 type-small text-muted">
							{t(
								"Telegram’da «Start» tugmasini, keyin «Botni yaratish» tugmasini bosib tasdiqlang. Bot do‘koningizga o‘zi ulanadi.",
								"В Telegram нажмите «Start», затем «Создать бота» и подтвердите. Бот подключится к магазину сам.",
							)}
						</p>
						<a
							href={link.href}
							target="_blank"
							rel="noreferrer"
							className={buttonVariants()}
						>
							{t("Telegram’da tasdiqlash", "Подтвердить в Telegram")}
						</a>
						<output className="type-small text-muted">
							{t("Tasdiqlashingizni kutyapmiz…", "Ждём подтверждения…")}
						</output>
					</>
				) : (
					<p className="m-0 type-small text-muted">
						{current.state === "ready"
							? t(
									"Telegram’da ochilgan suhbatda «Botni yaratish» tugmasini bosing.",
									"Нажмите «Создать бота» в открытом чате Telegram.",
								)
							: t(
									"Havola bir marta ko‘rsatiladi. Bekor qilib, qaytadan boshlang.",
									"Ссылка показывается один раз. Отмените запрос и начните заново.",
								)}
					</p>
				)}
				{failure}
				<Button
					variant="secondary"
					disabled={busy}
					onClick={() => void action("cancel")}
				>
					{t("So‘rovni bekor qilish", "Отменить запрос")}
				</Button>
			</div>
		);
	const refused = !wanted
		? undefined
		: !valid || status === "invalid"
			? t(
					"Lotin harflari, raqam yoki _ yozing. Oxiri «bot» bilan tugasin.",
					"Введите латинские буквы, цифры или _. В конце должно быть «bot».",
				)
			: status === "taken"
				? taken
				: undefined;
	return (
		<div className="grid gap-3">
			<FormField
				label={t("Bot foydalanuvchi nomi", "Имя пользователя бота")}
				hint={t(
					"Masalan: atlas_bot. Botni biz yaratib, do‘koningizga ulaymiz.",
					"Например: atlas_bot. Мы создадим бота и подключим его к магазину.",
				)}
				error={refused}
			>
				{(props) => (
					<input
						{...props}
						className={controlClass}
						value={username}
						maxLength={33}
						placeholder="atlas_bot"
						autoComplete="off"
						autoCapitalize="none"
						spellCheck={false}
						onChange={(e) => {
							setUsername(e.target.value);
							setProblem("");
							typed?.set({ username: e.target.value });
						}}
					/>
				)}
			</FormField>
			<div aria-live="polite" className="type-small">
				{checking ? (
					<span className="text-muted">
						{t("Tekshirilmoqda…", "Проверяем…")}
					</span>
				) : status === "available" ? (
					<span className="flex items-center gap-1 text-link">
						<Check size={16} />
						{t("Bu nom bo‘sh", "Имя свободно")}
					</span>
				) : (
					valid &&
					(status === "unknown" || check.isError) && (
						<span className="text-muted">
							{t(
								"Nomni hozir tekshirib bo‘lmadi. Band bo‘lsa, Telegram yaratishda aytadi.",
								"Сейчас не удалось проверить имя. Если оно занято, Telegram сообщит при создании.",
							)}
						</span>
					)
				)}
			</div>
			{failure}
			<Button
				className="justify-self-start"
				disabled={
					busy ||
					!valid ||
					checking ||
					status === "taken" ||
					status === "invalid"
				}
				aria-busy={busy}
				onClick={() => void action("start")}
			>
				{t("Botni yaratish", "Создать бота")}
			</Button>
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
