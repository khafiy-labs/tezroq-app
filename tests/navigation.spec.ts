import { test, expect } from "@playwright/test";
import { mockTelegram, type Probe } from "./telegram-mock";

for (const width of [360, 390, 768, 1440])
	test(`storefront navigation at ${width}`, async ({ page }) => {
		const origin = "https://storefront.test";
		// The real script replaces the stand-in for Telegram.
		await page.route("https://telegram.org/**", (route) =>
			route.fulfill({ contentType: "text/javascript", body: "" }),
		);
		await page.route(origin + "/**", (route) => {
			const path = new URL(route.request().url()).pathname;
			if (path.startsWith("/api/"))
				return route.fulfill({ json: { items: [] } });
			const file = path.startsWith("/assets/") ? path : "/index.html";
			return route.fulfill({ path: `apps/storefront/dist${file}` });
		});
		await page.setViewportSize({ width, height: 800 });
		await page.addInitScript(mockTelegram, { scheme: "light" });
		await page.goto(origin);
		// Without a store no page can open.
		await expect(page.getByText("Do‘kon havolasini oching")).toBeVisible();
		await expect(page.getByRole("navigation")).toBeHidden();

		await page.goto(origin + "/?startapp=atlas");
		const links = page.getByRole("navigation").getByRole("link");
		await expect(links).toHaveText(["Katalog", "Savatcha", "Buyurtmalarim"]);
		const menu = await page.getByRole("navigation").boundingBox();
		expect((menu?.y ?? 0) + (menu?.height ?? 0)).toBeLessThanOrEqual(800);
		const press = (key: string) => page.keyboard.press(key);
		await press("Tab");
		await expect(page.getByText("Asosiy mazmunga o‘tish")).toBeFocused();
		await page.evaluate(() =>
			(window as unknown as { __tg: Probe }).__tg.click("SettingsButton"),
		);
		const sheet = page.getByRole("dialog", { name: "Sozlamalar" });
		await sheet.getByRole("button", { name: "Русский" }).click();
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);

		await page.getByRole("link", { name: "Корзина" }).click();
		await expect(page).toHaveURL(origin + "/cart");
		await expect(page.getByRole("main")).toBeFocused();
		await expect(page.getByRole("heading")).toHaveText("Корзина пуста");
		await expect(page.locator('[aria-current="page"]')).toHaveText("Корзина");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.reload();
		await expect(page.locator('[aria-current="page"]')).toHaveAttribute(
			"href",
			"/cart",
		);
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await page.goto(origin + "/orders");
		await expect(page.getByRole("heading")).toHaveText("Страница не найдена");
		await expect(page.getByRole("navigation")).toHaveCount(0);
		await expect(page.locator("header, aside, footer")).toHaveCount(0);
		await page.getByRole("button", { name: "На главную" }).click();
		await expect(page).toHaveURL(origin + "/?startapp=atlas");
		await expect(page.getByRole("navigation")).toBeVisible();
	});

for (const width of [360, 390, 768, 1440]) {
	test(`admin navigation at ${width}`, async ({ page }) => {
		const origin = "https://admin.test";
		await page.route(origin + "/**", (route) => {
			const path = new URL(route.request().url()).pathname;
			const file = path.startsWith("/assets/") ? path : "/index.html";
			return route.fulfill({ path: `apps/admin/dist${file}` });
		});
		await page.setViewportSize({ width, height: 800 });
		await page.goto(origin);
		const main = page.getByRole("main");
		await expect(main).toBeVisible();
		const nav = page.getByRole("navigation");
		await expect(nav).toHaveCSS("position", width < 768 ? "fixed" : "sticky");
		const links = nav.getByRole("link");
		await expect(links).toHaveCount(width < 768 ? 5 : 11);
		if (width >= 768) {
			for (const name of ["Menyu", "Yaratish"])
				await expect(nav.getByRole("link", { name })).toBeHidden();
			// Every page fits a laptop window without a scroll.
			await page.setViewportSize({ width, height: 720 });
			const list = nav.locator("> div");
			expect(
				await list.evaluate((el) => el.scrollHeight - el.clientHeight),
			).toBe(0);
			await page.setViewportSize({ width, height: 800 });
		}
		if (width < 768) {
			for (const name of ["Menyu", "Yaratish"])
				await expect(nav.getByRole("link", { name })).toBeVisible();
			await expect(links.locator("span:last-child")).toHaveCount(5);
			const positions = await links.evaluateAll((items) =>
				items.map((item) => {
					const icon = item.querySelector("svg")?.getBoundingClientRect();
					return [
						icon?.y,
						icon?.height,
						(item.lastElementChild?.getBoundingClientRect().right ?? 0) <=
							item.getBoundingClientRect().right,
						(item.lastElementChild?.getBoundingClientRect().height ?? 0) > 8,
					];
				}),
			);
			for (const [top, height, fits, readable] of positions) {
				expect(top).toBe(positions[0][0]);
				expect(height).toBe(24);
				expect(fits).toBe(true);
				expect(readable).toBe(true);
			}
		}
		await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
			"href",
			"/site.webmanifest",
		);
		const language = page.getByRole("button", { name: "Русский" });
		await expect(language).toBeVisible();
		await expect(language).toHaveText("RU");
		// The language button replaces the select and its separate chevron.
		await expect(page.locator("header svg[aria-hidden=true]")).toHaveCount(3);
		const globe = language.locator("svg[aria-hidden=true]");
		await expect(globe).toHaveCount(1);
		if (width < 640) await expect(globe).toBeHidden();
		else await expect(globe).toBeVisible();
		await expect(nav.locator("a svg.lucide")).toHaveCount(13);
		const press = (key: string) => page.keyboard.press(key);
		await press("Tab");
		await expect(page.getByText("Asosiy mazmunga o‘tish")).toBeFocused();
		await press("Tab");
		// On wide screens the menu button is next to the logo, before the language.
		if (width >= 768) {
			await expect(
				page.getByRole("button", { name: "Menyuni ixchamlash" }),
			).toBeFocused();
			await press("Tab");
		}
		await expect(language).toBeFocused();
		await press("Space");
		await expect(page.getByRole("button", { name: "O‘zbekcha" })).toHaveText(
			"UZ",
		);
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await press("Tab");
		const light = await main.evaluate(
			(el) => getComputedStyle(el).backgroundColor,
		);
		await press("Space");
		await expect(main).not.toHaveCSS("background-color", light);
		await press("Tab");
		await press("Tab");
		await press("Enter");
		await expect(page).toHaveURL(origin + "/orders");
		await expect(main).toBeFocused();
		await expect(page.getByRole("heading")).toHaveText("Заказы");
		await expect(page.locator('[aria-current="page"]')).toHaveText("Заказы");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.reload();
		await expect(page.locator('[aria-current="page"]')).toHaveAttribute(
			"href",
			"/orders",
		);
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		await page.goto(origin + "/cart");
		await expect(page.getByRole("heading")).toHaveText("Страница не найдена");
		await expect(page.getByRole("navigation")).toHaveCount(0);
		await expect(page.locator("header, aside, footer")).toHaveCount(0);
		await page.getByRole("button", { name: "На главную" }).click();
		await expect(page).toHaveURL(origin + "/");
	});
}
