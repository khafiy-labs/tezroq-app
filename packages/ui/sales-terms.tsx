import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { canOpen } from "./admin";
import { Button } from "./button";
import { cn } from "./cn";
import { ConfirmDialog, controlClass, FormField, Select } from "./components";
import { formatMoney } from "./format";
import { Switch } from "./inputs";
import { useLoading } from "./loader";
import { Card } from "./product-form";
import { ApiError, request, type Store } from "./session";
import { changed, SaveBar, useStorefront } from "./settings";
import {
	defaultDeadlines,
	type Deadlines,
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
import { Choices, purchases } from "./opening/answers";
import type { Purchase } from "./opening/state";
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
const problems: Record<string, Text> = {
	PATH_REQUIRED: [
		"Xaridor qanday buyurtma berishini tanlang",
		"Выберите, как покупатель оформляет заказ",
	],
	FULFILLMENT_REQUIRED: [
		"Buyurtmani olishning kamida bitta usulini yoqing",
		"Включите хотя бы один способ получения",
	],
	PAYMENT_REQUIRED: [
		"Kamida bitta to‘lov usulini tanlang",
		"Выберите хотя бы один способ оплаты",
	],
	PRICE_REQUIRED: [
		"E’londagi ba’zi mahsulotlarda narx yo‘q. Avval ularga narx kiriting",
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

/** Mount it with the store ID as the key. */
export function SalesTermsPage({
	store,
	ru,
	onDone,
}: {
	store: Store;
	ru: boolean;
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
		/>
	);
}

function Fields({
	store,
	front,
	policy,
	ru,
	onDone,
}: {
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
	const terms = draft?.terms ?? active?.terms ?? defaults(choices);
	const saved: Form = {
		purchase: purchaseOf(terms),
		pickup: terms.pickup,
		delivery: terms.delivery,
		address: front.values.pickup_address,
		hours: front.values.pickup_hours,
	};
	const savedCells = cellsOf(terms);
	// Only the edits stay here, so a newer version from the server shows its other values.
	const [edits, setEdits] = useState<Partial<Form>>({});
	const [cellEdits, setCellEdits] = useState<Cells>({});
	const [deadlineEdits, setDeadlineEdits] = useState<
		Partial<Record<keyof Deadlines, string>>
	>({});
	const [checked, setChecked] = useState(false);
	const [asking, setAsking] = useState(false);
	const formRef = useRef<HTMLFormElement>(null);
	const form = { ...saved, ...edits };
	const cells = { ...savedCells, ...cellEdits };
	const methods = choices.payments.map(({ method }) => method);
	const savedDeadlines = terms.deadlines ?? defaultDeadlines;
	const deadlineValues = Object.fromEntries(
		Object.entries(savedDeadlines).map(([key, value]) => [
			key,
			Number(deadlineEdits[key as keyof Deadlines] ?? value),
		]),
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
	const dirty = newTerms || Object.keys(point).length > 0;
	/** A shop that agrees each sale can leave these empty, but a new store selects both. */
	const free = form.purchase === "quote" && !onDone;

	const wrong: Record<string, string> = {};
	const refuse = (key: string, code: string) => {
		wrong[key] ??= describe(code, ru);
	};
	if (!form.purchase) refuse("path", "PATH_REQUIRED");
	if (!form.pickup && !form.delivery && !free)
		refuse("ways", "FULFILLMENT_REQUIRED");
	const empty = ru ? "Заполните поле" : "Maydonni to‘ldiring";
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
			wrong[key] = ru ? "От 1 до 525600 минут" : "1 dan 525600 daqiqagacha";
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
			// The terms need the address, so it goes first.
			if (Object.keys(point).length) await front.save(point);
			let result = policy;
			if (newTerms) {
				result = await write("draft", "PUT", {
					expected_version: policy.version,
					terms: next,
				});
				keep(result);
			} else if (Object.keys(point).length || onDone)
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
		setCellEdits({
			...cellEdits,
			[key]: { ...noCell, ...cells[key], ...change },
		});
		save.reset();
	}
	const now = active?.terms.path || "direct";
	const moves = next.path !== now;
	const openOffers =
		now === "quote" && next.path !== "quote" ? (policy.open_offers ?? []) : [];
	const failure =
		save.error instanceof ApiError &&
		(save.error.code === "STALE_CONFIG"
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
							"[aria-invalid=true], [data-invalid] input",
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
						title={ru ? "Как покупает клиент" : "Xaridor qanday sotib oladi"}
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
				{ways.map((way) => {
					const pickup = way === "pickup";
					const title = pickup
						? ru
							? "Самовывоз"
							: "Olib ketish"
						: ru
							? "Доставка"
							: "Yetkazib berish";
					const locked = !pickup && !choices.delivery && !form.delivery;
					return (
						<Card
							key={way}
							title={title}
							hint={
								locked
									? describe("DELIVERY_RATES_REQUIRED", ru)
									: pickup
										? ru
											? "Покупатель забирает заказ сам."
											: "Xaridor buyurtmani o‘zi olib ketadi."
										: ru
											? "Вы доставляете заказ покупателю."
											: "Buyurtmani xaridorga yetkazasiz."
							}
							aside={
								<Switch
									checked={form[way]}
									disabled={locked}
									aria-invalid={pickup && error("ways") ? true : undefined}
									aria-describedby={error("ways") ? "terms-ways" : undefined}
									onChange={(e) => set({ [way]: e.target.checked })}
								>
									<span className="sr-only">{title}</span>
								</Switch>
							}
						>
							{form[way] && (
								<div className="grid min-w-0 gap-4 border-t border-divider pt-4">
									{pickup && (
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
										</div>
									)}
									<fieldset
										className="m-0 grid min-w-0 gap-3 border-0 p-0"
										data-invalid={error(way) ? true : undefined}
									>
										<legend className="mb-1 p-0 type-body-strong text-ink">
											{ru ? "Оплата" : "To‘lov"}
										</legend>
										{choices.payments.map((method) => {
											const key = cellKey(way, method.method);
											const cell = cells[key] ?? noCell;
											// A method that cannot work stays in view only while the terms use it.
											if (method.issue && !cell.timing) return null;
											const options = (
												["receipt", "full", "advance"] as const
											).filter((timing) =>
												timing === "receipt"
													? method.on_receipt
													: method.prepaid,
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
																	className={cn(
																		controlClass,
																		"min-h-(--size-tap)",
																	)}
																	inputMode="numeric"
																	autoComplete="off"
																	maxLength={2}
																	value={cell.percent}
																	onChange={(e) =>
																		setCell(key, {
																			percent: e.target.value.replace(
																				/\D/g,
																				"",
																			),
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
								</div>
							)}
						</Card>
					);
				})}
				{error("ways") && (
					<p id="terms-ways" className="m-0 type-small text-danger">
						{error("ways")}
					</p>
				)}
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
					<Card title={ru ? "Сроки" : "Muddatlar"}>
						<p className="m-0 type-small text-muted">
							{ru
								? "Новые сроки применяются только к новым заказам и предложениям. Единица: минуты."
								: "Yangi muddatlar faqat yangi buyurtma va takliflarga amal qiladi. Birlik: daqiqa."}
						</p>
						<div className="grid gap-3 sm:grid-cols-2">
							{(
								[
									["cash_hold_minutes", "Naqd bron", "Резерв при наличных"],
									["transfer_minutes", "Bank o‘tkazmasi", "Банковский перевод"],
									[
										"receipt_review_minutes",
										"Chek tekshiruvi",
										"Проверка чека",
									],
									["quote_minutes", "Narx taklifi", "Предложение цены"],
									[
										"individual_payment_minutes",
										"Individual ish to‘lovi",
										"Оплата индивидуального заказа",
									],
									["pickup_minutes", "Olib ketish", "Самовывоз"],
								] as const
							).map(([key, uz, russian]) => (
								<label key={key} className="grid gap-1">
									<span>{ru ? russian : uz}</span>
									<input
										aria-label={ru ? russian : uz}
										className={controlClass}
										type="number"
										min={1}
										max={525600}
										step={1}
										value={deadlineEdits[key] ?? savedDeadlines[key]}
										onChange={(e) => {
											setDeadlineEdits({
												...deadlineEdits,
												[key]: e.target.value,
											});
											save.reset();
										}}
									/>
									{error(key) && (
										<span role="alert" className="type-small text-danger">
											{error(key)}
										</span>
									)}
								</label>
							))}
						</div>
					</Card>
				)}
				{onDone ? (
					<div className="grid gap-3">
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
								? "Покупатель больше не сможет оформить корзину сам. Сначала вы согласуете цену и срок. Старые заказы не изменятся."
								: "Xaridor endi savatni o‘zi rasmiylashtira olmaydi. Avval narx va muddatni siz kelishasiz. Eski buyurtmalar o‘zgarmaydi."
							: ru
								? "Покупатель сам оформит корзину по цене на витрине. У каждого товара на витрине должна быть цена. Старые заказы не изменятся."
								: "Xaridor savatni vitrinadagi narxda o‘zi rasmiylashtiradi. E’londagi har bir mahsulotning narxi bo‘lishi kerak. Eski buyurtmalar o‘zgarmaydi."
					}
					busy={save.isPending}
					cancel={ru ? "Отмена" : "Bekor qilish"}
					confirm={ru ? "Изменить" : "O‘zgartirish"}
					onConfirm={() => save.mutate(true)}
					onCancel={() => setAsking(false)}
				/>
			)}
		</form>
	);
}
