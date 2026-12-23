import { test, expect } from "@playwright/test";
const origin = "https://admin.test";
test.beforeEach(async ({ page }) => {
	await page.route("**/*", (route) => {
		const { pathname, hostname, searchParams } = new URL(route.request().url());
		if (hostname !== "admin.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: { stores: [{ store_id: "shop", name: "Test", active: true }] },
			});
		if (pathname.endsWith("/orders/abc"))
			return route.fulfill({
				json: {
					lines: [{ sku: "a", name: "Atlas", quantity: "1", unit: "dona" }],
					currency: "UZS",
					total_minor: "24500000",
				},
			});
		if (pathname.endsWith("/orders"))
			return route.fulfill({
				json: {
					orders: [
						{
							order_id: "abc",
							currency: "UZS",
							total_minor: "24500000",
							status: "draft",
						},
						{
							order_id: "xyz",
							currency: "UZS",
							total_minor: "350000",
							status: "paid",
						},
					],
				},
			});
		if (pathname.endsWith("/customers"))
			return route.fulfill({
				json: searchParams.has("cursor")
					? { items: [{ display_name: "B", id: "002" }] }
					: { items: [{ display_name: "A", id: "001" }], next_cursor: "next" },
			});
		if (pathname.endsWith("/dashboard"))
			return route.fulfill({
				json: {
					items: [],
					orders: true,
					finance: true,
					stock: true,
					actions: {},
					currency: "UZS",
				},
			});
		if (pathname.endsWith("/settings"))
			return route.fulfill({ json: { layers: {} } });
		return route.fulfill({
			json: { items: [], capabilities: {}, customers: [], members: [] },
		});
	});
});
for (const width of [360, 768, 1440]) {
	test("admin layout and routes " + width, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.setViewportSize({ width, height: 800 });
		await page.goto(origin);
		await expect(page.locator("header")).toHaveCSS("width", width + "px");
		const nav = page.getByRole("navigation");
		if (width >= 768) {
			const header = page.locator("header");
			const toggle = header.getByRole("button", { name: "Menyuni ixchamlash" });
			for (const rail of [248, 80, 248]) {
				await expect(nav).toHaveCSS("width", rail + "px");
				const logo = await header
					.getByAltText("Tezroq")
					.filter({ visible: true })
					.boundingBox();
				const button = await toggle.boundingBox();
				if (!logo || !button) throw new Error("The logo or button is hidden");
				expect(button.x).toBeGreaterThanOrEqual(logo.x + logo.width);
				expect(button.x + button.width).toBeLessThanOrEqual(rail);
				await toggle.click();
			}
		}
		const paths = await nav
			.locator("a")
			.evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? "/"));
		expect(paths).toHaveLength(12);
		const hidden = [
			"/staff",
			"/design",
			"/products/new",
			"/addresses",
			"/refunds",
			"/integrations",
		];
		for (const path of [...paths, ...hidden, "/plan"]) {
			await page.goto(origin + path);
			await expect(page.locator("main h1")).toBeVisible();
			await expect(page.locator("main")).not.toContainText(
				"Something went wrong",
			);
			await expect
				.poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
					message: path,
				})
				.toBe(width);
		}
		expect(errors).toEqual([]);
	});
}
test("filter orders and page through customers", async ({ page }) => {
	await page.goto(origin + "/orders");
	await expect(page.locator("tbody")).toContainText(/245\s000\sso‘m/);
	await page.getByText("#abc").click();
	await expect(page.getByRole("dialog")).toContainText("Atlas");
	await page.keyboard.press("Escape");
	await page.getByLabel("Holat").selectOption("paid");
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await page.getByRole("searchbox").fill("abc");
	await expect(page.getByText("Natija topilmadi")).toBeVisible();
	await page.goto(origin + "/customers");
	await page.getByText("Keyingi").click();
	await expect(page.locator("tbody")).toContainText("002");
	await page.getByText("Oldingi").click();
	await expect(page.locator("tbody")).toContainText("001");
});
