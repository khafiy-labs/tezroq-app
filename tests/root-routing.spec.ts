import { expect, test, type Page } from "@playwright/test";
import { pickup, sells } from "./options-mock";
import { back, mockTelegram } from "./telegram-mock";

const origin = "https://root-routing.test";
const product = {
	id: "11111111-2222-3333-4444-555555555555",
	name: "Atlas",
	price: { amount_minor: "24900000", currency: "UZS" },
};

async function serve(page: Page) {
	await page.route("**/*", (route) => {
		const url = new URL(route.request().url());
		if (url.hostname === "telegram.org")
			return route.fulfill({ contentType: "text/javascript", body: "" });
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path.startsWith("/api/")) {
			if (path.endsWith("/stores"))
				return route.fulfill({
					json: {
						stores: [
							{
								store_id: "one",
								organization_id: "org",
								name: "Atlas",
								active: true,
								permissions: ["order.read"],
							},
						],
					},
				});
			if (path.endsWith("/shop/atlas"))
				return route.fulfill({
					json: { name: "Atlas", open: true, ...sells(pickup) },
				});
			if (path.endsWith("/shop-bots/77"))
				return route.fulfill({ json: { slug: "atlas" } });
			if (path.endsWith(product.id)) return route.fulfill({ json: product });
			if (path.endsWith("/products"))
				return route.fulfill({ json: { items: [product] } });
			if (path.endsWith("/dashboard"))
				return route.fulfill({
					json: {
						items: [],
						orders: true,
						finance: false,
						stock: false,
						actions: {},
						currency: "UZS",
					},
				});
			return route.fulfill({ json: { items: [], orders: [] } });
		}
		if (path.startsWith("/app/")) {
			const suffix = path.slice(4);
			return route.fulfill({
				path:
					"apps/storefront/dist-app" +
					(suffix.startsWith("/assets/") ? suffix : "/index.html"),
			});
		}
		return route.fulfill({
			path:
				"apps/admin/dist" +
				(path.startsWith("/assets/") ? path : "/index.html"),
		});
	});
}

test("seller dashboard opens at the domain root and keeps its navigation", async ({
	page,
}) => {
	await serve(page);
	await page.goto(origin);
	await expect(page.getByRole("banner")).toContainText("Atlas");
	await expect(page.getByRole("main")).toBeVisible();
	await page.getByRole("link", { name: "Buyurtmalar" }).first().click();
	await expect(page).toHaveURL(origin + "/orders");
});

test("the legacy bot address keeps its query and Telegram data fragment", async ({
	page,
}) => {
	await serve(page);
	await page.goto(
		origin + "/?bot=77&tgWebAppStartParam=atlas#tgWebAppData=fixture",
	);
	await expect(page).toHaveURL(
		origin + "/app/?bot=77&tgWebAppStartParam=atlas#tgWebAppData=fixture",
	);
	await expect(
		page.getByRole("heading", { name: "Sahifa topilmadi" }).first(),
	).toBeVisible();
});

test("Telegram storefront stays under /app/ from catalog to product and cart", async ({
	page,
}) => {
	await serve(page);
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(origin + "/?startapp=atlas");
	await expect(page).toHaveURL(origin + "/app/?startapp=atlas");
	const card = page.getByRole("link", { name: /Atlas/ });
	await expect(card).toBeVisible();
	await expect(card).toHaveAttribute(
		"href",
		"/app/?startapp=atlas_" + product.id,
	);
	await card.click();
	await expect(page).toHaveURL(origin + "/app/?startapp=atlas_" + product.id);
	await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
	// The product detail hides the tabs; the native Back button returns to the catalog.
	await back(page);
	await expect(page).toHaveURL(origin + "/app/?startapp=atlas");
	await expect(
		page.getByRole("navigation").getByRole("link", { name: "Savatcha" }),
	).toBeVisible();
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Savatcha" })
		.click();
	await expect(page).toHaveURL(origin + "/app/cart");
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Katalog" })
		.click();
	await expect(page).toHaveURL(origin + "/app/");
	await expect(card).toBeVisible();
});

test("a browser sees 404 for buyer URLs without requesting any shop data", async ({
	page,
}) => {
	await serve(page);
	const calls: string[] = [];
	page.on("request", (req) => {
		const path = new URL(req.url()).pathname;
		if (path.startsWith("/api/")) calls.push(path);
	});
	for (const path of [
		"/app/",
		"/app/?bot=77",
		"/app/?startapp=atlas",
		"/app/cart",
		"/app/checkout",
		"/app/not-a-page",
	]) {
		await page.goto(origin + path);
		await expect(
			page.getByRole("heading", { name: "Sahifa topilmadi" }),
		).toBeVisible();
		await expect(page.getByRole("navigation")).toBeHidden();
		await expect(page.locator("header, aside, footer, nav")).toHaveCount(0);
	}
	expect(calls).toEqual([]);
});
