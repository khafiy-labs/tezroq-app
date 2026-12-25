import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot as BotIcon, Check, Copy, ExternalLink, Link2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Outside } from "./bot-connect";
import { ManagedCreate, Token } from "./bot-owner";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, FormField } from "./components";
import { useLoading } from "./loader";
import { useSalesState } from "./sales-state";
import { ApiError, type MyStores, request, type Store } from "./session";
import { botKey, useStoreBot } from "./store-bot";

type State = {
	enabled: boolean;
	required: boolean;
	domain: string;
	slug: string;
	suggested: string;
	address_set: boolean;
	complete: boolean;
	skipped: boolean;
	available?: boolean;
	availability?: "invalid" | "taken" | "available";
	alternatives: string[];
	bot_username?: string;
	bot_ready: boolean;
	main_app: boolean;
};
const t = (ru: boolean, uz: string, russian: string) => (ru ? russian : uz);
const key = (s: Store) => ["store-onboarding", s.store_id];
const path = (s: Store) =>
	`stores/${encodeURIComponent(s.store_id)}/onboarding`;
const owner = (s: Store) => s.role === "owner" && !s.support_until;
const valid = (v: string) =>
	/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v) && !v.includes("--");
const post = (s: Store, action: string, slug?: string) =>
	request<State>(path(s), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action, ...(slug ? { slug } : {}) }),
	});
