import { test, expect } from "@playwright/test";
const origin = "https://admin.test";
const tasks = (id: string) => ({
	items: [{ Kind: "tasks", ID: id, OrderID: id, Value: "pending", Day: 0 }],
	orders: true,
	finance: false,
	stock: false,
	actions: {},
});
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
		await page.route("**/dashboard", (route) => {
			calls++;
			if (calls === 2) return;
			return route.fulfill({
				json: tasks(route.request().url().includes("/a/") ? "alpha" : "beta"),
			});
		});
		await page.goto(origin);
		await expect(page.getByText(/alpha/)).toBeVisible();
		// A phone has the language in the menu page.
		const phone = width < 768;
		if (phone) await page.getByRole("link", { name: "Menyu" }).click();
		const pending = page.waitForRequest("**/dashboard");
		await page.getByRole("combobox", { name: "Til" }).selectOption("ru");
		if (phone) await page.getByRole("link", { name: "Главная" }).last().click();
		const old = await pending;
		expect(old.url()).toContain("/stores/a/");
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
		await page.route("**/dashboard", (route) =>
			status ? route.fulfill({ status }) : route.abort(),
		);
		await page.goto(origin);
		await expect(page.getByRole("alert")).toContainText(message);
	});
}
test("clear visible store data before the switch responds", async ({
	page,
}) => {
	await page.route("**/dashboard", (route) =>
		route.fulfill({ json: tasks("alpha") }),
	);
	await page.route("**/session/store", () => {});
	await page.goto(origin);
	await expect(page.getByText(/alpha/)).toBeVisible();
	await page.getByLabel("Do‘kon").selectOption("b");
	expect(await page.getByText(/alpha/).count()).toBe(0);
	await expect(page.getByLabel("Do‘kon")).toBeDisabled();
});
for (const width of [360, 1440])
	test(
		"the main page shows the open pages without figures " + width,
		async ({ page }) => {
			await page.setViewportSize({ width, height: 800 });
			await page.route("**/api/v1/stores", (route) =>
				route.fulfill({
					json: {
						stores: [
							{
								store_id: "a",
								organization_id: "org-a",
								name: "a",
								active: true,
								permissions: ["catalog.read", "customer.read"],
							},
						],
					},
				}),
			);
			await page.route("**/dashboard", (route) =>
				route.fulfill({
					json: { ...tasks("alpha"), items: [], orders: false },
				}),
			);
			await page.goto(origin);
			const links = page.locator("main").getByRole("link");
			await expect(links).toHaveText(["Mahsulotlar", "Mijozlar", "Sozlamalar"]);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await links.first().click();
			await expect(page).toHaveURL(origin + "/products");
		},
	);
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
					{
						Kind: "handover",
						ID: "sale",
						OrderID: "order-00000001",
						Value: "90000000",
						Day: 0,
					},
					{
						Kind: "receipt",
						ID: "advance",
						OrderID: "order-00000002",
						Value: "20050",
						Day: 0,
					},
					{ Kind: "handover", ID: "old", Value: "40000", Day: 1 },
				],
			},
		}),
	);
	await page.goto(origin);
	const sales = page.getByRole("button", { name: /Savdo/ });
	await expect(sales).toContainText("900 000");
	await expect(sales).toContainText("400 so‘m");
	await expect(page.locator("figure")).toContainText("900 000 so‘m");
	await expect(page.locator("figure")).toContainText("400 so‘m");
	await sales.click();
	await expect(page.locator("li")).toHaveText("Buyurtma #00000001900 000 so‘m");
	await page.getByRole("button", { name: /Tushum/ }).click();
	await expect(page.locator("li")).toHaveText("Buyurtma #00000002200,50 so‘m");
	await expect(page.getByText(/Kam qoldiq/)).toHaveCount(0);
});

test("dashboard rows name the product and open it or the order", async ({
	page,
}) => {
	const product = "7675b0eb-04e7-4a49-b198-5bf467c443f5";
	const order = "c09c2e07-85b9-4924-ac5e-3d084a7b66ac";
	const low = {
		Kind: "low",
		ID: "warehouse / variant",
		Value: "1.000000",
		Day: 0,
		ProductID: product,
		Name: "Ko‘ylak · XL",
		Unit: "dona",
	};
	const data = {
		orders: true,
		finance: false,
		stock: true,
		currency: "UZS",
		actions: { "catalog.read": "store" } as Record<string, string>,
		items: [
			low,
			{ Kind: "tasks", ID: order, OrderID: order, Value: "pending", Day: 0 },
		],
	};
	await page.route("**/dashboard", (route) => route.fulfill({ json: data }));
	await page.route("**/stores/a/orders/" + order, (route) =>
		route.fulfill({
			json: {
				paid_minor: "0",
				lines: [],
				currency: "UZS",
				total_minor: "1000",
				status: "pending",
				version: 1,
			},
		}),
	);
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(origin);
	await expect(page.locator("li")).toHaveText("Buyurtma #4a7b66acKutilmoqda");
	await page.getByRole("button", { name: "#4a7b66ac" }).click();
	await expect(page.getByRole("dialog")).toContainText("Jami · 10");
	await page.getByRole("button", { name: "Yopish" }).click();
	await page.getByRole("button", { name: /Kam qoldiq/ }).click();
	await expect(page.locator("li")).toHaveText("Ko‘ylak · XL1 dona");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
	await page.getByRole("link", { name: "Ko‘ylak · XL" }).click();
	await expect(page).toHaveURL(origin + "/products/" + product);
	// Without access to the catalogue the name is not a link.
	data.actions = {};
	await page.goto(origin);
	await page.getByRole("button", { name: /Kam qoldiq/ }).click();
	await expect(page.locator("li")).toHaveText("Ko‘ylak · XL1 dona");
	await expect(page.locator("li a")).toHaveCount(0);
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
	await page.goto(origin + "/design");
	const preview = page.getByRole("complementary", { name: "Oldindan ko‘rish" });
	// A store without settings is open, as on the server.
	await expect(preview.getByText("Ochiq", { exact: true })).toBeVisible();
	const save = page.getByRole("button", { name: "Saqlash" });
	await expect(save).toBeDisabled();
	await page.getByRole("button", { name: "Yashil" }).click();
	await page.getByLabel("Boshqa rang").fill("#cc0022");
	await page.getByRole("button", { name: /Ro‘yxat/ }).click();
	await page.getByRole("switch", { name: "Ism majburiy" }).uncheck();
	await expect(preview.locator("input[type=tel]")).toBeEnabled();
	await expect(preview.locator("textarea")).toHaveCount(0);
	await page.getByRole("switch", { name: "Izoh maydoni" }).check();
	await expect(preview.locator("textarea")).toBeVisible();
	await page.getByRole("switch", { name: "Do‘kon ochiq" }).uncheck();
	await expect(preview.getByText("Yopiq", { exact: true })).toBeVisible();
	await expect(preview.locator("input[type=tel]")).toBeDisabled();
	expect(body).toBeUndefined();
	await save.click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(body).toEqual({
		expected_version: 3,
		schema_version: 1,
		layers: {
			store: { ttl: 900 },
			storefront: {
				color: "#cc0022",
				logo: "",
				logo_media: "",
				open: false,
				require_name: false,
				require_phone: true,
				product_link: "",
				description: "",
				layout: "list",
				comment: true,
			},
		},
	});
});
