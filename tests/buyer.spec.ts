import { expect, test } from "@playwright/test";
import { back, mockTelegram } from "./telegram-mock";
const id = "11111111-2222-3333-4444-555555555555";
for (const width of [360, 390, 768, 1440]) {
	test("buyer draft and price recheck " + width, async ({ page }) => {
		const origin = "https://buyer.test";
		let price = "12500000";
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.setViewportSize({ width, height: 800 });
		await page.route("**/*", (route) => {
			const url = new URL(route.request().url());
			if (url.origin !== origin) return route.abort();
			if (url.pathname.startsWith("/api/")) {
				expect(route.request().method()).toBe("GET");
				const product = {
					id,
					name: "Atlas",
					price: { amount_minor: price, currency: "UZS" },
					variants: [
						{ id: "v1", combination: ["size", "XL"], price_minor: price },
					],
				};
				return route.fulfill({
					json: url.pathname.endsWith(id) ? product : { items: [product] },
				});
			}
			return route.fulfill({
				path:
					"apps/storefront/dist" +
					(url.pathname.startsWith("/assets/") ? url.pathname : "/index.html"),
			});
		});
		const fits = async () =>
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		await page.addInitScript(mockTelegram, { scheme: "light" });
		await page.goto(origin + "/?startapp=atlas");
		await page.getByRole("link", { name: /Atlas/ }).click();
		await page.getByText("XL").click();
		await fits();
		await page.getByLabel("Ko‘paytirish").click();
		await page.getByText("Savatchaga qo‘shish").click();
		await expect(page.getByText("Savatchaga qo‘shildi")).toBeVisible();
		await fits();
		await page.getByText("Savatchani ochish").click();
		await expect(page.getByText(/250\s000/).first()).toBeVisible();
		await fits();
		await page.getByRole("button", { name: "Rasmiylashtirish" }).click();
		await page.getByLabel("Ismingiz").fill("Test");
		await page.getByLabel("Telefon").fill("+998 90 123 45 67");
		await page.getByRole("button", { name: "Yetkazish" }).click();
		await page.getByLabel("Yetkazish manzili").fill("Test manzil");
		await fits();
		price = "12900000";
		await page.getByText(/Davom etish/).click();
		await expect(page.getByRole("alert")).toContainText(/129\s000/);
		await fits();
		// The buyer stays on the last step with the new price.
		await page.getByText("Savatchani yangilash").click();
		await expect(page.getByRole("alert")).toHaveCount(0);
		await page.getByText("Qoralamani saqlash").click();
		await expect(page.getByRole("heading", { name: "Qoralama" })).toBeVisible();
		await fits();
		expect(
			await page.evaluate(() =>
				JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
			),
		).not.toContain("Test manzil");
		await back(page);
		await expect(page).toHaveURL(origin + "/history");
		await page.reload();
		await page.getByRole("button", { name: /Qoralama .*Atlas/ }).click();
		await page.getByText("Savatchaga qaytarish").click();
		await expect(page.getByText(/258\s000/).first()).toBeVisible();
		await page.goto(origin + "/cart?startapp=boshqa");
		await expect(page.getByText("Savatcha bo‘sh")).toBeVisible();
		expect(errors).toEqual([]);
	});
}
