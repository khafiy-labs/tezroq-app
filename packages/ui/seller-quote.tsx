import { useState } from "react";
import { Button } from "./button";
import type { Message } from "./chat-sync";
import { controlClass, FormField } from "./components";
import { formatMoney } from "./format";
import { phoneError, wrongPhone } from "./phone";
import { type PriceOffer, quoteMethod } from "./quote-model";
import { ApiError, request, type Store } from "./session";

type Slot = { id: string; starts_at: string; available: number };
type Line = {
	variant_id?: string;
	name: string;
	qty: string;
	price: string;
	discount: string;
	options?: string[];
};
// Never round accepted or draft prices through floating point.
const priceForm = /^\d{1,12}(?:[.,]\d{1,2})?$/;
const minor = (s: string) => {
	if (!priceForm.test(s)) return 0n;
	const [whole, fraction = ""] = s.replace(",", ".").split(".");
	return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
};
const sum = (m: string) => {
	const n = BigInt(m);
	const frac = n % 100n;
	return (
		String(n / 100n) + (frac === 0n ? "" : "." + String(frac).padStart(2, "0"))
	);
};
const local = (date: Date) =>
	new Date(date.getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 16);
const fromLocal = (date: string) => new Date(date + ":00+05:00");
export function SellerQuote({
	store,
	message,
	ru,
	conversation,
}: {
	store: Store;
	message: Message;
	ru: boolean;
	conversation: string;
}) {
	const say = (uz: string, r: string) => (ru ? r : uz);
	const path = `stores/${encodeURIComponent(store.store_id)}/quote-inquiries/${encodeURIComponent(message.id)}/offer`;
	const [open, setOpen] = useState(false),
		[busy, setBusy] = useState(false),
		[error, setError] = useState("");
	const [offer, setOffer] = useState<PriceOffer | null>(null);
	const [methods, setMethods] = useState<string[]>([]);
	const [confirmed, setConfirmed] = useState(false);
	const [slots, setSlots] = useState<Slot[]>([]),
		[calendar, setCalendar] = useState(false),
		[calendarIndividual, setCalendarIndividual] = useState(false),
		[tracks, setTracks] = useState(true);
	const [made, setMade] = useState(false);
	const [slotID, setSlotID] = useState("");
	const [slotUnits, setSlotUnits] = useState("1");
	const chosenSlot = slots.find((s) => s.id === slotID);
	const [share, setShare] = useState("");
	const [notice, setNotice] = useState("");
	const [closing, setClosing] = useState(false);
	const [lines, setLines] = useState<Line[]>(() =>
		message.inquiry_cart?.length
			? message.inquiry_cart.map((l) => ({
					variant_id: l.variant_id,
					name: l.name,
					qty: l.quantity,
					price: "",
					discount: "0",
					options: l.options,
				}))
			: [{ name: message.text, qty: "1", price: "", discount: "0" }],
	);
	const [fulfillment, setFulfillment] = useState("pickup"),
		[address, setAddress] = useState(""),
		[phone, setPhone] = useState(""),
		[delivery, setDelivery] = useState("0");
	const [phoneTouched, setPhoneTouched] = useState(false);
	const [refusedPhone, setRefusedPhone] = useState<string>();
	const [ready, setReady] = useState(
			local(new Date(Date.now() + 24 * 3600 * 1000)),
		),
		[method, setMethod] = useState("cash"),
		[timing, setTiming] = useState("receipt"),
		[percent, setPercent] = useState("30"),
		[advanceKind, setAdvanceKind] = useState("percent"),
		[basis, setBasis] = useState("total"),
		[fixed, setFixed] = useState("");
	const total = lines.reduce(
		(a, l) =>
			a +
			minor(l.price) * BigInt(/^\d{1,2}$/.test(l.qty) ? l.qty : 0) -
			minor(l.discount),
		fulfillment === "delivery" ? minor(delivery) : 0n,
	);
	const base =
		total -
		(basis === "merchandise" && fulfillment === "delivery"
			? minor(delivery)
			: 0n);
	const pct = /^\d{1,2}$/.test(percent) ? BigInt(percent) : 0n;
	const due =
		timing === "full"
			? total
			: timing !== "advance"
				? 0n
				: advanceKind === "fixed"
					? minor(fixed)
					: ((base * pct + 5000n) / 10000n) * 100n;
	const advanceValid =
		timing !== "advance" ||
		(due > 0n &&
			due < total &&
			due <= base &&
			(advanceKind === "fixed"
				? /^\d{1,12}$/.test(fixed)
				: pct > 0n && pct < 100n));
	const displayAmount = (amount: bigint) =>
		formatMoney(
			{ amount_minor: String(amount), currency: "UZS" },
			ru ? "ru" : "uz",
		);
	const formatted = formatMoney(
		{ amount_minor: String(total), currency: "UZS" },
		ru ? "ru" : "uz",
	);
	function fill(o: PriceOffer) {
		setOffer(o);
		const a = o.agreement;
		setLines(
			a.lines.map((l) => ({
				variant_id: l.variant_id || undefined,
				name: l.name,
				qty: String(l.quantity),
				price: sum(l.unit_minor),
				discount: sum(l.discount_minor),
				options: l.options,
			})),
		);
		setFulfillment(a.fulfillment);
		setAddress(a.address);
		setPhone(a.phone ?? "");
		setPhoneTouched(!!a.phone);
		setDelivery(sum(a.delivery_minor));
		setReady(local(new Date(a.ready_at)));
		setSlotID(a.slot_id ?? "");
		setSlotUnits(String(a.slot_units ?? 1));
		setMethod(a.method);
		setTiming(a.timing);
		setPercent(String(a.advance_percent || 30));
		setAdvanceKind(a.advance_fixed_minor ? "fixed" : "percent");
		setBasis(a.advance_basis ?? "total");
		setFixed(a.advance_fixed_minor ? sum(a.advance_fixed_minor) : "");
	}
	async function load() {
		setOpen(true);
		setBusy(true);
		setError("");
		setConfirmed(false);
		try {
			const r = await request<{
				offer: PriceOffer | null;
				methods: string[];
				share_url?: string;
				slots?: Slot[];
				calendar_configured?: boolean;
				calendar_for_individual?: boolean;
				tracks_stock?: boolean;
				made_to_order?: boolean;
			}>(path);
			setMethods(r.methods ?? []);
			setSlots(r.slots ?? []);
			setCalendar(!!r.calendar_configured);
			setCalendarIndividual(!!r.calendar_for_individual);
			setTracks(r.tracks_stock ?? true);
			setMade(!!r.made_to_order);
			setShare(r.share_url ?? "");
			if (r.offer) fill(r.offer);
			else if (!r.methods?.includes(method)) {
				const m = r.methods?.[0] ?? "";
				setMethod(m);
				setTiming(m === "cash" ? "receipt" : "full");
			}
		} catch {
			setError(
				say(
					"Narx taklifi yuklanmadi. Qayta urining.",
					"Предложение цены не загрузилось. Повторите.",
				),
			);
		} finally {
			setBusy(false);
		}
	}
	const allowCustom = made || !tracks;
	const requireSlot =
		calendarIndividual && (!tracks || lines.some((l) => !l.variant_id));
	const slotValid = slotID
		? !!chosenSlot &&
			/^\d{1,5}$/.test(slotUnits) &&
			Number(slotUnits) > 0 &&
			Number(slotUnits) <= chosenSlot.available
		: !requireSlot;
	const phoneProblem =
		phoneError(phone, ru) || (phone === refusedPhone ? wrongPhone(ru) : "");
	const valid =
		slotValid &&
		(allowCustom || lines.every((l) => l.variant_id)) &&
		total > 0n &&
		lines.every(
			(l) =>
				l.name.trim() &&
				/^\d{1,2}$/.test(l.qty) &&
				Number(l.qty) > 0 &&
				priceForm.test(l.price) &&
				priceForm.test(l.discount) &&
				minor(l.price) > 0n &&
				minor(l.discount) <= minor(l.price) * BigInt(l.qty),
		) &&
		address.trim() &&
		ready &&
		fromLocal(ready).getTime() > Date.now() &&
		methods.includes(method) &&
		(fulfillment === "pickup" || (!phoneProblem && priceForm.test(delivery))) &&
		advanceValid;
	async function send() {
		if (!valid || busy) return;
		setBusy(true);
		setError("");
		try {
			const body = {
				expected_version: offer?.version ?? 0,
				lines: lines.map((l) => ({
					variant_id: l.variant_id,
					name: l.name,
					quantity: Number(l.qty),
					unit_minor: String(minor(l.price)),
					discount_minor: String(minor(l.discount)),
				})),
				fulfillment,
				address,
				phone: fulfillment === "delivery" ? phone : "",
				delivery_minor: String(
					fulfillment === "delivery" ? minor(delivery) : 0n,
				),
				ready_at: chosenSlot
					? chosenSlot.starts_at
					: fromLocal(ready).toISOString(),
				slot_id: slotID || undefined,
				slot_units: slotID ? Number(slotUnits) : undefined,
				payment_method: method,
				timing,
				advance_percent:
					timing === "advance" && advanceKind === "percent"
						? Number(percent)
						: timing === "full"
							? 100
							: 0,
				advance_basis: timing === "advance" ? basis : undefined,
				advance_fixed_minor:
					timing === "advance" && advanceKind === "fixed"
						? String(minor(fixed))
						: undefined,
			};
			const r = await request<{ offer: PriceOffer; share_url?: string }>(path, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			setOffer(r.offer);
			setShare(r.share_url ?? "");
			setNotice("");
			setConfirmed(true);
		} catch (e) {
			if (e instanceof ApiError && e.code === "INVALID_PHONE") {
				setRefusedPhone(phone);
				return;
			}
			setError(
				e instanceof ApiError && e.code === "QUOTE_VERSION_STALE"
					? say(
							"Taklif o‘zgargan. Yangi holatni yuklang.",
							"Предложение изменилось. Обновите его.",
						)
					: say(
							"Taklif yuborilmadi. Narx, vaqt, to‘lov va manzilni tekshiring.",
							"Предложение не отправлено. Проверьте цену, время, оплату и адрес.",
						),
			);
		} finally {
			setBusy(false);
		}
	}
	async function notify() {
		if (!offer || busy) return;
		setBusy(true);
		setNotice("");
		try {
			const root = `stores/${encodeURIComponent(store.store_id)}/chats/${encodeURIComponent(conversation)}/messages`;
			// The language of the client is not known here, so the message has both.
			const text =
				[
					"Do‘kon sizga narx taklifi yubordi. Do‘konni oching va shartlarni «Narx takliflari» bo‘limida ko‘ring.",
					"Магазин отправил вам предложение цены. Откройте магазин и посмотрите условия в разделе «Предложения цены».",
				].join("\n") + (share ? "\n" + share : "");
			await request(root, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": `quote-notice/${offer.id}/${offer.version}`,
				},
				body: JSON.stringify({ text }),
			});
			setNotice(say("Xabar yuborilmoqda.", "Сообщение отправляется."));
		} catch {
			setNotice(
				say(
					"Xabar yuborilmadi. Narx taklifi do‘konda saqlangan. Mijoz botni ochganini tekshirib, qayta urining.",
					"Сообщение не отправлено. Предложение цены сохранено в магазине. Проверьте, открыл ли клиент бота, и повторите.",
				),
			);
		} finally {
			setBusy(false);
		}
	}
	async function closeOffer() {
		if (!offer || busy) return;
		setBusy(true);
		setError("");
		try {
			await request(
				`stores/${encodeURIComponent(store.store_id)}/quotes/${encodeURIComponent(offer.id)}/reject`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ expected_version: offer.version }),
				},
			);
			setOffer({ ...offer, status: "rejected" });
			setConfirmed(false);
			setClosing(false);
			setNotice(
				say(
					"Taklif yopildi. Buyurtma yaratilmagan.",
					"Предложение закрыто. Заказ не создан.",
				),
			);
		} catch {
			setError(
				say(
					"Taklif yopilmadi. Holatni yangilang.",
					"Не удалось закрыть. Обновите статус.",
				),
			);
		} finally {
			setBusy(false);
		}
	}

	if (!open)
		return (
			<Button
				size="sm"
				variant="secondary"
				className="max-w-full self-start"
				onClick={() => void load()}
			>
				{say("Narx taklifi", "Предложение цены")}
			</Button>
		);
	return (
		<section
			className="grid w-full max-w-xl gap-3 rounded-md border border-divider bg-panel p-3"
			aria-label={say("Narx taklifini tayyorlash", "Подготовка предложения")}
		>
			<div className="flex items-center justify-between gap-2">
				<strong>
					{say("Narx taklifi", "Предложение цены")}
					{offer ? ` · v${offer.version}` : ""}
				</strong>
				<Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
					{say("Yopish", "Закрыть")}
				</Button>
			</div>
			{confirmed ? (
				<>
					<output className="block m-0 text-success">
						{say(
							"Narx taklifi saqlandi. Mijoz uni do‘konning «Narx takliflari» bo‘limida ko‘radi. Buyurtma hali yaratilmagan.",
							"Предложение цены сохранено. Клиент увидит его в разделе «Предложения цены». Заказ ещё не создан.",
						)}
					</output>
					<Button
						variant="secondary"
						disabled={busy}
						onClick={() => void notify()}
					>
						{say("Telegramga xabar berish", "Сообщить в Telegram")}
					</Button>
					{share && (
						<a
							className="break-all text-link type-small"
							href={share}
							target="_blank"
							rel="noreferrer"
						>
							{say("Taklif havolasi", "Ссылка на предложение")}
						</a>
					)}
					{notice && (
						<output className="block m-0 text-muted type-small">
							{notice}
						</output>
					)}
					<Button variant="secondary" onClick={() => setConfirmed(false)}>
						{say("Yangi versiya", "Новая версия")}
					</Button>
				</>
			) : (
				<>
					{offer?.order_id ? (
						<p className="m-0 text-muted">
							{say(
								"Mijoz taklifni qabul qilgan.",
								"Клиент принял предложение.",
							)}
						</p>
					) : (
						<>
							{message.requested_date && (
								<p className="m-0 text-sm">
									{say(
										"Mijozga kerak bo‘lgan kun",
										"День, к которому нужен заказ",
									)}
									:{" "}
									<strong>
										{message.requested_date.split("-").reverse().join(".")}
									</strong>
								</p>
							)}
							<p className="m-0 text-muted type-small">
								{say(
									"Buyurtma faqat mijoz rozi bo‘lgach yaratiladi. Narxlarni so‘mda kiriting.",
									"Заказ создаётся только после согласия клиента. Введите цены в сумах.",
								)}
							</p>
							{lines.map((l, i) => (
								<div
									key={l.variant_id ?? i}
									className="grid gap-2 rounded-md border border-divider p-2"
								>
									<strong className="text-sm break-words">
										{l.name}
										{l.options?.length ? " · " + l.options.join(" / ") : ""}
									</strong>
									{!l.variant_id && (
										<FormField
											label={say(
												"Mahsulot yoki xizmat nomi",
												"Название товара или услуги",
											)}
										>
											{(field) => (
												<input
													{...field}
													className={controlClass}
													value={l.name}
													onChange={(e) =>
														setLines(
															lines.map((v, j) =>
																j === i ? { ...v, name: e.target.value } : v,
															),
														)
													}
												/>
											)}
										</FormField>
									)}
									{lines.length > 1 && (
										<Button
											size="sm"
											variant="ghost"
											onClick={() => setLines(lines.filter((_, j) => j !== i))}
										>
											{say("Qatorni olib tashlash", "Удалить позицию")}
										</Button>
									)}
									<div className="grid grid-cols-2 gap-2">
										<FormField label={say("Miqdor", "Количество")}>
											{(field) => (
												<input
													{...field}
													className={controlClass}
													inputMode="numeric"
													value={l.qty}
													onChange={(e) =>
														setLines(
															lines.map((v, j) =>
																j === i ? { ...v, qty: e.target.value } : v,
															),
														)
													}
												/>
											)}
										</FormField>
										<FormField
											label={say(
												"Bir dona narxi, so‘m",
												"Цена за единицу, сум",
											)}
										>
											{(field) => (
												<input
													{...field}
													className={controlClass}
													inputMode="numeric"
													value={l.price}
													onChange={(e) =>
														setLines(
															lines.map((v, j) =>
																j === i ? { ...v, price: e.target.value } : v,
															),
														)
													}
												/>
											)}
										</FormField>
										<FormField label={say("Chegirma, so‘m", "Скидка, сум")}>
											{(field) => (
												<input
													{...field}
													className={controlClass}
													inputMode="numeric"
													value={l.discount}
													onChange={(e) =>
														setLines(
															lines.map((v, j) =>
																j === i
																	? { ...v, discount: e.target.value }
																	: v,
															),
														)
													}
												/>
											)}
										</FormField>
									</div>
								</div>
							))}
							{allowCustom && lines.length < 50 && (
								<Button
									variant="secondary"
									onClick={() =>
										setLines([
											...lines,
											{ name: "", qty: "1", price: "", discount: "0" },
										])
									}
								>
									{say(
										"Katalogda yo‘q mahsulotni qo‘shish",
										"Добавить товар не из каталога",
									)}
								</Button>
							)}
							{!allowCustom && lines.some((l) => !l.variant_id) && (
								<output className="block m-0 type-small text-muted">
									{say(
										"Narx taklifi uchun mijoz katalogdan mahsulot tanlashi kerak. Undan mahsulotni savatga qo‘shib, savol yuborishni so‘rang.",
										"Для предложения цены клиент должен выбрать товар в каталоге. Попросите его добавить товар в корзину и отправить вопрос.",
									)}
								</output>
							)}
							{offer?.status === "rejected" && (
								<output className="block m-0 type-small text-muted">
									{say(
										"Avvalgi taklif yopilgan. Yangi shartlar bilan yana yuborish mumkin.",
										"Предыдущее предложение закрыто. Можно отправить новые условия.",
									)}
								</output>
							)}
							<FormField label={say("Olish usuli", "Способ получения")}>
								{(field) => (
									<select
										{...field}
										className={controlClass}
										value={fulfillment}
										onChange={(e) => setFulfillment(e.target.value)}
									>
										<option value="pickup">
											{say("Olib ketish", "Самовывоз")}
										</option>
										<option value="delivery">
											{say("Yetkazish", "Доставка")}
										</option>
									</select>
								)}
							</FormField>
							<FormField label={say("Manzil", "Адрес")}>
								{(field) => (
									<input
										{...field}
										className={controlClass}
										value={address}
										onChange={(e) => setAddress(e.target.value)}
									/>
								)}
							</FormField>
							{fulfillment === "delivery" && (
								<>
									<FormField
										label={say("Qabul qiluvchi telefoni", "Телефон получателя")}
										error={
											phoneTouched || phone === refusedPhone
												? phoneProblem
												: undefined
										}
									>
										{(field) => (
											<input
												{...field}
												className={controlClass}
												type="tel"
												value={phone}
												onChange={(e) => setPhone(e.target.value)}
												onBlur={() => setPhoneTouched(true)}
											/>
										)}
									</FormField>
									<FormField
										label={say("Yetkazish narxi, so‘m", "Доставка, сум")}
									>
										{(field) => (
											<input
												{...field}
												className={controlClass}
												inputMode="numeric"
												value={delivery}
												onChange={(e) => setDelivery(e.target.value)}
											/>
										)}
									</FormField>
								</>
							)}
							{calendar && (
								<>
									<FormField label={say("Kalendar vaqti", "Время в календаре")}>
										{(field) => (
											<select
												{...field}
												className={controlClass}
												value={slotID}
												onChange={(e) => {
													setSlotID(e.target.value);
													const selected = slots.find(
														(s) => s.id === e.target.value,
													);
													if (selected)
														setReady(local(new Date(selected.starts_at)));
												}}
											>
												<option value="">
													{requireSlot
														? say("Vaqtni tanlang", "Выберите время")
														: say(
																"Kun kelishilgan, kalendarda joy band qilinmaydi",
																"День согласован, место в календаре не занимается",
															)}
												</option>
												{slots.map((s) => (
													<option
														key={s.id}
														value={s.id}
														disabled={s.available === 0}
													>
														{new Date(s.starts_at).toLocaleString("ru-RU", {
															dateStyle: "short",
															timeStyle: "short",
															timeZone: "Asia/Tashkent",
														})}{" "}
														· {say("bo‘sh", "свободно")}: {s.available}
													</option>
												))}
											</select>
										)}
									</FormField>
									{slotID && (
										<FormField
											label={say(
												"Kalendarda nechta joy kerak",
												"Сколько мест в календаре нужно",
											)}
										>
											{(field) => (
												<input
													{...field}
													className={controlClass}
													inputMode="numeric"
													value={slotUnits}
													onChange={(e) => setSlotUnits(e.target.value)}
												/>
											)}
										</FormField>
									)}
									{requireSlot && !slots.some((s) => s.available > 0) && (
										<output className="block m-0 text-muted type-small">
											{say(
												"Kalendarda bo‘sh joy yo‘q. Taklif yuborishdan oldin vaqtni kelishing.",
												"Нет свободных мест в календаре. Сначала согласуйте время.",
											)}
										</output>
									)}
								</>
							)}
							<FormField
								label={say(
									"Tayyor bo‘lish sanasi (Toshkent vaqti)",
									"Дата готовности (Ташкент)",
								)}
							>
								{(field) => (
									<input
										{...field}
										className={controlClass}
										type="datetime-local"
										disabled={!!chosenSlot}
										value={ready}
										onChange={(e) => setReady(e.target.value)}
									/>
								)}
							</FormField>
							{!slotID && (
								<p className="m-0 text-muted type-small">
									{say(
										"Kunni mijoz bilan o‘zingiz kelishasiz. Kalendarda joy band qilinmaydi.",
										"Вы сами согласуете день с клиентом. Место в календаре не занимается.",
									)}
								</p>
							)}
							<FormField label={say("To‘lov usuli", "Способ оплаты")}>
								{(field) => (
									<select
										{...field}
										className={controlClass}
										value={method}
										onChange={(e) => {
											setMethod(e.target.value);
											setTiming(e.target.value === "cash" ? "receipt" : "full");
										}}
									>
										{methods.map((m) => (
											<option key={m} value={m}>
												{quoteMethod(m, ru)}
											</option>
										))}
									</select>
								)}
							</FormField>
							{method !== "cash" && (
								<>
									<FormField
										label={say(
											"Mijoz qachon to‘laydi?",
											"Когда клиент платит?",
										)}
									>
										{(field) => (
											<select
												{...field}
												className={controlClass}
												value={timing}
												onChange={(e) => setTiming(e.target.value)}
											>
												<option value="full">
													{say("To‘liq oldindan", "Полная предоплата")}
												</option>
												<option value="advance">
													{say("Bir qismi oldindan", "Частичная предоплата")}
												</option>
											</select>
										)}
									</FormField>
									{timing === "advance" && (
										<div className="grid gap-2">
											<FormField
												label={say(
													"Oldindan to‘lov qanday hisoblanadi?",
													"Как считать предоплату?",
												)}
											>
												{(field) => (
													<select
														{...field}
														className={controlClass}
														value={advanceKind}
														onChange={(e) => setAdvanceKind(e.target.value)}
													>
														<option value="percent">
															{say("Foiz", "Процент")}
														</option>
														<option value="fixed">
															{say("Aniq summa", "Фиксированная сумма")}
														</option>
													</select>
												)}
											</FormField>
											<FormField
												label={say("Qaysi summadan?", "От какой суммы?")}
											>
												{(field) => (
													<select
														{...field}
														className={controlClass}
														value={basis}
														onChange={(e) => setBasis(e.target.value)}
													>
														<option value="total">
															{say(
																"Jami, yetkazish bilan",
																"Итого с доставкой",
															)}
														</option>
														<option value="merchandise">
															{say("Faqat mahsulotlar", "Только товары")}
														</option>
													</select>
												)}
											</FormField>
											{advanceKind === "percent" ? (
												<FormField
													label={say("Oldindan to‘lov, %", "Предоплата, %")}
												>
													{(field) => (
														<input
															{...field}
															className={controlClass}
															inputMode="numeric"
															value={percent}
															onChange={(e) => setPercent(e.target.value)}
														/>
													)}
												</FormField>
											) : (
												<FormField
													label={say(
														"Oldindan to‘lov, so‘m",
														"Предоплата, сум",
													)}
												>
													{(field) => (
														<input
															{...field}
															className={controlClass}
															inputMode="numeric"
															value={fixed}
															onChange={(e) => setFixed(e.target.value)}
														/>
													)}
												</FormField>
											)}
											{!advanceValid && (
												<p className="text-muted-foreground text-xs">
													{say(
														"Oldindan to‘lov noldan katta, jamidan kichik va tiyinsiz bo‘lsin.",
														"Предоплата должна быть больше нуля, меньше итога и без тийинов.",
													)}
												</p>
											)}
										</div>
									)}
								</>
							)}
							<div className="flex justify-between font-semibold">
								<span>{say("Jami", "Итого")}</span>
								<span>{formatted}</span>
							</div>
							{timing !== "receipt" && advanceValid && (
								<div className="grid gap-1 text-sm">
									<div className="flex justify-between">
										<span>{say("Hozir to‘lanadi", "К оплате сейчас")}</span>
										<strong>{displayAmount(due)}</strong>
									</div>
									<div className="flex justify-between">
										<span>{say("Keyin to‘lanadi", "К оплате позже")}</span>
										<span>{displayAmount(total - due)}</span>
									</div>
								</div>
							)}
							<Button disabled={!valid || busy} onClick={() => void send()}>
								{say("Taklif yuborish", "Отправить предложение")}
							</Button>
						</>
					)}
				</>
			)}
			{offer?.status === "quoted" &&
				!offer.order_id &&
				(closing ? (
					<div className="flex flex-wrap gap-2">
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => setClosing(false)}
						>
							{say("Qaytish", "Назад")}
						</Button>
						<Button
							variant="secondary"
							disabled={busy}
							onClick={() => void closeOffer()}
						>
							{say("Ha, taklifni yopish", "Да, закрыть")}
						</Button>
					</div>
				) : (
					<Button
						variant="ghost"
						disabled={busy}
						onClick={() => setClosing(true)}
					>
						{say("Taklifni yopish", "Закрыть предложение")}
					</Button>
				))}
			{notice && !confirmed && (
				<output className="block m-0 text-muted type-small">{notice}</output>
			)}
			{error && (
				<p role="alert" className="m-0 text-danger">
					{error}{" "}
					<button
						className="underline"
						type="button"
						onClick={() => void load()}
					>
						{say("Yangilash", "Обновить")}
					</button>
				</p>
			)}
		</section>
	);
}
