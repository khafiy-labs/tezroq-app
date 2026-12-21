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
				variants: [{ id: "v", combination: ["size", "XL"] }],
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
	await page.getByRole("link", { name: "Atlas", exact: true }).click();
	await expect(page.getByText("XL")).toBeVisible();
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
