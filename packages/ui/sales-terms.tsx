import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { canOpen } from "./admin";
import { Button } from "./button";
import { cn } from "./cn";
import {
	ConfirmDialog,
	controlClass,
	FormField,
	MoneyInput,
	Select,
} from "./components";
import {
	type DurationUnit,
	durationName,
	durationUnits,
	formatMoney,
	moneyText,
	parseMoney,
	joinDuration,
	splitDuration,
} from "./format";
import { Switch } from "./inputs";
import { useLoading } from "./loader";
import { Choices, purchases } from "./opening/answers";
import type { DraftOf, SalesDraft } from "./opening/draft";
import type { Purchase } from "./opening/state";
import { Card } from "./product-form";
import {
	type Deadlines,
	defaultDeadlines,
	type Method,
	policyKey,
	policyPath,
	type Rule,
	type SalesPolicy,
	type Terms,
	type Timing,
	useSalesPolicy,
	type Way,
	ways,
} from "./sales-policy";
import { ApiError, request, type Store } from "./session";
import { changed, SaveBar, useStorefront } from "./settings";
import { Failure } from "./stores";

type Text = [uz: string, ru: string];
/** One payment method for one way to receive an order. An empty timing is "not accepted". */
type Cell = { timing: Timing | ""; percent: string; amount: string };
type Cells = Record<string, Cell>;
type Form = {
	purchase?: Purchase;
	pickup: boolean;
	delivery: boolean;
	address: string;
	hours: string;
	rateMode: "" | "free" | "fixed";
	ratePrice: string;
};
const cellKey = (way: Way, method: Method) => `${way}:${method}`;
const noCell: Cell = { timing: "", percent: "", amount: "" };

const methodNames: Record<Method, Text> = {
	cash: ["Naqd pul", "Наличные"],
	transfer: ["Karta yoki bankka o‘tkazma", "Перевод на карту или счёт"],
	click: ["CLICK", "CLICK"],
};
const timings: Record<Timing, Text> = {
	receipt: ["Olganda to‘laydi", "Оплата при получении"],
	full: ["To‘liq oldindan", "Полная предоплата"],
	advance: ["Bir qismi oldindan", "Частичная предоплата"],
};
const wayNames: Record<Way, { name: Text; hint: Text; payment: Text }> = {
	pickup: {
		name: ["Olib ketish", "Самовывоз"],
		hint: ["Mijoz buyurtmani o‘zi olib ketadi.", "Клиент забирает заказ сам."],
		payment: ["Olib ketsa", "При самовывозе"],
	},
	delivery: {
		name: ["Yetkazib berish", "Доставка"],
		hint: ["Buyurtmani mijozga yetkazasiz.", "Вы доставляете заказ клиенту."],
		payment: ["Yetkazib berilsa", "При доставке"],
	},
};
type Deadline = { name: Text; hint: Text };
const deadlineTexts: Record<keyof Deadlines, Deadline> = {
	pickup_minutes: {
		name: [
			"Tayyor buyurtma mijozni qancha vaqt kutadi?",
			"Сколько времени готовый заказ ждёт клиента?",
		],
		hint: [
			"Vaqt buyurtma tayyor bo‘lgandan boshlanadi. Mijoz kechiksa, sizga vazifa chiqadi.",
			"Отсчёт начинается, когда заказ готов. Если клиент опоздает, у вас появится задача.",
		],
	},
	cash_hold_minutes: {
		name: ["Naqd to‘lovda", "При оплате наличными"],
		hint: [
			"Buyurtmani shu vaqt ichida tasdiqlang.",
			"Подтвердите заказ за это время.",
		],
	},
	transfer_minutes: {
		name: ["O‘tkazma bilan to‘lovda", "При оплате переводом"],
		hint: [
			"Mijoz shu vaqt ichida to‘lab, chek yuborishi kerak.",
			"Клиент должен оплатить и отправить чек за это время.",
		],
	},
	receipt_review_minutes: {
		name: [
			"Chekni qancha vaqt ichida tekshirasiz?",
			"За сколько времени вы проверите чек?",
		],
		hint: [
			"Kechiksangiz, buyurtma bekor bo‘lmaydi. Chek kechikkan deb belgilanadi.",
			"При опоздании заказ не отменится. Чек получит отметку о просрочке.",
		],
	},
	quote_minutes: {
		name: [
			"Narx taklifi qancha vaqt amal qiladi?",
			"Сколько времени действует предложение цены?",
		],
		hint: [
			"Shu vaqtdan keyin mijoz taklifni qabul qila olmaydi.",
			"Позже клиент не сможет принять предложение.",
		],
	},
	individual_payment_minutes: {
		name: [
			"Oldindan to‘lov qancha vaqt kutiladi?",
			"Сколько времени ждать предоплату?",
		],
		hint: [
			"Vaqt mijoz narx taklifini qabul qilgandan boshlanadi. To‘lov bo‘lmasa, buyurtma bekor bo‘ladi.",
			"Отсчёт начинается, когда клиент принял предложение. Без оплаты заказ отменится.",
		],
	},
};
const problems: Record<string, Text> = {
	PATH_REQUIRED: [
		"Mijoz qanday buyurtma berishini tanlang",
		"Выберите, как клиент оформляет заказ",
	],
	FULFILLMENT_REQUIRED: [
		"Buyurtmani olishning kamida bitta usulini yoqing",
		"Включите хотя бы один способ получения",
	],
	STOCK_REQUIRED: [
		"Kamida bitta sotiladigan mahsulotga qoldiq kiriting",
		"Добавьте остаток хотя бы одного доступного товара",
	],
	FINISH_REQUIRED: [
		"Do‘kon haqidagi savollarni yakunlang",
		"Завершите вопросы о магазине",
	],
	ADDRESS_REQUIRED: ["Do‘kon manzilini saqlang", "Сохраните адрес магазина"],
	TERMS_NOT_ACTIVE: [
		"Savdo shartlarini faollashtiring",
		"Активируйте условия продажи",
	],
	TERMS_REQUIRED: ["Olish va to‘lovni sozlang", "Настройте получение и оплату"],
	PAYMENT_REQUIRED: [
		"Kamida bitta to‘lov usulini tanlang",
		"Выберите хотя бы один способ оплаты",
	],
	PRICE_REQUIRED: [
		"Sotuvdagi ba’zi mahsulotlarda narx yo‘q. Avval ularga narx kiriting",
		"У некоторых товаров на витрине нет цены. Сначала укажите её",
	],
	PICKUP_POINT_REQUIRED: [
		"Olib ketish manzili va ish vaqtini kiriting",
		"Укажите адрес и часы самовывоза",
	],
	DELIVERY_RATES_REQUIRED: [
		"Yetkazish narxi kiritilmagan, shuning uchun yetkazib berish yopiq. Narxni kiritish uchun Tijoratchi bilan bog‘laning",
		"Стоимость доставки не указана, поэтому доставка закрыта. Чтобы указать её, свяжитесь с Tijoratchi",
	],
	INVALID_ADVANCE: ["1 dan 99 gacha foiz kiriting", "Введите от 1 до 99 %"],
	METHOD_OFF: ["Bu to‘lov usuli o‘chirilgan", "Этот способ оплаты выключен"],
	INCOMPLETE_DETAILS: [
		"Bu usulning rekviziti kiritilmagan",
		"Не заполнены реквизиты этого способа",
	],
	DETAILS_NOT_CONFIRMED: [
		"Bu usulning rekviziti tasdiqlanmagan",
		"Реквизиты этого способа не подтверждены",
	],
	PROVIDER_UNAVAILABLE: [
		"Bu usul hali ulanmagan",
		"Этот способ ещё не подключён",
	],
	TIMING_NOT_SUPPORTED: [
		"Bu usul tanlangan vaqtda pul qabul qilmaydi",
		"Этот способ не принимает деньги в выбранный момент",
	],
};
export const describe = (code: string, ru: boolean) =>
	problems[code]?.[ru ? 1 : 0] ??
	(ru ? "Проверьте это условие" : "Bu shartni tekshiring");

