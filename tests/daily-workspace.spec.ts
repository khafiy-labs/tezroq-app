import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { codesOn } from "./product-api";

const origin = "https://admin.test";
const id = (n: number) =>
	`019fcf2b-6666-7000-8000-${String(n).padStart(12, "0")}`;
const picture =
	"data:image/svg+xml," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#c96"/></svg>',
	);
const at = (day: number, hour = 9) =>
	new Date(Date.UTC(2026, 11, day, hour)).toISOString();
const order = (n: number, status: string, payment: string) => ({
	order_id: id(n),
	order_number: 1000 + n,
	currency: "UZS",
	total_minor: String(24_500_000 * n),
	status,
	version: 2,
	created_at: at(24 - n),
	delivery: n === 1,
	customer_name: ["", "Dilnoza Karimova", "Jasur Aliyev", "Malika"][n],
	item_name: "Atlas ko‘ylak",
	item_count: n,
	payment: { status: payment },
});
const orders = [
	order(1, "pending", "pending_review"),
	order(2, "ready", "paid"),
	order(3, "completed", "paid"),
];
const variant = (n: number, color: string, free: string) => ({
	product_id: id(50),
	variant_id: id(60 + n),
	product_name: "Atlas ko‘ylak",
	sku: `ATL-${n}`,
	combination: ["Rang", color, "O‘lcham", "M"],
	unit: "dona",
	image_url: picture,
	on_hand: "5.000000",
	reserved: "2.000000",
	available: free,
});
const trend = Array.from({ length: 60 }, (_, i) => ({
	day: new Date(Date.UTC(2026, 11, 24 - i)).toISOString().slice(0, 10),
	sales_minor: "100000",
	receipts_minor: "50000",
	orders: "1",
}));
const answers: Record<string, (params: URLSearchParams) => unknown> = {
	"/dashboard": () => ({
		items: [
			{
				Kind: "tasks",
				ID: id(1),
				OrderID: id(1),
				OrderNumber: 1000 + 1,
				Value: "pending",
				Day: 0,
				Total: "24500000",
				Created: at(23),
				Customer: "Dilnoza Karimova",
			},
			{
				Kind: "low",
				ID: id(61),
				ProductID: id(50),
				Name: "Atlas ko‘ylak",
				Value: "1.000000",
				Unit: "dona",
				Warehouse: "Asosiy ombor",
				Day: 0,
			},
			{
				Kind: "handover",
				ID: id(2),
				OrderID: id(2),
				OrderNumber: 1000 + 2,
				Value: "700000",
				Day: 0,
			},
		],
		trend: trend.slice(0, 30),
		trend_before: trend.slice(30),
		orders: true,
		finance: true,
		stock: true,
		currency: "UZS",
		actions: { "order.update": "1", "catalog.read": "1" },
	}),
	"/orders": (params) => {
		const found = orders.filter(
			(row) =>
				(!params.get("status") || row.status === params.get("status")) &&
				row.customer_name
					.toLowerCase()
					.includes((params.get("q") ?? "").toLowerCase()),
		);
		return {
			orders: found,
			next_cursor: null,
			counts: { pending: 1, ready: 1, completed: 1 },
		};
	},
	[`/orders/${id(1)}`]: () => ({
		...orders[0],
		paid_minor: "0",
		payment: { status: "unpaid", method: "cash" },
		contact: "+998901112233",
		address: "Toshkent, Chilonzor 5",
		lines: [
			{
				sku: "ATL-1",
				name: "Atlas ko‘ylak",
				quantity: "2.000000",
				unit: "dona",
				total_minor: "24500000",
				product_id: id(50),
				options: ["Qizil", "M"],
				image_url: picture,
			},
		],
		history: [
			{ status: "draft", at: at(22) },
			{ status: "pending", at: at(23) },
		],
		receipts: [{ method: "cash", amount_minor: "100000", at: at(23) }],
	}),
	"/inventory/warehouses": () => ({
		items: [{ id: id(70), name: "Asosiy", branch_name: "Markaz" }],
	}),
	"/inventory": (params) => ({
		items:
			params.get("stock") === "out"
				? [variant(2, "Ko‘k", "0.000000")]
				: [
						variant(1, "Qizil", "3.000000"),
						variant(2, "Ko‘k", "0.000000"),
						{
							...variant(3, "Oq", "9.000000"),
							product_id: id(51),
							product_name: "Ro‘mol",
						},
					],
	}),
	"/inventory/reservations": () => ({
		items: [
			{
				...variant(1, "Qizil", "3.000000"),
				id: id(80),
				quantity: "2.000000",
				order_id: id(1),
				order_number: 1000 + 1,
				order_status: "pending",
				status: "active",
				expires_at: at(25),
			},
		],
	}),
	"/customers": () => ({
		items: [
			{
				id: id(90),
				display_name: "Dilnoza Karimova",
				orders_count: 4,
				last_order_at: at(23),
			},
		],
	}),
	"/deliveries": () => ({
		items: [
			{
				id: id(1),
				order_id: id(1),
				order_number: 1000 + 1,
				status: "ready",
				address: "Toshkent, Chilonzor 5",
				courier: "Bobur",
				created_at: at(23),
			},
		],
	}),
	"/journal": (params) => ({
		items: [
			["receipt", "cash", "advance", id(1), null],
			["expense", "expense", "cash", null, "Ijara"],
			["refund", "returns", "cash", id(2), "Qaytardi"],
			["handover", "receivable", "sales", id(2), null],
		]
			.filter(
				([kind]) =>
					!params.get("kind") ||
					params.get("kind")?.split(",").includes(String(kind)),
			)
			.map(([kind, debit, credit, order_id, reason], i) => ({
				source_id: id(100 + i),
				kind,
				debit,
				credit,
				order_id,
				order_number: order_id && 1000 + Number(String(order_id).slice(-12)),
				reason,
				created_at: at(23, i),
				currency: "UZS",
				amount_minor: String((i + 1) * 100_000),
			})),
	}),
	"/reports/sales/range": () => ({
		currency: "UZS",
		sales_minor: "1234567",
		inquiries: 10,
		orders: 3,
		order_value_minor: "6000000",
		completed_orders: 1,
		payment_count: 2,
		receipts_minor: "500000",
		refunds_minor: "0",
		expenses_minor: "20050",
		days: trend
			.slice(0, 7)
			.reverse()
			.map(({ day, sales_minor, receipts_minor }) => ({
				day,
				sales_minor,
				receipts_minor,
				refunds_minor: "0",
				expenses_minor: "0",
			})),
		customers: [
			{ id: id(90), name: "Dilnoza", orders: 2, sales_minor: "700000" },
		],
	}),
	"/products": (params) => ({
		items: params.get("status")
			? []
			: [
					{
						id: id(50),
						name: "Atlas ko‘ylak uzun nomli bahorgi to‘plam",
						status: "published",
						category_id: id(40),
						unit: "dona",
						price: { amount_minor: "24500000", currency: "UZS" },
						image_url: picture,
						sku: "ATL-1",
						variant_count: 2,
						available: "3.000000",
					},
				],
	}),
	"/categories": () => ({
		items: [
			{ id: id(40), name: "Ko‘ylaklar" },
			{ id: id(41), name: "Poyabzal va botinka va etiklar" },
		],
	}),
};
const permissions = [
	"order.read",
	"order.update",
	"catalog.read",
	"catalog.write",
	"inventory.read",
	"inventory.adjust",
	"customer.read",
	"delivery.read",
	"finance.read",
	"report.read",
	"report.export",
];
async function open(
	page: Page,
	path: string,
	width = 1440,
	extraPermissions: string[] = [],
) {
	const asked: string[] = [];
	await page.clock.setFixedTime(at(24));
	await page.route("**/*", (route) => {
		const { pathname, hostname, searchParams, search } = new URL(
			route.request().url(),
		);
		if (hostname !== "admin.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "shop",
							organization_id: "org",
							name: "Test",
							active: true,
							role: "owner",
							permissions: [...permissions, ...extraPermissions],
						},
					],
				},
			});
		const key = pathname.replace("/api/v1/stores/shop", "");
		asked.push(key + search);
		const answer = answers[key];
		if (answer) return route.fulfill({ json: answer(searchParams) });
		return route.fulfill({
			json: { items: [], capabilities: {}, layers: {}, members: [] },
		});
	});
	await page.setViewportSize({ width, height: 900 });
	await page.goto(origin + path);
	return asked;
}

