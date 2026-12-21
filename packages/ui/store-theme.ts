// Derives a readable accent set from a store's brand colour (#RRGGBB).
// Only accent tokens change; every other token comes from the design system.

export type Scheme = "light" | "dark";
export type StoreTheme = {
	accent: string;
	"accent-hover": string;
	"accent-active": string;
	"on-accent": string;
	link: string;
	"accent-soft": string;
	focus: string;
	/** True when the store colour had to be darkened or lightened for contrast. */
	adjusted: boolean;
};

const panel: Record<Scheme, string> = { light: "#ffffff", dark: "#14261d" };
const inks = ["#ffffff", "#002514"];

function rgb(hex: string) {
	if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error("Expected #RRGGBB");
	return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}
function toHex(channels: number[]) {
	return `#${channels.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}
function mix(a: string, b: string, amount: number) {
	const [x, y] = [rgb(a), rgb(b)];
	return toHex(x.map((c, i) => c + (y[i] - c) * amount));
}
function luminance(hex: string) {
	const [r, g, b] = rgb(hex).map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}
function bestInk(fill: string) {
	return inks.reduce((best, ink) =>
		contrast(ink, fill) > contrast(best, fill) ? ink : best,
	);
}
/** Moves a colour away from the panel until the check passes (at most fully black or white). */
function until(color: string, scheme: Scheme, ok: (c: string) => boolean) {
	const target = scheme === "light" ? "#000000" : "#ffffff";
	let c = color.toLowerCase();
	for (let step = 1; !ok(c) && step <= 25; step++)
		c = mix(color, target, step / 25);
	return c;
}

export function storeTheme(color: string, scheme: Scheme): StoreTheme {
	const ground = panel[scheme];
	const original = color.toLowerCase();
	const readable = (fill: string) =>
		contrast(fill, ground) >= 3 && contrast(bestInk(fill), fill) >= 4.5;
	const accent = until(original, scheme, readable);
	const onAccent = bestInk(accent);
	// Hover and pressed states move away from the text colour, so contrast only grows.
	const away = onAccent === "#ffffff" ? "#000000" : "#ffffff";
	const hover = mix(accent, away, 0.12);
	const active = mix(accent, away, 0.24);
	const link = until(accent, scheme, (c) => contrast(c, ground) >= 4.5);
	let share = scheme === "light" ? 0.88 : 0.76;
	let soft = mix(accent, ground, share);
	while (contrast(link, soft) < 4.5 && share < 1) {
		share = Math.min(1, share + 0.02);
		soft = mix(accent, ground, share);
	}
	return {
		accent,
		"accent-hover": hover,
		"accent-active": active,
		"on-accent": onAccent,
		link,
		"accent-soft": soft,
		focus: link,
		adjusted: accent !== original,
	};
}

/** Applies a store colour to an element (usually <html>) for the given scheme. */
export function applyStoreTheme(
	root: HTMLElement,
	color: string | undefined,
	scheme: Scheme,
) {
	root.dataset.theme = scheme;
	const names = [
		"accent",
		"accent-hover",
		"accent-active",
		"on-accent",
		"link",
		"accent-soft",
		"focus",
	] as const;
	if (!color) {
		for (const name of names) root.style.removeProperty(`--${name}`);
		return;
	}
	const theme = storeTheme(color, scheme);
	for (const name of names) root.style.setProperty(`--${name}`, theme[name]);
}

type TelegramWebApp = {
	colorScheme?: Scheme;
	onEvent?: (event: "themeChanged", handler: () => void) => void;
	offEvent?: (event: "themeChanged", handler: () => void) => void;
};
function webApp(): TelegramWebApp | undefined {
	return (globalThis as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram
		?.WebApp;
}
/** Telegram's light/dark scheme; "light" outside Telegram. */
export function telegramScheme(): Scheme {
	return webApp()?.colorScheme === "dark" ? "dark" : "light";
}
/** Calls back whenever Telegram switches theme; returns an unsubscribe function. */
export function onTelegramTheme(handler: (scheme: Scheme) => void) {
	const app = webApp();
	const listener = () => handler(telegramScheme());
	app?.onEvent?.("themeChanged", listener);
	return () => app?.offEvent?.("themeChanged", listener);
}

/** Inline style that previews a store colour inside a container. */
export function storePreviewStyle(color: string, scheme: Scheme) {
	const theme = storeTheme(color, scheme);
	const style: Record<string, string> = {
		borderTop: `6px solid ${theme.accent}`,
	};
	for (const name of [
		"accent",
		"accent-hover",
		"accent-active",
		"on-accent",
		"link",
		"accent-soft",
		"focus",
	] as const)
		style[`--${name}`] = theme[name];
	return style;
}
