import { Check, Store, Truck } from "@tezroq/ui/buyer-controls";
import { phoneError, validPhone, wrongPhone } from "@tezroq/ui/phone";
import { BottomBar } from "@tezroq/ui/shop-shell";
import { Action } from "@tezroq/ui/storefront";
import { type ReactNode, useRef, useState } from "react";
import { canOrder, type PickupPoint, type Shop } from "./buyer";
import { bindPin, DeliveryPin } from "./point";
import { closedText, problemText } from "./problems";
import {
	confirmed,
	Forget,
	PhoneFromTelegram,
	SavedAddresses,
	SavedRecipients,
	switchRecipient,
	unsaved,
	useProfile,
} from "./profile";
import {
	amount,
	type Form,
	heading,
	type Line,
	money,
	type Props,
	panel,
	total,
} from "./purchase";

/** What the store offers for this way. Undefined also until the settings load. */
export const wayOf = (store: Shop | undefined, type: "pickup" | "delivery") =>
	store?.fulfillment_options.find((o) => o.type === type);
/** Address and hours on two lines. */
export const pointText = (point?: PickupPoint | null) =>
	[point?.address, point?.hours].filter(Boolean).join("\n");
/** The current point of the store. Empty until the store saves it. */
export const pickupPoint = (store?: Shop) =>
	pointText(wayOf(store, "pickup")?.pickup_point);
/** The store can stop a way after the buyer selects it, or offer only one. */
export const delivers = (form: Form, store?: Shop) =>
	store
		? !!wayOf(store, "delivery") && (form.delivery || !wayOf(store, "pickup"))
		: form.delivery;
/** Expected fee. The server gives the final one on the last step. */
export function deliveryFee(
	form: Form,
	lines: Line[],
	store?: Shop,
): bigint | null {
	if (!delivers(form, store)) return 0n;
	const rates = wayOf(store, "delivery");
	if (!rates) return null;
	const zone = rates.zones.find((z) => z.zone === form.zone);
	const minor = rates.zones.length ? zone?.fee_minor : rates.price_minor;
	if (minor == null) return null;
	const free = BigInt(rates.free_from_minor);
	if (free > 0n && total(lines) >= free) return 0n;
	return BigInt(minor);
}

type TextKey = "name" | "phone" | "recipient" | "recipientPhone" | "address";
const label = "text-[15px]/5 font-semibold";
const control =
	"block w-full min-w-0 rounded-md border-[1.5px] border-border bg-panel px-4 text-base text-ink outline-none scroll-mb-48 placeholder:text-muted focus:border-ink focus:ring-1 focus:ring-ink aria-invalid:border-danger";