test("an order shows who, when, the payment and the next step", async ({
	page,
}) => {
	const asked = await open(page, "/orders");
	const row = page.getByRole("row").filter({ hasText: "№1001" });
	await expect(row).toContainText("Dilnoza Karimova");
	await expect(row).toContainText("23.12.2026");
	await expect(row).toContainText("Chek tekshirilmoqda");
	await expect(row).toContainText("Buyurtmani tasdiqlash");
	// One filter holds the statuses with their counts.
	await expect(
		page.getByRole("group", { name: "Buyurtma filtri" }),
	).toHaveCount(1);
	await expect(page.getByRole("main").getByRole("combobox")).toHaveCount(0);
	await page.getByRole("button", { name: /^Tayyor/ }).click();
	await expect(page.getByRole("row")).toHaveCount(2);
	await page.getByRole("searchbox").fill("yo‘q odam");
	await expect(page.getByText("Natija topilmadi")).toBeVisible();
	expect(
		asked.some((path) => path.startsWith("/orders?status=ready&q=yo")),
	).toBe(true);
	await page.getByRole("button", { name: "Filtrni tozalash" }).click();
	await expect(page.getByRole("row")).toHaveCount(4);
});

test("the order window shows products, payments, history and one main action", async ({
	page,
}) => {
	await open(page, "/orders");
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await expect(drawer.locator("li img")).toBeVisible();
	await expect(drawer).toContainText("Qizil M");
	await expect(drawer).not.toContainText("ATL-1");
	await expect(drawer).toContainText("2 dona");
	await expect(drawer).toContainText("Holatlar tarixi");
	await expect(drawer).toContainText("Toshkent, Chilonzor 5");
	await expect(drawer).not.toContainText(id(1));
	await expect(
		drawer.getByRole("button", { name: "Buyurtmani tasdiqlash", exact: true }),
	).toBeInViewport();
	expect((await drawer.boundingBox())?.width).toBeGreaterThan(600);
});

