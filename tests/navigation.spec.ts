import { test, expect } from "@playwright/test";
for (const [app, link, title, missing] of [
	["admin", "/orders", "Заказы", "/cart"],
	["storefront", "/cart", "Корзина", "/orders"],
] as const) {
	for (const width of [360, 390, 768, 1440]) {
		test(`${app} navigation at ${width}`, async ({ page }) => {
			const origin = `https://${app}.test`;
			await page.route(origin + "/**", (route) => {
				const path = new URL(route.request().url()).pathname;
				const file = path.startsWith("/assets/") ? path : "/index.html";
				return route.fulfill({ path: `apps/${app}/dist${file}` });
			});
			await page.setViewportSize({ width, height: 800 });
			await page.goto(origin);
			const main = page.getByRole("main");
			await expect(main).toBeVisible();
			const nav = page.getByRole("navigation");
			await expect(nav).toHaveCSS(
				"position",
				width < 768 ? "fixed" : app === "admin" ? "sticky" : "static",
			);
			if (app === "admin") {
				const links = nav.getByRole("link");
				await expect(links).toHaveCount(width < 768 ? 5 : 10);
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
								item.lastElementChild?.getBoundingClientRect().width,
							];
						}),
					);
					for (const [top, height, labelWidth] of positions) {
						expect(top).toBe(positions[0][0]);
						expect(height).toBe(24);
						expect(labelWidth).toBe(1);
					}
				}
			}
			await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
				"href",
				"/site.webmanifest",
			);
			const language = page.getByRole("combobox", { name: "Til" });
			await expect(language).toBeVisible();
			await expect(language).toHaveCSS("padding-right", "36px");
			await expect(
				page.locator("header svg.lucide[aria-hidden=true]"),
			).toHaveCount(app === "admin" ? 4 : 3);
			await expect(nav.locator("a svg.lucide")).toHaveCount(
				app === "admin" ? 12 : 3,
			);
			const press = (key: string) => page.keyboard.press(key);
			await press("Tab");
			await expect(page.getByText("Asosiy mazmunga o‘tish")).toBeFocused();
			await press("Tab");
			// On wide screens the menu button is next to the logo, before the language.
			if (app === "admin" && width >= 768) {
				await expect(
					page.getByRole("button", { name: "Menyuni ixchamlash" }),
				).toBeFocused();
				await press("Tab");
			}
			await press("ArrowDown");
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
			await expect(page).toHaveURL(origin + link);
			await expect(main).toBeFocused();
			await expect(page.getByRole("heading")).toHaveText(title);
			await expect(page.locator('[aria-current="page"]')).toHaveText(title);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await page.reload();
			await expect(page.locator('[aria-current="page"]')).toHaveAttribute(
				"href",
				link,
			);
			await expect(page.locator("html")).toHaveAttribute("lang", "ru");
			await page.goto(origin + missing);
			await expect(page.getByRole("heading")).toHaveText(
				app === "admin" ? "Страница не найдена" : "Sahifa topilmadi",
			);
		});
	}
}
