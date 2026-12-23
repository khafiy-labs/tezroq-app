import { expect, test } from "@playwright/test";
import { mockTelegram } from "./telegram-mock";

const origin = "https://images.test";

test("a product image appears when all of it is here", async ({ page }) => {
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/*", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === "/lost.png") return route.abort();
		if (pathname === "/slow.png") {
			await gate;
			return route.fulfill({
				contentType: "image/svg+xml",
				body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"/>',
			});
		}
		if (pathname.endsWith("/products"))
			return route.fulfill({
				json: {
					items: [
						{ id: "1", name: "Atlas", image_url: "/slow.png" },
						{ id: "2", name: "Shim", image_url: "/lost.png" },
					],
				},
			});
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { name: "Atlas", open: true } });
		return route.fulfill({
			path:
				"apps/storefront/dist" +
				(pathname.startsWith("/assets/") ? pathname : "/index.html"),
		});
	});
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(`${origin}/?startapp=atlas`);
	const image = page.getByRole("link", { name: /Atlas/ }).locator("img");
	await expect(image).toHaveCSS("opacity", "0");
	release();
	await expect(image).toHaveCSS("opacity", "1");
	// A lost image leaves the placeholder, not a broken picture.
	const lost = page.getByRole("link", { name: /Shim/ });
	await expect(lost.locator("svg")).toBeVisible();
	await expect(lost.locator("img")).toHaveCount(0);
});
