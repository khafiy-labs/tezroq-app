import { Action } from "@tezroq/ui/storefront";
import type { Pin } from "@tezroq/ui/geo";
import { requestContact, sharesContact } from "@tezroq/ui/telegram";
import { useEffect, useRef, useState } from "react";
import { asError, buyerRequest, canOrder } from "./buyer";
import { type AddressPin, pinFits } from "./point";
import { problemText } from "./problems";
import type { Form, useBasket } from "./purchase";

export type Place = {
	address: string;
	zone: string;
	/** Point that the buyer confirmed and saved. An older server sends none. */
	location?: Pin | null;
};
type Recipient = Place & { name: string; phone: string };
/** What the server knows about the buyer in this store. */
export type Profile = {
	/** The buyer chose to keep the data. */
	saved: boolean;
	/** Saved name, or the display name in Telegram. */
	name: string;
	phone: string;
	phone_verified: boolean;
	username: string;
	/** Phone that the buyer just shared with the bot. */
	telegram_phone: string;
	can_request_contact: boolean;
	addresses: Place[];
	recipients: Recipient[];
};
type Basket = ReturnType<typeof useBasket>;

const path = (slug: string) => "shop/" + slug + "/me/profile";
async function read(slug: string) {
	const profile = await buyerRequest<Profile>(path(slug));
	// An older server answers something else.
	return Array.isArray(profile?.addresses) ? profile : null;
}

/** The text of a place without its point. The buyer has to choose the point. */
const typed = ({ address, zone }: Place) => ({
	address,
	zone,
	pin: null as AddressPin | null,
});
/** A place that the buyer tapped, with its point. */
const chosen = ({ address, zone, location }: Place) => ({
	address,
	zone,
	pin: location ? { ...location, address, zone } : null,
});
/** Fills only empty fields, because the buyer can type before the answer comes. */
function fill(form: Form, profile: Profile): Form {
	const [first] = profile.addresses;
	return {
		...form,
		name: form.name || profile.name,
		phone: form.phone || profile.phone || profile.telegram_phone,
		...(!form.address && !form.other && first && typed(first)),
	};
}
/** Loads the profile once for each order and fills the form. */
export function useProfile(basket: Basket, slug: string) {
	const { profile, setProfile, setForm } = basket;
	const [attempt, setAttempt] = useState(0);
	const [failed, setFailed] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the request
	useEffect(() => {
		if (!canOrder || profile !== undefined) return;
		let live = true;
		setFailed(false);
		read(slug)
			.then((found) => {
				if (!live) return;
				setProfile(found);
				if (found) setForm((form) => fill(form, found));
			})
			.catch((e) => {
				if (!live) return;
				// A server without profiles is no problem for the buyer.
				if (asError(e).status === 404) setProfile(null);
				else setFailed(true);
			});
		return () => {
			live = false;
		};
	}, [slug, profile === undefined, attempt]);
	return {
		loading: canOrder && profile === undefined && !failed,
		failed,
		retry: () => setAttempt((n) => n + 1),
	};
}

/** The format that the server stores, for comparing two phones. */
function normal(phone: string) {
	const text = phone.replace(/[\s()-]/g, "").replace(/^00/, "+");
	if (/^\d{9}$/.test(text)) return "+998" + text;
	return /^998\d{9}$/.test(text) ? "+" + text : text;
}
export const samePhone = (a: string, b: string) => normal(a) === normal(b);
const samePlace = (a: Place, b: Pick<Place, "address" | "zone">) =>
	a.address.trim() === b.address.trim() && a.zone === b.zone;

/** True when Telegram confirmed the phone in the form. */
export const confirmed = (form: Form, profile?: Profile | null) =>
	!!profile &&
	!!form.phone.trim() &&
	(samePhone(form.phone, profile.telegram_phone) ||
		(profile.phone_verified && samePhone(form.phone, profile.phone)));

