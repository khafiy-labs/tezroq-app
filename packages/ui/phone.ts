/**
 * The format that the server stores, or undefined for a wrong phone.
 * NormalizePhone in internal/commerce/customer/profile.go has the same rules.
 */
export function normalizePhone(text: string) {
	let phone = text.trim().replace(/[ \t\u00a0()-]/g, "");
	if (phone.startsWith("00")) phone = "+" + phone.slice(2);
	else if (phone.length === 9 && !phone.startsWith("+")) phone = "+998" + phone;
	else if (phone.length === 12 && phone.startsWith("998")) phone = "+" + phone;
	if (!/^\+[1-9]\d{7,14}$/.test(phone) || /^\+[1-9]\d{0,2}0+$/.test(phone))
		return undefined;
	return phone.startsWith("+998") && !/^\+998[1-9]\d{8}$/.test(phone)
		? undefined
		: phone;
}
export const validPhone = (text: string) => normalizePhone(text) !== undefined;

/** The reason under the phone field. Empty for a correct phone. */
export function phoneError(text: string, ru: boolean) {
	if (!text.trim())
		return ru ? "Введите номер телефона." : "Telefon raqamini yozing.";
	if (validPhone(text)) return "";
	const digits = text.replace(/\D/g, "").replace(/^(00)?998/, "");
	if (/^0+$/.test(digits))
		return ru
			? "Номер не может состоять из одних нулей."
			: "Raqam faqat nollardan iborat bo‘lmaydi.";
	return wrongPhone(ru);
}
const example = "+998 90 123 45 67".replaceAll(" ", "\u00a0");
export const wrongPhone = (ru: boolean) =>
	ru
		? `Введите номер полностью, например ${example}.`
		: `Raqamni to‘liq yozing, masalan ${example}.`;

/** A stored phone can be older than the rules, so it stays as it is. */
const normal = (phone: string) => normalizePhone(phone) ?? phone.trim();
export const samePhone = (a: string, b: string) => normal(a) === normal(b);

type Person = { name: string; phone: string };
/** Two people can share a name, so only the phone tells them apart. */
export const samePerson = (a: Person, b: Person) =>
	a.name.trim() === b.name.trim() && samePhone(a.phone, b.phone);
