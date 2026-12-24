import { test, expect } from "@playwright/test";
import { pickup, sells } from "./options-mock";
import { mockTelegram } from "./telegram-mock";
const origin = "https://savdo.osonroq.uz";
const id = "11111111-2222-3333-4444-555555555555";
test("links only read public products without credentials", async ({
	page,
	context,
}) => {
	await context.addCookies([
		{ name: "session", value: "fixture", url: origin },
	]);
	const calls: string[] = [];
	await page.route("**/*", async (route) => {
		const req = route.request();
		const path = new URL(req.url()).pathname;
		if (path.startsWith("/api/")) {
			calls.push(path);
			expect(req.method()).toBe("GET");
			expect(await req.headerValue("cookie")).toBeNull();
			const product = {
				id,
				name: "Atlas",
				price: { amount_minor: "24900000", currency: "UZS" },
				price_varies: true,
				image_url: "/photo.png",
				image_urls: ["/photo-full.png"],
				variants: [
					{ id: "v", combination: ["size", "XL"], price_minor: "27900000" },
					{ id: "w", combination: ["size", "M"], price_minor: "24900000" },
				],
			};
			return route.fulfill({
				json: path.endsWith(id)
					? product
					: { items: path.includes("/bahor/") ? [] : [product] },
			});
		}
		if (path.startsWith("/photo"))
			return route.fulfill({
				contentType: "image/svg+xml",
				body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"/>',
			});
		return route.fulfill({
			path:
				"apps/storefront/dist" +
				(path.startsWith("/assets/") ? path : "/index.html"),
		});
	});
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(origin + "/?startapp=../admin");
	await expect(page.getByRole("alert")).toBeVisible();
	await page.goto(origin + "/?startapp=bahor");
	await expect(page.getByText("Mahsulot yo‘q")).toBeVisible();
	await page.goto(origin + "/?tgWebAppStartParam=atlas-chilonzor");
	const card = page.getByRole("link", { name: /Atlas/ });
	await expect(card).toContainText(/249\s000\sso‘m dan/);
	await expect(card.locator("img")).toHaveAttribute("src", "/photo.png");
	const search = page.getByRole("searchbox", { name: "Mahsulot qidirish" });
	await search.fill("shim");
	await expect(card).toHaveCount(0);
	await expect(page.getByText("Mahsulot topilmadi")).toBeVisible();
	await search.fill("ATLAS");
	await card.click();
	await expect(page.getByText("XL")).toBeVisible();
	await expect(page.getByRole("img", { name: "Atlas" })).toHaveAttribute(
		"src",
		"/photo-full.png",
	);
	await expect(page.getByRole("status")).toHaveText(/249\s000\sso‘m dan/);
	await page.getByText("XL").click();
	await expect(page.getByRole("status")).toHaveText(/^279\s000\sso‘m$/);
	await page.goto(
		origin + "/?tgWebAppStartParam=atlas-chilonzor_" + id + "&role=owner",
	);
	await expect(page.getByText("XL")).toBeVisible();
	const path = "/api/v1/shop/atlas-chilonzor/products";
	const shop = "/api/v1/shop/atlas-chilonzor";
	const listed = (call: string) => call.endsWith("/categories");
	expect(calls.filter(listed)).toEqual([
		"/api/v1/shop/bahor/categories",
		shop + "/categories",
	]);
	expect(
		calls.filter((call) => !call.includes("/products") && !listed(call)),
	).toEqual(["/api/v1/shop/bahor", shop, shop]);
	expect(calls.filter((call) => call.includes("/products"))).toEqual([
		"/api/v1/shop/bahor/products",
		path,
		path + "/" + id,
		path + "/" + id,
	]);
});

for (const layout of ["grid", "list"])
	test(
		"the store settings change the catalogue: " + layout,
		async ({ page }) => {
			await page.setViewportSize({ width: 360, height: 800 });
			await page.route("**/*", (route) => {
				const path = new URL(route.request().url()).pathname;
				if (path === "/logo.png")
					return route.fulfill({
						contentType: "image/svg+xml",
						body: "<svg/>",
					});
				if (path.endsWith("/products"))
					return route.fulfill({
						json: {
							items: ["1", "2"].map((n) => ({ id: n, name: "Mahsulot " + n })),
						},
					});
				if (path.startsWith("/api/"))
					return route.fulfill({
						json: {
							name: "ProZone Sergeli",
							open: true,
							color: "#1f5fd6",
							description: "Telefon va aksessuarlar",
							logo_url: "/logo.png",
							layout,
							...sells(pickup),
						},
					});
				return route.fulfill({
					path:
						"apps/storefront/dist" +
						(path.startsWith("/assets/") ? path : "/index.html"),
				});
			});
			await page.addInitScript(mockTelegram, { scheme: "light" });
			await page.goto(origin + "/?startapp=prozone");
			const main = page.locator("main");
			await expect(
				main.getByRole("heading", { name: "ProZone Sergeli" }),
			).toBeVisible();
			await expect(main.getByText("Telefon va aksessuarlar")).toBeVisible();
			await expect(main.locator("img").first()).toHaveAttribute(
				"src",
				"/logo.png",
			);
			const [first, second] = await main
				.getByRole("link", { name: /Mahsulot/ })
				.evaluateAll((links) =>
					links.map((a) => a.getBoundingClientRect().top),
				);
			if (layout === "list") expect(second).toBeGreaterThan(first);
			else expect(second).toBe(first);
			expect(
				await page.evaluate(() =>
					document.documentElement.style.getPropertyValue("--accent"),
				),
			).toBe("#1f5fd6");
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(360);
		},
	);