for (const language of ["uz", "ru"])
	for (const width of [1440, 360])
		test(`the daily pages show no product codes: ${language} ${width}`, async ({
			page,
		}) => {
			await page.addInitScript(
				(value) => localStorage.setItem("tezroq:lang", value),
				language,
			);
			const codes = ["ATL-1", "ATL-2", "ATL-3"];
			await open(page, "/orders", width);
			await page
				.getByRole("button", { name: "№1001", exact: true })
				.first()
				.click();
			await expect(page.getByRole("dialog")).toContainText("Qizil M");
			expect(await codesOn(page, codes)).toEqual([]);
			for (const [path, text] of [
				["/products", "Atlas"],
				["/inventory", "Qizil"],
				["/reservations", "Qizil"],
				["/", "Atlas"],
			]) {
				await page.goto(origin + path);
				await expect(page.getByRole("main")).toContainText(text);
				expect(await codesOn(page, codes), path).toEqual([]);
			}
		});

test("the product filters go to the server", async ({ page }) => {
	const asked = await open(page, "/products");
	const row = page.getByRole("row").filter({ hasText: "Atlas" });
	await expect(row.locator("img")).toBeVisible();
	await expect(row).toContainText("2 ta variant");
	await expect(row).not.toContainText("ATL-1");
	await expect(row).toContainText("3 dona");
	await expect(row).toContainText("Ko‘ylaklar");
	await page.getByLabel("Barcha kategoriyalar").selectOption("Ko‘ylaklar");
	await page.getByLabel("Har qanday qoldiq").selectOption("low");
	await page.getByRole("searchbox").fill("atl");
	await expect
		.poll(() => asked.at(-1))
		.toBe(`/products?q=atl&category_id=${id(40)}&stock=low`);
	await page.getByLabel("Barcha holatlar").selectOption("draft");
	await expect(page.getByText("Natija topilmadi")).toBeVisible();
	await page.getByRole("button", { name: "Filtrni tozalash" }).click();
	await expect(row).toBeVisible();
});

test("a long category name stops before the arrow", async ({ page }, info) => {
	await open(page, "/products");
	const select = page.getByLabel("Barcha kategoriyalar");
	await select.selectOption({ label: "Poyabzal va botinka va etiklar" });
	await page
		.getByRole("main")
		.screenshot({ path: info.outputPath("select.png") });
	const value = select.locator("button");
	await expect(value).toHaveCSS("text-overflow", "ellipsis");
	expect(await value.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
		true,
	);
	const text = await value.boundingBox();
	const arrow = await select.locator("xpath=../*[name()='svg']").boundingBox();
	expect((text?.x ?? 0) + (text?.width ?? 0)).toBeLessThanOrEqual(
		arrow?.x ?? 0,
	);
	// The chosen text follows the language.
	await page.getByLabel("Barcha holatlar").selectOption("draft");
	await page.getByRole("button", { name: "Русский" }).click();
	await expect(
		page.getByLabel("Все статусы").locator("selectedcontent"),
	).toHaveText("Черновик");
	await expect(
		page.getByLabel("Любой остаток").locator("selectedcontent"),
	).toHaveText("Любой остаток");
});

test("a reservation names the product and opens the order", async ({
	page,
}) => {
	await open(page, "/reservations");
	const row = page.getByRole("row").filter({ hasText: "Atlas" });
	await expect(row.locator("img")).toBeVisible();
	await expect(row).toContainText("Qizil M");
	await expect(row).toContainText("2 dona");
	await expect(row).not.toContainText("2.000000");
	await row.getByRole("button", { name: "№1001" }).click();
	await expect(page.getByRole("dialog")).toContainText("Holatlar tarixi");
});

test("the main page has periods, urgent orders and low stock", async ({
	page,
}) => {
	await open(page, "/");
	const main = page.getByRole("main");
	await expect(
		main.getByRole("heading", { name: /E’tibor talab qiladi/ }),
	).toBeInViewport();
	await expect(
		main.getByRole("heading", { name: /Kam qoldiq/ }),
	).toBeInViewport();
	await expect(main).toContainText("Asosiy ombor");
	const period = main.getByRole("group", { name: "Davr" }).first();
	const sales = main.getByRole("button", {
		name: /Savdo.*Kecha|Savdo.*Oldingi/,
	});
	await expect(sales).toContainText("7 000");
	await period.getByRole("button", { name: "30 kun" }).click();
	await expect(sales).toContainText("30 000");
	await period.getByRole("button", { name: "7 kun" }).click();
	await expect(sales).toContainText("Oldingi 7 kun");
	await expect(
		main.getByRole("figure", { name: "Do‘kon dinamikasi" }),
	).toBeVisible();
});

