import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { canOpen } from "./admin";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { controlClass, FormField } from "./components";
import { useLoading } from "./loader";
import {
	ApiError,
	type MyStores,
	rememberStore,
	request,
	type Store,
} from "./session";
import { useStorefront } from "./settings";
import { errors, Failure } from "./stores";

type Text = [uz: string, ru: string];
type Industry =
	| "clothing"
	| "confectionery"
	| "cosmetics"
	| "flowers"
	| "furniture"
	| "other";
/** Only what the owner selected. A missing answer is not a choice. */
type Answers = {
	industry?: Industry;
	preparation?: "ready" | "made" | "both";
	variants?: boolean;
	date?: boolean;
	purchase?: "self" | "quote" | "both";
};
type Setup = {
	version: number;
	answers: Answers;
	completed_at: string | null;
};
type Feature = "variants" | "date";

const industries: [Industry, ...Text][] = [
	["clothing", "Kiyim", "Одежда"],
	["confectionery", "Qandolat", "Кондитерские изделия"],
	["cosmetics", "Kosmetika", "Косметика"],
	["flowers", "Gullar", "Цветы"],
	["furniture", "Mebel", "Мебель"],
	["other", "Boshqa", "Другое"],
];
/** Recommendations. They never select an answer. */
const usual: Record<
	Industry,
	Pick<Answers, "preparation" | "purchase"> & { feature?: Feature }
> = {
	clothing: { preparation: "ready", feature: "variants" },
	confectionery: { preparation: "made", feature: "date" },
	cosmetics: { preparation: "ready", feature: "variants" },
	flowers: { preparation: "both", feature: "date" },
	furniture: { preparation: "made", purchase: "quote" },
	other: {},
};

