import { expect, test } from "@playwright/test";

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
		await page.getByRole("button", { name: "Русский" }).click();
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
	[422, "Yozganlaringizni tekshirib"],
	[429, "Juda ko‘p urinish"],
	[0, "Internetni tekshirib"],
] as const) {
	test("store error " + status, async ({ page }) => {
		await page.route("**/dashboard", (route) =>
			status ? route.fulfill({ status }) : route.abort(),
		);
		await page.goto(origin);
		await expect(page.getByRole("alert")).toContainText("Ma’lumot yuklanmadi");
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
						OrderNumber: 1001,
						Value: "90000000",
						Day: 0,
					},
					{
						Kind: "receipt",
						ID: "advance",
						OrderID: "order-00000002",
						OrderNumber: 1002,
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
	await sales.click();
	await expect(page.locator("li")).toHaveText("Buyurtma №1001900 000 so‘m");
	await page.getByRole("button", { name: /Qabul qilingan to‘lovlar/ }).click();
	await expect(page.locator("li")).toHaveText("Buyurtma №1002200,50 so‘m");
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
			{
				Kind: "tasks",
				ID: order,
				OrderID: order,
				OrderNumber: 1001,
				Value: "pending",
				Day: 0,
			},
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
	// Both lists are on the first screen without a click.
	const items = page.getByRole("main").locator("li");
	await expect(items).toHaveText([
		"Buyurtma №1001Kutilmoqda",
		"Ko‘ylak · XL1 dona",
	]);
	await page.getByRole("button", { name: "№1001" }).click();
	await expect(page.getByRole("dialog")).toContainText("Jami · 10");
	await page.getByRole("button", { name: "Yopish" }).click();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
	await page.getByRole("link", { name: "Ko‘ylak · XL" }).click();
	await expect(page).toHaveURL(origin + "/products/" + product);
	// Without access to the catalogue the name is not a link.
	data.actions = {};
	await page.goto(origin);
	await expect(items.last()).toHaveText("Ko‘ylak · XL1 dona");
	await expect(items.locator("a")).toHaveCount(0);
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
	// The store opens and closes on its own page.
	await expect(page.getByRole("switch", { name: "Do‘kon ochiq" })).toHaveCount(
		0,
	);
	await expect(
		page.getByRole("main").getByRole("link", { name: "Savdo holati" }).last(),
	).toHaveAttribute("href", "/sales");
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
				open: true,
				require_name: false,
				require_phone: true,
				product_link: "",
				description: "",
				layout: "list",
				comment: true,
				pickup_address: "",
				pickup_hours: "",
			},
		},
	});
});

test("dashboard trend ranges, exact amounts and day selection", async ({
	page,
}) => {
	const trend = Array.from({ length: 30 }, (_, n) => ({
		day: `2026-12-${String(30 - n).padStart(2, "0")}`,
		sales_minor: n === 0 ? "120000050" : n === 10 ? "10000" : "0",
		receipts_minor: n === 3 ? "250000" : "0",
		orders: n === 0 ? "3" : n === 8 ? "2" : "0",
	}));
	await page.route("**/dashboard", (route) =>
		route.fulfill({
			json: {
				orders: true,
				finance: true,
				stock: false,
				currency: "UZS",
				actions: {},
				items: [],
				trend,
			},
		}),
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(origin);
	const graph = page.getByRole("figure", { name: "Do‘kon dinamikasi" });
	await expect(graph).toBeVisible();
	await expect(graph.getByRole("button", { name: "7 kun" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(graph).toContainText("1 200 000,50 so‘m");
	await expect(
		graph.getByRole("combobox", { name: "Grafik sanasi" }).locator("option"),
	).toHaveCount(7);
	await graph.getByRole("button", { name: "30 kun" }).click();
	await expect(graph).toContainText("1 200 100,50 so‘m");
	const date = graph.getByRole("combobox", { name: "Grafik sanasi" });
	await expect(date.locator("option")).toHaveCount(30);
	await graph
		.getByRole("group", { name: "Grafik ko‘rsatkichi" })
		.getByRole("button", { name: "Qabul qilingan to‘lovlar" })
		.click();
	await date.selectOption("2026-12-27");
	await expect(graph.locator("[aria-live=polite]")).toHaveText("2 500 so‘m");
	await graph
		.getByRole("group", { name: "Grafik ko‘rsatkichi" })
		.getByRole("button", { name: "Buyurtmalar" })
		.click();
	await graph.getByRole("button", { name: "14 kun" }).click();
	await expect(date.locator("option")).toHaveCount(14);
	await date.selectOption("2026-12-22");
	await expect(graph.locator("[aria-live=polite]")).toHaveText("2");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
	await page.setViewportSize({ width: 1440, height: 900 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		1440,
	);
});

test("dashboard chart never exposes finance to an orders-only member", async ({
	page,
}) => {
	await page.route("**/dashboard", (route) =>
		route.fulfill({
			json: {
				orders: true,
				finance: false,
				stock: false,
				currency: "UZS",
				actions: {},
				items: [],
				trend: [{ day: "2026-12-24", orders: "2" }],
			},
		}),
	);
	await page.goto(origin);
	const graph = page.getByRole("figure", { name: "Do‘kon dinamikasi" });
	await expect(graph).toBeVisible();
	await expect(
		graph.getByRole("button", { name: "Savdo", exact: true }),
	).toHaveCount(0);
	await expect(
		graph.getByRole("button", {
			name: "Qabul qilingan to‘lovlar",
			exact: true,
		}),
	).toHaveCount(0);
	await expect(
		graph.getByRole("button", { name: "Buyurtmalar", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
});

test("dashboard with no activity omits the empty chart", async ({ page }) => {
	await page.route("**/dashboard", (route) =>
		route.fulfill({
			json: {
				orders: true,
				finance: true,
				stock: false,
				currency: "UZS",
				actions: {},
				items: [],
				trend: [
					{
						day: "2026-12-24",
						orders: "0",
						sales_minor: "0",
						receipts_minor: "0",
					},
				],
			},
		}),
	);
	await page.goto(origin);
	await expect(
		page.getByRole("figure", { name: "Do‘kon dinamikasi" }),
	).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: /Yangi buyurtmalar/ }),
	).toBeVisible();
});
