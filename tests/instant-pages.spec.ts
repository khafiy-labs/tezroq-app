import { expect, test } from "@playwright/test";

const origin = "https://instant.test";
const uuid = (n: number) =>
	`11111111-2222-3333-4444-${String(n).padStart(12, "0")}`;
const items = Array.from({ length: 24 }, (_, i) => ({
	id: uuid(i),
	name: `Mahsulot ${i}`,
	price: { amount_minor: "24900000", currency: "UZS" },
	image_url: "/small.svg",
}));

test("a product of the list opens complete, without a skeleton", async ({
	page,
}) => {
	const full = {
		...items[0],
		image_urls: ["/large.svg", "/second.svg"],
		variants: [
			{ id: "v", combination: ["size", "XL"], price_minor: "24900000" },
		],
		description: "Yengil mato",
		characteristics: [{ name: "Material", value: "Paxta" }],
	};
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let answer = { status: 500, json: {} as object };
	await page.route("**/*", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith(".svg") && !pathname.startsWith("/assets/"))
			return route.fulfill({
				contentType: "image/svg+xml",
				body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"/>',
			});
		if (pathname.includes("/products/")) {
			await gate;
			return route.fulfill(answer);
		}
		if (pathname.endsWith("/products"))
			return route.fulfill({ json: { items: [full] } });
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { name: "Atlas", items: [] } });
		return route.fulfill({
			path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
		});
	});
	await page.goto(`${origin}/?startapp=atlas`);
	const card = page.getByRole("link", { name: "Mahsulot 0" });
	await card.click();
	await expect(page.getByText("XL")).toBeVisible();
	await expect(page.getByText("Yengil mato")).toBeVisible();
	await expect(page.getByRole("definition")).toHaveText("Paxta");
	await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
	await page.getByText("XL").click();
	await expect(
		page.getByRole("button", { name: "Savatchaga qo‘shish" }),
	).toBeEnabled();

	// A failed refresh keeps the page.
	const failed = page.waitForResponse(/\/products\/./);
	release();
	await (await failed).finished();
	await expect(page.getByText("Yengil mato")).toBeVisible();

	// The refresh brings the changes of the seller.
	answer = { status: 200, json: { ...full, description: "Yangi matn" } };
	await page.getByRole("link", { name: "Do‘konga qaytish" }).click();
	await card.click();
	await expect(page.getByText("Yangi matn")).toBeVisible();
});

for (const theme of ["light", "dark"])
	test(`a product opens without a page load: ${theme}`, async ({ page }) => {
		let documents = 0;
		let release = () => {};
		let gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const calls: string[] = [];
		await page.setViewportSize({ width: 390, height: 800 });
		await page.route("**/*", async (route) => {
			const { pathname, search } = new URL(route.request().url());
			if (pathname.endsWith(".svg") && !pathname.startsWith("/assets/"))
				return route.fulfill({
					contentType: "image/svg+xml",
					body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#b98"/></svg>',
				});
			if (pathname.startsWith("/api/")) calls.push(pathname + search);
			if (pathname.includes("/products/")) {
				await gate;
				const item = items.find(({ id }) => pathname.endsWith(id));
				return route.fulfill({
					json: {
						...item,
						image_urls: ["/large.svg"],
						variants: [
							{ id: "v", combination: ["size", "XL"], price_minor: "24900000" },
						],
					},
				});
			}
			if (pathname.endsWith("/categories"))
				return route.fulfill({
					json: {
						items: [
							{ id: "a", name: "Kiyim" },
							{ id: "b", name: "Sumka" },
						],
					},
				});
			if (pathname.endsWith("/products"))
				return route.fulfill({ json: { items } });
			if (pathname.startsWith("/api/"))
				return route.fulfill({ json: { name: "Atlas", open: true } });
			if (route.request().isNavigationRequest()) documents++;
			return route.fulfill({
				path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		});
		await page.goto(`${origin}/?startapp=atlas`);
		if (theme === "dark")
			await page.getByRole("button", { name: "Qorong‘i rejim" }).click();
		const listed = page.waitForResponse(/category_id=a/);
		await page.getByRole("button", { name: "Kiyim" }).click();
		await (await listed).finished();
		await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
		const card = page.getByRole("link", { name: "Mahsulot 15" });
		await card.scrollIntoViewIfNeeded();
		await page.evaluate(
			() => new Promise((resolve) => requestAnimationFrame(resolve)),
		);
		const top = await page.evaluate(() => window.scrollY);
		expect(top).toBeGreaterThan(300);
		const before = calls.length;
		await card.click();

		// The name, the price and the image are here before the answer.
		await expect(
			page.getByRole("heading", { name: "Mahsulot 15" }),
		).toBeVisible();
		await expect(page.getByText(/249\s000/)).toBeVisible();
		await expect(page.getByText("Yuklanmoqda…")).toBeAttached();
		await expect(page.locator(".splash")).toHaveCount(0);
		expect(await page.evaluate(() => window.scrollY)).toBe(0);
		await page.waitForTimeout(400);
		await page.screenshot({
			path: test.info().outputPath(`skeleton-${theme}.png`),
		});
		release();
		await expect(page.getByText("XL")).toBeVisible();
		await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
		await page.screenshot({
			path: test.info().outputPath(`product-${theme}.png`),
		});

		// The catalogue comes back in the same place and with the same category.
		await page.getByRole("link", { name: "Do‘konga qaytish" }).click();
		await expect(card).toBeInViewport();
		expect(await page.evaluate(() => window.scrollY)).toBe(top);
		await expect(page.getByRole("button", { name: "Kiyim" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(calls.slice(before)).toEqual([
			`/api/v1/shop/atlas/products/${uuid(15)}`,
		]);

		// The second visit shows all of the product at once.
		gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await card.click();
		await expect(page.getByText("XL")).toBeVisible();
		release();
		await page.goBack();
		await expect(card).toBeInViewport();
		await page.goForward();
		await expect(page.getByText("XL")).toBeVisible();
		expect(documents).toBe(1);

		// The address still opens the product after a reload.
		await page.reload();
		await expect(page.getByText("XL")).toBeVisible();
		await page.getByRole("link", { name: "Do‘konga qaytish" }).click();
		await expect(page).toHaveURL(`${origin}/?startapp=atlas`);
		await expect(page.getByRole("link", { name: "Mahsulot 0" })).toBeVisible();
	});
