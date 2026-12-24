import { expect, test } from "@playwright/test";
import { calls, last, mockTelegram, type Probe } from "./telegram-mock";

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
			"header #0f1013",
			"background #0f1013",
			"bottomBar #1c1e23",
			"settings.show",
		]),
	);
	expect(
		await html.evaluate((el) => el.style.getPropertyValue("--tg-safe-top")),
	).toBe("47px");
	const top = await page
		.locator("#root > div")
		.evaluate((el) => getComputedStyle(el).paddingTop);
	expect(Number.parseFloat(top)).toBeGreaterThanOrEqual(47 + 12);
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
	await sheet.getByRole("button", { name: "Русский" }).click();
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
	expect(await last(page, "header ")).toBe("header #eceef1");
	await page.screenshot({ path: test.info().outputPath("telegram-light.png") });
});

test("a product opened by link goes back to the store catalogue", async ({
	page,
}) => {
	await page.addInitScript(mockTelegram);
	const id = "11111111-2222-3333-4444-555555555555";
	await page.route(`${origin}/api/v1/shop/atlas/products/${id}`, (route) =>
		route.fulfill({ json: { id, name: "Futbolka", variants: [] } }),
	);
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await expect(page.getByText("Futbolka").first()).toBeVisible();
	await expect.poll(() => last(page, "back.")).toBe("back.show");
	await page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.click("BackButton"),
	);
	await expect(page).toHaveURL(`${origin}/?startapp=atlas`);
});

test("a browser shows only the way to Telegram", async ({ page }) => {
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
	const requests: string[] = [];
	page.on("request", (request) => {
		const { pathname } = new URL(request.url());
		if (pathname.startsWith("/api/")) requests.push(pathname);
	});
	const id = "11111111-2222-3333-4444-555555555555";
	for (const path of [
		"/",
		"/?startapp=atlas",
		`/?startapp=atlas_${id}`,
		"/cart",
		"/checkout",
		"/history",
	]) {
		await page.goto(origin + path);
		await expect(page.getByRole("heading")).toHaveText(
			"404 · Sahifa topilmadi",
		);
		await expect(page.getByRole("navigation")).toBeHidden();
	}
	await expect(page.locator("header, aside, footer, nav")).toHaveCount(0);
	await page.evaluate(() => sessionStorage.setItem("tezroq:lang", "ru"));
	await page.reload();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.getByRole("heading")).toHaveText(
		"404 · Страница не найдена",
	);
	expect(requests).toEqual([]);
	expect(errors).toEqual([]);
});