export function useOnboarding(s: Store, enabled = true) {
	return useQuery({
		queryKey: key(s),
		queryFn: ({ signal }) => request<State>(path(s), { signal }),
		enabled: enabled && owner(s),
		retry: false,
	});
}
export function Steps({ step, ru }: { step: number; ru: boolean }) {
	const labels = [
		t(ru, "Do‘koningiz", "Ваш магазин"),
		t(ru, "Do‘kon havolasi", "Адрес магазина"),
		"Telegram",
	];
	return (
		<ol className="m-0 grid list-none grid-cols-3 gap-2 p-0">
			{labels.map((label, i) => (
				<li
					key={label}
					aria-current={step === i + 1 ? "step" : undefined}
					className={cn(
						"grid gap-1.5 text-center type-caption min-w-0",
						step === i + 1 ? "text-link font-semibold" : "text-muted",
					)}
				>
					<span
						className={cn(
							"mx-auto grid size-7 place-items-center rounded-full border",
							step >= i + 1
								? "border-accent bg-accent-soft text-link"
								: "border-divider",
						)}
					>
						{step > i + 1 ? <Check size={15} /> : i + 1}
					</span>
					<span className="wrap-anywhere">{label}</span>
				</li>
			))}
		</ol>
	);
}
function addressProblem(e: unknown, ru: boolean) {
	const code = e instanceof ApiError ? e.code : undefined;
	if (code === "ADDRESS_TAKEN")
		return t(
			ru,
			"Bu manzilni hozirgina boshqa do‘kon oldi. Boshqasini yozing.",
			"Этот адрес только что занял другой магазин. Введите другой.",
		);
	if (code === "ADDRESS_LOCKED")
		return t(
			ru,
			"Manzil boshqa oynada saqlandi. Holatni yangilang.",
			"Адрес сохранён в другом окне. Обновите состояние.",
		);
	if (code === "BOT_NOT_READY")
		return t(
			ru,
			"Bot hali to‘liq ulanmagan. Holatini tekshiring.",
			"Бот ещё не подключён полностью. Проверьте его состояние.",
		);
	return t(
		ru,
		"Saqlanmadi. Yozganingiz shu sahifada turibdi, qayta urining.",
		"Не сохранено. Введённое осталось на странице, повторите.",
	);
}
function remember(s: Store) {
	return `tezroq:onboarding-address:${s.store_id}`;
}
function initial(s: Store, state: State) {
	try {
		return localStorage.getItem(remember(s)) ?? state.suggested;
	} catch {
		return state.suggested;
	}
}
function Address({
	store,
	state,
	ru,
	onDone,
}: {
	store: Store;
	state: State;
	ru: boolean;
	onDone?: () => void;
}) {
	const client = useQueryClient();
	const [slug, setSlug] = useState(() => initial(store, state));
	const [checked, setChecked] = useState(slug);
	const [copied, setCopied] = useState(false);
	const sales = useSalesState(store, state.address_set);
	const ready =
		state.bot_ready &&
		!store.suspended_reason &&
		(sales.data?.state === "live" || sales.data?.state === "inquiries_only");

	useEffect(() => {
		const timer = setTimeout(() => setChecked(slug), 350);
		return () => clearTimeout(timer);
	}, [slug]);
	const check = useQuery({
		queryKey: [...key(store), "check", checked],
		queryFn: ({ signal }) =>
			request<State>(`${path(store)}?slug=${encodeURIComponent(checked)}`, {
				signal,
			}),
		enabled: !!slug && !state.address_set && slug === checked,
		retry: false,
	});
	const save = useMutation({
		mutationFn: () => post(store, "claim", slug),
		onSuccess: async (result) => {
			client.setQueryData(key(store), result);
			void client.invalidateQueries({ queryKey: ["store", store.store_id] });
			client.setQueriesData<MyStores>(
				{ queryKey: ["my-stores"] },
				(old) =>
					old && {
						...old,
						stores: old.stores.map((s) =>
							s.store_id === store.store_id ? { ...s, slug: result.slug } : s,
						),
					},
			);
			try {
				localStorage.removeItem(remember(store));
			} catch {}
			onDone?.();
		},
		onError: () => {
			void client.invalidateQueries({ queryKey: key(store) });
		},
	});
	const update = (v: string) => {
		setSlug(v.toLowerCase());
		setCopied(false);
		save.reset();
		try {
			localStorage.setItem(remember(store), v.toLowerCase());
		} catch {}
	};
	const value = state.address_set ? state.slug : slug;
	const url = `https://${value}.${state.domain}`;
	const pending = slug !== checked || check.isFetching;
	const available = check.data?.available === true && !pending;
	const error = save.error
		? addressProblem(save.error, ru)
		: !valid(slug)
			? t(
					ru,
					"3–63 ta lotin harfi, raqam yoki chiziqcha kiriting.",
					"Введите 3–63 латинские буквы, цифры или дефис.",
				)
			: check.isError
				? t(
						ru,
						"Tekshirib bo‘lmadi. Qayta urining.",
						"Не удалось проверить. Повторите.",
					)
				: check.data?.available === false && !pending
					? check.data.availability === "invalid"
						? t(ru, "Bu nomdan foydalanib bo‘lmaydi.", "Этот адрес недоступен.")
						: check.data.availability === "taken"
							? t(
									ru,
									"Bu manzil band. Boshqasini yozing.",
									"Этот адрес занят. Введите другой.",
								)
							: t(
									ru,
									"Bu manzil band yoki ruxsat etilmagan.",
									"Адрес занят или недоступен.",
								)
					: undefined;
	return (
		<div className="grid min-w-0 gap-4">
			{state.address_set ? (
				<div className="grid gap-2">
					<div className="flex items-center gap-2 text-link type-small font-semibold">
						<Check size={18} />
						{t(ru, "Manzil saqlandi", "Адрес сохранён")}
					</div>
					<div className="flex min-w-0 items-center gap-2 rounded-sm border border-divider bg-panel-sunken p-3">
						<span className="min-w-0 flex-1 break-all type-small">{url}</span>
						<Button
							variant="secondary"
							aria-label={t(
								ru,
								"Sinash uchun nusxalash",
								"Скопировать для проверки",
							)}
							onClick={() =>
								void navigator.clipboard
									.writeText(url)
									.then(() => setCopied(true))
									.catch(() => setCopied(false))
							}
						>
							<Copy size={16} />
							{copied ? t(ru, "Nusxalandi", "Скопировано") : ""}
						</Button>
					</div>
					<p className="m-0 type-small text-muted">
						{ready
							? t(
									ru,
									"Havola Telegram botingizga olib borishi kerak. Reklamada ishlatishdan oldin uni ochib sinang.",
									"Ссылка должна открывать ваш Telegram-бот. Проверьте её перед публикацией.",
								)
							: t(
									ru,
									"Hozircha mijozlarga ulashmang. Botni ulang va do‘konni oching, keyin havolani sinang.",
									"Пока не делитесь с покупателями. Подключите бота, откройте магазин и проверьте ссылку.",
								)}
						{ready && (
							<a
								href={url}
								target="_blank"
								rel="noreferrer"
								className="block mt-2 text-link font-semibold"
							>
								{t(ru, "Havolani sinash", "Проверить ссылку")}
							</a>
						)}
					</p>
				</div>
			) : (
				<>
					<p className="m-0 type-small text-muted">
						{t(
							ru,
							"Do‘koningiz uchun esda qoladigan manzil tanlang. U xaridorlarni Telegram’ga yo‘naltiradi.",
							"Выберите запоминающийся адрес. Он направит покупателей в Telegram.",
						)}
					</p>
					<FormField
						label={t(ru, "Do‘kon manzili", "Адрес магазина")}
						error={error}
					>
						{(props) => (
							<div className="flex min-w-0 items-center gap-2">
								<input
									{...props}
									name="onboarding-address"
									className={cn(controlClass, "min-w-0 flex-1")}
									value={slug}
									maxLength={63}
									autoComplete="off"
									autoCapitalize="none"
									spellCheck={false}
									onChange={(e) => update(e.target.value)}
								/>
								<span className="max-w-[48%] break-all type-small text-muted">
									.{state.domain}
								</span>
							</div>
						)}
					</FormField>
					<div aria-live="polite" className="min-w-0 grid gap-2 type-small">
						<span className="break-all text-muted">{url}</span>
						{valid(slug) && pending && (
							<span className="text-muted">
								{t(ru, "Tekshirilmoqda…", "Проверяем…")}
							</span>
						)}
						{valid(slug) && available && (
							<span className="flex gap-1 items-center text-link">
								<Check size={16} />
								{t(ru, "Manzil bo‘sh", "Адрес свободен")}
							</span>
						)}
						{check.isError && (
							<Button variant="secondary" onClick={() => void check.refetch()}>
								{t(ru, "Qayta tekshirish", "Проверить снова")}
							</Button>
						)}
						{!pending &&
							check.data?.available === false &&
							!!check.data.alternatives.length && (
								<div className="flex flex-wrap gap-2">
									{check.data.alternatives.map((item) => (
										<Button
											key={item}
											variant="secondary"
											onClick={() => update(item)}
										>
											{item}
										</Button>
									))}
								</div>
							)}
					</div>
					<p className="m-0 type-caption text-muted">
						{t(
							ru,
							"Saqlangan manzilni hozircha o‘zgartirib bo‘lmaydi.",
							"Сохранённый адрес пока нельзя изменить.",
						)}
					</p>
					<Button
						disabled={!valid(slug) || !available || save.isPending}
						aria-busy={save.isPending}
						onClick={() => save.mutate()}
					>
						{save.isPending
							? t(ru, "Saqlanmoqda…", "Сохраняем…")
							: t(ru, "Manzilni saqlash", "Сохранить адрес")}
					</Button>
				</>
			)}
		</div>
	);
}