test("the stock groups variants and filters what ran out", async ({ page }) => {
	const asked = await open(page, "/inventory");
	const group = page.getByRole("rowheader").filter({ hasText: "Atlas" });
	await expect(group).toContainText("2 ta variant");
	await expect(page.getByRole("rowheader")).toHaveCount(1);
	await expect(
		page.getByRole("columnheader", { name: "Sotish mumkin" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Tugagan" }).click();
	await expect(page.getByText("Qizil M")).toHaveCount(0);
	expect(asked.at(-1)).toContain("stock=out");
});

test("customers and deliveries show facts instead of IDs", async ({ page }) => {
	await open(page, "/customers");
	const customer = page.getByRole("row").filter({ hasText: "Dilnoza" });
	await expect(customer).toContainText("4");
	await expect(customer).toContainText("23.12.2026");
	await expect(customer).not.toContainText(id(90));
	await page.goto(origin + "/delivery");
	const delivery = page.getByRole("row").filter({ hasText: "№1001" });
	await expect(delivery).toContainText("Toshkent, Chilonzor 5");
	await expect(delivery).toContainText("Bobur");
	await expect(delivery).toContainText("Tayyor");
});

test("the journal is simple until the accounting view is on", async ({
	page,
}) => {
	const asked = await open(page, "/transactions");
	await expect(page.getByRole("row")).toHaveCount(4);
	await expect(page.getByText("Kredit")).toHaveCount(0);
	await expect(
		page.getByRole("row").filter({ hasText: "Ijara" }),
	).toContainText("−2 000");
	await page.getByRole("button", { name: "Kirim", exact: true }).click();
	await expect(page.getByRole("row")).toHaveCount(2);
	expect(asked.at(-1)).toBe("/journal?order=desc&kind=receipt");
	await page.getByRole("button", { name: "Buxgalteriya" }).click();
	await expect(
		page.getByRole("columnheader", { name: "Kredit" }),
	).toBeVisible();
	await expect(page.getByRole("row")).toHaveCount(5);
	await page.reload();
	await expect(
		page.getByRole("columnheader", { name: "Kredit" }),
	).toBeVisible();
});

test("a report has a period, a chart and a file", async ({ page }) => {
	const asked = await open(page, "/reports");
	await expect(page.getByRole("img", { name: /Savdo/ })).toBeVisible();
	const counts = page.getByRole("region", { name: "Savdo natijalari" });
	await expect(counts).toContainText(/Savollar\s*10/);
	await expect(counts).toContainText(/Yangi buyurtmalar\s*3/);
	await expect(counts).toContainText(/To‘lovlar soni\s*2/);
	expect(asked).toContain("/reports/sales/range?from=2026-12-18&to=2026-12-24");
	await expect(page.getByText("18-dek").first()).toBeVisible();
	const waiting = page.waitForEvent("download");
	await page.getByRole("button", { name: "CSV" }).click();
	const file = await waiting;
	expect(file.suggestedFilename()).toBe("hisobot-2026-12-18_2026-12-24.csv");
	const text = await readFile(await file.path(), "utf8");
	expect(text.trim().split("\r\n")).toHaveLength(9);
	expect(text).toContain(
		'"Jami","12345.67","5000.00","0.00","200.50","10","3","60000.00","1","2"',
	);
	await page.getByRole("button", { name: "Davr", exact: true }).click();
	await page.getByLabel("Dan").fill("2026-01-01");
	await expect(page.getByRole("alert")).toContainText("92");
	await page.getByLabel("Dan").fill("2026-12-01");
	await expect
		.poll(() => asked.at(-1))
		.toBe("/reports/sales/range?from=2026-12-01&to=2026-12-24");
});

for (const width of [360, 390, 1440])
	test(`the daily pages fit ${width}`, async ({ page }, info) => {
		await open(page, "/", width);
		for (const [path, text] of [
			["", "Asosiy ombor"],
			["orders", "Dilnoza"],
			["products", "Atlas"],
			["inventory", "Atlas"],
			["reservations", "Atlas"],
			["customers", "Dilnoza"],
			["delivery", "Bobur"],
			["transactions", "Ijara"],
			["reports", "Dilnoza"],
		]) {
			await page.goto(origin + "/" + path);
			await expect(
				page.getByRole("main").getByText(text).first(),
			).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
				path,
			).toBe(width);
			await page.screenshot({
				path: info.outputPath(`${path || "home"}.png`),
				fullPage: true,
			});
		}
		await page.goto(origin + "/orders");
		await page.getByRole("button", { name: "№1001", exact: true }).click();
		await expect(page.getByText("Holatlar tarixi")).toBeVisible();
		await page.screenshot({ path: info.outputPath("order.png") });
	});

test("pending cash hold shows a deadline and an audited extension form", async ({
	page,
}) => {
	await open(page, "/orders", 390);
	let deadline = "2026-12-25T08:00:00Z";
	let payload: Record<string, unknown> | undefined;
	let key: string | undefined;
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				current_hold_expires_at: deadline,
				hold_time_zone: "Asia/Tashkent",
				version: payload ? 2 : 1,
			},
		}),
	);
	await page.route("**/orders/" + id(1) + "/deadline", (route) => {
		payload = route.request().postDataJSON();
		key = route.request().headers()["idempotency-key"];
		deadline = String(payload?.deadline);
		return route.fulfill({ json: { order_id: id(1) } });
	});
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await expect(
		drawer.getByText("Mahsulot shu vaqtgacha band", { exact: true }),
	).toBeVisible();
	await drawer.getByRole("button", { name: "Uzaytirish", exact: true }).click();
	await drawer.getByLabel("Qo‘shimcha soat").fill("2");
	await drawer.getByLabel("Sabab", { exact: true }).fill("Mijoz so‘radi");
	await drawer.getByRole("button", { name: "Saqlash", exact: true }).click();
	await expect(
		drawer.getByRole("button", { name: "Uzaytirish", exact: true }),
	).toBeVisible();
	expect(payload).toMatchObject({
		expected_version: 1,
		deadline: "2026-12-25T10:00:00.000Z",
		reason: "Mijoz so‘radi",
	});
	expect(key).toBeTruthy();
});

