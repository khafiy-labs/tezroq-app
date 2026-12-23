import { useState, useEffect } from "react";
import { Button } from "@tezroq/ui/button";
import { controlClass, fieldLabel, Select } from "@tezroq/ui/components";
import { formatMoney } from "@tezroq/ui/format";
import {
	ArrowLeft,
	ArrowRight,
	Clock,
	Check,
	ShoppingBag,
	Quantity,
	Truck,
	Store,
	Package,
	Trash2,
	FileText,
	Wallet,
	UserRound,
	ChevronRight,
} from "@tezroq/ui/buyer-controls";
import { webApp } from "@tezroq/ui/telegram";
import { canOrder, type Shop } from "./buyer";
import type { Product } from "./main";
import { OrderHistory, OrderStatus, Submit } from "./order";
export type Line = {
	id: string;
	variant: string;
	name: string;
	option: string;
	price: string;
	qty: number;
	image?: string;
};
type Draft = { time: number; lines: Line[]; delivery: boolean };
export const bar =
	"fixed left-[calc(var(--tg-safe-left,0px)+1rem)] right-[calc(var(--tg-safe-right,0px)+1rem)] md:sticky md:inset-x-auto bottom-[calc(4.5rem+max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px)))] z-10 flex items-center gap-2 rounded-lg border border-divider bg-panel-raised p-2 shadow-pop md:bottom-[calc(1rem+var(--tg-safe-bottom,0px))]";
export const panel =
	"grid min-w-0 gap-4 rounded-lg border border-divider bg-panel shadow-card p-4";
export const row = "flex items-center justify-between gap-3";
export const total = (lines: Line[]) =>
	lines.reduce((sum, line) => sum + BigInt(line.price) * BigInt(line.qty), 0n);
export const money = (v: bigint, ru: boolean) =>
	formatMoney({ amount_minor: String(v), currency: "UZS" }, ru ? "ru" : "uz");
/**
 * Reads public JSON, or null when it does not exist (404). A stalled
 * connection fails after 20 seconds, so the buyer can retry.
 */
export async function load(path: string, init: RequestInit = {}) {
	const limit = new AbortController();
	const stop = () => limit.abort();
	const timer = setTimeout(stop, 20_000);
	if (init.signal?.aborted) stop();
	init.signal?.addEventListener("abort", stop);
	try {
		const response = await fetch(path, {
			credentials: "omit",
			redirect: "error",
			...init,
			signal: limit.signal,
		});
		if (response.status === 404) return null;
		if (!response.ok) throw new Error();
		return await response.json();
	} finally {
		clearTimeout(timer);
		init.signal?.removeEventListener("abort", stop);
	}
}
// Telegram drops sessionStorage when the Mini App closes. Keep the basket on the
// device there, apart for each Telegram account. A browser keeps it for the tab.
const account = webApp()?.initDataUnsafe?.user?.id;
const kept = account ? "localStorage" : "sessionStorage";
const place = account
	? { uz: "shu qurilmada", ru: "на этом устройстве" }
	: { uz: "shu oynada", ru: "в этой вкладке" };