type Typed = { value: string; unit: DurationUnit };
/** The server keeps minutes. An empty or incorrect number gives NaN. */
const minutesOf = ({ value, unit }: Typed) =>
	/^\d+$/.test(value) ? joinDuration(Number(value), unit) : Number.NaN;
function DurationField({
	label,
	hint,
	error,
	value,
	ru,
	onChange,
}: {
	label: string;
	hint: string;
	error?: string;
	value: Typed;
	ru: boolean;
	onChange: (value: Typed) => void;
}) {
	const id = useId();
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<label htmlFor={id} className="type-small font-semibold text-ink">
				{label}
			</label>
			<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
				<input
					id={id}
					className={cn(controlClass, "mt-0 min-h-(--size-tap)")}
					type="number"
					inputMode="numeric"
					min={1}
					step={1}
					aria-invalid={error ? true : undefined}
					aria-describedby={cn(`${id}-hint`, error && `${id}-error`)}
					value={value.value}
					onChange={(e) => onChange({ ...value, value: e.target.value })}
				/>
				<Select
					aria-label={`${label} ${ru ? "Дни, часы или минуты" : "Kun, soat yoki daqiqa"}`}
					className="min-h-(--size-tap)"
					value={value.unit}
					onChange={(e) =>
						onChange({ ...value, unit: e.target.value as DurationUnit })
					}
				>
					{durationUnits.map((unit) => (
						<option key={unit} value={unit}>
							{durationName(Number(value.value), unit, ru ? "ru" : "uz")}
						</option>
					))}
				</Select>
			</div>
			<span id={`${id}-hint`} className="type-small text-muted">
				{hint}
			</span>
			{error && (
				<span
					id={`${id}-error`}
					role="alert"
					className="type-small text-danger"
				>
					{error}
				</span>
			)}
		</div>
	);
}

