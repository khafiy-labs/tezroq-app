import { test, expect } from "@playwright/test";
for (const width of [360, 390, 768, 1440]) {
	test(`product example ${width}`, async ({ page }) => {
		await page.route("https://admin.test/**", (route) => {
			const path = new URL(route.request().url()).pathname;
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		});
		await page.setViewportSize({ width, height: 800 });
		await page.goto("https://admin.test/products");
		const add = page.getByText("Qo‘shish", { exact: true });
		await add.click();
		const name = page.getByLabel("Nomi");
		await expect(name).toBeFocused();
		await name.fill("Atlas");
		await page.getByLabel("Narx").fill("125000,25");
		await page.getByLabel("Miqdor").fill("1.123456");
		await page.getByLabel("Rasm").setInputFiles({
			name: "atlas.png",
			mimeType: "image/png",
			buffer: Buffer.alloc(1),
		});
		await page.getByLabel("Variantlar (vergul bilan)").fill("S,M,S");
		await add.click();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("table")).toHaveCount(0);
		await add.click();
		await page.getByText("Tasdiqlash").click();
		const table = page.getByRole("table");
		for (const value of [
			"Atlas",
			"S, M atlas.png",
			"125000.25",
			"1.123456",
			"Qoralama",
		])
			await expect(table).toContainText(value);
		await page.getByLabel("Qidirish").fill("xyz");
		await expect(table).toHaveCount(0);
		await expect(page.getByRole("listitem")).toContainText("Atlas");
		await page.getByLabel("Variantlar", { exact: true }).uncheck();
		await expect(page.locator("output")).toHaveCount(0);
		await page.getByLabel("Tahrirlash huquqi").uncheck();
		await expect(add).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});
}
