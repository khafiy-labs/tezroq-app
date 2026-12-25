import { BottomBar, useShopShell } from "@tezroq/ui/shop-shell";
import { Action } from "@tezroq/ui/storefront";
import { haptic } from "@tezroq/ui/telegram";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	asError,
	BuyerError,
	buyerRequest,
	canOrder,
	type FulfillmentOption,
	finishCheckout,
	type PaymentOption,
	placeOrder,
	testOrder,
} from "./buyer";
import { ChatInquiry } from "./chat";
import {
	delivers,
	deliveryFee,
	pickupPoint,
	pointText,
	wayOf,
} from "./checkout";
import type { Product } from "./main";
import { MethodPicker, methodName } from "./payment";
import { orderPin, pinFits } from "./point";
import { problemText } from "./problems";
import {
	amount,
	heading,
	type Line,
	LineList,
	load,
	money,
	type Props,
	panel,
	place,
	row,
	total,
} from "./purchase";

type Change = { line: Line; price?: string };
type Quote = {
	/** The owner made this account a tester. The order is then not real. */
	test?: boolean;
	pricing_revision: string;
	merchandise_minor: string;
	delivery_minor: string;
	total_minor: string;
	/** How the store gives this order. */
	fulfillment_option_id: string;
	fulfillment_options?: FulfillmentOption[];
	/** Ways to pay that the store takes for this order. */
	payment_options: PaymentOption[];
};
type Alert = {
	title: string;
	text: string;
	danger?: boolean;
	button?: string;
	act?: () => void;
	/** What is different now. */
	rows?: Row[];
	/** Variants that the buyer can take instead. */
	choices?: { key: string; label: string; act: () => void }[];
};
type Row = { key: string; name: string; from: string; to: string };

const whole = (quantity?: string) =>
	Math.max(0, Math.floor(Number(quantity ?? 0)) || 0);
/** The only method, or the one that the buyer selected of several. */
const chosen = ({ payment_options: all }: Quote, method?: string) =>
	all.length === 1 ? all[0] : all.find((m) => m.option_id === method);
const pointOf = (quote: Quote) =>
	pointText(
		quote.fulfillment_options?.find(
			(o) => o.option_id === quote.fulfillment_option_id,
		)?.pickup_point,
	);
const detailsOf = ({ details: d }: PaymentOption) =>
	d ? [d.bank, d.account_mask, d.holder].filter(Boolean).join(", ") : "";

/** The terms of `next` that differ from the terms that the buyer saw before. */
function changesOf(
	last: Quote,
	next: Quote,
	method: string | undefined,
	ru: boolean,
) {
	const rows: Row[] = [];
	const add = (key: string, name: string, from: string, to: string) => {
		if (from !== to) rows.push({ key, name, from, to });
	};
	const sum = (minor: string) => money(BigInt(minor), ru);
	const none = ru ? "нет" : "yo‘q";
	add(
		"total",
		ru ? "Итого" : "Jami",
		sum(last.total_minor),
		sum(next.total_minor),
	);
	add(
		"delivery",
		ru ? "Стоимость доставки" : "Yetkazish narxi",
		sum(last.delivery_minor),
		sum(next.delivery_minor),
	);
	const before = chosen(last, method);
	const now =
		next.payment_options.find((m) => m.option_id === before?.option_id) ??
		chosen(next, method);
	if (before && next.payment_options.length) {
		add(
			"method",
			ru ? "Способ оплаты" : "To‘lov usuli",
			methodName(before.type, ru),
			now
				? methodName(now.type, ru)
				: ru
					? "выберите другой"
					: "boshqasini tanlang",
		);
		if (now) {
			add(
				"due",
				ru ? "Предоплата" : "Oldindan to‘lov",
				sum(before.due_minor),
				sum(now.due_minor),
			);
			if (now.option_id === before.option_id)
				add(
					"details",
					ru ? "Реквизиты" : "Rekvizitlar",
					detailsOf(before) || none,
					detailsOf(now) || none,
				);
		}
	}
	add(
		"point",
		ru ? "Где и когда забрать" : "Qayerdan va qachon olasiz",
		pointOf(last) || none,
		pointOf(next) || none,
	);
	return rows;
}

