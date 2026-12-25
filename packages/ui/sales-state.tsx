import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { canOpen, extra } from "./admin";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { ConfirmDialog, StatusBadge, type Tone } from "./components";
import { Switch } from "./inputs";
import { useLoading } from "./loader";
import { Card } from "./product-form";
import { describe } from "./sales-terms";
import { ApiError, request, type Store } from "./session";
import { ownerReasons, reasons } from "./store-bot";
import { Failure } from "./stores";

type Text = [uz: string, ru: string];
type State = "draft" | "inquiries_only" | "live" | "paused";
export type Target = Exclude<State, "draft">;
type StepKey =
	| "store_setup"
	| "chat"
	| "product"
	| "sales_policy"
	| "bot"
	| "question_test"
	| "order_test";
type Step = {
	key: StepKey;
	status: "todo" | "progress" | "ready" | "error" | "unavailable";
	issues: { code: string; path: string }[];
	/** The states that need this step. */
	required_for: Target[];
};
type Work = {
	orders: number;
	deliveries: number;
	offers: number;
	questions: number;
};
type Section = {
	key: "inventory" | "reservations" | "messages" | "delivery";
	hidden: boolean;
	/** Null for a part of every sale. */
	new_work: boolean | null;
	open: number;
};
/** Answer of contracts/openapi/policy.yaml. */
export type SalesState = {
	version: number;
	state: State;
	path: "direct" | "quote";
	/** What works now. The state is what the owner selected. */
	accepts: { inquiries: boolean; offers: boolean; orders: boolean };
	/** Whether a new question comes in now, and why not. An older API does not send it. */
	questions?: { status: "open" | "closed" | "unavailable"; issue: string };
	steps: Step[];
	missing: Record<"inquiries_only" | "live", StepKey[]>;
	/** What the platform cannot check yet. It is never ready. An older API does not send it. */
	unchecked?: "seller_terms"[];
	open_work: Work;
	sections: Section[];
};

export const salesStateKey = (id: string) => ["sales-state", id];
const pathOf = (id: string) => `stores/${encodeURIComponent(id)}/sales-state`;
export function useSalesState(
	store: Store,
	enabled = true,
	/** Reads the state again after this time in milliseconds. */
	interval: (data?: SalesState) => number | false = () => false,
) {
	return useQuery({
		queryKey: salesStateKey(store.store_id),
		queryFn: ({ signal }) =>
			request<SalesState>(pathOf(store.store_id), { signal }),
		enabled,
		refetchInterval: (query) => interval(query.state.data),
	});
}
/** The server refuses a version that is not the latest one. */
export const changeState = (store: Store, version: number, state: Target) =>
	request<SalesState>(
		pathOf(store.store_id),
		send("POST", { expected_version: version, state }),
	);

