import { confirmedPin, type Pin, useMap } from "@tezroq/ui/geo";
import { MapPicker } from "@tezroq/ui/map-picker";
import { Action } from "@tezroq/ui/storefront";
import { useState } from "react";
import type { Place, Profile } from "./profile";
import type { Form } from "./purchase";

/**
 * A confirmed point with the address that it was confirmed for. An empty text
 * means that the buyer had not typed the address yet.
 */
export type AddressPin = Pin & { address: string; zone: string };

/** False when the buyer changed the address after the point. More details at the end are fine. */
export function pinFits(form: Form) {
	const { pin } = form;
	if (!pin) return false;
	const text = form.address.trim();
	const rest = text.startsWith(pin.address)
		? text.slice(pin.address.length)
		: undefined;
	return (
		(!pin.address || (rest !== undefined && !/^[\p{L}\p{N}]/u.test(rest))) &&
		(!pin.zone || pin.zone === form.zone)
	);
}
/** Ties the point to the address that the buyer typed after it. */
export function bindPin(form: Form): Form {
	const { pin } = form;
	if (!pin || (pin.address && pin.zone)) return form;
	return {
		...form,
		pin: {
			...pin,
			address: pin.address || form.address.trim(),
			zone: pin.zone || form.zone,
		},
	};
}
/** The point for the order. Undefined leaves the address unconfirmed. */
export const orderPin = (form: Form) =>
	form.pin && pinFits(form) ? confirmedPin(form.pin) : undefined;

/** The point on the map beside the address. Nothing is chosen without a tap of the buyer. */
export function DeliveryPin({
	form,
	profile,
	ru,
	onChange,
}: {
	form: Form;
	profile?: Profile | null;
	ru: boolean;
	onChange: (patch: Partial<Form>) => void;
}) {
	const [open, setOpen] = useState(false);
	const map = useMap();
	const own = form.other
		? (profile?.recipients.filter((r) => r.name === form.recipient.trim()) ??
			[])
		: (profile?.addresses ?? []);
	const saved = own.find(
		(place: Place) =>
			place.location &&
			place.zone === form.zone &&
			place.address === form.address.trim(),
	)?.location;
	const { pin } = form;
	const fits = pinFits(form);
	const pick = (next: Pin) =>
		onChange({
			pin: { ...next, address: form.address.trim(), zone: form.zone },
		});
	if (!map && !pin && !saved) return null;
	return (
		<div className="grid gap-2">
			{pin && fits && (
				<div className="flex min-h-(--size-tap) items-center justify-between gap-3 rounded-[14px] bg-success-soft px-3.5 py-1 text-success">
					<span className="font-semibold">
						{ru ? "Точка отмечена" : "Manzil belgilandi"}
					</span>
					<button
						type="button"
						className="min-h-(--size-tap) cursor-pointer px-1 font-semibold underline underline-offset-3"
						onClick={() => onChange({ pin: null })}
					>
						{ru ? "Убрать" : "Olib tashlash"}
					</button>
				</div>
			)}
			{pin && !fits && (
				<p
					role="alert"
					className="m-0 rounded-[14px] bg-warning-soft px-3.5 py-3 text-[15px]/5.5 text-warning"
				>
					{ru
						? "Адрес изменился. Подтвердите точку на карте ещё раз, иначе она не попадёт в заказ."
						: "Manzil o‘zgardi. Nuqtani xaritada qayta tasdiqlang, aks holda u buyurtmaga qo‘shilmaydi."}
				</p>
			)}
			{!pin && saved && (
				<Action
					className="bg-panel-sunken text-ink"
					onClick={() => pick(saved)}
				>
					{ru
						? "Использовать сохранённую точку"
						: "Saqlangan nuqtani ishlatish"}
				</Action>
			)}
			{map && (
				<Action
					className="bg-panel-sunken text-ink"
					onClick={() => setOpen(true)}
				>
					{pin
						? fits
							? ru
								? "Изменить точку"
								: "Nuqtani o‘zgartirish"
							: ru
								? "Проверить на карте"
								: "Xaritada tekshirish"
						: ru
							? "Отметить на карте"
							: "Xaritada belgilash"}
				</Action>
			)}
			<MapPicker
				open={open}
				initial={fits ? pin : undefined}
				near={
					pin ?? saved ?? profile?.addresses.find((a) => a.location)?.location
				}
				ru={ru}
				onClose={() => setOpen(false)}
				onConfirm={(next) => {
					pick(next);
					setOpen(false);
				}}
			/>
		</div>
	);
}