/** Reads every product again and returns the lines whose price is different now. */
async function compare(slug: string, lines: Line[], signal: AbortSignal) {
	const changes: Change[] = [];
	for (const line of lines) {
		const item: Product | null = await load(
			"/api/v1/shop/" + slug + "/products/" + encodeURIComponent(line.id),
			{ signal, cache: "no-store" },
		);
		const price =
			item?.variants?.find((v) => v.id === line.variant)?.price_minor ??
			undefined;
		if (price !== line.price) changes.push({ line, price });
	}
	return changes;
}

/** The server has no price for the zone of the buyer. */
const unpriced = ({ code, fields }: BuyerError) =>
	code === "INVALID_FIELD" && fields.some((f) => f.path === "delivery");

/** Checks the prices, shows the server total and sends the order. Without a Telegram account it keeps a draft. */
export function Confirm({ basket, slug, ru, go, store, reloadStore }: Props) {
	const { lines, form } = basket;
	const { home } = useShopShell();
	const [changes, setChanges] = useState<Change[]>();
	const [quote, setQuote] = useState<Quote>();
	const [error, setError] = useState<BuyerError>();
	const [attempt, setAttempt] = useState(0);
	const [busy, setBusy] = useState(false);
	const [passed, setPassed] = useState(false);
	/** A sent inquiry repeats the check. The buyer must still see its result. */
	const [asked, setAsked] = useState(false);
	const [method, setMethod] = useState<string>();
	/** The first terms that this order showed, or the last that the buyer accepted. */
	const [agreed, setAgreed] = useState<{ order: object; quote: Quote }>();
	const sending = useRef(false);
	const practiceKey = useRef<string | undefined>(undefined);
	const delivery = delivers(form, store);
	const zoned = wayOf(store, "delivery")?.zones.length !== 0;
	const order = useMemo(
		() => ({
			lines: lines.map((l) => ({
				variant_id: l.variant,
				quantity: String(l.qty),
			})),
			name: form.name,
			phone: form.phone,
			delivery: form.delivery
				? {
						address: form.address,
						// A saved address can have a zone from before the store removed them.
						zone: zoned ? form.zone : "",
						location: orderPin(form),
					}
				: undefined,
			recipient: form.other
				? { name: form.recipient, phone: form.recipientPhone }
				: undefined,
			comment: form.comment.trim() || undefined,
			inquiry_id: basket.inquiry || undefined,
			save: (canOrder && form.save) || undefined,
		}),
		[lines, form, zoned, basket.inquiry],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the check
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		setChanges(undefined);
		setQuote(undefined);
		setError(undefined);
		setPassed(false);
		async function check() {
			const found = await compare(slug, lines, signal);
			if (signal.aborted) return;
			setChanges(found);
			if (found.length || !canOrder) return;
			const priced = await buyerRequest<Quote>(
				"shop/" + slug + "/checkout/preview",
				{ body: JSON.stringify(order) },
			);
			if (signal.aborted) return;
			if (store?.test && !priced.test) {
				refuse(new BuyerError(409, "TEST_ENDED"));
				return;
			}
			setQuote(priced);
			setAgreed((old) =>
				old?.order === order ? old : { order, quote: priced },
			);
		}
		check().catch((e) => {
			if (!signal.aborted) refuse(asError(e));
		});
		return () => controller.abort();
	}, [order, slug, attempt]);
	const methods = quote?.payment_options;
	const choice = quote && chosen(quote, method);
	const moved =
		quote && agreed?.order === order
			? changesOf(agreed.quote, quote, method, ru)
			: [];
	const ready = canOrder ? !!quote : changes?.length === 0;
	const checking = !ready && !error && !changes?.length;
	const again = () => setAttempt((n) => n + 1);

	function refuse(problem: BuyerError) {
		setError(problem);
		if (problem.code === "INVALID_FIELD") {
			const has = (path: string) => problem.fields.some((f) => f.path === path);
			basket.setRefused({
				phone: has("phone") ? form.phone : undefined,
				recipientPhone: has("recipient.phone")
					? form.recipientPhone
					: undefined,
			});
		}
		// The server knows newer rules than this page.
		if (problem.status === 409 || unpriced(problem)) reloadStore();
	}
	async function submit() {
		// A second tap can come before the button is disabled.
		if (!quote || !choice || moved.length || sending.current) return;
		if (passed) {
			basket.resetContact();
			reloadStore();
			home();
			return;
		}
		if (store?.test && !quote.test) {
			refuse(new BuyerError(409, "TEST_ENDED"));
			return;
		}
		sending.current = true;
		setBusy(true);
		setError(undefined);
		try {
			const body = JSON.stringify({
				...order,
				fulfillment_option_id: quote.fulfillment_option_id,
				payment_option_id: choice.option_id,
				pricing_revision: quote.pricing_revision,
			});
			if (quote.test) {
				practiceKey.current ??= crypto.randomUUID();
				await testOrder(slug, body, practiceKey.current);
				haptic.success();
				setPassed(true);
				return;
			}
			await placeOrder(slug, body);
			haptic.success();
			finishCheckout(slug, basket.clear(true));
			go("/status");
		} catch (e) {
			haptic.error();
			refuse(asError(e));
			// Only a lost answer may be repeated as it is.
			if (asError(e).status !== 0) setQuote(undefined);
		} finally {
			sending.current = false;
			setBusy(false);
		}
	}
	function save() {
		basket.save();
		go("/status");
	}
	/** Changes the basket here, so the buyer keeps the contact and stays on this step. */
	function correct(next: Line[]) {
		basket.replace(next);
		basket.setChecked(true);
	}

	/** The basket with the current prices and without the lines off sale. */
	const updated = () =>
		lines.flatMap((line) => {
			const change = changes?.find((c) => c.line === line);
			if (!change) return [line];
			return change.price ? [{ ...line, price: change.price }] : [];
		});

	function alertOf(): Alert | undefined {
		if (changes?.length)
			return {
				title: ru ? "Корзина изменилась" : "Savatchada o‘zgarish bor",
				text: changes.every((c) => c.price)
					? ru
						? "Цена изменилась после того, как вы выбрали товар."
						: "Siz tanlaganingizdan keyin narx o‘zgardi."
					: ru
						? "Некоторых товаров больше нет в продаже. Они исчезнут из корзины."
						: "Ayrim mahsulotlar endi sotuvda yo‘q. Ular savatchadan olinadi.",
				rows: [
					...changes.map(({ line, price }) => ({
						key: line.variant,
						name: [line.name, line.option].filter(Boolean).join(", "),
						from: money(BigInt(line.price), ru),
						to: price
							? money(BigInt(price), ru)
							: ru
								? "нет в продаже"
								: "sotuvda yo‘q",
					})),
					{
						key: "total",
						name: ru ? "Итого за товары" : "Mahsulotlar jami",
						from: money(total(lines), ru),
						to: money(total(updated()), ru),
					},
				],
				button: ru ? "Обновить корзину" : "Savatchani yangilash",
				act: () => correct(updated()),
			};
		if (!error && methods?.length !== 0)
			return moved.length
				? {
						title: ru ? "Условия обновились" : "Shartlar yangilandi",
						text: ru
							? "Проверьте новые условия. Заказ отправится только после вашего согласия."
							: "Yangi shartlarni tekshiring. Buyurtma faqat siz rozi bo‘lsangiz yuboriladi.",
						rows: moved,
						button: ru ? "Согласиться с условиями" : "Yangi shartlarga roziman",
						act: () => quote && setAgreed({ order, quote }),
					}
				: undefined;
		if (!error)
			return {
				title: ru ? "Оплата недоступна" : "To‘lov usuli yo‘q",
				text: ru
					? "Магазин сейчас не принимает оплату. Корзина сохранится."
					: "Do‘kon hozir to‘lov qabul qilmayapti. Savatcha saqlanib turadi.",
				button: ru ? "Проверить снова" : "Qayta tekshirish",
				act: again,
			};
		if (error.code === "PREVIOUS_ORDER_FOUND")
			return {
				title: ru ? "Предыдущий заказ найден" : "Avvalgi buyurtma topildi",
				text: ru
					? "Изменённые данные не отправлены. Откройте ранее созданный заказ."
					: "O‘zgartirilgan ma’lumotlar yuborilmadi. Avvalgi buyurtmani ko‘ring.",
				button: ru ? "Открыть заказ" : "Buyurtmani ko‘rish",
				act: () => {
					finishCheckout(slug, basket.clear(true));
					go("/status");
				},
			};
		if (error.code === "INSUFFICIENT_STOCK") {
			const short = error.fields.flatMap((f) => {
				const line = lines.find((l) => l.variant === f.variant_id);
				return line
					? [{ line, left: whole(f.available), others: f.remaining ?? [] }]
					: [];
			});
			const choices = short.flatMap(({ line, others }) =>
				others.flatMap((v) => {
					const left = whole(v.available);
					if (!left) return [];
					const option = v.options.join(", ");
					return [
						{
							key: line.variant + v.variant_id,
							label: `${[line.name, option].filter(Boolean).join(", ")} · ${money(BigInt(v.price_minor), ru)} · ${ru ? `осталось ${left} шт.` : `${left} ta qoldi`}`,
							act: () =>
								correct(
									lines.map((l) =>
										l === line
											? {
													...l,
													variant: v.variant_id,
													option,
													price: v.price_minor,
													qty: Math.min(l.qty, left),
												}
											: l,
									),
								),
						},
					];
				}),
			);
			const [only] = short;
			return {
				title: ru ? "Товара недостаточно" : "Mahsulot yetarli emas",
				text: short.length
					? short
							.map(({ line, left }) =>
								left
									? ru
										? `${line.name}: осталось ${left} шт.`
										: `${line.name}: faqat ${left} ta qoldi.`
									: ru
										? `${line.name}: закончился.`
										: `${line.name}: tugagan.`,
							)
							.join(" ")
					: problemText(error, ru),
				choices,
				button: !only
					? ru
						? "Открыть корзину"
						: "Savatchani ochish"
					: short.length === 1 && only.left
						? ru
							? `Оставить ${only.left} шт.`
							: `Sonini ${only.left} taga tushirish`
						: ru
							? "Обновить корзину"
							: "Savatchani yangilash",
				act: only
					? () =>
							correct(
								lines.flatMap((line) => {
									const found = short.find((s) => s.line === line);
									if (!found) return [line];
									return found.left ? [{ ...line, qty: found.left }] : [];
								}),
							)
					: () => go("/cart"),
			};
		}
		const repeat = ru ? "Проверить снова" : "Qayta tekshirish";
		if (error.code === "STORE_CLOSED")
			return {
				title: ru ? "Магазин сейчас закрыт" : "Do‘kon hozir yopiq",
				text: ru
					? "Заказ можно будет отправить, когда магазин откроется. Корзина сохранится."
					: "Buyurtmani do‘kon ochilganda yuborasiz. Savatcha saqlanib turadi.",
				button: repeat,
				act: again,
			};
		if (error.code === "TEST_ENDED")
			return {
				title: ru ? "Проверка завершена" : "Sinov rejimi tugagan",
				text: problemText(error, ru),
				button: ru ? "В магазин" : "Do‘konga qaytish",
				act: () => {
					basket.resetContact();
					reloadStore();
					home();
				},
			};
		if (
			[
				"PRICE_CHANGED",
				"SALES_TERMS_CHANGED",
				"PAYMENT_METHOD_UNAVAILABLE",
				"TEST_MODE",
			].includes(error.code)
		)
			return {
				title: ru ? "Условия изменились" : "Shartlar o‘zgardi",
				text: problemText(error, ru),
				button: repeat,
				act: again,
			};
		if (error.code === "ORDER_UNAVAILABLE")
			return {
				title: store?.inquiries
					? ru
						? "Напишите магазину"
						: "Do‘konga yozing"
					: ru
						? "Заказ сейчас не принять"
						: "Buyurtma hozir qabul qilinmaydi",
				text: problemText(
					store?.inquiries
						? error
						: { code: "ORDER_AND_CHAT_UNAVAILABLE", status: 409 },
					ru,
				),
				button: repeat,
				act: again,
			};
		if (error.code === "QUOTE_REQUIRED")
			return {
				title: ru ? "Цена по договорённости" : "Narx kelishiladi",
				text: problemText(error, ru),
				button: repeat,
				act: again,
			};
		if (error.code === "FULFILLMENT_UNAVAILABLE")
			return {
				title: ru ? "Способ получения недоступен" : "Olish usuli mavjud emas",
				text: problemText(error, ru),
				button: ru ? "Выбрать другой способ" : "Boshqa usulni tanlash",
				act: () => go("/checkout"),
			};
		if (error.code === "PRODUCT_UNAVAILABLE")
			return {
				title: ru ? "Товара нет в продаже" : "Mahsulot sotuvda yo‘q",
				text: problemText(error, ru),
				button: ru ? "Открыть корзину" : "Savatchani ochish",
				act: () => go("/cart"),
			};
		if (unpriced(error))
			return {
				title: ru ? "Нет стоимости доставки" : "Yetkazish narxi yo‘q",
				text:
					(ru
						? "Стоимость доставки в эту зону ещё не указана. "
						: "Bu hududga yetkazish narxi hali yo‘q. ") +
					(store?.inquiries
						? ru
							? "Выберите другой способ или напишите магазину."
							: "Boshqa usulni tanlang yoki do‘konga yozing."
						: ru
							? "Выберите другой способ."
							: "Boshqa usulni tanlang."),
				button: ru ? "Выбрать другой способ" : "Boshqa usulni tanlash",
				act: () => go("/checkout"),
			};
		if (error.code === "INVALID_FIELD")
			return {
				title: ru ? "Проверьте данные" : "Ma’lumotni tekshiring",
				text: problemText(error, ru),
				button: ru ? "Изменить данные" : "Ma’lumotni o‘zgartirish",
				act: () => go("/checkout"),
			};
		return {
			title:
				error.status === 0
					? ru
						? "Нет ответа"
						: "Javob kelmadi"
					: ru
						? "Заказ не отправлен"
						: "Buyurtma yuborilmadi",
			// The order can exist after a lost answer. The key stops a second one.
			text:
				problemText(error, ru) +
				(error.status === 0 && quote
					? ru
						? " Повторная отправка не создаст второй заказ."
						: " Qayta yuborsangiz, ikkinchi buyurtma ochilmaydi."
					: ""),
			danger: true,
		};
	}
	const alert = alertOf();
	const asks =
		asked ||
		(error?.code === "ORDER_UNAVAILABLE" &&
			(store?.inquiries || basket.question.stopped));
	const retry = error && !alert?.act && error.status !== 401;
	const goods = quote ? BigInt(quote.merchandise_minor) : total(lines);
	const fee = quote
		? BigInt(quote.delivery_minor)
		: deliveryFee(form, lines, store);
	const unknown = error ? "—" : ru ? "Уточняется" : "Aniqlanmoqda";
	const zone = wayOf(store, "delivery")?.zones.length ? form.zone : "";
	const people = (name: string, phone: string) =>
		[name.trim(), phone.trim()].filter(Boolean).join(", ");
	const person: [string, string][] = [
		[ru ? "Вы" : "Siz", people(form.name, form.phone)],
		[
			ru ? "Получатель" : "Qabul qiluvchi",
			form.other
				? people(form.recipient, form.recipientPhone)
				: ru
					? "Вы"
					: "O‘zingiz",
		],
		delivery
			? [
					ru ? "Адрес" : "Manzil",
					[zone, form.address.trim()].filter(Boolean).join(", "),
				]
			: [
					ru ? "Способ получения" : "Olish usuli",
					[
						ru ? "Самовывоз" : "Olib ketish",
						(quote && pointOf(quote)) || pickupPoint(store),
					]
						.filter(Boolean)
						.join("\n"),
				],
		[
			ru ? "Точка на карте" : "Xaritadagi nuqta",
			delivery && form.pin
				? pinFits(form)
					? ru
						? "Отмечена"
						: "Belgilandi"
					: ru
						? "Не подтверждена. Магазин уточнит адрес"
						: "Tasdiqlanmagan. Do‘kon manzilni aniqlashtiradi"
				: "",
		],
		[ru ? "Комментарий" : "Izoh", form.comment.trim()],
	];
	return (
		<>
			{alert && (
				<div
					role="alert"
					className={
						"grid gap-2.5 rounded-lg p-4 " +
						(alert.danger
							? "bg-danger-soft text-danger"
							: "bg-warning-soft text-warning")
					}
				>
					<strong className="font-bold">{alert.title}</strong>
					<p className="m-0 text-[15px]/5.5">{alert.text}</p>
					{alert.rows?.map(({ key, name, from, to }) => (
						<div key={key} className="text-[15px]/5.5">
							<div>{name}</div>
							<div className="tabular-nums wrap-anywhere">
								<s>{from}</s> → <b>{to}</b>
							</div>
						</div>
					))}
					{!!alert.choices?.length && (
						<div className="grid gap-2">
							<div className="text-[15px]/5.5">
								{ru
									? "Можно взять другой вариант:"
									: "Boshqa variantni olish mumkin:"}
							</div>
							{alert.choices.map(({ key, label, act }) => (
								<button
									key={key}
									type="button"
									className="min-h-12 cursor-pointer rounded-[14px] bg-panel px-4 py-2 text-start font-semibold text-ink wrap-anywhere"
									onClick={act}
								>
									{label}
								</button>
							))}
						</div>
					)}
					{alert.button && (
						<button
							type="button"
							className="min-h-12 cursor-pointer rounded-[14px] bg-ink px-4 font-semibold text-panel"
							onClick={alert.act}
						>
							{alert.button}
						</button>
					)}
				</div>
			)}
			{asks && !store?.test && (
				<ChatInquiry
					industry={store?.industry}
					askDate={store?.ask_date}
					slug={slug}
					ru={ru}
					lines={lines}
					question={basket.question}
					available={!!store?.inquiries}
					onStoreChange={reloadStore}
					primary
					onSent={(id) => {
						setAsked(true);
						basket.setInquiry(id);
					}}
				/>
			)}
			{quote?.test && !alert && (passed || !store?.test) && (
				<output className="grid gap-1 rounded-lg bg-warning-soft p-4 text-warning">
					<strong className="font-bold">
						{passed
							? ru
								? "Проверка пройдена"
								: "Sinov muvaffaqiyatli o‘tdi"
							: ru
								? "Тестовый режим"
								: "Sinov rejimi"}
					</strong>
					<span className="text-[15px]/5.5">
						{passed
							? ru
								? "Настоящий заказ не создан, деньги и остатки не изменились. Корзина сохранилась."
								: "Haqiqiy buyurtma yaratilmadi, pul va qoldiq o‘zgarmadi. Savatcha saqlanib turibdi."
							: ru
								? "Заказ проверится как настоящий, но не создастся. Ничего не оплачивайте."
								: "Buyurtma haqiqiydek tekshiriladi, lekin yaratilmaydi. Hech narsa to‘lamang."}
					</span>
				</output>
			)}
			<LineList lines={lines} images={basket.images} ru={ru} />
			<section className={panel + " gap-2.5"}>
				<div className="flex items-center justify-between gap-4">
					<h2 className={heading}>
						{ru ? "Контакты и получение" : "Kontakt va qabul qilish"}
					</h2>
					<button
						type="button"
						className="-my-2.5 -mr-2 min-h-(--size-tap) shrink-0 cursor-pointer px-2 font-semibold underline underline-offset-3"
						onClick={() => go("/checkout")}
					>
						{ru ? "Изменить" : "O‘zgartirish"}
					</button>
				</div>
				{person.map(
					([key, value]) =>
						value && (
							<div key={key}>
								<div className="text-sm text-muted">{key}</div>
								<div className="whitespace-pre-wrap">{value}</div>
							</div>
						),
				)}
			</section>
			<section className={panel + " gap-2.5"}>
				<div className={row}>
					<span className="text-muted">{ru ? "Товары" : "Mahsulotlar"}</span>
					<span className={amount}>{money(goods, ru)}</span>
				</div>
				<div className={row}>
					<span className="text-muted">{ru ? "Доставка" : "Yetkazish"}</span>
					<span className="text-end tabular-nums">
						{!delivery
							? ru
								? "Самовывоз"
								: "Olib ketish"
							: fee === null
								? unknown
								: fee > 0n
									? money(fee, ru)
									: ru
										? "Бесплатно"
										: "Bepul"}
					</span>
				</div>
				<div
					className={
						row + " border-t border-divider pt-2.5 text-lg/6 font-bold"
					}
				>
					{ru ? "Итого" : "Jami"}
					<span className={amount}>
						{quote
							? money(BigInt(quote.total_minor), ru)
							: fee === null
								? unknown
								: money(goods + fee, ru)}
					</span>
				</div>
			</section>
			{quote && !!methods?.length && (
				<MethodPicker
					methods={methods}
					value={choice}
					total={BigInt(quote.total_minor)}
					// Another method after a lost answer would send a second order.
					locked={busy || error?.status === 0}
					ru={ru}
					onChange={setMethod}
				/>
			)}
			{!canOrder && (
				<p className="m-0 px-1 text-[15px]/5.5 text-muted">
					{ru
						? `Аккаунт Telegram не определён, поэтому заказ отправить нельзя. Черновик останется ${place.ru} без контактных данных.`
						: `Telegram akkauntingiz aniqlanmadi, shuning uchun buyurtma yuborilmaydi. Qoralama ${place.uz}, kontakt va manzilsiz saqlanadi.`}
				</p>
			)}
			<BottomBar>
				{retry ? (
					<Action onClick={quote ? () => void submit() : again}>
						{ru ? "Попробовать снова" : "Qayta urinish"}
					</Action>
				) : (
					<Action
						busy={checking || busy}
						disabled={!ready || !!alert || (canOrder && !choice)}
						onClick={canOrder ? () => void submit() : save}
					>
						{checking
							? ru
								? "Проверяем цены…"
								: "Narxlar tekshirilmoqda…"
							: busy
								? ru
									? "Отправляем…"
									: "Yuborilmoqda…"
								: quote?.test
									? passed
										? ru
											? "Проверить ещё раз"
											: "Yana sinash"
										: ru
											? "Отправить тестовый заказ"
											: "Sinov buyurtmasini yuborish"
									: canOrder && quote && !choice && methods?.length
										? ru
											? "Выберите способ оплаты"
											: "To‘lov usulini tanlang"
										: canOrder
											? ru
												? "Оформить заказ"
												: "Buyurtma berish"
											: ru
												? "Сохранить черновик"
												: "Qoralamani saqlash"}
					</Action>
				)}
			</BottomBar>
		</>
	);
}