test("physical pickup is separate from payment and completion", async ({
	page,
}) => {
	await open(page, "/orders", 390);
	let handed: string | null = null;
	let body: Record<string, unknown> | undefined;
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "ready",
				version: handed ? 4 : 3,
				payment: { status: "unpaid", method: "cash" },
				paid_minor: "0",
				pickup: {
					ready_at: "2026-12-22T08:00:00Z",
					due_at: "2026-12-24T08:00:00Z",
					overdue_at: "2026-12-24T08:00:01Z",
					handed_at: handed,
				},
				hold_time_zone: "Asia/Tashkent",
			},
		}),
	);
	await page.route("**/orders/" + id(1) + "/transitions", (route) => {
		body = route.request().postDataJSON();
		handed = "2026-12-24T08:30:00Z";
		return route.fulfill({ json: { order_id: id(1) } });
	});
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await expect(drawer.getByText(/Muddat o‘tdi. Mijoz/)).toBeVisible();
	await expect(
		drawer.getByRole("button", {
			name: "Topshirilganini belgilash",
			exact: true,
		}),
	).toBeEnabled();
	await drawer
		.getByRole("button", { name: "Topshirilganini belgilash", exact: true })
		.click();
	await expect(
		drawer.getByRole("button", { name: "Buyurtmani yakunlash", exact: true }),
	).toBeDisabled();
	await expect(
		drawer.getByText(/Buyurtma mijozda. To‘lovni kassir yoki do‘kon egasi/),
	).toBeVisible();
	await expect(
		drawer.getByRole("button", {
			name: "Buyurtmani bekor qilish",
			exact: true,
		}),
	).toHaveCount(0);
	expect(body).toMatchObject({ expected_version: 3, status: "handed_over" });
});

test("return approval, physical receipt and confirmed money are separate on mobile", async ({
	page,
}) => {
	await open(page, "/orders", 390);
	let approved = false,
		received = false,
		refunded = false;
	const requests: {
		path: string;
		key: string;
		body: Record<string, unknown>;
	}[] = [];
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "completed",
				total_minor: "32000000",
				paid_minor: refunded ? "25000000" : "32000000",
				payment: {
					status: "paid",
					method: "cash",
					payable_minor: approved ? "25000000" : "32000000",
					refund_due_minor: approved && !refunded ? "7000000" : "0",
				},
				can_receive_returns: true,
				can_refund_returns: true,
				lines: [
					{
						line_no: 1,
						sku: "R",
						name: "Atlas",
						quantity: "1",
						unit: "dona",
						total_minor: "7000000",
					},
				],
				receipts: [
					{ id: id(71), method: "cash", amount_minor: "32000000", at: at(23) },
				],
				returns: approved
					? [
							{
								id: id(72),
								line_no: 1,
								name: "Atlas",
								unit: "dona",
								quantity: "1",
								amount_minor: "7000000",
								reason: "Sinov",
								received_at: received ? at(24) : null,
								good_quantity: received ? "1" : "",
							},
						]
					: [],
			},
		}),
	);
	for (const suffix of [
		"/orders/" + id(1) + "/returns",
		"/orders/" + id(1) + "/returns/" + id(72) + "/receive",
		"/payments/" + id(71) + "/refunds",
		"/payments/" + id(71) + "/refunds/confirm",
	]) {
		await page.route("**" + suffix, (route) => {
			requests.push({
				path: suffix,
				key: route.request().headers()["idempotency-key"],
				body: route.request().postDataJSON(),
			});
			if (suffix.endsWith("/returns")) approved = true;
			if (suffix.endsWith("/receive")) received = true;
			if (suffix.endsWith("/confirm")) refunded = true;
			return route.fulfill({ json: { id: id(72), return_id: id(72) } });
		});
	}
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await drawer
		.getByRole("button", { name: "Mahsulotni qaytarib olish" })
		.click();
	await drawer.getByLabel("Sabab", { exact: true }).fill("Sinov");
	await drawer
		.getByRole("button", { name: "Mahsulot qaytarilishini tasdiqlash" })
		.click();
	await expect(
		drawer.getByText("Mahsulot hali omborga qaytmagan"),
	).toBeVisible();
	await expect(drawer.getByText("Mijozga qaytarish kerak")).toBeVisible();
	await drawer
		.getByRole("button", {
			name: "Mahsulotni omborga qabul qilish",
			exact: true,
		})
		.click();
	await drawer
		.getByRole("combobox", { name: "Ombor", exact: true })
		.selectOption(id(70));
	await drawer
		.getByRole("button", { name: "Qabul qilishni tasdiqlash" })
		.click();
	await expect(drawer.getByText("Omborga qabul qilindi: 1")).toBeVisible();
	await drawer
		.getByRole("button", { name: "Pulni qaytarish", exact: true })
		.click();
	await drawer
		.getByRole("combobox", { name: "Asl to‘lov", exact: true })
		.selectOption(id(71));
	await drawer.getByLabel("Summa (so‘m)").fill("70000");
	await drawer.getByLabel("Sabab", { exact: true }).fill("Sinov");
	await drawer
		.getByRole("button", { name: "Qaytariladigan pulni ajratish" })
		.click();
	await expect(
		drawer.getByRole("button", { name: "Pul qaytarildi", exact: true }),
	).toBeVisible();
	expect(refunded).toBe(false);
	await drawer
		.getByRole("button", { name: "Pul qaytarildi", exact: true })
		.click();
	await expect(drawer.getByText("Mijozga qaytarish kerak")).toHaveCount(0);
	expect(requests).toHaveLength(4);
	expect(requests[0].body).toMatchObject({ line_no: 1, quantity: "1" });
	expect(requests[1].body).toMatchObject({
		warehouse_id: id(70),
		good_quantity: "1",
	});
	expect(requests[2].body).toMatchObject({ amount_minor: "7000000" });
	expect(requests[3].key).toBe(requests[2].key);
});

