import type { Page } from "@playwright/test";

// A stand-in for window.Telegram.WebApp that records what the app asks of Telegram.
export function mockTelegram(
	device: { platform?: string; safe?: number[]; scheme?: string } = {},
) {
	const [top = 40, bottom = 20, left = 0, right = 0] = device.safe ?? [];
	type Fn = () => void;
	const calls: string[] = [];
	const events: Record<string, Fn[]> = {};
	const button = (name: string) => {
		const clicks: Fn[] = [];
		return {
			clicks,
			show: () => calls.push(`${name}.show`),
			hide: () => calls.push(`${name}.hide`),
			onClick: (f: Fn) => clicks.push(f),
			offClick: (f: Fn) => clicks.splice(clicks.indexOf(f) >>> 0, 1),
			setParams: (p: object) =>
				calls.push(`${name}.setParams ${JSON.stringify(p)}`),
			showProgress: () => calls.push(`${name}.showProgress`),
			hideProgress: () => calls.push(`${name}.hideProgress`),
		};
	};
	const app = {
		platform: device.platform ?? "ios",
		initData: "query_id=fixture",
		initDataUnsafe: { user: { id: 7 } },
		colorScheme: device.scheme ?? "dark",
		safeAreaInset: { top, bottom, left, right },
		contentSafeAreaInset: { top: 7, bottom: 0, left: 0, right: 0 },
		ready: () => calls.push("ready"),
		expand: () => calls.push("expand"),
		disableVerticalSwipes: () => calls.push("disableVerticalSwipes"),
		setHeaderColor: (c: string) => calls.push(`header ${c}`),
		setBackgroundColor: (c: string) => calls.push(`background ${c}`),
		setBottomBarColor: (c: string) => calls.push(`bottomBar ${c}`),
		onEvent: (e: string, f: Fn) => {
			events[e] = [...(events[e] ?? []), f];
		},
		offEvent: (e: string, f: Fn) => {
			events[e] = (events[e] ?? []).filter((g) => g !== f);
		},
		BackButton: button("back"),
		MainButton: button("main"),
		SettingsButton: button("settings"),
	};
	Object.assign(window, {
		Telegram: { WebApp: app },
		__tg: {
			calls,
			emit: (e: string) => {
				for (const f of events[e] ?? []) f();
			},
			click: (name: "BackButton" | "SettingsButton") => {
				for (const f of app[name].clicks) f();
			},
		},
	});
}

export type Probe = {
	calls: string[];
	emit(e: string): void;
	click(name: "BackButton" | "SettingsButton"): void;
};
export const calls = (page: Page) =>
	page.evaluate(() => (window as unknown as { __tg: Probe }).__tg.calls);
export const last = async (page: Page, prefix: string) =>
	(await calls(page)).filter((c) => c.startsWith(prefix)).at(-1);
export const back = (page: Page) =>
	page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.click("BackButton"),
	);