type Choice<T> = { value: T; label: Text; hint?: Text };
const preparations: Choice<NonNullable<Answers["preparation"]>>[] = [
	{
		value: "ready",
		label: ["Tayyor mahsulot sotaman", "Продаю готовые товары"],
	},
	{
		value: "made",
		label: ["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
	},
	{ value: "both", label: ["Ikkalasi ham", "И то, и другое"] },
];
export type Purchase = NonNullable<Answers["purchase"]>;
export const purchases: Choice<Purchase>[] = [
	{
		value: "self",
		label: ["O‘zi rasmiylashtiradi", "Оформляет сам"],
		hint: ["Narx va mavjudlik aniq", "Цена и наличие известны"],
	},
	{
		value: "quote",
		label: ["Avval kelishish", "Сначала договориться"],
		hint: [
			"Narx, muddat yoki mavjudlikni aniqlayman",
			"Уточняю цену, срок или наличие",
		],
	},
	{
		value: "both",
		label: ["Ikkala usul", "Оба способа"],
		hint: [
			"Xaridor o‘zi buyurtma beradi yoki savol yozadi",
			"Покупатель заказывает сам или задаёт вопрос",
		],
	},
];
const summaries: Record<NonNullable<Answers["purchase"]>, Text> = {
	self: [
		"Xaridor savatni o‘zi rasmiylashtiradi. Siz buyurtmani tasdiqlaysiz.",
		"Покупатель сам оформляет корзину. Вы подтверждаете заказ.",
	],
	quote: [
		"Xaridor avval sizga yozadi. Siz narx va muddatni kelishasiz. Kelishmasdan buyurtma berilmaydi.",
		"Покупатель сначала пишет вам. Вы согласуете цену и срок. Без этого заказ не оформить.",
	],
	both: [
		"Xaridor savatni o‘zi rasmiylashtiradi yoki savol yozadi. Siz buyurtmani tasdiqlaysiz va savolga javob berasiz.",
		"Покупатель сам оформляет корзину или задаёт вопрос. Вы подтверждаете заказ и отвечаете.",
	],
};
/** Panel pages that the owner needs first. */
const firstPages: Record<NonNullable<Answers["purchase"]>, string[]> = {
	self: ["products", "terms", "bot"],
	quote: ["products", "bot", "messages"],
	both: ["products", "terms", "bot", "messages"],
};
const actions: Record<string, [path: string, ...Text]> = {
	products: ["/products/new", "Mahsulot qo‘shish", "Добавить товар"],
	terms: ["/terms", "Savdo shartlari", "Условия продажи"],
	bot: ["/bot", "Telegram botni ulash", "Подключить Telegram-бота"],
	messages: ["/messages", "Xabarlar", "Сообщения"],
};

function questionOf(feature: Feature, industry?: Industry): Text {
	if (feature === "date")
		return [
			"Xaridordan kerakli sanani so‘raysizmi?",
			"Спрашивать у покупателя нужную дату?",
		];
	return industry === "cosmetics"
		? [
				"Hajm yoki tus bo‘yicha qoldiqni alohida yuritasizmi?",
				"Вести остатки отдельно по объёму или оттенку?",
			]
		: [
				"Rang va o‘lcham bo‘yicha qoldiqni alohida yuritasizmi?",
				"Вести остатки отдельно по цвету и размеру?",
			];
}
const featureChoices: Record<Feature, Choice<boolean>[]> = {
	variants: [
		{ value: true, label: ["Variantlarni qo‘shish", "Добавить варианты"] },
		{ value: false, label: ["Hozircha kerak emas", "Пока не нужно"] },
	],
	date: [
		{ value: true, label: ["Sanani so‘rash", "Спрашивать дату"] },
		{ value: false, label: ["Hozircha kerak emas", "Пока не нужно"] },
	],
};

const setupKey = (id: string) => ["store-setup", id];
const setupPath = (id: string) => `stores/${encodeURIComponent(id)}/setup`;
/** The first questions of a store and their answers. */
export function useSetup(id: string, enabled: boolean) {
	return useQuery({
		queryKey: setupKey(id),
		queryFn: ({ signal }) => request<Setup>(setupPath(id), { signal }),
		enabled,
		// The answers of another device must not replace the open form.
		refetchOnWindowFocus: false,
	});
}
const send = (method: string, body: unknown, headers?: HeadersInit) => ({
	method,
	headers: { "Content-Type": "application/json", ...headers },
	body: JSON.stringify(body),
});
const codeOf = (error: Error | null) =>
	error instanceof ApiError ? error.code : undefined;

function problem(error: Error, ru: boolean): string {
	const known: Record<string, Text> = {
		STORE_LIMIT: [
			"Bitta hisob faqat bitta do‘kon ocha oladi. Bu hisob imkoniyatdan foydalangan",
			"Один аккаунт может открыть только один магазин. Этот аккаунт уже использовал эту возможность",
		],
		STALE_SETUP: [
			"Javoblar boshqa qurilmada o‘zgargan. Tekshirib, yana davom eting",
			"Ответы изменились на другом устройстве. Проверьте их и продолжите",
		],
	};
	const text =
		known[codeOf(error) ?? ""] ??
		(error instanceof ApiError ? errors[error.status] : undefined);
	return (
		text?.[ru ? 1 : 0] ??
		(ru
			? "Не сохранено. Ответы остались на экране, повторите попытку"
			: "Saqlanmadi. Javoblaringiz ekranda qoldi, qayta urinib ko‘ring")
	);
}

export function Choices<T extends string | boolean>({
	legend,
	name,
	choices,
	value,
	usual,
	error,
	required,
	columns,
	ru,
	onChange,
}: {
	legend: string;
	name: string;
	choices: Choice<T>[];
	value?: T;
	/** The usual answer of this kind of store. */
	usual?: T;
	error?: string;
	required?: boolean;
	columns?: boolean;
	ru: boolean;
	onChange: (value: T) => void;
}) {
	const id = useId();
	const lang = ru ? 1 : 0;
	return (
		<fieldset
			className="m-0 grid min-w-0 gap-2 border-0 p-0"
			aria-describedby={error ? id : undefined}
			data-invalid={error ? true : undefined}
		>
			<legend className="mb-2 p-0 type-small font-semibold text-ink">
				{legend}
				{required && (
					<span aria-hidden="true" className="ms-0.5 text-danger">
						*
					</span>
				)}
			</legend>
			<div className={cn("grid gap-2", columns && "grid-cols-2")}>
				{choices.map((choice) => (
					<label
						key={String(choice.value)}
						className="flex min-h-(--size-tap) min-w-0 cursor-pointer items-center gap-3 rounded-sm border border-border bg-panel px-3 py-2 has-checked:border-accent has-checked:bg-accent-soft has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
					>
						<input
							type="radio"
							name={name}
							className="m-0 size-5 shrink-0 accent-accent"
							checked={choice.value === value}
							onChange={() => onChange(choice.value)}
						/>
						<span className="grid min-w-0 gap-0.5">
							<span className="font-semibold wrap-anywhere text-ink">
								{choice.label[lang]}
							</span>
							{choice.hint && (
								<span className="type-small text-muted">
									{choice.hint[lang]}
								</span>
							)}
							{choice.value === usual && (
								<span className="type-caption text-muted">
									{ru ? "Рекомендуем" : "Tavsiya"}
								</span>
							)}
						</span>
					</label>
				))}
			</div>
			{error && (
				<span id={id} className="type-small text-danger">
					{error}
				</span>
			)}
		</fieldset>
	);
}

/**
 * The first three questions about a store. The first screen creates a closed
 * store, and the server keeps the answers of each screen, so another device
 * continues from the same place.
 */
export function StoreSetup({
	store,
	employee = false,
	ru,
}: {
	store?: Store;
	employee?: boolean;
	ru: boolean;
}) {
	const id = store?.store_id ?? "";
	const query = useSetup(id, !!id);
	useLoading(!!id && query.isPending);
	if (!store) return <Screens employee={employee} ru={ru} />;
	if (query.error && !query.data)
		return (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		);
	if (!query.data) return null;
	return <Screens store={store} saved={query.data} ru={ru} />;
}

function Screens({
	store,
	saved,
	employee,
	ru,
}: {
	store?: Store;
	saved?: Setup;
	employee?: boolean;
	ru: boolean;
}) {
	const lang = ru ? 1 : 0;
	const client = useQueryClient();
	const form = useRef<HTMLFormElement>(null);
	const heading = useRef<HTMLHeadingElement>(null);
	const [screen, setScreen] = useState(() =>
		!saved?.answers.industry ? 1 : !saved.answers.preparation ? 2 : 3,
	);
	const [name, setName] = useState(store?.name ?? "");
	/** The answers of this device that the server does not have yet. */
	const [edits, setEdits] = useState<Answers>({});
	const [checked, setChecked] = useState(false);
	const answers: Answers = { ...saved?.answers, ...edits };
	const { industry, preparation, purchase } = answers;
	// A retry after a lost answer repeats the key, so the server returns the same store.
	const sent = useRef({ body: "", key: "" });
	const sending = useRef(false);
	const moved = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new screen moves the focus.
	useEffect(() => {
		if (moved.current) heading.current?.focus();
		moved.current = true;
	}, [screen]);

	const save = useMutation({
		mutationFn: async () => {
			const title = name.trim();
			if (!store || !saved) {
				const body = JSON.stringify({ name: title, industry });
				if (sent.current.body !== body)
					sent.current = { body, key: crypto.randomUUID() };
				const created = await request<{ store_id: string }>("organizations", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"Idempotency-Key": sent.current.key,
					},
					body,
				});
				rememberStore(created.store_id);
				await client.invalidateQueries({ queryKey: ["my-stores"] });
				return;
			}
			const id = store.store_id;
			if (screen === 1 && title !== store.name) {
				await request(
					"store",
					send("PATCH", { name: title, expected_store_id: id }),
				);
				client.setQueriesData<MyStores>(
					{ queryKey: ["my-stores"] },
					(data) =>
						data && {
							...data,
							stores: data.stores.map((s) =>
								s.store_id === id ? { ...s, name: title } : s,
							),
						},
				);
			}
			const next = await request<Setup>(
				setupPath(id),
				send("PUT", { expected_version: saved.version, answers }),
			);
			client.setQueryData(setupKey(id), next);
			setEdits({});
			if (screen < 3) {
				setScreen(screen + 1);
				return;
			}
			const done = await request<Setup>(
				`${setupPath(id)}/finish`,
				send("POST", { expected_version: next.version }),
			);
			client.setQueryData(setupKey(id), done);
			await client.invalidateQueries({ queryKey: ["my-stores"] });
		},
		onSettled: () => {
			sending.current = false;
		},
		onError: (error) => {
			const code = codeOf(error);
			if (code === "STALE_SETUP" && store)
				return client.invalidateQueries({ queryKey: setupKey(store.store_id) });
			// Another tab has opened the store or finished the questions.
			if (code === "STORE_LIMIT" || code === "SETUP_COMPLETED")
				return client.invalidateQueries({ queryKey: ["my-stores"] });
		},
	});

	function set(change: Answers) {
		setEdits({ ...edits, ...change });
		save.reset();
	}
	const select = ru ? "Выберите один ответ" : "Bitta javobni tanlang";
	const nameError =
		checked && screen === 1 && !name.trim()
			? ru
				? "Введите название магазина"
				: "Do‘kon nomini kiriting"
			: undefined;
	const missing =
		screen === 1
			? !name.trim() || !industry
			: screen === 2
				? !preparation
				: !purchase;
	const advice = industry ? usual[industry] : {};
	// Ready products need no date, also in a confectionery.
	const advised =
		advice.feature === "date" && preparation === "ready"
			? undefined
			: advice.feature;
	const others = (["variants", "date"] as const).filter((f) => f !== advised);
	const feature = (key: Feature) => (
		<Choices
			key={key}
			legend={questionOf(key, industry)[lang]}
			name={`setup-${key}`}
			choices={featureChoices[key]}
			value={answers[key]}
			columns
			ru={ru}
			onChange={(value) => set({ [key]: value })}
		/>
	);
	const titles: Text[] = [
		["Do‘koningiz haqida", "О вашем магазине"],
		["Mahsulotni qanday tayyorlaysiz?", "Как вы готовите товары?"],
		["Xaridor qanday buyurtma beradi?", "Как покупатель делает заказ?"],
	];
	const hints: Text[] = [
		employee
			? [
					"Bu sizning alohida do‘koningiz bo‘ladi. Boshqa do‘kondagi xodimligingiz saqlanadi.",
					"Это будет ваш отдельный магазин. Работа сотрудником в другом магазине сохранится.",
				]
			: store
				? ["Keyin o‘zgartirish mumkin.", "Это можно изменить позже."]
				: [
						"Sizda hali do‘kon yo‘q. Xodim sifatida taklif qilingan bo‘lsangiz, xatdagi havolani oching.",
						"У вас пока нет магазина. Если вас пригласили как сотрудника, откройте ссылку из письма.",
					],
		[
			"Hozir qanday ishlasangiz, shuni tanlang. Keyin o‘zgartirish mumkin.",
			"Выберите, как вы работаете сейчас. Это можно изменить позже.",
		],
		[
			"Do‘kon hozircha yopiq turadi. Uni o‘zingiz ochasiz.",
			"Пока магазин закрыт. Вы откроете его сами.",
		],
	];
	let content: ReactNode;
	if (screen === 1)
		content = (
			<>
				<FormField
					label={ru ? "Название магазина" : "Do‘kon nomi"}
					required
					error={nameError}
				>
					{(props) => (
						<input
							{...props}
							className={controlClass}
							name="name"
							maxLength={120}
							autoComplete="organization"
							placeholder="Rayhon Cakes"
							value={name}
							onChange={(e) => {
								setName(e.target.value);
								save.reset();
							}}
						/>
					)}
				</FormField>
				<Choices
					legend={ru ? "Что вы в основном продаёте?" : "Asosan nima sotasiz?"}
					name="setup-industry"
					choices={industries.map(([value, ...label]) => ({ value, label }))}
					value={industry}
					error={checked && !industry ? select : undefined}
					required
					columns
					ru={ru}
					onChange={(value) => set({ industry: value })}
				/>
			</>
		);
	else if (screen === 2)
		content = (
			<>
				<Choices
					legend={ru ? "Как вы работаете?" : "Qanday ishlaysiz?"}
					name="setup-preparation"
					choices={preparations}
					value={preparation}
					usual={advice.preparation}
					error={checked && !preparation ? select : undefined}
					required
					ru={ru}
					onChange={(value) => set({ preparation: value })}
				/>
				{advised && feature(advised)}
				<details
					className="group grid gap-3"
					open={others.some((key) => saved?.answers[key] !== undefined)}
				>
					<summary className="flex min-h-(--size-tap) cursor-pointer items-center gap-1 type-small font-semibold text-link">
						{ru ? "Другие возможности" : "Boshqa imkoniyatlar"}
						<ChevronDown
							aria-hidden="true"
							size={18}
							className="group-open:rotate-180"
						/>
					</summary>
					<div className="grid gap-4">{others.map(feature)}</div>
				</details>
			</>
		);
	else
		content = (
			<>
				<Choices
					legend={ru ? "Способ заказа" : "Buyurtma usuli"}
					name="setup-purchase"
					choices={purchases}
					value={purchase}
					usual={advice.purchase}
					error={checked && !purchase ? select : undefined}
					required
					ru={ru}
					onChange={(value) => set({ purchase: value })}
				/>
				{purchase && (
					<output className="grid gap-1 rounded-sm bg-panel-sunken p-3 type-small text-ink">
						<strong className="wrap-anywhere">{store?.name}</strong>
						<span>{summaries[purchase][lang]}</span>
						<span className="text-muted">
							{ru ? "Сначала в панели: " : "Panelda avval: "}
							{firstPages[purchase]
								.map((key) => actions[key][lang + 1])
								.join(" · ")}
						</span>
					</output>
				)}
			</>
		);
	return (
		<form
			ref={form}
			noValidate
			className="grid max-w-lg gap-5 rounded-md border border-divider bg-panel p-5 shadow-card max-sm:p-4"
			onSubmit={(e) => {
				e.preventDefault();
				// A second tap can come before the button is disabled.
				if (sending.current) return;
				setChecked(missing);
				if (!missing) {
					sending.current = true;
					return save.mutate();
				}
				requestAnimationFrame(() => {
					const invalid = form.current?.querySelector<HTMLElement>(
						"[aria-invalid=true], [data-invalid] input",
					);
					invalid?.focus();
					invalid?.scrollIntoView({ block: "center" });
				});
			}}
		>
			<div className="grid gap-1">
				<span className="type-small text-muted">
					{ru ? `Шаг ${screen} из 3` : `${screen} / 3-qadam`}
				</span>
				<h2
					ref={heading}
					tabIndex={-1}
					className="m-0 type-heading text-ink outline-none"
				>
					{titles[screen - 1][lang]}
				</h2>
				<p className="m-0 type-small text-muted">{hints[screen - 1][lang]}</p>
			</div>
			<fieldset
				disabled={save.isPending}
				className="m-0 grid min-w-0 gap-5 border-0 p-0"
			>
				{content}
			</fieldset>
			{save.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{problem(save.error, ru)}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				{screen > 1 && (
					<Button
						variant="secondary"
						disabled={save.isPending}
						onClick={() => {
							save.reset();
							setChecked(false);
							setScreen(screen - 1);
						}}
					>
						{ru ? "Назад" : "Orqaga"}
					</Button>
				)}
				<Button
					type="submit"
					className="flex-1"
					disabled={save.isPending}
					aria-busy={save.isPending}
				>
					{screen === 3
						? ru
							? "Перейти в панель"
							: "Panelga o‘tish"
						: save.error
							? ru
								? "Повторить"
								: "Qayta urinish"
							: ru
								? "Продолжить"
								: "Davom etish"}
				</Button>
			</div>
		</form>
	);
}