test("manual transfer retry needs explicit verified no money and reason", async ({
	page,
}) => {
	await open(page, "/orders", 390);
	let payload: Record<string, unknown> | undefined;
	let key = "";
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "pending",
				version: 3,
				can_confirm_no_money: true,
				payment: {
					status: "rejected",
					method: "transfer",
					payment_deadline: "2026-12-24T08:00:00Z",
					retry_blocked: !payload,
					retry_verified: !!payload,
					retry_until: payload?.deadline,
				},
			},
		}),
	);
	await page.route("**/orders/" + id(1) + "/deadline", (route) => {
		payload = route.request().postDataJSON();
		key = route.request().headers()["idempotency-key"];
		return route.fulfill({ json: { order_id: id(1) } });
	});
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await drawer.getByRole("button", { name: "Yana imkon berish" }).click();
	await drawer.getByLabel("Sabab", { exact: true }).fill("Bank tekshirildi");
	await expect(
		drawer.getByRole("button", { name: "Saqlash", exact: true }),
	).toBeDisabled();
	await drawer.getByLabel("Chek bo‘yicha pul tushmaganini tekshirdim.").check();
	await drawer.getByRole("button", { name: "Saqlash", exact: true }).click();
	await expect(
		drawer.getByRole("button", { name: "Yana imkon berish" }),
	).toBeVisible();
	expect(payload).toMatchObject({
		expected_version: 3,
		no_money_confirmed: true,
		reason: "Bank tekshirildi",
	});
	expect(key).toBeTruthy();
});

test("cashier can record a verified late credit without reopening the order", async ({
	page,
}) => {
	await open(page, "/orders", 390, ["finance.record"]);
	let payload: Record<string, unknown> | undefined;
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "cancelled",
				paid_minor: payload ? "9600000" : "0",
				payment: {
					status: payload ? "partial" : "unpaid",
					method: "transfer",
					payable_minor: "0",
					refund_due_minor: payload ? "9600000" : "0",
					stock_review: !!payload,
					remaining_minor: "0",
					received_minor: payload ? "9600000" : "0",
				},
			},
		}),
	);
	await page.route("**/orders/" + id(1) + "/payments", (route) => {
		payload = route.request().postDataJSON();
		return route.fulfill({ status: 201, json: { id: id(70) } });
	});
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await drawer
		.getByRole("button", { name: "Kelgan pulni qo‘lda yozish", exact: true })
		.click();
	await drawer
		.getByRole("textbox", { name: "Summa", exact: true })
		.fill("96000");
	await drawer.getByLabel("Bank o‘tkazmasi raqami").fill("BANK-LATE");
	await drawer.getByLabel("Nega qo‘lda yozyapsiz").fill("Kech tushgan pul");
	await drawer.getByLabel("Pul haqiqatan keldi.").check();
	await drawer.getByRole("button", { name: "To‘lovni saqlash" }).click();
	await expect(
		drawer.getByText("Mijozga qaytarish kerak", { exact: true }),
	).toBeVisible();
	await expect(
		drawer.getByText("Bekor qilingan", { exact: true }),
	).toBeVisible();
	await expect(
		drawer.getByText(/Yopilgan buyurtma qayta ochilmaydi/),
	).toBeVisible();
	expect(payload).toMatchObject({
		amount_minor: "9600000",
		currency: "UZS",
		method: "bank",
		reference: "BANK-LATE",
		actual_reason: "Kech tushgan pul",
		confirmed: true,
	});
});

