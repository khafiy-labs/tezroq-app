// Thin, typed layer over Telegram's Mini App API (window.Telegram.WebApp).
// Every function is a no-op outside Telegram, so the same screens work in a browser.
import { useEffect, useRef, useState } from "react";
import type { Scheme } from "./store-theme";

type Handler = () => void;
type Inset = { top: number; bottom: number; left: number; right: number };
type Button = {
	show(): void;
	hide(): void;
	onClick(handler: Handler): void;
	offClick(handler: Handler): void;
};
type BottomButton = Button & {
	setParams(params: {
		text?: string;
		color?: string;
		text_color?: string;
		is_active?: boolean;
		is_visible?: boolean;
	}): void;
	showProgress(leaveActive?: boolean): void;
	hideProgress(): void;
};
type Event =
	| "activated"
	| "themeChanged"
	| "safeAreaChanged"
	| "contentSafeAreaChanged"
	| "viewportChanged";
export type WebApp = {
	initData?: string;
	/** Not verified by the server. Never use it as proof of identity. */
	initDataUnsafe?: { user?: { id?: number } };
	platform?: string;
	colorScheme?: Scheme;
	safeAreaInset?: Inset;
	contentSafeAreaInset?: Inset;
	ready(): void;
	expand(): void;
	/** Opens a t.me link inside Telegram. */
	openTelegramLink?(url: string): void;
	isVersionAtLeast?(version: string): boolean;
	/** Asks the user to share the own phone with the bot. Bot API 6.9. */
	requestContact?(done: (shared: boolean) => void): void;
	/** Bot API 8.0. */
	LocationManager?: {
		isInited: boolean;
		isLocationAvailable: boolean;
		isAccessRequested: boolean;
		isAccessGranted: boolean;
		init(done?: () => void): void;
		/** Null means that the access was refused. */
		getLocation(
			done: (
				data: {
					latitude: number;
					longitude: number;
					horizontal_accuracy?: number | null;
				} | null,
			) => void,
		): void;
		/** Only after a tap of the user. */
		openSettings(): void;
	};
	setHeaderColor?(color: string): void;
	setBackgroundColor?(color: string): void;
	setBottomBarColor?(color: string): void;
	disableVerticalSwipes?(): void;
	enableClosingConfirmation?(): void;
	disableClosingConfirmation?(): void;
	onEvent(event: Event, handler: Handler): void;
	offEvent(event: Event, handler: Handler): void;
	BackButton: Button;
	MainButton: BottomButton;
	SettingsButton?: Button;
	HapticFeedback?: {
		impactOccurred(
			style: "light" | "medium" | "heavy" | "rigid" | "soft",
		): void;
		notificationOccurred(type: "error" | "success" | "warning"): void;
		selectionChanged(): void;
	};
};