export function Checkout({ basket, slug, ru, go, store }: Props) {
	const { lines, form, profile } = basket;
	const { loading, failed, retry } = useProfile(basket, slug);
	const { refused } = basket;
	const [tried, setTried] = useState(
		!!refused.phone || !!refused.recipientPhone,
	);
	const element = useRef<HTMLFormElement>(null);
	const zones = wayOf(store, "delivery")?.zones ?? [];
	const pickup = !store || !!wayOf(store, "pickup");
	const delivered = !store || !!wayOf(store, "delivery");
	const delivery = delivers(form, store);
	const fee = deliveryFee(form, lines, store);
	/** The store gives orders in no way now, so nothing can be confirmed. */
	const closed = !!store && !pickup && !delivered;
	const needName = store?.require_name ?? true;
	const needPhone = !store || store.require_phone || (delivery && !form.other);
	const wrong: Record<TextKey | "zone", boolean> = {
		name: needName && !form.name.trim(),
		phone: form.phone.trim()
			? !validPhone(form.phone) || form.phone === refused.phone
			: needPhone,
		recipient: form.other && !form.recipient.trim(),
		recipientPhone:
			form.other &&
			(!validPhone(form.recipientPhone) ||
				form.recipientPhone === refused.recipientPhone),
		zone:
			delivery && zones.length > 0 && !zones.some((z) => z.zone === form.zone),
		address: delivery && !form.address.trim(),
	};
	function change(patch: Partial<Form>) {
		basket.setChecked(false);
		basket.setForm({ ...form, ...patch });
	}
	const error = (id: string, text: string) => (
		<span id={id + "-error"} role="alert" className="text-sm text-danger">
			{text}
		</span>
	);
	function field(
		key: TextKey,
		text: string,
		{ tel = false, optional = false, complete = "off", placeholder = "" } = {},
	) {
		const bad = tried && wrong[key];
		return (
			<div className="grid gap-1.5">
				<label htmlFor={key} className={label}>
					{text}
					{optional && (
						<span className="font-normal text-muted">
							{ru ? " (необязательно)" : " (ixtiyoriy)"}
						</span>
					)}
				</label>
				<input
					id={key}
					type={tel ? "tel" : "text"}
					autoComplete={complete}
					placeholder={tel ? "+998 90 123 45 67" : placeholder}
					maxLength={tel ? 21 : 220}
					required={!optional}
					aria-invalid={bad}
					aria-describedby={bad ? key + "-error" : undefined}
					className={control + " h-13"}
					value={form[key]}
					onChange={(e) => change({ [key]: e.target.value })}
					onBlur={() => basket.setForm(bindPin)}
				/>
				{bad &&
					error(
						key,
						tel
							? phoneError(form[key], ru) || wrongPhone(ru)
							: key === "address"
								? ru
									? "Укажите адрес."
									: "Manzilni yozing."
								: ru
									? "Укажите имя."
									: "Ismni yozing.",
					)}
			</div>
		);
	}
	const tick = (
		text: string,
		checked: boolean,
		onChange: (checked: boolean) => void,
	) => (
		<label className="flex min-h-(--size-tap) cursor-pointer items-center gap-3 font-medium">
			<input
				type="checkbox"
				className="peer sr-only"
				checked={checked}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span
				aria-hidden="true"
				className="grid size-6.5 shrink-0 place-items-center rounded-[8px] border-2 border-border text-transparent peer-checked:border-accent peer-checked:bg-accent peer-checked:text-on-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
			>
				<Check size={16} strokeWidth={3.5} />
			</span>
			{text}
		</label>
	);
	const way = (value: boolean, icon: ReactNode, text: string) => (
		<button
			type="button"
			aria-pressed={delivery === value}
			className="flex min-h-26 cursor-pointer flex-col justify-between gap-3.5 rounded-[18px] bg-panel-sunken p-3.5 text-start font-semibold motion-safe:transition-[background-color,color,scale] motion-safe:duration-200 motion-safe:active:scale-96 aria-pressed:bg-accent aria-pressed:text-on-accent"
			onClick={() => change({ delivery: value })}
		>
			{icon}
			{text}
		</button>
	);
	return (
		<form
			ref={element}
			id="checkout"
			noValidate
			className="grid gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				if (Object.values(wrong).some(Boolean)) {
					setTried(true);
					// The marks appear with the next render.
					requestAnimationFrame(() => {
						const first = element.current?.querySelector<HTMLElement>(
							"[aria-invalid=true]",
						);
						first?.scrollIntoView({ block: "center" });
						(first?.querySelector("input") ?? first)?.focus({
							preventScroll: true,
						});
					});
					return;
				}
				basket.setForm(bindPin({ ...form, delivery }));
				basket.setChecked(true);
				go("/confirm");
			}}
		>
			{store?.open === false && (
				<p
					role="alert"
					className="m-0 rounded-md bg-warning-soft px-4 py-3.5 font-medium text-warning"
				>
					{store.state && store.state !== "live"
						? closedText(store, ru)
						: ru
							? "Магазин сейчас закрыт. Данные можно заполнить, а заказ отправить, когда магазин откроется."
							: "Do‘kon hozir yopiq. Ma’lumotni to‘ldirib qo‘ysangiz bo‘ladi, buyurtma do‘kon ochilganda yuboriladi."}
				</p>
			)}
			{store?.sales_path === "quote" && (
				<p
					role="alert"
					className="m-0 rounded-md bg-warning-soft px-4 py-3.5 font-medium text-warning"
				>
					{problemText({ code: "QUOTE_REQUIRED", status: 409 }, ru)}
				</p>
			)}
			{closed && store.sales_path !== "quote" && (
				<p
					role="alert"
					className="m-0 rounded-md bg-warning-soft px-4 py-3.5 font-medium text-warning"
				>
					{ru
						? "Магазин сейчас не выдаёт и не доставляет заказы. Корзина сохранится."
						: "Do‘kon hozir buyurtmani topshirmaydi va yetkazmaydi. Savatcha saqlanib turadi."}
				</p>
			)}
			<section className={panel + " gap-3.5"}>
				<h2 className={heading}>{ru ? "Контактные данные" : "Kontakt"}</h2>
				{loading && (
					<output className="text-sm text-muted">
						{ru ? "Загружаем ваши данные…" : "Ma’lumotlaringiz yuklanmoqda…"}
					</output>
				)}
				{failed && (
					<p role="alert" className="m-0 text-sm text-muted">
						{ru
							? "Ваши данные не загрузились. Введите их вручную или "
							: "Ma’lumotlaringiz yuklanmadi. Qo‘lda yozing yoki "}
						<button
							type="button"
							className="cursor-pointer font-semibold text-ink underline underline-offset-3"
							onClick={retry}
						>
							{ru ? "повторите" : "qayta urining"}
						</button>
						.
					</p>
				)}
				{field("name", ru ? "Ваше имя" : "Ismingiz", {
					complete: "name",
					optional: !needName,
				})}
				{profile?.username && (
					<p className="m-0 -mt-2 truncate text-sm text-muted">
						Telegram: @{profile.username}
					</p>
				)}
				{field("phone", ru ? "Телефон" : "Telefon", {
					tel: true,
					complete: "tel",
					optional: !needPhone,
				})}
				{confirmed(form, profile) && (
					<p className="m-0 -mt-2 text-sm text-muted">
						{ru
							? "Номер подтверждён Telegram."
							: "Raqamni Telegram tasdiqlagan."}
					</p>
				)}
				<PhoneFromTelegram basket={basket} slug={slug} ru={ru} />
				{tick(
					ru ? "Заказ получит другой человек" : "Boshqa odam qabul qiladi",
					form.other,
					(other) => change(switchRecipient(form, other, profile)),
				)}
				{form.other && profile && (
					<SavedRecipients
						form={form}
						profile={profile}
						ru={ru}
						onPick={change}
					/>
				)}
				{form.other && (
					<>
						{field(
							"recipient",
							ru ? "Имя получателя" : "Qabul qiluvchining ismi",
						)}
						{field(
							"recipientPhone",
							ru ? "Телефон получателя" : "Qabul qiluvchining telefoni",
							{ tel: true },
						)}
					</>
				)}
			</section>
			<section className={panel + " gap-3.5"} hidden={!pickup && !delivered}>
				<h2 className={heading}>
					{ru ? "Как вы получите заказ?" : "Qanday olasiz?"}
				</h2>
				<div className="grid grid-cols-2 gap-2.5">
					{pickup &&
						way(
							false,
							<Store aria-hidden="true" size={26} strokeWidth={1.75} />,
							ru ? "Самовывоз" : "Olib ketish",
						)}
					{delivered &&
						way(
							true,
							<Truck aria-hidden="true" size={26} strokeWidth={1.75} />,
							ru ? "Доставка" : "Yetkazish",
						)}
				</div>
				{!pickup && (
					<p className="m-0 text-[15px]/5.5 text-muted">
						{ru
							? "Магазин только доставляет заказы. Забрать заказ самостоятельно нельзя."
							: "Do‘kon buyurtmani faqat yetkazib beradi. O‘zingiz olib keta olmaysiz."}
					</p>
				)}
				{!delivered && (
					<p className="m-0 text-[15px]/5.5 text-muted">
						{ru
							? "Магазин сейчас не доставляет заказы. Забрать заказ нужно самостоятельно."
							: "Do‘kon hozir yetkazib bermaydi. Buyurtmani o‘zingiz olib ketasiz."}
					</p>
				)}
				{!delivery && pickupPoint(store) && (
					<div>
						<div className={label}>
							{ru ? "Где и когда забрать" : "Qayerdan va qachon olasiz"}
						</div>
						<p className="m-0 mt-1 text-[15px]/5.5 wrap-anywhere whitespace-pre-line text-muted">
							{pickupPoint(store)}
						</p>
					</div>
				)}
				{delivery && !form.other && profile && (
					<SavedAddresses
						form={form}
						profile={profile}
						ru={ru}
						onPick={change}
					/>
				)}
				{delivery && zones.length > 0 && (
					<div
						role="radiogroup"
						aria-labelledby="zone"
						aria-required="true"
						aria-invalid={tried && wrong.zone}
						aria-describedby={tried && wrong.zone ? "zone-error" : undefined}
						className="grid gap-1"
					>
						<span id="zone" className={label}>
							{ru ? "Зона доставки" : "Yetkazish hududi"}
						</span>
						{zones.map((z) => (
							<label
								key={z.zone}
								className="flex min-h-13 cursor-pointer items-center gap-3 border-b border-divider py-2"
							>
								<input
									type="radio"
									name="zone"
									value={z.zone}
									checked={form.zone === z.zone}
									className="peer sr-only"
									onChange={() => change({ zone: z.zone })}
								/>
								<span
									aria-hidden="true"
									className="size-6 shrink-0 rounded-full border-2 border-border peer-checked:border-8 peer-checked:border-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus motion-safe:transition-[border-width] motion-safe:duration-200"
								/>
								<span className="min-w-0 flex-1">{z.zone}</span>
								<span className={amount + " font-semibold"}>
									{money(BigInt(z.fee_minor), ru)}
								</span>
							</label>
						))}
						{tried &&
							wrong.zone &&
							error(
								"zone",
								ru ? "Выберите зону доставки." : "Hududni tanlang.",
							)}
					</div>
				)}
				{delivery &&
					field("address", ru ? "Адрес доставки" : "Yetkazish manzili", {
						complete: "street-address",
						placeholder: ru
							? "Улица, дом, квартира, ориентир"
							: "Ko‘cha, uy, xonadon, mo‘ljal",
					})}
				{delivery && (
					<DeliveryPin
						form={form}
						profile={profile}
						ru={ru}
						onChange={change}
					/>
				)}
			</section>
			{store?.comment && (
				<section className={panel + " gap-2"}>
					<div className="flex justify-between gap-4">
						<label htmlFor="comment" className={label}>
							{ru ? "Комментарий к заказу" : "Buyurtmaga izoh"}
						</label>
						<span className="text-sm text-muted tabular-nums">
							{form.comment.length} / 300
						</span>
					</div>
					<textarea
						id="comment"
						rows={3}
						maxLength={300}
						placeholder={
							ru
								? "Например, позвоните заранее"
								: "Masalan, qo‘ng‘iroq qilib keling"
						}
						className={control + " resize-none py-3"}
						value={form.comment}
						onChange={(e) => change({ comment: e.target.value })}
					/>
				</section>
			)}
			{canOrder &&
				!store?.test &&
				!loading &&
				unsaved(form, delivery, profile) && (
					<section className={panel + " gap-1"}>
						{tick(
							ru
								? "Сохранить для следующего заказа"
								: "Keyingi buyurtma uchun saqlash",
							form.save,
							(save) => change({ save }),
						)}
						<p className="m-0 text-sm text-muted">
							{ru
								? `${delivery ? "Имя, телефон, адрес и точка на карте" : "Имя и телефон"} сохранятся только в этом магазине. Их можно удалить.`
								: `${delivery ? "Ism, telefon, manzil va xaritadagi nuqta" : "Ism va telefon"} faqat shu do‘konda saqlanadi. Ularni o‘chirish mumkin.`}
						</p>
					</section>
				)}
			{canOrder && !store?.test && (
				<Forget basket={basket} slug={slug} ru={ru} />
			)}
			<p className="m-0 px-1 text-[15px]/5.5 text-muted">
				{canOrder
					? ru
						? "Способ оплаты и сумму вы увидите на следующем шаге."
						: "To‘lov usuli va aniq summa keyingi bosqichda ko‘rinadi."
					: ru
						? "В черновике оплата не производится."
						: "Qoralama uchun to‘lov olinmaydi."}
			</p>
			<BottomBar>
				<Action type="submit" form="checkout" disabled={closed}>
					<span>
						{ru ? "Продолжить" : "Davom etish"} ·{" "}
						<span className={amount}>
							{fee === null
								? ru
									? "Выберите зону доставки"
									: "Hududni tanlang"
								: money(total(lines) + fee, ru)}
						</span>
					</span>
				</Action>
			</BottomBar>
		</form>
	);
}