test("late receipt reconciliation appears as an actionable dashboard task", async ({
	page,
}) => {
	await open(page, "/", 390);
	await page.route("**/dashboard*", (route) => {
		const data = answers["/dashboard"](new URLSearchParams()) as {
			items: object[];
		};
		return route.fulfill({
			json: {
				...data,
				items: [
					...data.items,
					{
						Kind: "review",
						ID: id(1),
						OrderID: id(1),
						OrderNumber: 1000 + 1,
						Value: "cancelled",
						Day: 0,
						Total: "9600000",
					},
				],
			},
		});
	});
	await page.reload();
	const heading = page.getByRole("heading", {
		name: /To‘lov yoki qoldiqni tekshirish kerak/,
	});
	await expect(heading).toBeVisible();
	await expect(page.getByText(/Qaytarilishi kerak: 96/)).toBeVisible();
	// The existing order drawer is reused; it remains the authorized detail.
	const task = page
		.locator("section,div")
		.filter({ has: heading })
		.filter({ has: page.getByText(/Qaytarilishi kerak: 96/) })
		.last();
	await task.getByRole("button", { name: "№1001", exact: true }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
});

for (const width of [360, 390, 1440])
	test(
		"dashboard separates counts and next actionable work " + width,
		async ({ page }, info) => {
			await open(page, "/", width, ["finance.record"]);
			await page.route("**/payment-receipts", (route) =>
				route.fulfill({
					json: {
						pending: 2,
						items: [2, 1].map((n) => ({
							attempt_id: id(90 + n),
							order_id: id(n),
							order_number: 1000 + n,
							customer: "Sinov " + n,
							amount_minor: "100000",
							currency: "UZS",
							submitted_at: at(24),
							total_minor: "100000",
							advance_minor: "0",
							due_minor: "100000",
							order_status: "pending",
						})),
					},
				}),
			);
			await page.route("**/dashboard*", (route) => {
				const d = answers["/dashboard"](new URLSearchParams()) as Record<
					string,
					unknown
				>;
				return route.fulfill({
					json: {
						...d,
						actions: {
							...(d.actions as object),
							"order.read": "store",
							"finance.record": "store",
						},
						work: [
							{
								kind: "hold_overdue",
								id: id(4),
								order_id: id(4),
								order_number: 1000 + 4,
								due: at(23),
								count: 1,
							},
							{
								kind: "receipt",
								id: id(1),
								order_id: id(1),
								order_number: 1000 + 1,
								due: at(24),
								count: 1,
							},
							{
								kind: "prepare",
								id: id(2),
								order_id: id(2),
								order_number: 1000 + 2,
								due: at(24),
								count: 2,
							},
							{
								kind: "cash_settle",
								id: id(3),
								order_id: id(3),
								order_number: 1000 + 3,
								due: at(24),
								count: 1,
							},
						],
						trend: trend.slice(0, 30).map((v, i) => ({
							...v,
							inquiries: i ? "0" : "10",
							orders: i ? "0" : "3",
							order_value_minor: i ? "0" : "135000000",
							payment_count: i ? "0" : "2",
							net_receipts_minor: i ? "0" : "90000000",
						})),
					},
				});
			});
			await page.reload();
			const main = page.getByRole("main");
			await expect(
				main.getByRole("heading", { name: "Bugungi ishlar", exact: true }),
			).toBeVisible();
			await expect(main.getByText("Savollar", { exact: true })).toBeVisible();
			await expect(
				main.getByText("Buyurtmalar summasi", { exact: true }),
			).toBeVisible();
			await expect(
				main.getByText("Qaytarilgan puldan keyin qolgani", { exact: true }),
			).toBeVisible();
			await expect(main.getByText(/900\s000 so‘m/)).toBeVisible();
			await main
				.getByRole("button", { name: /Band qilish vaqti tugagan/ })
				.click();
			await expect(main.getByText(/Muddat:/)).toBeVisible();
			await main
				.getByRole("button", { name: /Buyurtmani tayyorlash 2/ })
				.click();
			await main
				.getByRole("button", { name: "№1002", exact: true })
				.first()
				.click();
			await expect(page.getByRole("dialog")).toBeVisible();
			await page.getByRole("button", { name: "Yopish" }).click();
			await main
				.getByRole("button", { name: /Kuryerdan naqd qabul qilish/ })
				.click();
			await expect(
				main.getByRole("button", { name: "№1003", exact: true }),
			).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await main.screenshot({ path: info.outputPath("work-queue.png") });
			if (width < 768)
				await page.getByRole("button", { name: "Menyu", exact: true }).click();
			await page.getByRole("button", { name: "Русский" }).click();
			if (width < 768)
				await page
					.getByRole("navigation")
					.getByRole("link", { name: "Главная", exact: true })
					.click();
			await expect(
				main.getByRole("heading", { name: "Задачи на сегодня" }),
			).toBeVisible();
			await main
				.getByRole("button", { name: /Время бронирования закончилось/ })
				.click();
			await expect(main.getByText(/Срок:/)).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await main.getByRole("button", { name: /Проверить чек/ }).click();
			await main.getByRole("link", { name: /Проверить №1001/ }).click();
			await expect(
				page.getByRole("heading", { name: /Чеки на проверке/ }),
			).toBeVisible();
			await expect(page.getByRole("article").first()).toContainText("№1001");
		},
	);

test("CLICK refund needs separate review, cannot be manually confirmed on mobile", async ({
	page,
}, info) => {
	await open(page, "/orders", 390);
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "completed",
				total_minor: "32000000",
				paid_minor: "32000000",
				can_refund_returns: true,
				payment: {
					status: "paid",
					method: "click",
					payable_minor: "25000000",
					refund_due_minor: "7000000",
				},
				receipts: [
					{ id: id(71), method: "click", amount_minor: "32000000", at: at(23) },
				],
			},
		}),
	);
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await expect(
		drawer.getByText(/CLICK orqali qaytarish alohida tekshiruvni talab qiladi/),
	).toBeVisible();
	await expect(
		drawer.getByRole("button", { name: "Pulni qaytarish", exact: true }),
	).toHaveCount(0);
	await expect(
		drawer.getByRole("button", { name: "Pul qaytarildi", exact: true }),
	).toHaveCount(0);
	await drawer
		.getByText(/CLICK orqali qaytarish alohida/)
		.scrollIntoViewIfNeeded();
	await drawer.screenshot({ path: info.outputPath("click-refund-review.png") });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
});

test("unconfirmed CLICK payment hides ordinary receipt action (RU desktop)", async ({
	page,
}) => {
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	await open(page, "/orders", 1440, ["finance.record"]);
	await page.route("**/orders/" + id(1), (route) =>
		route.fulfill({
			json: {
				...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
					string,
					unknown
				>),
				status: "pending",
				total_minor: "32000000",
				paid_minor: "0",
				payment: {
					status: "unpaid",
					method: "click",
					payable_minor: "32000000",
					provider_pending: true,
				},
				receipts: [],
			},
		}),
	);
	await page.getByRole("button", { name: "№1001", exact: true }).click();
	const drawer = page.getByRole("dialog");
	await expect(
		drawer.getByText(/Статус оплаты CLICK пока не подтверждён/),
	).toBeVisible();
	await expect(
		drawer.getByRole("button", { name: "Записать полученные деньги вручную" }),
	).toHaveCount(0);
	await expect(
		drawer.getByRole("button", { name: "Принять оплату" }),
	).toHaveCount(0);
});

