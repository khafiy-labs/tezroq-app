import { test, expect } from "@playwright/test";
const origin = "https://admin.test";
test.beforeEach(async ({ page }) => {
	await page.route(origin + "/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		return route.fulfill({
			path:
				"apps/admin/dist" +
				(path.startsWith("/assets/") ? path : "/index.html"),
		});
	});
	await page.route("**/dashboard", (route) =>
		route.fulfill({
			json: {
				items: [],
				orders: true,
				finance: false,
				stock: false,
				actions: {},
			},
		}),
	);
	await page.route("**/api/v1/stores", (route) =>
		route.fulfill({
			json: {
				stores: ["a", "b"].map((id) => ({
					store_id: id,
					organization_id: "org-" + id,
					name: id,
					active: id === "a",
				})),
			},
		}),
	);
	await page.route("**/session/store", (route) =>
		route.fulfill({ json: route.request().postDataJSON() }),
	);
});
for (const width of [360, 390, 768, 1440]) {
	test("store isolation " + width, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		let calls = 0;
		await page.route("**/effective-config", (route) => {
			calls++;
			if (calls === 3) return;
			return route.fulfill({
				json: {
					capabilities: {
						[route.request().url().includes("/a/") ? "alpha" : "beta"]: true,
						hidden: false,
					},
				},
			});
		});
		await page.goto(origin);
		await expect(page.getByText(/alpha/)).toBeVisible();
		await page.getByRole("checkbox").check();
		await expect(page.getByText(/alpha/)).toBeVisible();
		await expect(page.getByText(/hidden/)).toHaveCount(0);
		// A phone has the language in the menu page.
		const phone = width < 768;
		if (phone) await page.getByRole("link", { name: "Menyu" }).click();
		const pending = page.waitForRequest("**/effective-config");
		await page.getByRole("combobox", { name: "Til" }).selectOption("ru");
		if (phone) await page.getByRole("link", { name: "Главная" }).last().click();
		const old = await pending;
		expect(old.headers()["accept-language"]).toBe("ru");
		const aborted = page.waitForEvent("requestfailed", (r) => r === old);
		await page.getByLabel("Магазин").selectOption("b");
		await aborted;
		await expect(page.getByText(/beta/)).toBeVisible();
		await expect(page.getByText(/alpha/)).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});
}
for (const [status, message] of [
	[403, "Ruxsat yo‘q"],
	[409, "Ma’lumot o‘zgardi"],
	[422, "Kiritilgan"],
	[429, "So‘rovlar ko‘p"],
	[0, "Tarmoq"],
] as const) {
	test("store error " + status, async ({ page }) => {
		await page.route("**/effective-config", (route) =>
			status ? route.fulfill({ status }) : route.abort(),
		);
		await page.goto(origin);
		await expect(page.getByRole("alert")).toContainText(message);
	});
}
test("clear visible store data before the switch responds", async ({
	page,
}) => {
	await page.route("**/effective-config", (route) =>
		route.fulfill({ json: { capabilities: { alpha: true } } }),
	);
	await page.route("**/session/store", () => {});
	await page.goto(origin);
	await expect(page.getByText(/alpha/)).toBeVisible();
	await page.getByLabel("Do‘kon").selectOption("b");
	expect(await page.getByText(/alpha/).count()).toBe(0);
	await expect(page.getByLabel("Do‘kon")).toBeDisabled();
});
test("dashboard separates handovers, advances and yesterday", async ({
	page,
}) => {
	await page.route("**/dashboard", (route) =>
		route.fulfill({
			json: {
				orders: true,
				finance: true,
				stock: false,
				currency: "UZS",
				actions: {},
				items: [
					{ Kind: "handover", ID: "sale", Value: "900", Day: 0 },
					{ Kind: "receipt", ID: "advance", Value: "200", Day: 0 },
					{ Kind: "handover", ID: "old", Value: "400", Day: 1 },
				],
			},
		}),
	);
	await page.goto(origin);
	const sales = page.getByRole("button", { name: /Savdo/ });
	await expect(sales).toContainText("900 UZS");
	await expect(sales).toContainText("400 UZS");
	await expect(page.locator("figure")).toContainText("900 UZS");
	await expect(page.locator("figure")).toContainText("400 UZS");
	await sales.click();
	await expect(page.locator("li")).toHaveText("sale · 900");
	await page.getByRole("button", { name: /Tushum/ }).click();
	await expect(page.locator("li")).toHaveText("advance · 200");
	await expect(page.getByText(/Kam qoldiq/)).toHaveCount(0);
});

test("seller storefront preview and versioned save", async ({ page }) => {
	let body: unknown;
	await page.route("**/stores/a/settings", (route) => {
		const edit = route.request().method() === "PATCH";
		if (edit) body = route.request().postDataJSON();
		return route.fulfill({
			json: {
				version: edit ? 4 : 3,
				layers: edit
					? route.request().postDataJSON().layers
					: { store: { ttl: 900 } },
			},
		});
	});
	await page.route("https://cdn.test/logo.png", (r) => r.abort());
	await page.goto(origin + "/design");
	await expect(page.getByText("Yopiq", { exact: true })).toBeVisible();
	await page.getByLabel("Rang").fill("#cc0022");
	await page.getByLabel("Logotip").fill("https://cdn.test/logo.png");
	await page.getByLabel("Do‘kon ochiq").check();
	await page.getByLabel("Ism majburiy").uncheck();
	const link = "https://t.me/demo_bot/shop?startapp=shirt";
	await page.getByLabel("Mahsulot havolasi").fill(link);
	await expect(page.locator("main img")).toHaveAttribute(
		"src",
		"https://cdn.test/logo.png",
	);
	await expect(page.locator('main a[href^="https://t.me"]')).toHaveAttribute(
		"href",
		link,
	);
	await expect(page.locator("input[type=tel]")).toBeEnabled();
	await expect(page.locator("input[type=tel]")).toHaveAttribute("required", "");
	expect(body).toBeUndefined();
	await page.getByText("Saqlash", { exact: true }).click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(body).toEqual({
		expected_version: 3,
		schema_version: 1,
		layers: {
			store: { ttl: 900 },
			storefront: {
				color: "#cc0022",
				logo: "https://cdn.test/logo.png",
				open: true,
				require_name: false,
				require_phone: true,
				product_link: link,
			},
		},
	});
});
