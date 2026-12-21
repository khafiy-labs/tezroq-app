import { test, expect } from "@playwright/test";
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
		return route.fulfill({
			path:
				"apps/storefront/dist" +
				(path.startsWith("/assets/") ? path : "/index.html"),
		});
	});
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
	await expect(page.getByRole("link", { name: "Katalog" })).toHaveAttribute(
		"href",
		"/?startapp=atlas-chilonzor",
	);
	await page.getByText("XL").click();
	await expect(page.getByRole("status")).toHaveText(/^279\s000\sso‘m$/);
	await page.goto(
		origin + "/?tgWebAppStartParam=atlas-chilonzor_" + id + "&role=owner",
	);
	await expect(page.getByText("XL")).toBeVisible();
	const path = "/api/v1/shop/atlas-chilonzor/products";
	expect(calls).toEqual([
		"/api/v1/shop/bahor/products",
		path,
		path + "/" + id,
		path + "/" + id,
	]);
});