/** True when the form has something that is not saved yet. */
export function unsaved(
	form: Form,
	delivery: boolean,
	profile?: Profile | null,
) {
	if (!profile?.saved) return true;
	if (form.name.trim() !== profile.name && form.name.trim()) return true;
	if (form.phone.trim() && !samePhone(form.phone, profile.phone)) return true;
	const known = form.other
		? profile.recipients.filter(
				(r) =>
					r.name === form.recipient.trim() &&
					samePhone(r.phone, form.recipientPhone),
			)
		: profile.addresses;
	if (delivery && form.address.trim())
		return !known.some(
			(place) =>
				samePlace(place, form) &&
				(!form.pin ||
					!pinFits(form) ||
					(place.location?.lat === form.pin.lat &&
						place.location.lng === form.pin.lng)),
		);
	return form.other && !known.length;
}

/** The form after the buyer turns the other recipient on or off. The address belongs to one of them. */
export function switchRecipient(
	form: Form,
	other: boolean,
	profile?: Profile | null,
): Partial<Form> {
	const own = profile?.addresses ?? [];
	const none = typed({ address: "", zone: "" });
	// The point was confirmed for the other person, so it never stays.
	if (other)
		return {
			other,
			pin: null,
			...(own.some((place) => samePlace(place, form)) && none),
		};
	const theirs = profile?.recipients.some((r) => samePlace(r, form));
	return {
		other,
		pin: null,
		...((theirs || !form.address) && typed(own[0] ?? none)),
	};
}

type Choice = { key: string; text: string; patch: Partial<Form> };
/** Saved values as buttons. The last button empties the fields for a new value. */
export function Saved({
	label,
	choices,
	fresh,
	selected,
	onPick,
}: {
	label: string;
	choices: Choice[];
	fresh: Choice;
	selected?: string;
	onPick: (patch: Partial<Form>) => void;
}) {
	if (!choices.length) return null;
	return (
		<fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
			<legend className="mb-1.5 p-0 text-[15px]/5 font-semibold">
				{label}
			</legend>
			{[...choices, fresh].map((choice) => (
				<button
					key={choice.key}
					type="button"
					aria-pressed={(selected ?? fresh.key) === choice.key}
					className="min-h-(--size-tap) max-w-full cursor-pointer truncate rounded-[14px] bg-panel-sunken px-3.5 text-start text-[15px]/5 font-medium aria-pressed:bg-accent aria-pressed:text-on-accent"
					onClick={() => onPick(choice.patch)}
				>
					{choice.text}
				</button>
			))}
		</fieldset>
	);
}
export function SavedAddresses({
	form,
	profile,
	ru,
	onPick,
}: {
	form: Form;
	profile: Profile;
	ru: boolean;
	onPick: (patch: Partial<Form>) => void;
}) {
	const key = (place: Place) => place.zone + "\n" + place.address;
	return (
		<Saved
			label={ru ? "Сохранённые адреса" : "Saqlangan manzillar"}
			choices={profile.addresses.map((place) => ({
				key: key(place),
				text: [place.zone, place.address].filter(Boolean).join(", "),
				patch: chosen(place),
			}))}
			fresh={{
				key: "new",
				text: ru ? "Новый адрес" : "Yangi manzil",
				patch: { address: "", zone: "", pin: null },
			}}
			selected={profile.addresses.filter((p) => samePlace(p, form)).map(key)[0]}
			onPick={onPick}
		/>
	);
}
export function SavedRecipients({
	form,
	profile,
	ru,
	onPick,
}: {
	form: Form;
	profile: Profile;
	ru: boolean;
	onPick: (patch: Partial<Form>) => void;
}) {
	const key = (r: Recipient) => r.phone + "\n" + r.name;
	return (
		<Saved
			label={ru ? "Сохранённые получатели" : "Saqlangan qabul qiluvchilar"}
			choices={profile.recipients.map((r) => ({
				key: key(r),
				text: r.name + ", " + r.phone,
				patch: {
					recipient: r.name,
					recipientPhone: r.phone,
					...chosen(r),
				},
			}))}
			fresh={{
				key: "new",
				text: ru ? "Другой человек" : "Yangi odam",
				patch: {
					recipient: "",
					recipientPhone: "",
					address: "",
					zone: "",
					pin: null,
				},
			}}
			selected={
				profile.recipients
					.filter(
						(r) =>
							r.name === form.recipient.trim() &&
							samePhone(r.phone, form.recipientPhone),
					)
					.map(key)[0]
			}
			onPick={onPick}
		/>
	);
}