const states: Record<State, { name: Text; text: Text; tone: Tone }> = {
	draft: {
		name: ["Qoralama", "Черновик"],
		text: [
			"Do‘kon hozircha faqat sizga va sinovchilarga ko‘rinadi.",
			"Магазин пока видите только вы и тестировщики.",
		],
		tone: "neutral",
	},
	inquiries_only: {
		name: ["Faqat savollar ochiq", "Открыты только вопросы"],
		text: [
			"Mijoz savol yozishi mumkin. Buyurtma, narx taklifi va to‘lov yopiq.",
			"Клиент может задать вопрос. Заказы, предложения цены и оплата закрыты.",
		],
		tone: "info",
	},
	live: {
		name: ["Buyurtmalar ochiq", "Открыты заказы"],
		text: ["Do‘kon savdo qilmoqda.", "Магазин продаёт."],
		tone: "success",
	},
	paused: {
		name: ["Vaqtincha yopiq", "Временно закрыт"],
		text: [
			"Yangi savdo to‘xtagan. Ochiq buyurtmalar davom etadi.",
			"Новые продажи остановлены. Открытые заказы продолжаются.",
		],
		tone: "warning",
	},
};
const broken: Text = [
	"Savdo ochiq, lekin ba’zi xizmatlar ishlamayapti.",
	"Продажи открыты, но некоторые сервисы не работают.",
];
const statuses: Record<Step["status"], { name: Text; tone: Tone }> = {
	todo: { name: ["Boshlanmagan", "Не начато"], tone: "neutral" },
	progress: { name: ["Davom etmoqda", "В работе"], tone: "warning" },
	ready: { name: ["Tayyor", "Готово"], tone: "success" },
	error: { name: ["Xato", "Ошибка"], tone: "danger" },
	unavailable: { name: ["Ishlamayapti", "Не работает"], tone: "danger" },
};
export const steps: Record<StepKey, { name: Text; text: Text }> = {
	store_setup: {
		name: ["Do‘kon sozlamalari", "Настройки магазина"],
		text: ["Do‘kon haqidagi savollar va manzil", "Ответы о магазине и адрес"],
	},
	chat: {
		name: ["Mijoz bilan aloqa", "Связь с клиентом"],
		text: [
			"Kelishuv uchun xabar almashish ishlashi kerak",
			"Для согласования должна работать переписка",
		],
	},
	product: {
		name: ["Mahsulot", "Товар"],
		text: [
			"Kamida bitta mahsulot sotuvga chiqariladi",
			"Хотя бы один товар в продаже",
		],
	},
	sales_policy: {
		name: ["Savdo shartlari", "Условия продажи"],
		text: [
			"Olish va to‘lov usuli tanlanadi",
			"Выбраны способ получения и оплаты",
		],
	},
	bot: {
		name: ["Telegram bot", "Telegram-бот"],
		text: [
			"Mijoz do‘konni shu bot orqali ochadi",
			"Через него клиент открывает магазин",
		],
	},
	question_test: {
		name: ["Sinov savoli", "Тестовый вопрос"],
		text: [
			"Botga savol yozasiz va paneldan javob berasiz",
			"Вы пишете боту вопрос и отвечаете из панели",
		],
	},
	order_test: {
		name: ["Sinov buyurtmasi", "Тестовый заказ"],
		text: [
			"Do‘konda sinov buyurtmasi beriladi, pul yechilmaydi",
			"Тестовый заказ в магазине, деньги не списываются",
		],
	},
};
export const sellerTerms: Record<"name" | "text" | "reason" | "warning", Text> =
	{
		name: ["Sotuvchi va oferta", "Продавец и оферта"],
		text: [
			"Sotuvchi maqomi, oferta, maxfiylik, fiskal chek va to‘lov hisobi",
			"Статус продавца, оферта, конфиденциальность, фискальный чек и счёт для оплаты",
		],
		reason: [
			"Ilova buni hozircha tekshirmaydi. Faqat faol savdo yo‘liga tegishli talablarni ochishdan oldin tekshiring.",
			"Приложение пока это не проверяет. До открытия проверьте требования для выбранного способа продажи.",
		],
		warning: [
			"Sotuvchi ma’lumotlari va oferta ilovada tekshirilmagan. Fiskal chek va to‘lov hisobini ham ochishdan oldin tekshiring.",
			"Данные продавца и оферта в приложении не проверены. Проверьте также фискальный чек и счёт для оплаты до открытия.",
		],
	};

