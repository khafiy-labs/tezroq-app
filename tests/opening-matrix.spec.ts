import { expect, test } from "@playwright/test";
import { draft, heading, origin, serve } from "./opening-api";
import { overflow } from "./product-api";

const steps = [
	["store", "Do‘koningiz haqida", "О вашем магазине"],
	["product", "Birinchi mahsulot", "Первый товар"],
	["sales", "Olish va to‘lov", "Получение и оплата"],
	["telegram", "Telegram va ishga tushirish", "Telegram и запуск"],
] as const;

for (const width of [320, 360, 390, 430, 768, 1024, 1440])
	for (const ru of [false, true])
		for (const dark of [false, true])
			test(`G01 opening ${width} ${ru ? "RU" : "UZ"} ${dark ? "dark" : "light"}`, async ({
				page,
			}) => {
				test.setTimeout(60000);
				await page.setViewportSize({ width, height: 800 });
				await page.addInitScript(
					([lang, theme]) => {
						localStorage.setItem("tezroq:lang", lang);
						localStorage.setItem("tezroq:theme", theme);
					},
					[ru ? "ru" : "uz-Latn", dark ? "dark" : "light"],
				);
				await serve(page, draft("telegram"));
				for (const [step, uz, rus] of steps) {
					await page.goto(`${origin}/open/${step}`);
					await expect(heading(page)).toHaveText(ru ? rus : uz);
					await expect(page.locator("html")).toHaveAttribute(
						"data-theme",
						dark ? "dark" : "light",
					);
					await expect(
						page.getByRole("img", { name: "Selgo" }).filter({ visible: true }),
					).toHaveCount(1);
					await expect(page.locator("[aria-current=step]")).toHaveCount(1);
					expect(await overflow(page)).toBe(0);
					if (width >= 768)
						expect(
							await page
								.locator("[data-opening-content]")
								.evaluate((el) => el.scrollWidth - el.clientWidth),
						).toBe(0);
					await page.keyboard.press("Tab");
					expect(
						await page.evaluate(() => document.activeElement !== document.body),
					).toBe(true);
					await page.reload();
					await expect(heading(page)).toHaveText(ru ? rus : uz);
				}
				await page.goBack();
				await expect(heading(page)).toHaveText(
					ru ? "Получение и оплата" : "Olish va to‘lov",
				);
				await page.goto(`${origin}/orders`);
				await expect(page).toHaveURL(/\/open\/telegram$/);
			});