/** Takes the phone from Telegram. The server gets it from the bot and never from this page. */
export function PhoneFromTelegram({
	basket,
	slug,
	ru,
}: {
	basket: Basket;
	slug: string;
	ru: boolean;
}) {
	const { profile, setProfile, setForm, form } = basket;
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState("");
	const live = useRef(true);
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	if (!profile?.can_request_contact || !sharesContact()) return null;
	if (form.phone.trim() && !busy) return null;
	async function take() {
		setBusy(true);
		setNote("");
		const byHand = ru
			? "Номер не получен. Введите его вручную."
			: "Raqam olinmadi. Uni qo‘lda yozing.";
		try {
			await buyerRequest("shop/" + slug + "/me/contact", { body: "{}" });
			let found = "";
			if (await requestContact())
				// Telegram sends the contact to the bot, so it comes a little later.
				for (let i = 0; i < 8 && !found && live.current; i++) {
					await new Promise((resolve) => setTimeout(resolve, i ? 1000 : 300));
					const next = await read(slug);
					found = next?.telegram_phone ?? "";
					if (next && found && live.current) {
						setProfile(next);
						basket.setChecked(false);
						setForm((old) => ({ ...old, phone: old.phone || found }));
					}
				}
			if (!found) setNote(byHand);
		} catch (e) {
			setNote(problemText(asError(e), ru));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="grid gap-1.5">
			<Action
				className="bg-panel-sunken text-ink"
				busy={busy}
				onClick={() => void take()}
			>
				{ru ? "Взять номер из Telegram" : "Raqamni Telegramdan olish"}
			</Action>
			{note && (
				<p role="alert" className="m-0 text-sm text-muted">
					{note}
				</p>
			)}
		</div>
	);
}

/** Deletes everything that the store keeps for the next order. */
export function Forget({
	basket,
	slug,
	ru,
}: {
	basket: Basket;
	slug: string;
	ru: boolean;
}) {
	const { profile, setProfile, setForm } = basket;
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [done, setDone] = useState(false);
	if (done)
		return (
			<output className="px-1 text-[15px]/5.5 text-muted">
				{ru ? "Сохранённые данные удалены." : "Saqlangan ma’lumot o‘chirildi."}
			</output>
		);
	if (!profile?.saved) return null;
	async function forget() {
		setBusy(true);
		setError("");
		try {
			await buyerRequest(path(slug), { method: "DELETE" });
			// The fields stay for this order, and nothing is kept after it.
			setForm((form) => ({ ...form, save: false }));
			setProfile(
				(old) =>
					old && {
						...old,
						saved: false,
						phone: "",
						phone_verified: false,
						telegram_phone: "",
						addresses: [],
						recipients: [],
					},
			);
			setDone(true);
		} catch (e) {
			setError(problemText(asError(e), ru));
		} finally {
			setBusy(false);
		}
	}
	const link =
		"min-h-(--size-tap) cursor-pointer px-1 text-[15px]/5.5 font-semibold underline underline-offset-3 disabled:cursor-default disabled:text-muted";
	return (
		<div className="flex flex-wrap items-center gap-x-4 px-1">
			{asking ? (
				<>
					<span className="text-[15px]/5.5">
						{ru
							? "Удалить имя, телефон и адреса из этого магазина?"
							: "Ism, telefon va manzillar shu do‘kondan o‘chirilsinmi?"}
					</span>
					<button
						type="button"
						className={link + " text-danger"}
						disabled={busy}
						onClick={() => void forget()}
					>
						{ru ? "Удалить" : "O‘chirish"}
					</button>
					<button
						type="button"
						className={link}
						disabled={busy}
						onClick={() => setAsking(false)}
					>
						{ru ? "Нет" : "Yo‘q"}
					</button>
				</>
			) : (
				<button
					type="button"
					className={link + " -ml-1 text-muted"}
					onClick={() => setAsking(true)}
				>
					{ru ? "Удалить сохранённые данные" : "Saqlangan ma’lumotni o‘chirish"}
				</button>
			)}
			{error && (
				<span role="alert" className="text-sm text-danger">
					{error}
				</span>
			)}
		</div>
	);
}