/** Where the seller finishes the step. Null when the panel cannot help. */
function actionOf({
	key,
	status,
}: Step): { to: string; page: string; label: Text } | null {
	switch (key) {
		case "store_setup":
			return {
				to: "/open/store",
				page: "products",
				label: ["Do‘kon sozlamalari", "Настройки магазина"],
			};
		case "chat":
			return {
				to: "/open/store",
				page: "bot",
				label: ["Savdo usulini tekshirish", "Проверить способ продажи"],
			};
		case "product":
			return status === "progress"
				? {
						to: "/products",
						page: "products",
						label: [
							"Mahsulotni sotuvga chiqarish",
							"Выставить на продажу товар",
						],
					}
				: {
						to: "/products/new",
						page: "products",
						label: ["Mahsulot qo‘shish", "Добавить товар"],
					};
		case "sales_policy":
			return {
				to: "/terms",
				page: "terms",
				label:
					status === "error"
						? ["Savdo shartlarini tuzatish", "Исправить условия продажи"]
						: ["Savdo shartlarini belgilash", "Указать условия продажи"],
			};
		case "bot":
			return {
				to: "/bot",
				page: "bot",
				label:
					status === "todo"
						? ["Telegram botni ulash", "Подключить Telegram-бота"]
						: ["Botni tekshirish", "Проверить бота"],
			};
		case "question_test":
			if (status === "unavailable") return null;
			return status === "progress"
				? {
						to: "/messages",
						page: "messages",
						label: ["Sinov savoliga javob berish", "Ответить на вопрос"],
					}
				: {
						to: "/bot",
						page: "bot",
						label: ["Sinov savolini yuborish", "Отправить тестовый вопрос"],
					};
		case "order_test":
			return {
				to: "/bot",
				page: "bot",
				label: ["Sinov buyurtmasini berish", "Сделать тестовый заказ"],
			};
	}
}
/** The first step that opens the orders and has a page for this person. */
function nextOf(data: SalesState, store: Store) {
	for (const step of data.steps) {
		if (!data.missing.live.includes(step.key)) continue;
		const action = actionOf(step);
		if (action && canOpen(action.page, store.permissions)) return action;
	}
	return null;
}
export function reasonOf(step: Step, ru: boolean) {
	const i = ru ? 1 : 0;
	if (step.status === "unavailable")
		return (
			[
				"Xabarlar xizmati hozir ishlamayapti",
				"Сервис сообщений сейчас не работает",
			] as Text
		)[i];
	const codes = [...new Set(step.issues.map(({ code }) => code))];
	return codes
		.map((code) =>
			step.key === "bot"
				? ((ownerReasons[code] ?? reasons[code])?.[i] ??
					(ru ? "Проверьте бота" : "Botni tekshiring"))
				: describe(code, ru),
		)
		.join(". ");
}
const workNames: [keyof Work, ...Text][] = [
	["orders", "ta buyurtma", "заказов"],
	["offers", "ta javobsiz narx taklifi", "предложений цены без ответа"],
	["questions", "ta savol", "вопросов"],
];
const workText = (work: Work, ru: boolean, skip?: keyof Work) =>
	workNames
		.filter(([key]) => key !== skip && work[key] > 0)
		.map(([key, uz, rus]) =>
			ru ? `${rus}: ${work[key]}` : `${work[key]} ${uz}`,
		)
		.join(", ");