/** The Telegram WebApp object, or undefined in an ordinary browser. */
export function webApp(): WebApp | undefined {
	const app = (globalThis as { Telegram?: { WebApp?: WebApp } }).Telegram
		?.WebApp;
	// telegram-web-app.js also creates WebApp in an ordinary browser, with platform
	// "unknown" and empty initData; only a Mini App launched by Telegram has either.
	const launched =
		!!app && (!!app.initData || (!!app.platform && app.platform !== "unknown"));
	return launched ? app : undefined;
}
export function isTelegram() {
	return webApp() !== undefined;
}
/** True for an address that Telegram or a link of a store opened for a buyer. */
export function isBuyerLink({
	search,
	hash,
}: Pick<Location, "search" | "hash">) {
	const params = new URLSearchParams(search);
	const fragment = new URLSearchParams(hash.replace(/^#/, ""));
	return (
		["bot", "startapp", "tgWebAppStartParam"].some((key) => params.has(key)) ||
		["tgWebAppData", "tgWebAppStartParam"].some((key) => fragment.has(key))
	);
}

/** True when this Telegram app can ask the user for the phone. */
export function sharesContact() {
	const app = webApp();
	return !!app?.requestContact && app.isVersionAtLeast?.("6.9") === true;
}
/** Shows the native question. False means that the user refused or it did not open. */
export function requestContact() {
	return new Promise<boolean>((resolve) => {
		try {
			const app = webApp();
			if (app?.requestContact) app.requestContact(resolve);
			else resolve(false);
		} catch {
			// Telegram throws while another question is open.
			resolve(false);
		}
	});
}

/** Reads a token as a #rrggbb colour, which is what Telegram's colour setters accept. */
function token(name: string) {
	const value = getComputedStyle(document.documentElement)
		.getPropertyValue(`--${name}`)
		.trim();
	return /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
}

function applyScheme(app: WebApp) {
	const root = document.documentElement;
	root.dataset.theme = app.colorScheme === "dark" ? "dark" : "light";
	const canvas = token("canvas");
	const panel = token("panel");
	if (canvas) {
		app.setHeaderColor?.(canvas);
		app.setBackgroundColor?.(canvas);
	}
	if (panel) app.setBottomBarColor?.(panel);
}

function applyInsets(app: WebApp) {
	const root = document.documentElement.style;
	for (const side of ["top", "bottom", "left", "right"] as const) {
		const total =
			(app.safeAreaInset?.[side] ?? 0) +
			(app.contentSafeAreaInset?.[side] ?? 0);
		root.setProperty(`--tg-safe-${side}`, `${total}px`);
	}
}

/**
 * Starts the Mini App: tells Telegram it is ready, expands it, follows the
 * Telegram light/dark scheme and keeps --tg-safe-{top,bottom,left,right}
 * up to date. Returns a cleanup function.
 */
export function startTelegram(onScheme?: (scheme: Scheme) => void) {
	const app = webApp();
	if (!app) return () => {};
	const scheme = () => {
		applyScheme(app);
		onScheme?.(app.colorScheme === "dark" ? "dark" : "light");
	};
	const insets = () => applyInsets(app);
	scheme();
	insets();
	app.disableVerticalSwipes?.();
	app.onEvent("themeChanged", scheme);
	app.onEvent("safeAreaChanged", insets);
	app.onEvent("contentSafeAreaChanged", insets);
	app.ready();
	app.expand();
	return () => {
		app.offEvent("themeChanged", scheme);
		app.offEvent("safeAreaChanged", insets);
		app.offEvent("contentSafeAreaChanged", insets);
	};
}

/**
 * Calls `read` when the user comes back to the page: from another tab or app,
 * from the minimized Mini App or after a lost connection. Returns a cleanup
 * function.
 */
export function onReturn(read: Handler) {
	const visible = () => {
		if (document.visibilityState === "visible") read();
	};
	const app = webApp();
	window.addEventListener("online", read);
	document.addEventListener("visibilitychange", visible);
	app?.onEvent("activated", read);
	return () => {
		window.removeEventListener("online", read);
		document.removeEventListener("visibilitychange", visible);
		app?.offEvent("activated", read);
	};
}

/** Latest callback in a ref, so Telegram handlers never go stale. */
function useLatest<T>(value: T) {
	const ref = useRef(value);
	ref.current = value;
	return ref;
}

/** Handlers of the back button. Only the newest one gets the click. */
const backs: Handler[] = [];
/** Shows Telegram's back button while `visible`; it calls `onBack`. */
export function useBackButton(visible: boolean, onBack: () => void) {
	const latest = useLatest(onBack);
	useEffect(() => {
		const button = webApp()?.BackButton;
		if (!button) return;
		if (!visible) {
			if (!backs.length) button.hide();
			return;
		}
		const click = () => {
			if (backs.at(-1) === click) latest.current();
		};
		backs.push(click);
		button.onClick(click);
		button.show();
		return () => {
			backs.splice(backs.indexOf(click), 1);
			button.offClick(click);
			if (!backs.length) button.hide();
		};
	}, [visible, latest]);
}

/** Shows Telegram's Settings item in the Mini App menu; it calls `onOpen`. */
export function useSettingsButton(onOpen: () => void, visible = true) {
	const latest = useLatest(onOpen);
	useEffect(() => {
		const button = webApp()?.SettingsButton;
		if (!button) return;
		if (!visible) {
			button.hide();
			return;
		}
		const click = () => latest.current();
		button.onClick(click);
		button.show();
		return () => {
			button.offClick(click);
			button.hide();
		};
	}, [latest, visible]);
}

/**
 * Drives Telegram's main bottom button in accent colours. While `busy` it
 * shows progress and ignores taps, so an order is never sent twice.
 * Returns true when the Telegram button is used (render no in-page button then).
 */
export function useMainButton({
	text,
	visible = true,
	enabled = true,
	busy = false,
	onClick,
}: {
	text: string;
	visible?: boolean;
	enabled?: boolean;
	busy?: boolean;
	onClick: () => void;
}) {
	const latest = useLatest({ onClick, busy });
	const [active] = useState(isTelegram);
	useEffect(() => {
		const button = webApp()?.MainButton;
		if (!button) return;
		const click = () => {
			if (!latest.current.busy) latest.current.onClick();
		};
		button.onClick(click);
		return () => {
			button.offClick(click);
			button.hide();
		};
	}, [latest]);
	useEffect(() => {
		const button = webApp()?.MainButton;
		if (!button) return;
		button.setParams({
			text,
			color: token("accent"),
			text_color: token("on-accent"),
			is_active: enabled && !busy,
			is_visible: visible,
		});
		if (busy) button.showProgress(false);
		else button.hideProgress();
	}, [text, visible, enabled, busy]);
	return active;
}

/** Asks Telegram to confirm before closing while `enabled` (e.g. a non-empty cart). */
export function useClosingConfirmation(enabled: boolean) {
	useEffect(() => {
		const app = webApp();
		if (!app) return;
		if (enabled) app.enableClosingConfirmation?.();
		else app.disableClosingConfirmation?.();
		return () => app.disableClosingConfirmation?.();
	}, [enabled]);
}

/** Light haptic feedback; silent outside Telegram. */
export const haptic = {
	tap: () => webApp()?.HapticFeedback?.impactOccurred("light"),
	select: () => webApp()?.HapticFeedback?.selectionChanged(),
	success: () => webApp()?.HapticFeedback?.notificationOccurred("success"),
	error: () => webApp()?.HapticFeedback?.notificationOccurred("error"),
};
