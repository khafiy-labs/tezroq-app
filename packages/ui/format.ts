export type Locale = "uz" | "ru";
export type Money = { amount_minor: string; currency: "UZS" };

const NBSP = "\u00a0";
const unit = { uz: "so‘m", ru: "сум" } as const;

function groups(digits: string) {
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

/** Formats API money (tiyin as a string) without floating point: 12500000 → "125 000 so‘m". */
export function formatMoney(money: Money, locale: Locale = "uz") {
	const raw = money.amount_minor.trim();
	if (!/^-?\d+$/.test(raw)) throw new Error("Invalid amount_minor");
	const negative = raw.startsWith("-");
	const digits = raw.replace(/^-/, "").padStart(3, "0");
	const whole = digits.slice(0, -2).replace(/^0+(?=\d)/, "");
	const fraction = digits.slice(-2);
	const sign = negative && /[1-9]/.test(digits) ? "\u2212" : "";
	const cents = fraction === "00" ? "" : `,${fraction}`;
	return `${sign}${groups(whole)}${cents}${NBSP}${unit[locale]}`;
}

/** Formats a decimal quantity string with a comma: "1.25" → "1,25". */
export function formatQuantity(value: string) {
	if (!/^\d+(\.\d{1,6})?$/.test(value)) throw new Error("Invalid quantity");
	const [whole, fraction] = value.split(".");
	const trimmed = fraction?.replace(/0+$/, "");
	return trimmed ? `${groups(whole)},${trimmed}` : groups(whole);
}
