import { expect, test } from "@playwright/test";
import { storePlan } from "./plan-mock";
import { salesState } from "./sales-mock";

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
					paid_minor: "0",
					lines: [{ sku: "a", name: "Atlas", quantity: "1", unit: "dona" }],
					currency: "UZS",
					total_minor: "24500000",
				},
			});
		if (pathname.endsWith("/orders"))
			return route.fulfill({
				json: {
					counts: { pending: 0, completed: 1 },
					orders: [
						{
							order_id: "abc",
							order_number: 1001,
							currency: "UZS",
							total_minor: "24500000",
							status: "draft",
						},
						{
							order_id: "xyz",
							order_number: 1002,
							currency: "UZS",
							total_minor: "350000",
							status: "completed",
						},
					].filter(
						(row) =>
							(!searchParams.has("status") ||
								row.status === searchParams.get("status")) &&
							String(row.order_number).includes(searchParams.get("q") ?? ""),
					),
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
		if (pathname.endsWith("/plan")) return route.fulfill({ json: storePlan() });
		if (pathname.endsWith("/plan/requests"))
			return route.fulfill({ json: { requests: [] } });
		if (pathname.endsWith("/sales-state/v2"))
			return route.fulfill({ json: salesState() });
		if (pathname.endsWith("/settings"))
			return route.fulfill({ json: { layers: {} } });
		return route.fulfill({
			json: { items: [], capabilities: {}, customers: [], members: [] },
		});
	});
});
for (const width of [360, 768, 1440]) {
	test("admin layout and routes " + width, async ({ page }) => {
		// This matrix opens every admin route in one test; keep individual
		// assertions strict while allowing the complete traversal under load.
		test.setTimeout(60_000);
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.setViewportSize({ width, height: 800 });
		await page.goto(origin);
		await expect(page.locator("header")).toHaveCSS("width", width + "px");
		const nav = page.getByRole("navigation");
		if (width >= 768) {
			const header = page.locator("header");
			const toggle = header.getByRole("button", { name: "Menyuni ixchamlash" });
			for (const rail of [226, 80, 226]) {
				await expect(nav).toHaveCSS("width", rail + "px");
				const logos = header.getByAltText("Selgo").filter({ visible: true });
				const button = await toggle.boundingBox();
				if (!button) throw new Error("The button is hidden");
				// The narrow sidebar has room for the button only.
				await expect(logos).toHaveCount(rail === 80 ? 0 : 1);
				if (rail !== 80) {
					const logo = await logos.boundingBox();
					if (!logo) throw new Error("The logo is hidden");
					expect(logo.height).toBe(28);
					expect(button.x).toBeGreaterThanOrEqual(logo.x + logo.width);
				}
				expect(button.x + button.width).toBeLessThanOrEqual(rail);
				await toggle.click();
			}
		}
		const paths = await nav
			.locator("a")
			.evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? "/"));
		expect(paths).toHaveLength(9);
		const hidden = [
			"/inventory",
			"/reservations",
			"/delivery",
			"/reports",
			"/categories",
			"/staff",
			"/design",
			"/bot",
			"/products/new",
			"/addresses",
			"/refunds",
			"/integrations",
		];
		for (const path of [...paths, ...hidden, "/plan"]) {
			await page.goto(origin + path);
			const title = page.locator("header h1");
			await expect(title).toBeVisible();
			await expect(page.locator("h1")).toHaveCount(1);
			expect(
				await title.evaluate((el) => el.scrollWidth - el.clientWidth),
				path,
			).toBeLessThanOrEqual(0);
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
test("the journal names each operation and account", async ({ page }) => {
	const entry = (kind: string, debit: string, credit: string) => ({
		source_id: kind,
		kind,
		debit,
		credit,
		created_at: "2026-12-23T11:52:48Z",
		currency: "UZS",
		amount_minor: "200000000",
	});
	await page.route("**/journal*", (route) =>
		route.fulfill({
			json: {
				items: [
					entry("receipt", "cash", "advance"),
					entry("handover", "receivable", "sales"),
					entry("refund", "returns", "bank"),
					entry("reversal", "cash", "expense"),
				],
				next_cursor: null,
			},
		}),
	);
	await page.goto(origin + "/transactions");
	const rows = page.locator("tbody tr");
	// The simple list has a sign and no accounts.
	await expect(rows.nth(0)).toContainText(/Kirim.*\+2\s000\s000/);
	await expect(rows.nth(2)).toContainText(/Pul qaytarish.*−2\s000\s000/);
	await expect(page.getByText("Debet")).toHaveCount(0);
	await page.getByRole("button", { name: "Buxgalteriya" }).click();
	await expect(rows.nth(0)).toContainText(
		/To‘lov.*Naqd.*Oldindan to‘langan pul/,
	);
	await expect(rows.nth(1)).toContainText(/Topshirish.*Mijoz qarzi.*Savdo/);
	await expect(rows.nth(2)).toContainText(
		/Pul qaytarish.*Savdodan qaytarilgan.*Bank/,
	);
	await expect(rows.nth(3)).toContainText(/Amalni bekor qilish.*Naqd.*Xarajat/);
	// The search uses the shown names.
	await page.getByPlaceholder("Sahifada qidirish").fill("oldindan");
	await expect(rows).toHaveCount(1);
	await page.getByPlaceholder("Sahifada qidirish").fill("");
	await page.getByRole("button", { name: "Русский" }).click();
	await expect(rows.first()).toContainText("Оплата");
});

test("filter orders and page through customers", async ({ page }) => {
	await page.goto(origin + "/orders");
	await expect(page.locator("tbody")).toContainText(/245\s000\sso‘m/);
	await page.getByText("№1001").click();
	await expect(page.getByRole("dialog")).toContainText("Atlas");
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: /Yakunlangan/ }).click();
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await page.getByRole("searchbox").fill("1001");
	await expect(page.getByText("Natija topilmadi")).toBeVisible();
	await page.goto(origin + "/customers");
	await page.getByText("Keyingi").click();
	await expect(page.locator("tbody")).toContainText("B");
	await page.getByText("Oldingi").click();
	await expect(page.locator("tbody")).toContainText("A");
});
for (const width of [360, 768, 1440])
	test(`the page name fits next to the store list at ${width}`, async ({
		page,
	}) => {
		const shop = (id: string, active: boolean) => ({
			store_id: id,
			organization_id: "org",
			name: "Chilonzordagi katta do‘kon",
			active,
		});
		await page.route("**/api/v1/stores", (route) =>
			route.fulfill({
				json: { stores: [shop("shop", true), shop("other", false)] },
			}),
		);
		await page.setViewportSize({ width, height: 800 });
		await page.goto(origin + "/delivery");
		const title = page.getByRole("banner").getByRole("heading", { level: 1 });
		await expect(title).toBeVisible();
		await expect(title).toHaveText("Yetkazish vazifalari");
		expect(
			await title.evaluate((el) => el.scrollWidth - el.clientWidth),
		).toBeLessThanOrEqual(0);
		const store = await page
			.getByRole("banner")
			.getByLabel("Do‘kon")
			.boundingBox();
		const box = await title.boundingBox();
		if (!store || !box) throw new Error("The store or page name is hidden");
		expect(store.width).toBeGreaterThanOrEqual(80);
		expect(box.x).toBeGreaterThan(store.x + store.width);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("related work stays in seven seller sections with compatible deep routes", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 800 });
	await page.goto(origin);
	const sidebar = page.getByRole("navigation").first();
	await expect(sidebar.getByRole("link", { name: "Moliya" })).toHaveAttribute(
		"href",
		"/transactions",
	);
	await expect(sidebar.getByRole("link", { name: "Ombor" })).toHaveCount(0);
	await page.goto(origin + "/products");
	const products = page.getByRole("navigation", {
		name: "Mahsulotlar",
		exact: true,
	});
	await expect(products.getByRole("link", { name: "Ombor" })).toHaveAttribute(
		"href",
		"/inventory",
	);
	await products.getByRole("link", { name: "Ombor" }).click();
	await expect(page).toHaveURL(origin + "/inventory");
	await products.getByRole("link", { name: "Band qilingan" }).click();
	await expect(page).toHaveURL(origin + "/reservations");
	await page.goto(origin + "/orders");
	await page
		.getByRole("navigation", { name: "Buyurtmalar", exact: true })
		.getByRole("link", { name: "Yetkazish vazifalari" })
		.click();
	await expect(page).toHaveURL(origin + "/delivery");
	await page.goto(origin + "/transactions");
	await page
		.getByRole("navigation", { name: "Moliya", exact: true })
		.getByRole("link", { name: "Hisobotlar" })
		.click();
	await expect(page).toHaveURL(origin + "/reports");
});