function Telegram({
	store,
	state,
	ru,
}: {
	store: Store;
	state: State;
	ru: boolean;
}) {
	const client = useQueryClient();
	const bot = useStoreBot(store);
	const [choice, setChoice] = useState<"managed" | "manual">();
	const [showAddress, setShowAddress] = useState(false);
	const finish = useMutation({
		mutationFn: (action: "skip" | "finish") => post(store, action),
		onSuccess: (result) => client.setQueryData(key(store), result),
		onError: () => void client.invalidateQueries({ queryKey: key(store) }),
	});
	const reload = () =>
		void Promise.all([
			client.invalidateQueries({ queryKey: key(store) }),
			client.invalidateQueries({ queryKey: botKey(store) }),
		]);
	const current = bot.data?.bot;
	const ready =
		!!bot.data?.enabled &&
		!!current &&
		!!current.synced_at &&
		!current.sync_error &&
		!current.pending?.some((p) => p === "menu" || p === "webhook");
	useEffect(() => {
		if (current?.bot_id)
			void client.invalidateQueries({ queryKey: key(store) });
	}, [client, store, current?.bot_id]);
	return (
		<div className="grid gap-4 min-w-0">
			{showAddress ? (
				<>
					<Address store={store} state={state} ru={ru} />
					<Button variant="secondary" onClick={() => setShowAddress(false)}>
						{t(ru, "Telegram bosqichiga qaytish", "Вернуться к Telegram")}
					</Button>
				</>
			) : (
				<>
					{bot.isPending ? (
						<p className="m-0 type-small text-muted">
							{t(ru, "Tekshirilmoqda…", "Проверяем…")}
						</p>
					) : bot.isError ? (
						<Button variant="secondary" onClick={reload}>
							{t(ru, "Qayta tekshirish", "Проверить снова")}
						</Button>
					) : current ? (
						<div className="grid gap-3">
							<div className="flex items-center gap-3 rounded-sm border border-divider bg-panel-sunken p-3">
								<BotIcon size={22} />
								<div className="min-w-0 grid">
									<strong className="break-all">@{current.username}</strong>
									<span className="type-small text-muted">
										{ready
											? t(ru, "Bot ulangan", "Бот подключён")
											: t(
													ru,
													"Sozlash hali yakunlanmagan",
													"Настройка ещё не завершена",
												)}
									</span>
								</div>
							</div>
							<Outside href={`https://t.me/${current.username}`}>
								{t(
									ru,
									"Do‘konni Telegram’da sinang",
									"Проверьте магазин в Telegram",
								)}{" "}
								<ExternalLink size={14} className="inline" />
							</Outside>
							{!ready && (
								<>
									<Link to="/bot" className="text-link font-semibold">
										{t(
											ru,
											"Bot sozlamalarini yakunlash",
											"Завершить настройку бота",
										)}
									</Link>
									<Button variant="secondary" onClick={reload}>
										{t(ru, "Holatni yangilash", "Обновить состояние")}
									</Button>
								</>
							)}
							<p className="m-0 type-small text-muted">
								{t(
									ru,
									"Mahsulot havolalarini tarqatishdan oldin Telegram’da alohida sinang.",
									"Перед публикацией отдельно проверьте ссылки на товары в Telegram.",
								)}
							</p>
							{ready && (
								<Button
									disabled={finish.isPending}
									onClick={() => finish.mutate("finish")}
								>
									{t(ru, "Panelga o‘tish", "Перейти в панель")}
								</Button>
							)}
						</div>
					) : bot.data?.enabled ? (
						<>
							{!choice ? (
								<div className="grid gap-3">
									<p className="m-0 type-small text-muted">
										{t(
											ru,
											"Xaridorlar do‘koningizni Telegram orqali ochadi. Botni ulashni keyin ham bajarishingiz mumkin.",
											"Покупатели откроют магазин через Telegram. Бота можно подключить позже.",
										)}
									</p>
									{bot.data.managed_enabled && (
										<button
											type="button"
											className="flex items-center gap-3 rounded-sm border border-divider bg-panel p-3 text-start hover:bg-panel-sunken"
											onClick={() => setChoice("managed")}
										>
											<BotIcon size={22} />
											<span className="grid">
												<strong>
													{t(ru, "Yangi bot yaratish", "Создать нового бота")}
												</strong>
												<span className="type-small text-muted">
													{t(
														ru,
														"Telegram’da tasdiqlash orqali",
														"Через подтверждение в Telegram",
													)}
												</span>
											</span>
										</button>
									)}
									<button
										type="button"
										className="flex items-center gap-3 rounded-sm border border-divider bg-panel p-3 text-start hover:bg-panel-sunken"
										onClick={() => setChoice("manual")}
									>
										<Link2 size={22} />
										<span className="grid">
											<strong>
												{t(
													ru,
													"Mavjud botni ulash",
													"Подключить существующего бота",
												)}
											</strong>
											<span className="type-small text-muted">
												{t(
													ru,
													"BotFather’dan olingan kalit bilan",
													"С ключом от BotFather",
												)}
											</span>
										</span>
									</button>
									{!bot.data.managed_enabled && (
										<p className="m-0 type-caption text-muted">
											{t(
												ru,
												"Yangi botni hozircha BotFather orqali yaratib, shu yerda ulang.",
												"Пока создайте нового бота через BotFather и подключите здесь.",
											)}
										</p>
									)}
								</div>
							) : (
								<>
									{choice === "managed" ? (
										<ManagedCreate store={store} ru={ru} />
									) : (
										<>
											<ol className="m-0 grid gap-1 ps-5 type-small">
												<li>
													<Outside href="https://t.me/BotFather">
														@BotFather
													</Outside>{" "}
													{t(ru, "ni oching.", "— откройте.")}
												</li>
												<li>
													{t(
														ru,
														"Botni /mybots orqali tanlang (yoki /newbot bilan yarating).",
														"Выберите через /mybots или создайте через /newbot.",
													)}
												</li>
												<li>
													{t(
														ru,
														"«API Token» tugmasini bosing, kalitni nusxalab, quyiga qo‘ying.",
														"Нажмите «API Token», скопируйте ключ и вставьте ниже.",
													)}
												</li>
											</ol>
											<Token
												store={store}
												ru={ru}
												submit={t(ru, "Botni ulash", "Подключить бота")}
												onDone={reload}
												onCancel={() => setChoice(undefined)}
											/>
										</>
									)}
									<Button
										variant="secondary"
										onClick={() => setChoice(undefined)}
									>
										{t(ru, "Boshqa usul", "Другой способ")}
									</Button>
								</>
							)}
						</>
					) : (
						<p className="m-0 type-small text-muted">
							{t(
								ru,
								"Bot ulash hozircha mavjud emas. Do‘koningiz saqlangan.",
								"Подключение пока недоступно. Ваш магазин сохранён.",
							)}
						</p>
					)}
					{finish.error && (
						<p role="alert" className="m-0 type-small text-danger">
							{addressProblem(finish.error, ru)}
						</p>
					)}
					{!choice || current ? (
						<div className="flex flex-wrap justify-between gap-2">
							<Button
								variant="secondary"
								disabled={finish.isPending}
								onClick={() => setShowAddress(true)}
							>
								{t(ru, "Orqaga", "Назад")}
							</Button>
							<Button
								variant="secondary"
								disabled={finish.isPending}
								onClick={() => finish.mutate("skip")}
							>
								{t(ru, "Keyinroq", "Позже")}
							</Button>
						</div>
					) : null}
				</>
			)}
		</div>
	);
}

