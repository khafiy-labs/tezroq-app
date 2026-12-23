import { expect, test, type Page } from "@playwright/test";
import { mockTelegram } from "./telegram-mock";

const origin = "https://color.test";
const accent = (page: Page) =>
	page.evaluate(() => {
		const probe = document.createElement("i");
		probe.style.color = "var(--accent)";
		document.body.append(probe);
		const { color } = getComputedStyle(probe);
		probe.remove();
		return color;
	});
const neutral = "rgb(217, 221, 228)";
const blue = "rgb(31, 95, 214)";

test("no other color shows before the color of the store", async ({ page }) => {
	let release = () => {};
	let gate = Promise.resolve();
	let shop: { status: number; json: object } = {
		status: 200,
		json: { name: "Atlas", open: true, color: "#1f5fd6" },
	};
	const hold = () => {
		gate = new Promise<void>((resolve) => {
			release = resolve;
		});
	};
	await page.route("**/*", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith("/shop/atlas")) {
			await gate;
			return route.fulfill(shop);
		}
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { items: [] } });
		return route.fulfill({
			path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
		});
	});
	const menu = page.getByRole("navigation");

	hold();
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(`${origin}/?startapp=atlas`);
	await expect(menu).toBeVisible();
	expect(await accent(page)).toBe(neutral);
	release();
	await expect.poll(() => accent(page)).toBe(blue);

	// The next visit knows the color before the answer.
	hold();
	await page.reload();
	await expect(menu).toBeVisible();
	expect(await accent(page)).toBe(blue);
	// The seller removed the color.
	shop = { status: 200, json: { name: "Atlas", open: true } };
	release();
	await expect.poll(() => accent(page)).not.toBe(blue);
	expect(await accent(page)).not.toBe(neutral);

	// A failed answer must not leave the page without a color.
	await page.evaluate(() => localStorage.clear());
	shop = { status: 500, json: {} };
	await page.reload();
	await expect(menu).toBeVisible();
	await expect.poll(() => accent(page)).not.toBe(neutral);
});