/** The default terms of a store that never saved any. */
function defaults(choices: SalesPolicy["choices"]): Terms {
	return {
		path: "direct",
		consultation: false,
		pickup: true,
		delivery: choices.delivery,
		payments: choices.payments
			.filter(({ issue }) => !issue)
			.map(({ method, on_receipt }) => ({
				method,
				timing: on_receipt ? "receipt" : "full",
				fulfillments: choices.delivery ? [...ways] : ["pickup"],
			})),
	};
}
function purchaseOf({ path, consultation }: Terms): Purchase | undefined {
	if (!path) return undefined;
	if (path === "quote") return "quote";
	return consultation ? "both" : "self";
}
function cellsOf(terms: Terms): Cells {
	const cells: Cells = {};
	for (const rule of terms.payments)
		for (const way of rule.fulfillments)
			cells[cellKey(way, rule.method)] = {
				timing: rule.timing,
				percent: rule.percent ? String(rule.percent) : "",
				amount: rule.amount_minor ?? "",
			};
	return cells;
}
/** Joins the equal cells of the ways into one rule. */
function termsOf(form: Form, cells: Cells, methods: Method[]): Terms {
	const payments: Rule[] = [];
	for (const method of methods)
		for (const way of ways) {
			const cell = cells[cellKey(way, method)];
			if (!form[way] || !cell?.timing) continue;
			const advance = cell.timing === "advance";
			const rule: Rule = {
				method,
				timing: cell.timing,
				percent: advance && cell.percent ? Number(cell.percent) : null,
				amount_minor:
					advance && !cell.percent && cell.amount ? cell.amount : null,
				fulfillments: [way],
			};
			const same = payments.find(
				(other) =>
					other.method === method &&
					other.timing === rule.timing &&
					other.percent === rule.percent &&
					other.amount_minor === rule.amount_minor,
			);
			if (same) same.fulfillments.push(way);
			else payments.push(rule);
		}
	const { purchase } = form;
	return {
		path: !purchase ? "" : purchase === "quote" ? "quote" : "direct",
		consultation: purchase === "quote" || purchase === "both",
		pickup: form.pickup,
		delivery: form.delivery,
		payments,
	};
}

/** The edits as fields of the opening draft. */
function toDraft(edits: Partial<Form>, cells: Cells): SalesDraft {
	const payments = Object.entries(cells).map(([key, cell]) => {
		const [fulfillment, method] = key.split(":");
		const { timing, percent, amount } = cell;
		return { fulfillment, method, timing, percent, amount_minor: amount };
	});
	return {
		pickup: edits.pickup,
		delivery: edits.delivery,
		pickup_address: edits.address,
		pickup_hours: edits.hours,
		delivery_mode: edits.rateMode,
		delivery_price: edits.ratePrice,
		payments: payments.length ? payments : undefined,
	};
}
function fromDraft(draft: SalesDraft = {}): [Partial<Form>, Cells] {
	const typed = {
		pickup: draft.pickup,
		delivery: draft.delivery,
		address: draft.pickup_address,
		hours: draft.pickup_hours,
		rateMode: draft.delivery_mode,
		ratePrice: draft.delivery_price,
	};
	return [
		Object.fromEntries(
			Object.entries(typed).filter(([, value]) => value !== undefined),
		),
		Object.fromEntries(
			(draft.payments ?? []).map(
				({ fulfillment, method, timing, percent, amount_minor }) => [
					`${fulfillment}:${method}`,
					{ timing: timing as Cell["timing"], percent, amount: amount_minor },
				],
			),
		),
	];
}

/** Mount it with the store ID as the key. */
export function SalesTermsPage({
	store,
	ru,
	onDone,
	typed,
}: {
	store: Store;
	ru: boolean;
	/** The opening flow keeps the edits on the server. */
	typed?: DraftOf<"sales">;
	/** The opening flow uses the form as a step. It calls this when the terms work. */
	onDone?: () => void;
}) {
	const front = useStorefront(store);
	const policy = useSalesPolicy(store);
	useLoading(policy.isPending);
	const failed = front.query.error ?? policy.error;
	if (failed && !(front.query.data && policy.data))
		return (
			<Failure
				error={failed}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => {
					void front.query.refetch();
					void policy.refetch();
				}}
			/>
		);
	if (!front.query.data || !policy.data) return null;
	return (
		<Fields
			store={store}
			front={front}
			policy={policy.data}
			ru={ru}
			onDone={onDone}
			typed={typed}
		/>
	);
}