const words = {
	uz: {
		order: ["Buyurtmani tasdiqlash", "Buyurtmani bekor qilish"],
		cancel: "Bekor qilish",
		stock: ["Omborda bor", "Band qilingan", "Sotish mumkin"],
	},
	ru: {
		order: ["Подтвердить заказ", "Отменить заказ"],
		cancel: "Отменить",
		stock: ["Есть на складе", "Забронировано", "Можно продать"],
	},
};
for (const lang of ["uz", "ru"] as const)
	for (const scheme of ["light", "dark"] as const)
		for (const width of [320, 360, 1440])
			test(`orders and stock name each state and action (${lang}, ${scheme}, ${width})`, async ({
				page,
			}) => {
				const w = words[lang];
				const fits = async (name: string) => {
					expect(
						await page.evaluate(() => document.documentElement.scrollWidth),
					).toBe(width);
					// The order window scrolls on its own.
					expect(
						await page
							.getByRole("dialog")
							.locator(".overflow-y-auto")
							.evaluateAll((boxes) =>
								boxes.some((box) => box.scrollWidth > box.clientWidth),
							),
					).toBe(false);
					if (process.env.SCREENSHOTS)
						await page.screenshot({
							path: `${process.env.SCREENSHOTS}/${name}-${lang}-${scheme}-${width}.png`,
						});
				};
				await page.addInitScript(
					([language, theme]) => {
						localStorage.setItem("tezroq:lang", language);
						localStorage.setItem("tezroq:theme", theme);
					},
					[lang, scheme],
				);
				await open(page, "/orders", width, ["finance.record"]);
				await expect(
					page.getByRole("button", { name: `№1001: ${w.order[0]}` }),
				).toBeVisible();
				await fits("orders");
				await page.getByRole("button", { name: "№1001", exact: true }).click();
				const drawer = page.getByRole("dialog");
				for (const name of w.order)
					await expect(
						drawer.getByRole("button", { name, exact: true }),
					).toBeVisible();
				await expect(
					drawer.getByRole("button", { name: w.cancel, exact: true }),
				).toHaveCount(0);
				await fits("order");

				await page.goto(origin + "/inventory");
				for (const name of w.stock)
					await expect(
						page.getByText(name, { exact: true }).locator("visible=true"),
					).not.toHaveCount(0);
				await fits("inventory");
			});

for (const lang of ["uz", "ru"] as const)
	test(`the return and money forms fit 320 px and say what closes (${lang})`, async ({
		page,
	}) => {
		const ru = lang === "ru";
		await page.addInitScript(
			(value) => localStorage.setItem("tezroq:lang", value),
			lang,
		);
		await open(page, "/orders", 320, ["finance.record"]);
		await page.route("**/orders/" + id(1), (route) =>
			route.fulfill({
				json: {
					...(answers["/orders/" + id(1)](new URLSearchParams()) as Record<
						string,
						unknown
					>),
					status: "completed",
					total_minor: "32000000",
					paid_minor: "32000000",
					payment: {
						status: "paid",
						method: "cash",
						payable_minor: "25000000",
						received_minor: "33000000",
						refunded_minor: "1000000",
						refund_due_minor: "7000000",
					},
					can_receive_returns: true,
					can_refund_returns: true,
					lines: [
						{
							line_no: 1,
							sku: "R",
							name: "Atlas",
							quantity: "1",
							unit: "dona",
							total_minor: "7000000",
						},
					],
					receipts: [
						{
							id: id(71),
							method: "cash",
							amount_minor: "32000000",
							at: at(23),
						},
					],
					returns: [],
				},
			}),
		);
		await page.route("**/payments/" + id(71) + "/refunds", (route) =>
			route.fulfill({ json: { id: id(72) } }),
		);
		await page.getByRole("button", { name: "№1001", exact: true }).click();
		const drawer = page.getByRole("dialog");
		const press = (name: string) =>
			drawer.getByRole("button", { name, exact: true }).click();
		const fits = () =>
			expect
				.poll(() =>
					drawer
						.locator(".overflow-y-auto")
						.evaluateAll((boxes) =>
							boxes.map((box) => box.scrollWidth - box.clientWidth),
						),
				)
				.toEqual([0]);

		await fits();
		await press(ru ? "Оформить возврат товара" : "Mahsulotni qaytarib olish");
		await fits();
		await press(ru ? "Закрыть без сохранения" : "Saqlamasdan yopish");
		await expect(
			drawer.getByRole("button", {
				name: ru ? "Оформить возврат товара" : "Mahsulotni qaytarib olish",
			}),
		).toBeVisible();

		await press(ru ? "Вернуть деньги" : "Pulni qaytarish");
		await drawer
			.getByLabel(ru ? "Исходный платёж" : "Asl to‘lov")
			.selectOption(id(71));
		await drawer.getByLabel(ru ? "Сумма (сум)" : "Summa (so‘m)").fill("70000");
		await drawer
			.getByLabel(ru ? "Причина" : "Sabab", { exact: true })
			.fill("Test");
		await fits();
		await press(
			ru ? "Отложить деньги для возврата" : "Qaytariladigan pulni ajratish",
		);
		await expect(
			drawer.getByRole("button", {
				name: ru
					? "Убрать из отложенных (деньги не переданы)"
					: "Pul ajratishni bekor qilish (pul berilmagan)",
			}),
		).toBeVisible();
		await fits();
		if (process.env.SCREENSHOTS)
			await drawer.screenshot({
				path: `${process.env.SCREENSHOTS}/refund-${lang}-320.png`,
			});
	});
