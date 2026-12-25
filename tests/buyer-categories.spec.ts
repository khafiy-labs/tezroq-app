import { expect, test } from "@playwright/test";
import { mockTelegram } from "./telegram-mock";

const origin = "https://buyer.test";
const categories = [
	{ id: "men", name: "Erkaklar", parent_id: null, image_url: "/men.png" },
	{ id: "shirts", name: "Ko‘ylaklar", parent_id: "men", image_url: "" },
	{ id: "shoes", name: "Poyabzal va aksessuarlar", parent_id: null },
	{ id: "bags", name: "Sumkalar", parent_id: null },
	{ id: "hats", name: "Bosh kiyimlar", parent_id: null },
];
const names: Record<string, string[]> = {
	"": ["Atlas", "Krossovka", "Sumka"],
	men: ["Atlas"],
	shirts: ["Atlas"],
	shoes: ["Krossovka"],
	bags: [],
};

for (const width of [360, 1440])
	test("a buyer opens a category " + width, async ({ page }) => {
		const calls: string[] = [];
		let release = () => {};
		await page.setViewportSize({ width, height: 800 });
		await page.route("**/*", async (route) => {
			const url = new URL(route.request().url());
			const { pathname } = url;
			if (pathname === "/men.png")
				return route.fulfill({
					contentType: "image/svg+xml",
					body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#89a"/></svg>',
				});
			if (pathname.endsWith("/categories"))
				return route.fulfill({ json: { items: categories, next_cursor: "" } });
			if (pathname.endsWith("/products")) {
				calls.push(url.search);
				const category = url.searchParams.get("category_id") ?? "";
				const more = url.searchParams.has("cursor");
				if (more && category === "shoes")
					await new Promise<void>((resolve) => {
						release = resolve;
					});
				return route.fulfill({
					json: {
						items: (more ? ["Yangi " + category] : names[category]).map(
							(name) => ({ id: name, name }),
						),
						next_cursor: more || category === "bags" ? "" : "a+b",
					},
				});
			}
			if (pathname.startsWith("/api/"))
				return route.fulfill({ json: { name: "Atlas", open: true } });
			return route.fulfill({
				path:
					"apps/storefront/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		});
		await page.addInitScript(mockTelegram, { scheme: "light" });
		await page.goto(origin + "/?startapp=atlas");
		const row = page.getByRole("group", { name: "Kategoriyalar" });
		const inside = page.getByRole("group", { name: "Erkaklar" });
		const cards = page.locator("main a[href*='startapp=atlas_']");
		await expect(row.getByRole("button")).toHaveText([
			"Hammasi",
			/Erkaklar/,
			/Poyabzal/,
			/Sumkalar/,
			/Bosh kiyimlar/,
		]);
		await expect(cards).toHaveCount(3);
		await expect(inside).toHaveCount(0);

		await row.getByRole("button", { name: "Erkaklar" }).click();
		await expect(cards).toHaveText([/Atlas/]);
		await expect(page.getByText("3+ ta mahsulot")).toBeVisible();
		await inside.getByRole("button", { name: "Ko‘ylaklar" }).click();
		await expect(row.getByRole("button", { name: "Erkaklar" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await page.getByRole("button", { name: "Yana ko‘rsatish" }).click();
		await expect(cards).toHaveCount(2);
		expect(calls).toEqual([
			"?limit=24",
			"?limit=24&category_id=men",
			"?limit=24&category_id=shirts",
			"?limit=24&category_id=shirts&cursor=a%2Bb",
		]);

		// A late page of the last category does not enter the new one.
		await row.getByRole("button", { name: "Poyabzal" }).click();
		await expect(cards).toHaveText([/Krossovka/]);
		await page.getByRole("button", { name: "Yana ko‘rsatish" }).click();
		await expect.poll(() => calls.length).toBe(6);
		await row.getByRole("button", { name: "Hammasi" }).click();
		await expect(cards).toHaveCount(3);
		const late = page.waitForResponse(/shoes&cursor/);
		release();
		await (await late).finished();
		await expect(cards).toHaveCount(3);
		await expect(
			page.getByRole("button", { name: "Yana ko‘rsatish" }),
		).toBeEnabled();

		await row.getByRole("button", { name: "Sumkalar" }).click();
		await expect(page.getByText("Mahsulot topilmadi")).toBeVisible();
		await page.getByRole("button", { name: "Hammasini ko‘rsatish" }).click();
		await expect(cards).toHaveCount(3);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("the catalogue works without the categories", async ({ page }) => {
	await page.route("**/*", (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith("/categories")) return route.fulfill({ status: 429 });
		if (pathname.endsWith("/products"))
			return route.fulfill({ json: { items: [{ id: "1", name: "Atlas" }] } });
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { name: "Atlas", open: true } });
		return route.fulfill({
			path:
				"apps/storefront/dist" +
				(pathname.startsWith("/assets/") ? pathname : "/index.html"),
		});
	});
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(origin + "/?startapp=atlas");
	await expect(page.getByRole("link", { name: /Atlas/ })).toBeVisible();
	await expect(page.getByRole("group", { name: "Kategoriyalar" })).toHaveCount(
		0,
	);
});

test("buyer asks for localized category names when language changes", async ({
	page,
}) => {
	const locales: string[] = [];
	await page.route("**/*", (route) => {
		const url = new URL(route.request().url());
		const { pathname } = url;
		if (pathname.endsWith("/categories")) {
			const locale = url.searchParams.get("locale") ?? "";
			locales.push(locale);
			return route.fulfill({
				json: {
					items: [
						{ id: "one", name: locale === "ru" ? "Платья" : "Ko‘ylaklar" },
						{ id: "two", name: "Atlas" },
					],
				},
			});
		}
		if (pathname.endsWith("/products"))
			return route.fulfill({ json: { items: [{ id: "1", name: "Atlas" }] } });
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { name: "Atlas", open: true } });
		return route.fulfill({
			path:
				"apps/storefront/dist" +
				(pathname.startsWith("/assets/") ? pathname : "/index.html"),
		});
	});
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(origin + "/?startapp=atlas");
	await expect(page.getByRole("button", { name: "Ko‘ylaklar" })).toBeVisible();
	await page.evaluate(() => sessionStorage.setItem("tezroq:lang", "ru"));
	await page.reload();
	await expect(page.getByRole("button", { name: "Платья" })).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Atlas", exact: true }),
	).toBeVisible();
	expect(locales).toContain("uz-Latn");
	expect(locales).toContain("ru");
});