type Help = {
	status: "closed" | "unavailable";
	title: Text;
	text: Text;
	/** Where the store fixes it. Null when only the platform can. */
	action: { to: string; label: Text; needs?: string } | null;
};
const botCheck: Help["action"] = {
	to: "/bot",
	label: ["Botni tekshirish", "Проверить бота"],
};
const silent: Record<string, Pick<Help, "text" | "action"> | undefined> = {
	CHAT_DISABLED: {
		text: [
			"Xabarlar xizmati hozir ishlamayapti. Tijoratchi bilan bog‘laning.",
			"Сервис сообщений сейчас не работает. Свяжитесь с Tijoratchi.",
		],
		action: null,
	},
	BOT_NOT_CONNECTED: {
		text: [
			"Mijoz savolni Telegram bot orqali yozadi, lekin do‘konga bot ulanmagan.",
			"Клиент пишет через Telegram-бота, но бот к магазину не подключён.",
		],
		action: {
			to: "/bot",
			label: ["Telegram botni ulash", "Подключить Telegram-бота"],
		},
	},
	BOT_CONNECTING: {
		text: [
			"Bot Telegramga hali to‘liq ulanmagan.",
			"Бот ещё не полностью подключён к Telegram.",
		],
		action: botCheck,
	},
	BOT_TOKEN_REVOKED: {
		text: [
			"Bot kaliti ishlamayapti. Bot sahifasida yangi kalitni qo‘ying.",
			"Ключ бота не работает. Вставьте новый на странице бота.",
		],
		action: {
			to: "/bot",
			label: ["Kalitni almashtirish", "Заменить ключ"],
		},
	},
	BOT_WEBHOOK_FOREIGN: {
		text: [
			"Bot boshqa xizmatga ulangan, shuning uchun xabarlar bu yerga kelmaydi.",
			"Бот подключён к другому сервису, поэтому сообщения сюда не приходят.",
		],
		action: botCheck,
	},
};
/** Why the store takes no new question and what to do. Null when it takes them. */
export function questionHelp(data?: SalesState): Help | null {
	const { status, issue } = data?.questions ?? { status: "open", issue: "" };
	if (!data || status === "open") return null;
	if (status === "unavailable")
		return {
			status,
			title: ["Savollar kelmayapti", "Вопросы не приходят"],
			...(silent[issue] ?? {
				text: [
					"Bot bilan aloqa yo‘q. Bot sahifasida holatini tekshiring.",
					"Нет связи с ботом. Проверьте его состояние на странице бота.",
				],
				action: botCheck,
			}),
		};
	const closed = {
		status,
		title: ["Savollar yopiq", "Вопросы закрыты"] satisfies Text,
	};
	if (issue === "STORE_SUSPENDED")
		return {
			...closed,
			text: [
				"Do‘kon to‘xtatilgan, shuning uchun yangi savol kelmaydi.",
				"Магазин приостановлен, поэтому новые вопросы не приходят.",
			],
			action: null,
		};
	if (data.state === "draft")
		return {
			...closed,
			text: [
				"Do‘kon hali ochilmagan. Savollar do‘kon ochilganda keladi.",
				"Магазин ещё не открыт. Вопросы начнут приходить после открытия.",
			],
			action: {
				to: "/sales",
				label: ["Do‘konni ochish", "Открыть магазин"],
				needs: "store.sales_manage",
			},
		};
	if (data.state === "paused")
		return {
			...closed,
			text: [
				"Do‘kon vaqtincha yopiq. Boshlangan yozishmalar davom etadi.",
				"Магазин временно закрыт. Начатые переписки продолжаются.",
			],
			action: {
				to: "/sales",
				label: ["Savdoni qayta ochish", "Снова открыть продажи"],
				needs: "store.sales_manage",
			},
		};
	return {
		...closed,
		text: [
			"Savdo shartlarida savol qabul qilish o‘chirilgan. Boshlangan yozishmalar davom etadi.",
			"В условиях продажи приём вопросов выключен. Начатые переписки продолжаются.",
		],
		action: {
			to: "/terms",
			label: ["Savdo shartlarini o‘zgartirish", "Изменить условия продажи"],
		},
	};
}
/** The next step of `questionHelp`, or whom to ask without the permission. */
export function QuestionAction({
	help: { action },
	store: { permissions },
	ru,
	className,
}: {
	help: Help;
	store: Store;
	ru: boolean;
	className?: string;
}) {
	if (!action) return null;
	const i = ru ? 1 : 0;
	const allowed =
		canOpen(action.to.slice(1), permissions) &&
		(!action.needs || !permissions || permissions.includes(action.needs));
	return allowed ? (
		<Link to={action.to} className={className}>
			{action.label[i]}
		</Link>
	) : (
		<span className="type-small text-muted">
			{ru
				? "Это может исправить владелец магазина. Сообщите ему."
				: "Buni do‘kon egasi to‘g‘rilaydi. Unga xabar bering."}
		</span>
	);
}

const linkButton = (variant: "primary" | "secondary") =>
	cn(
		buttonVariants({ variant }),
		"min-h-(--size-tap) no-underline max-sm:w-full",
	);
const sectionName = (key: Section["key"], ru: boolean) =>
	extra[key][ru ? 1 : 0];

/**
 * What the seller does next. A store that sells without a problem shows nothing,
 * and packages/ui/opening leads the owner of a draft.
 */
