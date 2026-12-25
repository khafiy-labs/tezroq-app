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

/** Text of a money or quantity input without the spaces between digit groups. */
function digitsOf(text: string) {
	return text.trim().replace(/(\d)\s+(?=\d)/g, "$1");
}

/** Reads so‘m as typed ("189 000" or "125,50") into tiyin. Wrong text gives undefined. */
export function parseMoney(text: string) {
	const match = /^(\d{1,16})(?:[.,](\d{1,2}))?$/.exec(digitsOf(text));
	if (!match) return undefined;
	return (match[1] + (match[2] ?? "").padEnd(2, "0")).replace(/^0+(?=\d)/, "");
}

/** Reads a typed quantity ("3,5") into an API decimal ("3.5"). Wrong text gives undefined. */
export function parseQuantity(text: string) {
	const match = /^(\d{1,14})(?:[.,](\d{1,6}))?$/.exec(digitsOf(text));
	if (!match) return undefined;
	const whole = match[1].replace(/^0+(?=\d)/, "");
	const fraction = match[2]?.replace(/0+$/, "");
	return fraction ? `${whole}.${fraction}` : whole;
}

/** Text of a money input for an API amount: "18900000" → "189 000". */
export function moneyText(minor: string) {
	return formatMoney({ amount_minor: minor, currency: "UZS" }).replace(
		`${NBSP}${unit.uz}`,
		"",
	);
}

/** Groups the digits of a typed so‘m amount: "189000" → "189 000". Wrong text stays as it is. */
export function groupMoney(text: string) {
	const minor = parseMoney(text);
	return minor === undefined ? text : moneyText(minor);
}

/** File size: 2202010 → "2,1 MB". It rounds up, so a file above a limit never shows the limit. */
export function formatSize(bytes: number, locale: Locale = "uz") {
	const names = locale === "ru" ? ["КБ", "МБ"] : ["KB", "MB"];
	const megabyte = 1024 * 1024;
	if (bytes < megabyte / 10)
		return `${Math.ceil(bytes / 1024)}${NBSP}${names[0]}`;
	const tenths = Math.ceil((bytes * 10) / megabyte);
	return `${formatQuantity(`${Math.floor(tenths / 10)}.${tenths % 10}`)}${NBSP}${names[1]}`;
}

/** An order as people name it. orders.Label on the server writes the same text. */
export const orderNumber = (number: number | null | undefined, id: string) =>
	// The end of the ID appears only when the number is unknown.
	number ? `№${number}` : `#${id.slice(-8)}`;

/** The first letters of at most two words, for a store without a logo. */
export const initials = (name: string) =>
	name
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((word) => [...word][0].toUpperCase())
		.join("") || "?";

const durationMinutes = { day: 1440, hour: 60, minute: 1 } as const;
export type DurationUnit = keyof typeof durationMinutes;
export const durationUnits = Object.keys(durationMinutes) as DurationUnit[];
const uzDurations = { day: "kun", hour: "soat", minute: "daqiqa" };
const ruDurations = {
	day: { one: "день", few: "дня", many: "дней" },
	hour: { one: "час", few: "часа", many: "часов" },
	minute: { one: "минута", few: "минуты", many: "минут" },
};
const ruPlural = new Intl.PluralRules("ru");

/** The largest unit that gives a whole number: 4320 → 3 days, 90 → 90 minutes. */
export function splitDuration(minutes: number) {
	const unit =
		durationUnits.find((u) => minutes > 0 && !(minutes % durationMinutes[u])) ??
		"minute";
	return { value: minutes / durationMinutes[unit], unit };
}
export const joinDuration = (value: number, unit: DurationUnit) =>
	value * durationMinutes[unit];
/** The unit in the form that follows the number: 1 день, 2 дня, 5 дней. */
export function durationName(
	value: number,
	unit: DurationUnit,
	locale: Locale = "uz",
) {
	if (locale === "uz") return uzDurations[unit];
	const form = ruPlural.select(value);
	return ruDurations[unit][form === "one" || form === "few" ? form : "many"];
}
/** Formats whole minutes of the API: 2880 → "2 kun". */
export function formatDuration(minutes: number, locale: Locale = "uz") {
	const { value, unit } = splitDuration(minutes);
	return `${value}${NBSP}${durationName(value, unit, locale)}`;
}