/** Existing stores and disabled deployments keep their original dashboard. */
export function OnboardingGate({
	store,
	ru,
	children,
}: {
	store: Store;
	ru: boolean;
	children: ReactNode;
}) {
	const query = useOnboarding(store, store.setup === "done");
	const state = query.data;
	const heading = useRef<HTMLHeadingElement>(null);
	const step = state?.address_set ? 3 : 2;
	useEffect(() => {
		if (step === 3) heading.current?.focus();
	}, [step]);
	useLoading(
		owner(store) &&
			store.setup === "done" &&
			query.isPending &&
			query.fetchStatus === "fetching",
	);
	if (!state?.enabled || !state.required || state.complete)
		return <>{children}</>;

	return (
		<section className="grid max-w-lg gap-5 rounded-md border border-divider bg-panel p-5 shadow-card max-sm:p-4">
			<Steps step={step} ru={ru} />
			<h2
				ref={heading}
				tabIndex={-1}
				className="m-0 type-heading text-ink outline-none"
			>
				{step === 2
					? t(ru, "Do‘kon havolasi", "Адрес магазина")
					: t(ru, "Telegram botni ulash", "Подключить Telegram-бота")}
			</h2>
			{step === 2 ? (
				<Address store={store} ru={ru} state={state} />
			) : (
				<Telegram store={store} ru={ru} state={state} />
			)}
		</section>
	);
}
export function AddressSettings({ store, ru }: { store: Store; ru: boolean }) {
	const result = useOnboarding(store);
	if (!result.data?.enabled) return null;
	return (
		<section className="grid gap-4 rounded-md border border-divider bg-panel p-4">
			<h2 className="m-0 type-heading">
				{t(ru, "Domen va Telegram", "Адрес и Telegram")}
			</h2>
			<Address store={store} ru={ru} state={result.data} />
			<Link to="/bot" className="font-semibold text-link">
				{t(ru, "Telegram bot sozlamalari", "Настройки Telegram-бота")}
			</Link>
		</section>
	);
}