export function NextStep({ store, ru }: { store: Store; ru: boolean }) {
	const i = ru ? 1 : 0;
	const { data, isPending } = useSalesState(store);
	// The card is above the other content, so the page waits for it.
	useLoading(isPending);
	if (!data || data.state === "draft") return null;
	const left = data.sections.filter(
		({ key, hidden, open }) =>
			hidden && open > 0 && canOpen(key, store.permissions),
	);
	const lacks = data.missing.live;
	const quiet = data.state === "live" && !lacks.length;
	if (quiet && !left.length) return null;
	const next = nextOf(data, store);
	const later = data.steps
		.filter(({ key }) => lacks.includes(key))
		.slice(next ? 1 : 0)
		.map(({ key }) => steps[key].name[i]);
	return (
		<section
			aria-labelledby="next-step"
			className="mb-4 grid gap-3 rounded-md border border-divider bg-panel p-5 shadow-card max-sm:p-4"
		>
			<div className="grid gap-1">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 id="next-step" className="m-0 type-heading text-ink">
						{extra.sales[i]}
					</h2>
					<StatusBadge tone={states[data.state].tone}>
						{states[data.state].name[i]}
					</StatusBadge>
				</div>
				{!quiet && (
					<p className="m-0 type-small text-muted">
						{(data.state === "live" ? broken : states[data.state].text)[i]}
					</p>
				)}
			</div>
			{!quiet && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					{next ? (
						<Link to={next.to} className={linkButton("primary")}>
							{next.label[i]}
						</Link>
					) : null}
					<Link
						to="/sales"
						className={
							next
								? "flex min-h-(--size-tap) items-center type-small font-semibold text-link"
								: linkButton("primary")
						}
					>
						{next || lacks.length
							? ru
								? "Все условия"
								: "Hamma shartlar"
							: ru
								? "Открыть продажи"
								: "Savdoni ochish"}
					</Link>
				</div>
			)}
			{later.length > 0 && (
				<p className="m-0 type-small text-muted">
					{ru ? "Дальше: " : "Keyingi ishlar: "}
					{later.join(" → ")}
				</p>
			)}
			{left.length > 0 && (
				<p className="m-0 type-small text-ink">
					{ru
						? "Не закончено в скрытых разделах: "
						: "Yashirilgan bo‘limda yakunlash kerak: "}
					{left.map(({ key, open }, n) => (
						<span key={key}>
							{n > 0 && ", "}
							<Link to={"/" + key} className="font-semibold text-link">
								{sectionName(key, ru)} ({open})
							</Link>
						</span>
					))}
				</p>
			)}
		</section>
	);
}

/** Mount it with the store ID as the key. */
export function SalesStatePage({ store, ru }: { store: Store; ru: boolean }) {
	const query = useSalesState(store);
	useLoading(query.isPending);
	if (query.error && !query.data)
		return (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		);
	if (!query.data) return null;
	return (
		<div className="grid max-w-4xl gap-4">
			<Control store={store} data={query.data} ru={ru} />
			<Readiness store={store} data={query.data} ru={ru} />
			<Sections store={store} data={query.data} ru={ru} />
		</div>
	);
}

/** Saves an answer of the server and drops what depends on it. */
function useKeep(store: Store) {
	const client = useQueryClient();
	return (data: SalesState) => {
		client.setQueryData(salesStateKey(store.store_id), data);
		// The state has a copy in the settings, and the menu follows the list of stores.
		void client.invalidateQueries({
			queryKey: ["store-settings", store.store_id],
		});
		void client.invalidateQueries({ queryKey: ["my-stores"] });
	};
}
const send = (method: string, body: unknown) => ({
	method,
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});
const failures: Record<string, Text> = {
	STALE_STATE: [
		"Savdo holati boshqa joyda o‘zgardi. Yangi holatni tekshiring",
		"Состояние продаж изменили в другом месте. Проверьте его",
	],
	STORE_NOT_READY: [
		"Do‘kon hali tayyor emas. Pastdagi shartlarni yakunlang",
		"Магазин ещё не готов. Выполните условия ниже",
	],
	STORE_SUSPENDED: ["Do‘kon to‘xtatilgan", "Магазин приостановлен"],
	FORBIDDEN: [
		"Savdo holatini faqat do‘kon egasi o‘zgartiradi",
		"Состояние продаж меняет только владелец магазина",
	],
};
export const failureText = (error: Error, ru: boolean) =>
	(error instanceof ApiError && failures[error.code ?? ""]?.[ru ? 1 : 0]) ||
	(ru ? "Не сохранено. Повторите попытку" : "Saqlanmadi. Qayta urinib ko‘ring");