/** What the owner of a closed store does first. It follows the selected path. */
export function FirstSteps({ store, ru }: { store: Store; ru: boolean }) {
	const lang = ru ? 1 : 0;
	const front = useStorefront(store);
	const closed = !!front.query.data && !front.values.open;
	const { data } = useQuery({
		queryKey: setupKey(store.store_id),
		queryFn: ({ signal }) =>
			request<Setup>(setupPath(store.store_id), { signal }),
		enabled: closed,
	});
	if (!closed || !data?.answers.purchase) return null;
	const pages = firstPages[data.answers.purchase].filter((key) =>
		canOpen(key, store.permissions),
	);
	return (
		<section
			aria-labelledby="first-steps"
			className="mb-4 grid gap-3 rounded-md border border-divider bg-panel p-5 shadow-card max-sm:p-4"
		>
			<div className="grid gap-1">
				<h2 id="first-steps" className="m-0 type-heading text-ink">
					{ru ? "С чего начать" : "Nimadan boshlaysiz"}
				</h2>
				<p className="m-0 type-small text-muted">
					{ru
						? "Магазин пока закрыт, и покупатель не может сделать заказ."
						: "Do‘kon hozircha yopiq, xaridor buyurtma bera olmaydi."}
				</p>
			</div>
			<div className="flex flex-wrap gap-2">
				{pages.map((key, i) => {
					const [to, ...text] = actions[key];
					return (
						<Link
							key={key}
							to={to}
							className={cn(
								buttonVariants({ variant: i ? "secondary" : "primary" }),
								"no-underline max-sm:w-full",
							)}
						>
							{text[lang]}
						</Link>
					);
				})}
			</div>
		</section>
	);
}