function valid(line: Line) {
	return (
		line &&
		/^[a-z0-9-]+$/i.test(line.id) &&
		typeof line.variant === "string" &&
		typeof line.name === "string" &&
		typeof line.option === "string" &&
		/^\d+$/.test(line.price) &&
		Number.isInteger(line.qty) &&
		line.qty > 0 &&
		line.qty <= 99
	);
}
function restore(shop: string): { lines: Line[]; drafts: Draft[] } {
	try {
		const data = JSON.parse(window[kept].getItem(shop) ?? "null");
		if (
			data &&
			Array.isArray(data.lines) &&
			data.lines.every(valid) &&
			Array.isArray(data.drafts) &&
			data.drafts.every(
				(d: Draft) => Number.isFinite(d.time) && d.lines.every(valid),
			)
		)
			return data;
	} catch {
		/* Storage can be blocked in embedded browsers. */
	}
	return { lines: [], drafts: [] };
}
const emptyForm = {
	name: "",
	phone: "",
	delivery: false,
	address: "",
	zone: "",
	other: false,
	recipient: "",
	recipientPhone: "",
	comment: "",
};
export function useBasket(slug: string) {
	const key = "tezroq:basket:" + slug + (account ? ":" + account : "");
	const [initial] = useState(() => restore(key));
	const [lines, setLines] = useState(initial.lines);
	const [drafts, setDrafts] = useState(initial.drafts);
	const [selected, select] = useState<number>();
	const [form, setForm] = useState(emptyForm);
	const [checked, setChecked] = useState(false);
	const [volatile, setVolatile] = useState(false);
	useEffect(() => {
		if (!slug) return;
		try {
			window[kept].setItem(
				key,
				JSON.stringify({ lines, drafts }, (k, v) =>
					k === "image" ? undefined : v,
				),
			);
		} catch {
			setVolatile(true);
		}
	}, [lines, drafts, key, slug]);
	function replace(next: Line[]) {
		setChecked(false);
		setLines(next);
	}
	function add(line: Line) {
		const old = lines.find((l) => l.variant === line.variant);
		replace(
			old
				? lines.map((l) =>
						l === old ? { ...line, qty: Math.min(99, l.qty + line.qty) } : l,
					)
				: [...lines, line],
		);
	}
	function save() {
		const time = Date.now();
		setDrafts(
			[{ time, lines, delivery: form.delivery }, ...drafts].slice(0, 20),
		);
		select(time);
		clear();
	}
	function clear() {
		replace([]);
		setForm(emptyForm);
	}
	return {
		lines,
		replace,
		add,
		drafts,
		selected,
		select,
		form,
		setForm,
		checked,
		setChecked,
		save,
		clear,
		volatile,
	};
}
type Props = {
	basket: ReturnType<typeof useBasket>;
	slug: string;
	page: string;
	ru: boolean;
	go: (path: string) => void;
	/** Rules of the store, or undefined when they are unknown. */
	store?: Shop;
};
function LineItem({
	line,
	ru,
	update,
}: {
	line: Line;
	ru: boolean;
	update?: (n: number) => void;
}) {
	return (
		<div className="flex items-start gap-3 border-b border-divider pb-4 last:border-0 last:pb-0">
			<span
				className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-md bg-panel-sunken text-link"
				aria-hidden="true"
			>
				{line.image ? (
					<img className="size-full object-cover" alt="" src={line.image} />
				) : (
					<Package size={26} />
				)}
			</span>
			<div className="grid min-w-0 flex-1 gap-1">
				<strong>{line.name}</strong>
				<span className="type-small text-muted">
					{line.option}
					{!update && " × " + line.qty}
				</span>
				<strong className="text-link tabular-nums">
					{money(BigInt(line.price) * BigInt(line.qty), ru)}
				</strong>
				{update && (
					<div className={row}>
						<Quantity ru={ru} value={line.qty} onChange={update} />
						<Button
							variant="ghost"
							className="size-11 p-0 text-danger"
							aria-label={(ru ? "Удалить " : "Olib tashlash ") + line.name}
							onClick={() => update(0)}
						>
							<Trash2 size={19} />
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
function Summary({
	lines,
	delivery,
	ru,
}: {
	lines: Line[];
	delivery?: boolean;
	ru: boolean;
}) {
	return (
		<section className={panel}>
			<div className={row}>
				<span className="text-muted">{ru ? "Товары" : "Mahsulotlar"}</span>
				<strong>
					{lines.reduce((n, l) => n + l.qty, 0)} {ru ? "шт." : "dona"}
				</strong>
			</div>
			<div className={row + " type-small text-muted"}>
				<span>{ru ? "Получение" : "Qabul qilish"}</span>
				<span className="text-end">
					{delivery === undefined
						? ru
							? "На следующем шаге"
							: "Keyingi bosqichda"
						: delivery
							? ru
								? "Доставка не включена"
								: "Yetkazish narxi kiritilmagan"
							: ru
								? "Самовывоз"
								: "Olib ketish"}
				</span>
			</div>
			<div className={row + " border-t border-divider pt-3 type-heading"}>
				{ru ? "Сумма товаров" : "Mahsulotlar jami"}
				<strong className="text-end tabular-nums">
					{money(total(lines), ru)}
				</strong>
			</div>
		</section>
	);
}
function Review({ basket, slug, ru, go }: Props) {
	const { lines, form } = basket;
	const [result, setResult] = useState<{ line: Line; price?: string }[]>();
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the check
	useEffect(() => {
		const controller = new AbortController();
		async function verify() {
			const changes = [];
			for (const line of lines) {
				const item: Product | null = await load(
					"/api/v1/shop/" + slug + "/products/" + encodeURIComponent(line.id),
					{ signal: controller.signal, cache: "no-store" },
				);
				const price =
					item?.variants?.find((v) => v.id === line.variant)?.price_minor ??
					undefined;
				if (price !== line.price) changes.push({ line, price });
			}
			if (!controller.signal.aborted) setResult(changes);
		}
		verify().catch(() => {
			if (!controller.signal.aborted) setFailed(true);
		});
		return () => controller.abort();
	}, [lines, slug, attempt]);
	return (
		<>
			{failed ? (
				<div
					role="alert"
					className="grid gap-3 rounded-md bg-danger-soft p-4 text-danger"
				>
					{ru
						? "Не удалось проверить цены. Проверьте интернет."
						: "Narxlar tekshirilmadi. Internetni tekshiring."}
					<Button
						variant="secondary"
						onClick={() => {
							setFailed(false);
							setAttempt((n) => n + 1);
						}}
					>
						{ru ? "Повторить" : "Qayta urinish"}
					</Button>
				</div>
			) : !result ? (
				<output>{ru ? "Проверка цен…" : "Narxlar tekshirilmoqda…"}</output>
			) : (
				result.length > 0 && (
					<section
						role="alert"
						className="grid gap-3 rounded-md bg-warning-soft p-4 text-warning"
					>
						<strong>
							{ru ? "Корзина изменилась" : "Savatchada o‘zgarish bor"}
						</strong>
						{result.map(({ line, price }) => (
							<div key={line.variant}>
								{line.name} · {line.option} ·{" "}
								{price
									? money(BigInt(line.price), ru) +
										" → " +
										money(BigInt(price), ru)
									: ru
										? "Недоступно"
										: "Mavjud emas"}
							</div>
						))}
						<Button
							variant="secondary"
							onClick={() => {
								basket.replace(
									lines.flatMap((line) => {
										const change = result.find((c) => c.line === line);
										return !change
											? [line]
											: change.price
												? [{ ...line, price: change.price }]
												: [];
									}),
								);
								go("/cart");
							}}
						>
							{ru ? "Обновить корзину" : "Savatchani yangilash"}
						</Button>
					</section>
				)
			)}
			<section className={panel}>
				{lines.map((l) => (
					<LineItem key={l.variant} line={l} ru={ru} />
				))}
			</section>
			<section className={panel}>
				<div className={row}>
					<strong>{ru ? "Получатель" : "Qabul qiluvchi"}</strong>
					<Button variant="ghost" size="sm" onClick={() => go("/checkout")}>
						{ru ? "Изменить" : "O‘zgartirish"}
					</Button>
				</div>
				<div>
					{form.other ? form.recipient : form.name} ·{" "}
					{form.other ? form.recipientPhone : form.phone}
				</div>
				{form.delivery && <div>{form.address}</div>}
				{form.comment.trim() && (
					<div className="wrap-anywhere whitespace-pre-wrap">
						<span className="type-small text-muted">
							{ru ? "Комментарий" : "Izoh"}
						</span>
						<br />
						{form.comment.trim()}
					</div>
				)}
			</section>
			{canOrder ? (
				<Submit
					basket={basket}
					slug={slug}
					ru={ru}
					go={go}
					ready={!!result && !result.length}
				/>
			) : (
				<>
					<Summary lines={lines} delivery={form.delivery} ru={ru} />
					<p className="rounded-md bg-accent-soft p-4 type-small text-link">
						{ru
							? `Заказ можно отправить только в Telegram. Черновик останется ${place.ru} без контактных данных.`
							: `Buyurtma faqat Telegram ichida yuboriladi. Qoralama ${place.uz}, kontakt va manzilsiz saqlanadi.`}
					</p>
					<div className={bar}>
						<Button
							size="block"
							disabled={!result || !!result.length}
							onClick={() => {
								basket.save();
								go("/status");
							}}
						>
							<FileText size={19} />
							{ru ? "Сохранить черновик" : "Qoralamani saqlash"}
						</Button>
					</div>
				</>
			)}
		</>
	);
}
export function Flow(props: Props) {
	const { basket, ru, page, go, slug, store } = props;
	const { lines, form, setForm, drafts } = basket;
	const draft = drafts.find((d) => d.time === basket.selected) ?? drafts[0];
	const [past, setPast] = useState(false);
	const zones = store?.delivery?.zones ?? [];
	const catalog = slug ? "/?startapp=" + slug : "/";
	const back = (path: string, label: string) => (
		<button
			type="button"
			className="flex min-h-10 w-fit cursor-pointer items-center gap-2 type-small font-semibold text-link"
			onClick={() => (path === catalog ? location.assign(path) : go(path))}
		>
			<ArrowLeft size={18} />
			{label}
		</button>
	);
	const shop = back(catalog, ru ? "В магазин" : "Do‘konga");
	const empty = (text: string) => (
		<section className={panel + " justify-items-center py-10 text-center"}>
			<span className="rounded-full bg-accent-soft p-4 text-link">
				<ShoppingBag size={28} />
			</span>
			<strong>{text}</strong>
			{shop}
		</section>
	);
	if (canOrder && slug && (page === "history" || page === "status"))
		return (
			<div className="grid gap-4">
				{page === "history" ? (
					<>
						{shop}
						<OrderHistory slug={slug} ru={ru} go={go} />
					</>
				) : (
					<>
						{back("/history", ru ? "Мои заказы" : "Buyurtmalarim")}
						<OrderStatus slug={slug} ru={ru} />
					</>
				)}
			</div>
		);
	if (page === "history")
		return (
			<div className="grid gap-4">
				{shop}
				<div className="flex gap-2">
					{[
						ru ? "Черновики" : "Qoralamalar",
						ru ? "Завершённые" : "Yakunlangan",
					].map((label, i) => (
						<Button
							key={label}
							onClick={() => setPast(!!i)}
							variant={past === !!i ? "primary" : "secondary"}
							aria-pressed={past === !!i}
							className="rounded-full border-divider"
						>
							{label} {!i && " · " + drafts.length}
						</Button>
					))}
				</div>
				{past ? (
					<p className={panel}>
						{ru
							? "История магазина пока недоступна."
							: "Do‘kon buyurtmalari tarixi hali ulanmagan."}
					</p>
				) : !drafts.length ? (
					<p className={panel}>
						{ru ? "Черновиков пока нет." : "Hali qoralama yo‘q."}
					</p>
				) : (
					drafts.map((d) => (
						<button
							type="button"
							key={d.time}
							className={
								panel + " cursor-pointer text-start hover:border-accent"
							}
							onClick={() => {
								basket.select(d.time);
								go("/status");
							}}
						>
							<span className={row}>
								<span className="flex items-center gap-2 font-semibold">
									<FileText size={18} />
									{ru ? "Черновик" : "Qoralama"}
								</span>
								<ChevronRight size={19} />
							</span>
							<span className="line-clamp-2">
								{d.lines.map((l) => l.name + " × " + l.qty).join(", ")}
							</span>
							<span className={row}>
								<span className="type-small text-muted">
									{new Date(d.time).toLocaleString(ru ? "ru" : "uz")}
								</span>
								<strong>{money(total(d.lines), ru)}</strong>
							</span>
						</button>
					))
				)}
			</div>
		);
	if (page === "status")
		return (
			<div className="grid gap-4">
				{back("/history", ru ? "Мои заказы" : "Buyurtmalarim")}
				{draft ? (
					<>
						<section className={panel}>
							<div className="flex items-center gap-3 text-link">
								<Check size={22} />
								<strong>
									{ru ? "Черновик сохранён" : "Qoralama saqlandi"}
								</strong>
							</div>
							<p className="flex items-center gap-3 text-muted">
								<Clock size={20} className="shrink-0" />
								{ru
									? "Не отправлен продавцу. Товары не зарезервированы."
									: "Do‘konga yuborilmadi. Mahsulotlar bron qilinmadi."}
							</p>
						</section>
						<section className={panel}>
							{draft.lines.map((l) => (
								<LineItem key={l.variant} line={l} ru={ru} />
							))}
						</section>
						<Summary lines={draft.lines} delivery={draft.delivery} ru={ru} />
						<Button
							size="block"
							onClick={() => {
								const merged = [...lines];
								for (const line of draft.lines) {
									if (!merged.some((l) => l.variant === line.variant))
										merged.push(line);
								}
								basket.replace(merged);
								go("/cart");
							}}
						>
							{ru ? "Вернуть в корзину" : "Savatchaga qaytarish"}
						</Button>
					</>
				) : (
					empty(ru ? "Нет черновика" : "Qoralama topilmadi")
				)}
			</div>
		);
	if (!lines.length) return empty(ru ? "Корзина пуста" : "Savatcha bo‘sh");
	const checkout =
		page === "checkout" || (page === "confirm" && !basket.checked);
	const step = page === "cart" ? 1 : checkout ? 2 : 3;
	function field(
		key: "name" | "phone" | "address" | "recipient" | "recipientPhone",
		label: string,
		tel = false,
		required = true,
	) {
		return (
			<label className={fieldLabel}>
				{label}
				<input
					type={tel ? "tel" : "text"}
					required={required}
					pattern={tel ? "[+]?(?:[0-9] *){7,15}" : ".*\\S.*"}
					maxLength={tel ? 21 : 220}
					className={controlClass + " scroll-mb-48"}
					value={form[key]}
					onChange={(e) => {
						basket.setChecked(false);
						setForm({ ...form, [key]: e.target.value });
					}}
				/>
			</label>
		);
	}
	return (
		<div className="mx-auto grid max-w-2xl gap-4 max-md:pb-16">
			<div className={row}>
				{step === 1
					? shop
					: step === 2
						? back("/cart", ru ? "Корзина" : "Savatcha")
						: back("/checkout", ru ? "Оформление" : "Rasmiylashtirish")}
				<span className="type-small font-semibold text-link">{step} / 3</span>
			</div>
			<div className="flex gap-1.5">
				{[1, 2, 3].map((n) => (
					<span
						key={n}
						className={
							"h-1 flex-1 rounded-full " +
							(n <= step ? "bg-accent" : "bg-divider")
						}
					/>
				))}
			</div>
			{basket.volatile && (
				<p role="alert">
					{ru
						? "Данные исчезнут при перезагрузке."
						: "Sahifa yangilansa ma’lumotlar yo‘qoladi."}
				</p>
			)}
			{step === 1 ? (
				<>
					<section className={panel}>
						{lines.map((line) => (
							<LineItem
								key={line.variant}
								line={line}
								ru={ru}
								update={(qty) =>
									basket.replace(
										lines.flatMap((l) =>
											l !== line ? [l] : qty ? [{ ...l, qty }] : [],
										),
									)
								}
							/>
						))}
					</section>
					<Summary lines={lines} ru={ru} />
					{!canOrder && (
						<p className="flex items-start gap-2 rounded-md bg-accent-soft p-3 type-small text-link">
							<FileText size={18} className="shrink-0" />
							{ru
								? "В браузере можно сохранить только черновик. Чтобы заказать, откройте ссылку в Telegram."
								: "Brauzerda faqat qoralama saqlanadi. Buyurtma berish uchun havolani Telegramda oching."}
						</p>
					)}
					<div className={bar}>
						<Button size="block" onClick={() => go("/checkout")}>
							{ru ? "Оформить" : "Rasmiylashtirish"}
							<ArrowRight size={19} />
						</Button>
					</div>
				</>
			) : checkout ? (
				<form
					className="grid gap-3 [&>section]:gap-3 [&>section]:p-3"
					onSubmit={(e) => {
						e.preventDefault();
						basket.setChecked(true);
						go("/confirm");
					}}
				>
					{store?.open === false && (
						<p
							role="alert"
							className="rounded-md bg-warning-soft p-4 text-warning"
						>
							{ru
								? "Магазин сейчас не принимает заказы."
								: "Do‘kon hozir buyurtma qabul qilmayapti."}
						</p>
					)}
					<section className={panel}>
						<strong className="flex items-center gap-2">
							<UserRound size={19} />
							{ru ? "Контакты" : "Kontakt"}
						</strong>
						{field(
							"name",
							ru ? "Ваше имя" : "Ismingiz",
							false,
							store?.require_name,
						)}
						{field(
							"phone",
							ru ? "Телефон" : "Telefon",
							true,
							!store || store.require_phone || form.delivery,
						)}
						<label className="flex items-center gap-3 type-small font-semibold">
							<input
								className="size-5 accent-accent"
								type="checkbox"
								checked={form.other}
								onChange={(e) => {
									basket.setChecked(false);
									setForm({ ...form, other: e.target.checked });
								}}
							/>
							{ru ? "Другой получатель" : "Boshqa odam qabul qiladi"}
						</label>
						{form.other && (
							<>
								{field("recipient", ru ? "Имя получателя" : "Qabul qiluvchi")}
								{field(
									"recipientPhone",
									ru ? "Телефон получателя" : "Qabul qiluvchi telefoni",
									true,
								)}
							</>
						)}
					</section>
					<section className={panel}>
						<strong>{ru ? "Как получить?" : "Qanday olasiz?"}</strong>
						<div className="grid grid-cols-2 gap-2">
							{[false, true].map((delivery) => (
								<Button
									key={String(delivery)}
									variant="secondary"
									disabled={delivery && store?.delivery === null}
									aria-pressed={form.delivery === delivery}
									className="min-h-16 flex-col whitespace-normal border-divider px-2 aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-link"
									onClick={() => {
										basket.setChecked(false);
										setForm({ ...form, delivery });
									}}
								>
									{delivery ? <Truck /> : <Store />}
									{delivery
										? ru
											? "Доставка"
											: "Yetkazish"
										: ru
											? "Самовывоз"
											: "Olib ketish"}
								</Button>
							))}
						</div>
						{store?.delivery === null && (
							<span className="type-small text-muted">
								{ru
									? "Магазин пока не указал цену доставки. Доступен самовывоз."
									: "Do‘kon yetkazish narxini hali kiritmagan. Olib ketish mumkin."}
							</span>
						)}
						{form.delivery && zones.length > 0 && (
							<label className={fieldLabel} htmlFor="zone">
								{ru ? "Район доставки" : "Yetkazish hududi"}
								<Select
									id="zone"
									required
									value={form.zone}
									onChange={(e) => {
										basket.setChecked(false);
										setForm({ ...form, zone: e.target.value });
									}}
								>
									<option value="">{ru ? "Выберите" : "Tanlang"}</option>
									{zones.map((z) => (
										<option key={z.zone} value={z.zone}>
											{z.zone} · {money(BigInt(z.fee_minor), ru)}
										</option>
									))}
								</Select>
							</label>
						)}
						{form.delivery &&
							field("address", ru ? "Адрес доставки" : "Yetkazish manzili")}
					</section>
					{store?.comment && (
						<section className={panel}>
							<label className={fieldLabel}>
								{ru ? "Комментарий к заказу" : "Buyurtmaga izoh"}
								<textarea
									rows={3}
									maxLength={300}
									placeholder={ru ? "Необязательно" : "Ixtiyoriy"}
									className={controlClass + " scroll-mb-48"}
									value={form.comment}
									onChange={(e) => {
										basket.setChecked(false);
										setForm({ ...form, comment: e.target.value });
									}}
								/>
							</label>
						</section>
					)}
					<section className="flex items-center gap-3 rounded-md bg-accent-soft p-3 type-small text-link">
						<Wallet className="shrink-0" size={19} />
						{canOrder
							? ru
								? "Оплату согласует магазин после заказа."
								: "To‘lovni do‘kon buyurtmadan keyin kelishadi."
							: ru
								? "В черновике оплата не производится."
								: "Qoralama uchun to‘lov olinmaydi."}
					</section>
					<div className={bar}>
						<Button type="submit" size="block">
							{ru ? "Продолжить" : "Davom etish"} · {money(total(lines), ru)}
						</Button>
					</div>
				</form>
			) : (
				<Review {...props} />
			)}
		</div>
	);
}