function Control({
	store,
	data,
	ru,
}: {
	store: Store;
	data: SalesState;
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const keep = useKeep(store);
	const [asked, setAsked] = useState<Target>();
	const { state, missing, open_work: work, path } = data;
	const quote = path === "quote";
	const owner = store.permissions?.includes("store.sales_manage") ?? true;
	const change = useMutation({
		mutationFn: (next: Target) => changeState(store, data.version, next),
		onSuccess: keep,
		onError: () =>
			client.invalidateQueries({ queryKey: salesStateKey(store.store_id) }),
		onSettled: () => setAsked(undefined),
	});
	const names: Record<Target, Text> = {
		live:
			state === "paused"
				? ["Savdoni qayta ochish", "Снова открыть продажи"]
				: quote
					? [
							"Narx taklifi orqali savdoni ochish",
							"Открыть продажи по предложению цены",
						]
					: ["Buyurtmalarni ochish", "Открыть заказы"],
		inquiries_only: ["Faqat savollarni ochish", "Открыть только вопросы"],
		paused: ["Vaqtincha yopish", "Временно закрыть"],
	};
	const ready = !missing.live.length;
	const next = ready ? null : nextOf(data, store);
	const targets: Target[] = [
		...(ready && state !== "live" ? (["live"] as const) : []),
		...(!missing.inquiries_only.length && state !== "inquiries_only"
			? (["inquiries_only"] as const)
			: []),
		...(state === "live" || state === "inquiries_only"
			? (["paused"] as const)
			: []),
	];
	const going = workText(work, ru, "offers");
	const keeps = going
		? ru
			? `Открытая работа продолжается: ${going}. `
			: `Ochiq ishlar davom etadi: ${going}. `
		: "";
	const offers =
		work.offers > 0
			? ru
				? `Предложения цены без ответа (${work.offers}) принять будет нельзя, их срок не продлевается.`
				: `Mijozlar javobsiz ${work.offers} ta narx taklifini qabul qila olmaydi, muddati ham uzaymaydi.`
			: "";
	const unsure = data.unchecked?.length ? " " + sellerTerms.warning[i] : "";
	const inquiryWarning = data.unchecked?.length
		? ru
			? " Данные продавца и условия конфиденциальности не проверены. Проверьте их до открытия."
			: " Sotuvchi ma’lumotlari va maxfiylik shartlari tekshirilmagan. Ochishdan oldin tekshiring."
		: "";
	const effects: Record<Target, string> = {
		live:
			(quote
				? ru
					? "Вы сможете отправлять предложения цены. Заказ появится, когда клиент примет цену."
					: "Siz narx taklifi yubora olasiz. Mijoz narxni qabul qilgach, buyurtma ochiladi."
				: ru
					? "Клиенты смогут оформить заказ сами."
					: "Mijozlar o‘zi buyurtma bera oladi.") + unsure,
		inquiries_only:
			(ru
				? "Клиент сможет только задать вопрос. Новые заказы, предложения цены и их оплата закрыты. "
				: "Mijoz faqat savol yoza oladi. Yangi buyurtma, narx taklifi va ularning to‘lovi yopiq bo‘ladi. ") +
			keeps +
			offers +
			inquiryWarning,
		paused:
			(ru
				? "Новые заказы, вопросы и предложения цены закрыты. "
				: "Yangi buyurtma, savol va narx takliflari yopiq bo‘ladi. ") +
			keeps +
			offers,
	};
	const help = questionHelp(data);
	const accepts = (
		[
			["orders", "Buyurtma", "Заказы", !quote],
			["offers", "Narx taklifi", "Предложения цены", quote],
			["inquiries", "Savol", "Вопросы", true],
		] as const
	).filter(([, , , shown]) => shown);
	return (
		<Card
			title={ru ? "Сейчас" : "Hozirgi holat"}
			aside={
				<StatusBadge tone={states[state].tone}>
					{states[state].name[i]}
				</StatusBadge>
			}
		>
			<p
				role={state === "live" && !ready ? "alert" : undefined}
				className={cn(
					"m-0",
					state === "live" && !ready
						? "rounded-sm bg-warning-soft p-3 text-warning"
						: "text-muted",
				)}
			>
				{(state === "live" && !ready ? broken : states[state].text)[i]}
			</p>
			<ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 type-small">
				{accepts.map(([key, uz, rus]) => (
					<li key={key} className="flex items-center gap-2">
						<span className="text-ink">{ru ? rus : uz}</span>{" "}
						{key === "inquiries" && help?.status === "unavailable" ? (
							<StatusBadge tone="danger">
								{statuses.unavailable.name[i]}
							</StatusBadge>
						) : (
							<StatusBadge tone={data.accepts[key] ? "success" : "neutral"}>
								{data.accepts[key]
									? ru
										? "Принимаем"
										: "Qabul qilinadi"
									: ru
										? "Закрыто"
										: "Yopiq"}
							</StatusBadge>
						)}
					</li>
				))}
			</ul>
			{help && help.action?.to !== "/sales" && (
				<div
					className={cn(
						"grid justify-items-start type-small",
						help.status === "unavailable" ? "text-danger" : "text-muted",
					)}
				>
					<span>
						<strong>{help.title[i]}.</strong> {help.text[i]}
					</span>
					{help.action?.to !== next?.to && (
						<QuestionAction
							help={help}
							store={store}
							ru={ru}
							className="flex min-h-(--size-tap) items-center font-semibold text-link"
						/>
					)}
				</div>
			)}
			{work.orders + work.offers + work.questions > 0 && (
				<p className="m-0 type-small text-muted">
					{ru ? "Не закончено: " : "Yakunlash kerak: "}
					{workText(work, ru)}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				{next && (
					<Link to={next.to} className={linkButton("primary")}>
						{next.label[i]}
					</Link>
				)}
				{owner &&
					targets.map((target) => (
						<Button
							key={target}
							variant={target === "live" ? "primary" : "secondary"}
							className="min-h-(--size-tap) max-sm:w-full"
							disabled={change.isPending}
							onClick={() => {
								change.reset();
								setAsked(target);
							}}
						>
							{names[target][i]}
						</Button>
					))}
			</div>
			{!owner && (
				<p className="m-0 type-small text-muted">{failures.FORBIDDEN[i]}</p>
			)}
			{change.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{failureText(change.error, ru)}
				</p>
			)}
			{asked && (
				<ConfirmDialog
					title={names[asked][i] + "?"}
					text={effects[asked].trim()}
					busy={change.isPending}
					// "Yopish" would name the action of this dialog, so the way back has another word.
					cancel={ru ? "Назад" : "Orqaga"}
					confirm={
						asked === "paused" ? names.paused[i] : ru ? "Открыть" : "Ochish"
					}
					onConfirm={() => change.mutate(asked)}
					onCancel={() => setAsked(undefined)}
				/>
			)}
		</Card>
	);
}

function Readiness({
	store,
	data,
	ru,
}: {
	store: Store;
	data: SalesState;
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const shown = data.steps.filter((step) => step.required_for.length);
	const done = shown.filter(({ status }) => status === "ready").length;
	const unchecked = data.unchecked ?? [];
	return (
		<Card
			title={ru ? "Готовность" : "Tayyorlik ro‘yxati"}
			hint={
				ru
					? "Условия можно выполнять в любом порядке."
					: "Shartlarni istalgan tartibda yakunlash mumkin."
			}
			aside={
				<span className="shrink-0 type-small text-muted tabular-nums">
					{done} / {shown.length + unchecked.length}
				</span>
			}
		>
			<ul className="m-0 list-none p-0">
				{shown.map((step) => {
					const { name, text } = steps[step.key];
					const action = step.status === "ready" ? null : actionOf(step);
					const reason = reasonOf(step, ru);
					return (
						<li
							key={step.key}
							className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-divider py-3 first:border-t-0"
						>
							<div className="grid min-w-0 flex-[1_1_14rem] gap-0.5">
								<strong className="text-ink">{name[i]}</strong>
								<span className="type-small text-muted">
									{text[i]}
									{!step.required_for.includes("live") &&
										(ru
											? ". Нужно только для вопросов"
											: ". Faqat savollarni ochish uchun kerak")}
								</span>
								{reason && (
									<span
										className={cn(
											"type-small",
											["error", "unavailable"].includes(step.status)
												? "text-danger"
												: "text-ink",
										)}
									>
										{reason}
									</span>
								)}
							</div>
							<div className="flex items-center gap-3">
								{action && canOpen(action.page, store.permissions) && (
									<Link
										to={action.to}
										className="flex min-h-(--size-tap) items-center type-small font-semibold text-link"
									>
										{action.label[i]}
									</Link>
								)}
								<StatusBadge tone={statuses[step.status].tone}>
									{statuses[step.status].name[i]}
								</StatusBadge>
							</div>
						</li>
					);
				})}
				{unchecked.map((key) => (
					<li
						key={key}
						className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-divider py-3"
					>
						<div className="grid min-w-0 flex-[1_1_14rem] gap-0.5">
							<strong className="text-ink">{sellerTerms.name[i]}</strong>
							<span className="type-small text-muted">
								{sellerTerms.text[i]}
							</span>
							<span className="type-small text-ink">
								{sellerTerms.reason[i]}
							</span>
						</div>
						<StatusBadge tone="warning">
							{ru ? "Не проверено" : "Tekshirilmagan"}
						</StatusBadge>
					</li>
				))}
			</ul>
		</Card>
	);
}

function Sections({
	store,
	data,
	ru,
}: {
	store: Store;
	data: SalesState;
	ru: boolean;
}) {
	const keep = useKeep(store);
	const hide = useMutation({
		mutationFn: (hidden: string[]) =>
			request<SalesState>(
				pathOf(store.store_id) + "/sections",
				send("PUT", { hidden }),
			),
		onSuccess: keep,
	});
	const shown = data.sections.filter(({ key }) =>
		canOpen(key, store.permissions),
	);
	const help = questionHelp(data);
	if (!shown.length) return null;
	const toggle = (key: string, visible: boolean) =>
		hide.mutate(
			data.sections
				.filter((s) => (s.key === key ? !visible : s.hidden))
				.map((s) => s.key),
		);
	return (
		<Card
			title={ru ? "Разделы меню" : "Menyu bo‘limlari"}
			hint={
				ru
					? "Скрытый раздел продолжает работать. Новую работу выключают условия продажи."
					: "Yashirilgan bo‘lim ishlashda davom etadi. Yangi ish savdo shartlarida o‘chiriladi."
			}
		>
			<ul className="m-0 list-none p-0">
				{shown.map(({ key, hidden, new_work, open }) => {
					const name = sectionName(key, ru);
					return (
						<li
							key={key}
							className="flex items-center justify-between gap-4 border-t border-divider py-2 first:border-t-0"
						>
							<div className="grid min-w-0 gap-0.5">
								<Link
									to={"/" + key}
									className="flex min-h-(--size-tap) items-center font-semibold text-link"
								>
									{name}
								</Link>
								{new_work !== null && (
									<span className="type-small text-muted">
										{key === "messages" &&
										(help?.status === "unavailable" || (help && new_work))
											? help.title[ru ? 1 : 0]
											: new_work
												? ru
													? "Новая работа принимается"
													: "Yangi ish qabul qilinadi"
												: ru
													? "Новая работа выключена"
													: "Yangi ish uchun o‘chirilgan"}
										{" · "}
										<Link to="/terms" className="text-link">
											{extra.terms[ru ? 1 : 0]}
										</Link>
									</span>
								)}
								{open > 0 && (
									<span className="type-small font-semibold text-warning">
										{ru ? "Не закончено" : "Yakunlash kerak"}: {open}
									</span>
								)}
							</div>
							<Switch
								checked={!hidden}
								disabled={hide.isPending}
								onChange={(e) => toggle(key, e.target.checked)}
							>
								<span className="sr-only">
									{ru
										? `${name}: показывать в меню`
										: `${name} menyuda ko‘rinsin`}
								</span>
							</Switch>
						</li>
					);
				})}
			</ul>
			{hide.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{failureText(hide.error, ru)}
				</p>
			)}
		</Card>
	);
}
