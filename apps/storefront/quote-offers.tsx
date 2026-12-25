import { formatMoney } from "@tezroq/ui/format";
import { quoteMethod, type PriceOffer } from "@tezroq/ui/quote-model";
import { Action, quietAction, QuoteCard } from "@tezroq/ui/storefront";
import { useEffect, useRef, useState } from "react";
import { asError, buyerRequest, openOrder } from "./buyer";
import { problemText } from "./problems";

export function BuyerQuoteInbox({
	slug,
	ru,
	selected,
	onOrder,
}: {
	slug: string;
	ru: boolean;
	selected?: string;
	onOrder: () => void;
}) {
	const say = (uz: string, r: string) => (ru ? r : uz);
	const path = "shop/" + slug + "/me/quotes";
	const [items, setItems] = useState<PriceOffer[]>(),
		[error, setError] = useState(""),
		[busy, setBusy] = useState<string>(),
		[now, setNow] = useState(Date.now());
	const sending = useRef(false);
	const visibleVersions = useRef(new Map<string, number>());
	const [updated, setUpdated] = useState<string[]>([]);
	const [all, setAll] = useState(!selected);
	const [declining, setDeclining] = useState<string>();
	async function read() {
		try {
			const r = all
				? await buyerRequest<{ items: PriceOffer[] }>(path)
				: await buyerRequest<{ offer: PriceOffer }>(
						path + "/" + encodeURIComponent(selected ?? ""),
					);
			const next =
				"items" in r ? (r.items ?? []) : "offer" in r ? [r.offer] : [];
			const changed = next
				.filter(
					(o) =>
						visibleVersions.current.has(o.id) &&
						visibleVersions.current.get(o.id) !== o.version,
				)
				.map((o) => o.id);
			if (changed.length)
				setUpdated((old) => [...new Set([...old, ...changed])]);
			for (const o of next) visibleVersions.current.set(o.id, o.version);
			setItems(next);
			setError("");
		} catch (e) {
			setError(problemText(asError(e), ru));
		}
	}
	// Reload on return or when the buyer opens the shared link; never auto-accept.
	// biome-ignore lint/correctness/useExhaustiveDependencies: refresh uses the current page's slug and selection
	useEffect(() => {
		void read();
		const visible = () => {
			if (document.visibilityState === "visible") void read();
		};
		document.addEventListener("visibilitychange", visible);
		const t = setInterval(() => {
			setNow(Date.now());
			visible();
		}, 15000);
		return () => {
			document.removeEventListener("visibilitychange", visible);
			clearInterval(t);
		};
	}, [slug, selected, all]);
	async function accept(o: PriceOffer) {
		if (sending.current || updated.includes(o.id)) return;
		sending.current = true;
		setBusy(o.id);
		setError("");
		try {
			const r = await buyerRequest<{ order_id: string }>(
				path + "/" + o.id + "/accept",
				{ body: JSON.stringify({ version: o.version }) },
			);
			openOrder(r.order_id);
			onOrder();
		} catch (e) {
			const fail = asError(e);
			setError(
				fail.code === "QUOTE_VERSION_STALE"
					? say(
							"Shartlar o‘zgardi. Yangi narx taklifini ko‘rib chiqib, qabul qiling.",
							"Условия изменились. Проверьте новое предложение цены и примите его.",
						)
					: fail.code === "QUOTE_EXPIRED"
						? say(
								"Narx taklifining muddati tugadi. Do‘kondan yangisini so‘rang.",
								"Срок предложения цены истёк. Попросите у магазина новое.",
							)
						: problemText(fail, ru),
			);
			if (
				fail.code === "QUOTE_VERSION_STALE" ||
				fail.code === "QUOTE_EXPIRED"
			) {
				try {
					const r = await buyerRequest<{ offer: PriceOffer }>(
						path + "/" + o.id,
					);
					setItems((old) => old?.map((x) => (x.id === o.id ? r.offer : x)));
					if (r.offer.version !== o.version) {
						visibleVersions.current.set(o.id, r.offer.version);
						setUpdated((old) => [...new Set([...old, o.id])]);
					}
				} catch {
					/* keep last viewed agreement and explicit error */
				}
			}
		} finally {
			setBusy(undefined);
			sending.current = false;
		}
	}
	async function reject(o: PriceOffer) {
		if (sending.current) return;
		sending.current = true;
		setBusy(o.id);
		setError("");
		try {
			await buyerRequest(path + "/" + o.id + "/reject", {
				body: JSON.stringify({ version: o.version }),
			});
			setDeclining(undefined);
			await read();
		} catch (e) {
			setError(problemText(asError(e), ru));
		} finally {
			setBusy(undefined);
			sending.current = false;
		}
	}

	const money = (n: string) =>
		formatMoney({ amount_minor: n, currency: "UZS" }, ru ? "ru" : "uz");
	const date = (d: string) =>
		new Date(d).toLocaleString("ru-RU", {
			timeZone: "Asia/Tashkent",
			dateStyle: "short",
			timeStyle: "short",
		});
	return (
		<section
			className="grid gap-3"
			aria-label={say("Narx takliflari", "Предложения цены")}
		>
			<div className="flex items-center justify-between">
				<h2 className="m-0 font-semibold">
					{say("Narx takliflari", "Предложения цены")}
				</h2>
				<button
					type="button"
					className="text-sm text-link underline p-2"
					onClick={() => void read()}
				>
					{say("Yangilash", "Обновить")}
				</button>
			</div>
			{!all && (
				<Action className={quietAction} onClick={() => setAll(true)}>
					{say("Barcha narx takliflari", "Все предложения цены")}
				</Action>
			)}
			{error && (
				<p role="alert" className="m-0 rounded-md bg-panel p-3 text-danger">
					{error}
				</p>
			)}
			{!items && !error && (
				<p className="m-0 text-muted">{say("Yuklanmoqda…", "Загрузка…")}</p>
			)}
			{items?.length === 0 && (
				<p className="m-0 rounded-md bg-panel p-3 text-muted">
					{say("Hozircha narx taklifi yo‘q.", "Предложений цены пока нет.")}
				</p>
			)}
			{items?.map((o) => {
				const a = o.agreement;
				const expired =
					o.status === "expired" || Date.parse(o.valid_until) <= now;
				const available = o.status === "quoted" && !expired && !o.order_id;
				const changed = updated.includes(o.id);
				return (
					<div
						key={o.id}
						className="grid gap-2 rounded-lg border border-divider bg-panel p-3"
					>
						<div className="grid gap-2 text-sm">
							{changed && (
								<output className="block m-0 text-muted">
									{say(
										"Narx taklifi yangilandi. Yangi shartlarni ko‘rib chiqing.",
										"Предложение цены обновилось. Проверьте новые условия.",
									)}
								</output>
							)}
							<strong>{say("Mahsulotlar", "Товары")}</strong>
							{a.lines.map((l, i) => (
								<div
									key={l.variant_id ?? i}
									className="grid grid-cols-[1fr_auto] gap-2"
								>
									<span className="min-w-0 break-words">
										{l.name}
										{l.options?.length ? " · " + l.options.join(" / ") : ""} ×{" "}
										{l.quantity}
									</span>
									<span>
										{money(
											String(
												BigInt(l.unit_minor) * BigInt(l.quantity) -
													BigInt(l.discount_minor),
											),
										)}
									</span>
								</div>
							))}
							<p className="m-0">
								{say("Topshirish", "Получение")}:{" "}
								{a.fulfillment === "pickup"
									? say("Olib ketish", "Самовывоз")
									: say("Yetkazish", "Доставка")}{" "}
								· {a.address}
							</p>
							<p className="m-0">
								{say("Tayyor bo‘lish vaqti", "Время готовности")}:{" "}
								{date(a.ready_at)}
								{a.slot_id
									? ` · ${say("kalendar joyi", "мест в календаре")}: ${a.slot_units ?? 1}`
									: ""}
							</p>
							{a.requested_date && (
								<p className="m-0 text-muted">
									{say("Siz so‘ragan sana", "Ваша желаемая дата")}:{" "}
									{a.requested_date.split("-").reverse().join(".")}
								</p>
							)}
							{!a.slot_id && (
								<p className="m-0 text-muted">
									{say(
										"Bu vaqtni do‘kon taklif qildi, kalendarda joy band qilinmagan.",
										"Это время предложил магазин, место в календаре не занято.",
									)}
								</p>
							)}
							<p className="m-0">
								{say("To‘lov", "Оплата")}: {quoteMethod(a.method, ru)}
							</p>
							{a.fulfillment === "delivery" && a.phone && (
								<p className="m-0">
									{say("Qabul qiluvchi telefoni", "Телефон получателя")}:{" "}
									{a.phone}
								</p>
							)}
							{a.timing === "advance" && (
								<p className="m-0 text-muted">
									{a.advance_fixed_minor
										? say(
												"Oldindan to‘lov summasi belgilangan",
												"Сумма предоплаты указана",
											)
										: say(
												`Oldindan to‘lov: ${a.advance_percent}% · ${a.advance_basis === "merchandise" ? "faqat mahsulotlardan" : "jami summadan"}`,
												`Предоплата: ${a.advance_percent}% · ${a.advance_basis === "merchandise" ? "от стоимости товаров" : "от общей суммы"}`,
											)}
								</p>
							)}
							{a.timing !== "receipt" &&
								a.deadlines?.individual_payment_minutes && (
									<p className="m-0 text-muted">
										{say(
											"Narx taklifini qabul qilganingizdan keyin to‘lash uchun vaqt:",
											"Время на оплату после принятия предложения цены:",
										)}{" "}
										{a.deadlines.individual_payment_minutes % 60 === 0
											? `${a.deadlines.individual_payment_minutes / 60} ${say("soat", "ч")}`
											: `${a.deadlines.individual_payment_minutes} ${say("daqiqa", "мин")}`}
									</p>
								)}
							<p className="m-0 text-muted">
								{say(
									"Narx taklifi shu vaqtgacha amal qiladi",
									"Предложение цены действует до",
								)}
								: {date(o.valid_until)}
							</p>
						</div>
						<QuoteCard
							title={say("Narx taklifi", "Предложение цены")}
							version={say(`${o.version}-taklif`, `Предложение ${o.version}`)}
							amount={{ amount_minor: a.total_minor, currency: "UZS" }}
							split={[
								...(a.fulfillment === "delivery"
									? [
											{
												label: say("Yetkazish", "Доставка"),
												amount: {
													amount_minor: a.delivery_minor,
													currency: "UZS" as const,
												},
											},
										]
									: []),
								{
									label: say("Oldindan to‘lanadi", "Предоплата"),
									amount: { amount_minor: a.due_minor, currency: "UZS" },
								},
								{
									label: say("Keyin to‘lanadi", "К оплате позже"),
									amount: {
										amount_minor: String(
											BigInt(a.total_minor) - BigInt(a.due_minor),
										),
										currency: "UZS",
									},
								},
							]}
							stale={!available}
							staleText={
								changed
									? say(
											"Yangi narx taklifini ko‘rib chiqing",
											"Проверьте новое предложение цены",
										)
									: o.order_id
										? say("Buyurtma yaratildi", "Заказ создан")
										: expired
											? say(
													"Narx taklifining muddati tugagan",
													"Срок предложения истёк",
												)
											: say("Narx taklifi yopilgan", "Предложение цены закрыто")
							}
							accept={say(
								"Qabul qilish va buyurtma berish",
								"Принять и заказать",
							)}
							onAccept={() => void accept(o)}
							busy={busy === o.id || changed}
							locale={ru ? "ru" : "uz"}
						/>
						{available && changed && (
							<Action
								className={quietAction}
								onClick={() =>
									setUpdated((old) => old.filter((id) => id !== o.id))
								}
							>
								{say(
									"Yangi shartlarni ko‘rdim",
									"Я ознакомился с новыми условиями",
								)}
							</Action>
						)}
						{available &&
							(declining === o.id ? (
								<div className="grid grid-cols-2 gap-2">
									<Action
										className={quietAction}
										onClick={() => setDeclining(undefined)}
									>
										{say("Qaytish", "Назад")}
									</Action>
									<Action
										className={quietAction}
										disabled={!!busy}
										onClick={() => void reject(o)}
									>
										{say("Ha, rad etish", "Да, отклонить")}
									</Action>
								</div>
							) : (
								<Action
									className={quietAction}
									onClick={() => setDeclining(o.id)}
								>
									{say(
										"Narx taklifini rad etish",
										"Отклонить предложение цены",
									)}
								</Action>
							))}
						{o.order_id && (
							<Action
								className={quietAction}
								onClick={() => {
									openOrder(o.order_id!);
									onOrder();
								}}
							>
								{say("Buyurtmani ko‘rish", "Открыть заказ")}
							</Action>
						)}
					</div>
				);
			})}
		</section>
	);
}
