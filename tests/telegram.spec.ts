import { expect, test, type Page } from "@playwright/test";

// A stand-in for window.Telegram.WebApp that records what the app asks of Telegram.
function mockTelegram() {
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
		platform: "ios",
		initData: "query_id=fixture",
		colorScheme: "dark",
		safeAreaInset: { top: 40, bottom: 20, left: 0, right: 0 },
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

type Probe = {
	calls: string[];
	emit(e: string): void;
	click(name: "BackButton" | "SettingsButton"): void;
};
const calls = (page: Page) =>
	page.evaluate(() => (window as unknown as { __tg: Probe }).__tg.calls);
const last = async (page: Page, prefix: string) =>
	(await calls(page)).filter((c) => c.startsWith(prefix)).at(-1);

const origin = "https://storefront.test";
test.beforeEach(async ({ page }) => {
	await page.route("https://telegram.org/**", (route) =>
		route.fulfill({ contentType: "text/javascript", body: "" }),
	);
	await page.route(`${origin}/**`, (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.startsWith("/api/")) return route.fulfill({ json: { items: [] } });
		return route.fulfill({
			path: `apps/storefront/dist${path.startsWith("/assets/") ? path : "/index.html"}`,
		});
	});
});

test("storefront follows Telegram: theme, safe area, back and settings", async ({
	page,
}) => {
	await page.addInitScript(mockTelegram);
	await page.setViewportSize({ width: 390, height: 800 });
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	const html = page.locator("html");
	await expect(html).toHaveAttribute("data-theme", "dark");
	await expect.poll(() => calls(page)).toContain("ready");
	expect(await calls(page)).toEqual(
		expect.arrayContaining([
			"expand",
			"disableVerticalSwipes",
			"header #15161a",
			"background #15161a",
			"bottomBar #1e2026",
			"settings.show",
		]),
	);
	expect(
		await html.evaluate((el) => el.style.getPropertyValue("--tg-safe-top")),
	).toBe("47px");
	const top = await page
		.locator("#root > div")
		.evaluate((el) => getComputedStyle(el).paddingTop);
	expect(Number.parseFloat(top)).toBeGreaterThanOrEqual(47 + 16);
	await expect(
		page.getByRole("button", { name: "Qorong‘i rejim" }),
	).toHaveCount(0);
	expect(await last(page, "back.")).not.toBe("back.show");

	await page.getByRole("link", { name: "Savatcha" }).click();
	await expect(page).toHaveURL(`${origin}/cart`);
	await expect.poll(() => last(page, "back.")).toBe("back.show");
	await page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.click("BackButton"),
	);
	await expect(page).toHaveURL(`${origin}/`);
	await expect.poll(() => last(page, "back.")).toBe("back.hide");

	await page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.click("SettingsButton"),
	);
	const sheet = page.getByRole("dialog", { name: "Sozlamalar" });
	await expect(sheet).toBeVisible();
	await sheet.getByLabel("Til").selectOption("ru");
	await expect(html).toHaveAttribute("lang", "ru");
	const translated = page.getByRole("dialog", { name: "Настройки" });
	await translated.getByRole("button", { name: "Закрыть" }).click();
	await expect(translated).toHaveCount(0);

	await page.evaluate(() => {
		const tg = window as unknown as {
			Telegram: { WebApp: { colorScheme: string } };
			__tg: Probe;
		};
		tg.Telegram.WebApp.colorScheme = "light";
		tg.__tg.emit("themeChanged");
	});
	await expect(html).toHaveAttribute("data-theme", "light");
	expect(await last(page, "header ")).toBe("header #f5f6f8");
	await page.screenshot({ path: test.info().outputPath("telegram-light.png") });
});

test("a product opened by link goes back to the store catalogue", async ({
	page,
}) => {
	await page.addInitScript(mockTelegram);
	const id = "11111111-2222-3333-4444-555555555555";
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await expect.poll(() => last(page, "back.")).toBe("back.show");
	await page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.click("BackButton"),
	);
	await expect(page).toHaveURL(`${origin}/?startapp=atlas`);
});

test("outside Telegram nothing changes", async ({ page }) => {
	// The real telegram-web-app.js also defines WebApp in a plain browser.
	await page.addInitScript(() => {
		Object.assign(window, {
			Telegram: {
				WebApp: {
					platform: "unknown",
					initData: "",
					colorScheme: "light",
					ready() {
						throw new Error("ready() called outside Telegram");
					},
				},
			},
		});
	});
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(`${origin}/?startapp=atlas`);
	await expect(
		page.getByRole("button", { name: "Qorong‘i rejim" }),
	).toBeVisible();
	await expect(page.getByLabel("Til")).toBeVisible();
	expect(errors).toEqual([]);
});