function Fields({
	store,
	front,
	policy,
	ru,
	onDone,
	typed,
}: {
	typed?: DraftOf<"sales">;
	store: Store;
	front: ReturnType<typeof useStorefront>;
	policy: SalesPolicy;
	ru: boolean;
	onDone?: () => void;
}) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const id = store.store_id;
	const { active, draft, choices } = policy;
	const terms =
		draft?.terms ??
		active?.terms ??
		defaults(
			onDone
				? {
						...choices,
						payments: choices.payments.filter((m) => m.method === "cash"),
					}
				: choices,
		);
	const rate = choices.delivery_rate;
	const saved: Form = {
		purchase: purchaseOf(terms),
		pickup: terms.pickup,
		delivery: terms.delivery,
		address: front.values.pickup_address,
		hours: front.values.pickup_hours,
		rateMode:
			rate?.kind === "flat"
				? rate.amount_minor === "0"
					? "free"
					: "fixed"
				: "",
		ratePrice:
			rate?.kind === "flat" && rate.amount_minor !== "0"
				? moneyText(rate.amount_minor ?? "0")
				: "",
	};
	const savedCells = cellsOf(terms);
	// Only the edits stay here, so a newer version from the server shows its other values.
	const [restored] = useState(() => fromDraft(typed?.value));
	const [edits, setEdits] = useState<Partial<Form>>(restored[0]);
	const [cellEdits, setCellEdits] = useState<Cells>(restored[1]);
	const keepEdits = typed?.set;
	useEffect(
		() => keepEdits?.(toDraft(edits, cellEdits)),
		[keepEdits, edits, cellEdits],
	);
	const [deadlineEdits, setDeadlineEdits] = useState<
		Partial<Record<keyof Deadlines, Typed>>
	>({});
	const [checked, setChecked] = useState(false);
	const [asking, setAsking] = useState(false);
	const formRef = useRef<HTMLFormElement>(null);
	const form = { ...saved, ...edits };
	const rawCells = { ...savedCells, ...cellEdits };
	const methods = choices.payments.map(({ method }) => method);
	const cells: Cells = { ...rawCells };
	let different = false;
	if (onDone) {
		for (const method of choices.payments) {
			const existing = ways.filter(
				(way) =>
					saved[way] || rawCells[cellKey(way, method.method)] !== undefined,
			);
			const ordered = [...existing].sort(
				(a, b) => Number(form[b]) - Number(form[a]),
			);
			const present = ordered.map(
				(way) => rawCells[cellKey(way, method.method)] ?? noCell,
			);
			const canonical =
				present[0] ??
				(method.method === "cash" && method.on_receipt && !method.issue
					? { ...noCell, timing: "receipt" as const }
					: noCell);
			// Both previously configured ways may have deliberately different terms.
			// Do not silently replace them; ask the owner to unify.
			if (
				form.pickup &&
				form.delivery &&
				present.length > 1 &&
				JSON.stringify(present[0]) !== JSON.stringify(present[1])
			)
				different = true;
			for (const way of ways) cells[cellKey(way, method.method)] = canonical;
		}
	}
	const selectedWays = ways.filter((way) => form[way]);
	const paymentWays = onDone ? selectedWays.slice(0, 1) : selectedWays;

	const savedDeadlines = terms.deadlines ?? defaultDeadlines;
	const typedOf = (key: keyof Deadlines): Typed => {
		const { value, unit } = splitDuration(savedDeadlines[key]);
		return deadlineEdits[key] ?? { value: String(value), unit };
	};
	const deadlineValues = Object.fromEntries(
		Object.entries(savedDeadlines).map(([name, value]) => {
			const key = name as keyof Deadlines;
			// The page hides this field without the pickup, so its edit has no effect.
			const hidden = key === "pickup_minutes" && !form.pickup;
			return [key, hidden ? value : minutesOf(typedOf(key))];
		}),
	) as Deadlines;
	const deadlinesChanged = Object.keys(deadlineEdits).some(
		(key) =>
			deadlineValues[key as keyof Deadlines] !==
			savedDeadlines[key as keyof Deadlines],
	);
	const next = termsOf(form, cells, methods);
	if (deadlinesChanged || terms.deadlines) next.deadlines = deadlineValues;
	const point = changed(
		{ pickup_address: saved.address, pickup_hours: saved.hours },
		{ pickup_address: form.address.trim(), pickup_hours: form.hours.trim() },
	);
	const newTerms =
		JSON.stringify(termsOf(form, cells, methods)) !==
			JSON.stringify(termsOf(saved, savedCells, methods)) || deadlinesChanged;
	const rateMinor =
		form.rateMode === "free"
			? "0"
			: form.rateMode === "fixed"
				? parseMoney(form.ratePrice)
				: undefined;
	const validRate =
		rateMinor !== undefined &&
		BigInt(rateMinor) <= 999999999999999n &&
		(form.rateMode === "free" || BigInt(rateMinor) > 0n);
	const rateChanged = !!(
		form.delivery &&
		rate &&
		rate.kind !== "advanced" &&
		validRate &&
		rateMinor !== rate.amount_minor
	);
	const dirty = newTerms || Object.keys(point).length > 0 || rateChanged;
	/** A shop that agrees each sale can leave these empty, but a new store selects both. */
	const free = form.purchase === "quote" && !onDone;

	const wrong: Record<string, string> = {};
	const refuse = (key: string, code: string) => {
		wrong[key] ??= describe(code, ru);
	};
	if (different)
		wrong.payments = ru
			? "Сначала объедините условия оплаты."
			: "Avval to‘lov shartlarini birlashtiring.";
	if (!form.purchase) refuse("path", "PATH_REQUIRED");
	if (!form.pickup && !form.delivery && !free)
		refuse("ways", "FULFILLMENT_REQUIRED");
	const empty = ru ? "Заполните поле" : "Maydonni to‘ldiring";
	if (form.delivery && rate && rate.kind !== "advanced" && !validRate)
		wrong.rate = ru
			? "Выберите бесплатную доставку или укажите положительную цену."
			: "Bepul yetkazish yoki musbat narxni tanlang.";
	if (form.delivery && !rate && !choices.delivery)
		refuse("rate", "DELIVERY_RATES_REQUIRED");
	if (form.pickup || saved.address)
		if (!form.address.trim()) wrong.address = empty;
	if (form.pickup || saved.hours) if (!form.hours.trim()) wrong.hours = empty;
	for (const way of ways) {
		if (!form[way]) continue;
		const used = choices.payments.filter(
			({ method }) => cells[cellKey(way, method)]?.timing,
		);
		if (!used.length && !free) refuse(way, "PAYMENT_REQUIRED");
		for (const { method, issue } of used) {
			const key = cellKey(way, method);
			const { timing, percent, amount } = cells[key];
			if (issue) refuse(key, issue);
			if (
				timing === "advance" &&
				!(percent ? /^[1-9]\d?$/.test(percent) : amount)
			)
				refuse(`${key}:percent`, "INVALID_ADVANCE");
		}
	}
	for (const [key, value] of Object.entries(deadlineValues)) {
		if (!Number.isSafeInteger(value) || value < 1 || value > 525600)
			wrong[key] = ru
				? "Введите целое число: от 1 минуты до 365 дней"
				: "Butun son kiriting: 1 daqiqadan 365 kungacha";
	}
	const valid = Object.keys(wrong).length === 0;
	const error = (key: string) => (checked ? wrong[key] : undefined);

	const write = (action: string, method: string, body: unknown) =>
		request<SalesPolicy>(`${policyPath(id)}/${action}`, {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	const keep = (result: SalesPolicy) =>
		client.setQueryData(policyKey(id), result);
	const save = useMutation({
		mutationFn: async (activate: boolean) => {
			if (typed && !(await typed.flush())) throw new ApiError(0);
			// The terms need the address, so it goes first.
			if (Object.keys(point).length) await front.save(point);
			let result = policy;
			if (rateChanged && rate && rateMinor !== undefined) {
				result = await write("delivery-rate", "PUT", {
					expected_revision: rate.revision,
					amount_minor: rateMinor,
				});
				keep(result);
			}
			if (newTerms) {
				result = await write("draft", "PUT", {
					expected_version: policy.version,
					terms: next,
				});
				keep(result);
			} else if (!rateChanged && (Object.keys(point).length || onDone))
				result = await request<SalesPolicy>(policyPath(id));
			if ((activate || dirty) && result.draft && !result.draft.issues.length)
				result = await write("activate", "POST", {
					expected_version: result.version,
				});
			keep(result);
			// Active terms change what is ready, and they can show a section of the menu.
			for (const queryKey of [
				["sales-state", id],
				["store-settings", id],
				["my-stores"],
			])
				void client.invalidateQueries({ queryKey });
			return result;
		},
		onSuccess: (result) => {
			setEdits({});
			setCellEdits({});
			setDeadlineEdits({});
			setChecked(false);
			typed?.clear();
			if (!result.draft) onDone?.();
		},
		onError: (failure) => {
			if (failure instanceof ApiError && [409, 422].includes(failure.status)) {
				void client.invalidateQueries({ queryKey: policyKey(id) });
				void front.query.refetch();
			}
		},
		onSettled: () => setAsking(false),
	});
	function set(change: Partial<Form>) {
		setEdits({ ...edits, ...change });
		save.reset();
	}
	function setCell(key: string, change: Partial<Cell>) {
		const changed = { ...noCell, ...cells[key], ...change };
		if (onDone) {
			const method = key.split(":")[1] as Method;
			setCellEdits({
				...cellEdits,
				[cellKey("pickup", method)]: changed,
				[cellKey("delivery", method)]: changed,
			});
		} else setCellEdits({ ...cellEdits, [key]: changed });
		save.reset();
	}
	const now = active?.terms.path || "direct";
	const moves = next.path !== now;
	const openOffers =
		now === "quote" && next.path !== "quote" ? (policy.open_offers ?? []) : [];
	const failure =
		save.error instanceof ApiError &&
		(save.error.code === "STALE_CONFIG" ||
		save.error.code === "STALE_DELIVERY_RATE"
			? ru
				? "Условия изменили в другом месте. Проверьте их и сохраните ещё раз"
				: "Shartlar boshqa joyda o‘zgardi. Tekshirib, qayta saqlang"
			: save.error.code === "ACTIVE_OFFERS"
				? ru
					? "Сначала закройте действующие предложения или дождитесь окончания срока."
					: "Avval amaldagi takliflarni yoping yoki muddati tugashini kuting."
				: save.error.code === "INVALID_CONFIG"
					? ru
						? "Проверьте адрес и часы работы"
						: "Manzil va ish vaqtini tekshiring"
					: undefined);
	const deadline = (key: keyof Deadlines) => (
		<DurationField
			key={key}
			label={deadlineTexts[key].name[i]}
			hint={deadlineTexts[key].hint[i]}
			error={error(key)}
			value={typedOf(key)}
			ru={ru}
			onChange={(value) => {
				setDeadlineEdits({ ...deadlineEdits, [key]: value });
				save.reset();
			}}
		/>
	);
	const group =
		"m-0 grid min-w-0 gap-3 border-0 border-t border-divider p-0 pt-4";
	const legend = "float-left mb-1 w-full p-0 type-body-strong text-ink";
	const fields = "grid min-w-0 items-start gap-4 md:grid-cols-2";
	const pages = {
		payments: canOpen("payments", store.permissions),
		products: canOpen("products", store.permissions),
	};

	return (
		<form
			ref={formRef}
			noValidate
			className="grid min-w-0 max-w-4xl gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				if ((!dirty && !onDone) || save.isPending) return;
				if (!valid) {
					setChecked(true);
					requestAnimationFrame(() => {
						const field = formRef.current?.querySelector<HTMLElement>(
							"[aria-invalid=true], [data-invalid] :is(input, select)",
						);
						field?.focus();
						field?.scrollIntoView({ block: "center" });
					});
					return;
				}
				if (openOffers.length > 0) return;
				if (moves && !onDone) setAsking(true);
				else save.mutate(!!onDone);
			}}
		>
			{openOffers.length > 0 && (
				<section
					role="alert"
					className="grid gap-2 rounded-md border border-border bg-warning-soft p-4"
				>
					<strong>
						{ru ? "Действующие предложения" : "Amaldagi narx takliflari"} (
						{openOffers.length})
					</strong>
					<span>
						{ru
							? "Закройте их или дождитесь окончания срока, затем измените способ заказа."
							: "Savdo usulini almashtirishdan oldin takliflarni yoping yoki muddati tugashini kuting."}
					</span>
					<ul className="m-0 grid gap-1 ps-5">
						{openOffers.map((o) => (
							<li key={o.id}>
								#{o.id.slice(0, 8)} ·{" "}
								{new Date(o.valid_until).toLocaleString(ru ? "ru-RU" : "uz-UZ")}
							</li>
						))}
					</ul>
				</section>
			)}
			{draft && !onDone && (
				<section
					aria-label={ru ? "Условия не действуют" : "Shartlar ishlamayapti"}
					className="grid gap-2 rounded-md border border-border bg-warning-soft p-4"
				>
					<strong className="text-ink">
						{draft.issues.length
							? ru
								? "Сохранённые условия ещё не действуют"
								: "Saqlangan shartlar hali ishlamayapti"
							: ru
								? "Условия готовы, но ещё не включены"
								: "Shartlar tayyor, lekin hali yoqilmagan"}
					</strong>
					{draft.issues.length > 0 && (
						<ul className="m-0 grid gap-1 ps-5">
							{[...new Set(draft.issues.map(({ code }) => code))].map(
								(code) => (
									<li key={code}>
										{describe(code, ru)}
										{code === "PRICE_REQUIRED" && pages.products && (
											<>
												{". "}
												<Link to="/products" className="text-link">
													{ru ? "Открыть товары" : "Mahsulotlarni ochish"}
												</Link>
											</>
										)}
									</li>
								),
							)}
						</ul>
					)}
					{!draft.issues.length && !dirty && (
						<Button
							className="min-h-(--size-tap) justify-self-start"
							disabled={save.isPending || openOffers.length > 0}
							onClick={() => (moves ? setAsking(true) : save.mutate(true))}
						>
							{ru ? "Включить условия" : "Shartlarni yoqish"}
						</Button>
					)}
				</section>
			)}
			<fieldset
				disabled={save.isPending}
				className="m-0 grid min-w-0 gap-4 border-0 p-0"
			>
				{!onDone && (
					<Card
						title={ru ? "Как покупает клиент?" : "Mijoz qanday sotib oladi?"}
						hint={
							ru
								? "Действует для всего магазина."
								: "Butun do‘kon uchun amal qiladi."
						}
					>
						<Choices
							legend={ru ? "Способ заказа" : "Buyurtma usuli"}
							name="purchase"
							choices={purchases}
							value={form.purchase}
							error={error("path")}
							required
							ru={ru}
							onChange={(purchase) => set({ purchase })}
						/>
					</Card>
				)}
				<Card
					title={
						ru ? "Как клиент получит заказ?" : "Mijoz buyurtmani qanday oladi?"
					}
				>
					{ways.map((way) => {
						const pickup = way === "pickup";
						const { name, hint } = wayNames[way];
						const locked =
							!pickup && !choices.delivery && !rate && !form.delivery;
						return (
							<div
								key={way}
								className="grid min-w-0 gap-4 border-t border-divider pt-4"
							>
								<div className="flex items-center justify-between gap-3">
									<div className="grid min-w-0 gap-0.5">
										<h3 className="m-0 type-body-strong text-ink">{name[i]}</h3>
										<span className="type-small text-muted">
											{locked
												? describe("DELIVERY_RATES_REQUIRED", ru)
												: hint[i]}
										</span>
									</div>
									<Switch
										checked={form[way]}
										disabled={locked}
										aria-invalid={pickup && error("ways") ? true : undefined}
										aria-describedby={error("ways") ? "terms-ways" : undefined}
										onChange={(e) => set({ [way]: e.target.checked })}
									>
										<span className="sr-only">{name[i]}</span>
									</Switch>
								</div>
								{!pickup &&
									form.delivery &&
									rate &&
									(rate.kind === "advanced" ? (
										<p className="m-0 type-small text-muted">
											{ru
												? "Сохранены действующие зональные или другие тарифы."
												: "Mavjud hududiy yoki boshqa tariflar saqlanadi."}
										</p>
									) : (
										<div className="grid gap-3">
											<Choices
												legend={ru ? "Стоимость доставки" : "Yetkazish narxi"}
												name="delivery-mode"
												choices={[
													{
														value: "free" as const,
														label: ["Bepul", "Бесплатно"],
													},
													{
														value: "fixed" as const,
														label: ["Belgilangan narx", "Фиксированная цена"],
													},
												]}
												value={form.rateMode || undefined}
												ru={ru}
												columns
												error={error("rate")}
												onChange={(mode) => set({ rateMode: mode })}
											/>
											{form.rateMode === "fixed" && (
												<FormField
													label={ru ? "Цена доставки" : "Yetkazib berish narxi"}
													required
													error={error("rate")}
												>
													{(aria) => (
														<MoneyInput
															{...aria}
															affix={ru ? "сум" : "so‘m"}
															value={form.ratePrice}
															onChange={(e) =>
																set({ ratePrice: e.target.value })
															}
														/>
													)}
												</FormField>
											)}
										</div>
									))}
								{pickup && form.pickup && (
									<div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
										{(
											[
												[
													"address",
													ru ? "Адрес" : "Manzil",
													ru
														? "Например, Ташкент, Чиланзар 9, дом 12"
														: "Masalan, Toshkent, Chilonzor 9, 12-uy",
													200,
												],
												[
													"hours",
													ru ? "Часы работы" : "Ish vaqti",
													ru
														? "Например, каждый день 9:00–20:00"
														: "Masalan, har kuni 9:00–20:00",
													100,
												],
											] as const
										).map(([field, label, example, max]) => (
											<FormField
												key={field}
												label={label}
												required
												error={error(field)}
											>
												{(aria) => (
													<input
														{...aria}
														name={field}
														className={cn(controlClass, "min-h-(--size-tap)")}
														autoComplete="off"
														maxLength={max}
														placeholder={example}
														value={form[field]}
														onChange={(e) => set({ [field]: e.target.value })}
													/>
												)}
											</FormField>
										))}
										{!onDone && deadline("pickup_minutes")}
									</div>
								)}
							</div>
						);
					})}
					{error("ways") && (
						<p id="terms-ways" className="m-0 type-small text-danger">
							{error("ways")}
						</p>
					)}
				</Card>
				<Card title={ru ? "Как клиент платит?" : "Mijoz qanday to‘laydi?"}>
					{!form.pickup && !form.delivery && (
						<p className="m-0 text-muted">
							{ru
								? "Сначала включите способ получения."
								: "Avval buyurtmani olish usulini yoqing."}
						</p>
					)}
					{onDone && different && (
						<div
							role="alert"
							className="grid gap-2 rounded-sm bg-warning-soft p-3"
						>
							<p className="m-0 type-small">
								{ru
									? "Раньше для способов получения были разные условия. Примените один набор или измените его здесь."
									: "Oldingi olish usullaridagi to‘lovlar turlicha. Bitta to‘lov sozlamasini qo‘llang yoki shu yerda o‘zgartiring."}
							</p>
							<Button
								size="sm"
								variant="secondary"
								className="justify-self-start"
								onClick={() => {
									setCellEdits({ ...cells });
									save.reset();
								}}
							>
								{ru ? "Объединить условия" : "To‘lov shartlarini birlashtirish"}
							</Button>
						</div>
					)}
					{paymentWays.map((way) => (
						<fieldset
							key={way}
							className={group}
							data-invalid={error(way) ? true : undefined}
						>
							<legend className={legend}>
								{onDone
									? ru
										? "Для всех выбранных способов получения"
										: "Barcha tanlangan olish usullari uchun"
									: wayNames[way].payment[i]}
							</legend>
							{choices.payments.map((method) => {
								const key = cellKey(way, method.method);
								const cell = cells[key] ?? noCell;
								// A method that cannot work stays in view only while the terms use it.
								if (method.issue && !cell.timing) return null;
								if (onDone && method.issue)
									return (
										<div
											key={key}
											role="alert"
											className="grid gap-2 rounded-sm bg-warning-soft p-3"
										>
											<p className="m-0 type-small">
												{ru
													? "Ранее выбранный способ оплаты недоступен."
													: "Avval tanlangan to‘lov usuli hozir ishlamayapti."}
											</p>
											<Button
												variant="secondary"
												size="sm"
												className="justify-self-start"
												onClick={() => setCell(key, noCell)}
											>
												{ru
													? "Удалить способ оплаты"
													: "To‘lovni olib tashlash"}
											</Button>
										</div>
									);
								const options = (
									["receipt", "full", "advance"] as const
								).filter((timing) =>
									timing === "receipt" ? method.on_receipt : method.prepaid,
								);
								const name = methodNames[method.method][i];
								return (
									<div
										key={key}
										className="grid min-w-0 items-start gap-3 md:grid-cols-2"
									>
										<FormField label={name} error={error(key)}>
											{(aria) => (
												<Select
													{...aria}
													className="mt-1.5"
													value={cell.timing}
													onChange={(e) =>
														setCell(key, {
															timing: e.target.value as Cell["timing"],
														})
													}
												>
													<option value="">
														{ru ? "Не принимаем" : "Qabul qilinmaydi"}
													</option>
													{options.map((timing) => (
														<option key={timing} value={timing}>
															{timings[timing][i]}
														</option>
													))}
												</Select>
											)}
										</FormField>
										{cell.timing === "advance" && (
											<FormField
												label={
													ru
														? "Предоплата, % от суммы"
														: "Oldindan to‘lov, summadan %"
												}
												required={!cell.amount}
												hint={
													cell.amount && !cell.percent
														? `${ru ? "Сейчас фиксированная сумма" : "Hozir aniq summa"}: ${formatMoney(
																{
																	amount_minor: cell.amount,
																	currency: "UZS",
																},
																ru ? "ru" : "uz",
															)}`
														: undefined
												}
												error={error(`${key}:percent`)}
											>
												{(aria) => (
													<input
														{...aria}
														className={cn(controlClass, "min-h-(--size-tap)")}
														inputMode="numeric"
														autoComplete="off"
														maxLength={2}
														value={cell.percent}
														onChange={(e) =>
															setCell(key, {
																percent: e.target.value.replace(/\D/g, ""),
															})
														}
													/>
												)}
											</FormField>
										)}
									</div>
								);
							})}
							{error(way) && (
								<span role="alert" className="type-small text-danger">
									{error(way)}
								</span>
							)}
						</fieldset>
					))}
					{!onDone &&
						pages.payments &&
						choices.payments.some(({ issue }) => issue) && (
							<p className="m-0 type-small text-muted">
								{ru
									? "Другие способы оплаты включаются на странице "
									: "Boshqa to‘lov usullari shu yerda yoqiladi: "}
								<Link to="/payments" className="text-link">
									{ru ? "Способы оплаты" : "To‘lov usullari"}
								</Link>
							</p>
						)}
					{!onDone && (
						<>
							<fieldset className={group}>
								<legend className={legend}>
									{ru
										? "Сколько времени держать товар для клиента?"
										: "Mahsulot qancha vaqt band turadi?"}
								</legend>
								<p className="m-0 type-small text-muted">
									{ru
										? "В это время товар не продаётся другим. Когда время закончится, неоплаченный новый заказ отменится, а товар вернётся в продажу."
										: "Bu vaqtda mahsulot boshqalarga sotilmaydi. Vaqt tugasa, to‘lanmagan yangi buyurtma bekor bo‘ladi va mahsulot yana sotuvga chiqadi."}
								</p>
								<div className={fields}>
									{deadline("cash_hold_minutes")}
									{deadline("transfer_minutes")}
								</div>
							</fieldset>
							<div className={cn(fields, "border-t border-divider pt-4")}>
								{deadline("receipt_review_minutes")}
							</div>
							<fieldset className={group}>
								<legend className={legend}>
									{ru ? "Предложение цены" : "Narx taklifi"}
								</legend>
								<div className={fields}>
									{deadline("quote_minutes")}
									{deadline("individual_payment_minutes")}
								</div>
							</fieldset>
						</>
					)}
				</Card>
				{!onDone && (
					<p className="m-0 type-small text-muted">
						{ru
							? "Новые сроки действуют только для новых заказов и предложений цены."
							: "Yangi muddatlar faqat yangi buyurtma va narx takliflariga amal qiladi."}
					</p>
				)}
				{onDone ? (
					<div className="sticky bottom-0 z-10 -mx-4 -mb-4 grid gap-3 border-t border-divider bg-panel px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:-mx-5 md:-mb-5 md:p-4">
						{(failure || save.error) && (
							<p role="alert" className="m-0 type-small text-danger">
								{failure ||
									(ru
										? "Не сохранено. Повторите попытку"
										: "Saqlanmadi. Qayta urinib ko‘ring")}
							</p>
						)}
						{save.data?.draft && !dirty && (
							<div role="alert" className="grid gap-1 type-small text-danger">
								{[
									...new Set(save.data.draft.issues.map(({ code }) => code)),
								].map((code) => (
									<span key={code}>
										{describe(code, ru)}
										{code === "PRICE_REQUIRED" && (
											<>
												{". "}
												<Link to="/open/product" className="text-link">
													{ru ? "Открыть товар" : "Mahsulotni ochish"}
												</Link>
											</>
										)}
									</span>
								))}
							</div>
						)}
						<Button
							type="submit"
							className="min-h-(--size-tap) px-6 sm:justify-self-start"
							aria-busy={save.isPending}
						>
							{ru ? "Продолжить" : "Davom etish"}
						</Button>
					</div>
				) : (
					<SaveBar
						ru={ru}
						dirty={dirty}
						wait={
							openOffers.length
								? ru
									? "Сначала закройте действующие предложения"
									: "Avval amaldagi takliflarni yoping"
								: undefined
						}
						valid
						saved={save.isSuccess && !draft}
						error={failure || save.error}
						onReset={() => {
							setEdits({});
							setCellEdits({});
							setDeadlineEdits({});
							setChecked(false);
							save.reset();
						}}
					/>
				)}
			</fieldset>
			{asking && (
				<ConfirmDialog
					title={
						ru
							? "Изменить способ заказа для всего магазина?"
							: "Butun do‘konning buyurtma usuli o‘zgarsinmi?"
					}
					text={
						next.path === "quote"
							? ru
								? "Клиент больше не сможет оформить корзину сам. Сначала вы согласуете цену и срок. Старые заказы не изменятся."
								: "Mijoz endi savatni o‘zi rasmiylashtira olmaydi. Avval narx va muddatni siz kelishasiz. Eski buyurtmalar o‘zgarmaydi."
							: ru
								? "Клиент сам оформит корзину по цене на витрине. У каждого товара на витрине должна быть цена. Старые заказы не изменятся."
								: "Mijoz savatni vitrinadagi narxda o‘zi rasmiylashtiradi. Sotuvdagi har bir mahsulotning narxi bo‘lishi kerak. Eski buyurtmalar o‘zgarmaydi."
					}
					busy={save.isPending}
					cancel={ru ? "Закрыть" : "Yopish"}
					confirm={ru ? "Изменить способ" : "Usulni o‘zgartirish"}
					onConfirm={() => save.mutate(true)}
					onCancel={() => setAsking(false)}
				/>
			)}
		</form>
	);
}
