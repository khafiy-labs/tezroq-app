import { expect, type Page, test } from "@playwright/test";
import { overflow, shot } from "./product-api";
import { type State, salesState } from "./sales-mock";

// The API here follows contracts/openapi/policy.yaml.
// database/sales_state_test.go checks the real rules of B05, B11 and D21.
const origin = "https://sales.test";
type Options = NonNullable<Parameters<typeof salesState>[0]>;

async function open(
	page: Page,
	start: Options & {
		path_?: string;
		permissions?: string[];
		setup?: string;
		industry?: string;
	} = {},
) {
	const {
		path_: at = "sales",
		permissions,
		setup,
		industry,
		...options
	} = start;
	const store = {
		options: { version: 1, ...options } as Options,
		calls: [] as [string, unknown][],
		/** Status and code of the next change. */
		refusal: undefined as [number, string] | undefined,
	};
	await page.route(`${origin}/**`, (route) => {
		const { pathname } = new URL(route.request().url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${
					pathname.startsWith("/assets/") ? pathname : "/index.html"
				}`,
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "a",
							organization_id: "org",
							name: "Rayhon Cakes",
							role: "owner",
							active: true,
							setup,
							hidden_sections: store.options.hidden,
							permissions: permissions ?? [
								"store.read",
								"store.settings_update",
								"store.sales_manage",
								"catalog.read",
								"catalog.write",
								"inventory.read",
								"order.read",
								"delivery.read",
								"chat.read",
							],
						},
					],
				},
			});
		const method = route.request().method();
		const path = pathname.slice("/api/v1/stores/a/".length);
		if (path === "setup")
			return route.fulfill({
				json: {
					version: 2,
					answers: { industry, purchase: "self" },
					completed_at: "2026-12-24T10:00:00Z",
				},
			});
		if (path === "dashboard")
			return route.fulfill({
				json: {
					items: [],
					orders: true,
					finance: false,
					stock: false,
					actions: {},
				},
			});
		if (path === "sales-state" && method === "POST") {
			const body = route.request().postDataJSON();
			store.calls.push(["state", body]);
			if (store.refusal) {
				const [status, code] = store.refusal;
				store.refusal = undefined;
				return route.fulfill({ status, json: { error: { code } } });
			}
			store.options = {
				...store.options,
				version: (store.options.version ?? 0) + 1,
				state: body.state as State,
			};
		}
		if (path === "sales-state/sections") {
			const body = route.request().postDataJSON();
			store.calls.push(["sections", body]);
			store.options = { ...store.options, hidden: body.hidden };
		}
		if (path.startsWith("sales-state"))
			return route.fulfill({ json: salesState(store.options) });
		return route.fulfill({ status: 404, json: {} });
	});
	await page.goto(`${origin}/${at}`);
	return store;
}
const card = (page: Page, name: string) =>
	page
		.getByRole("main")
		.locator("section")
		.filter({ has: page.getByRole("heading", { name, exact: true }) });
const dialog = (page: Page) => page.getByRole("alertdialog");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

for (const width of [360, 1440])
	test(`D21: a pause names the open work and keeps it ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		const store = await open(page, {
			path: "quote",
			work: { orders: 2, offers: 1, questions: 3 },
		});
		const now = card(page, "Hozirgi holat");
		await expect(now).toContainText("Buyurtmalar ochiq");
		await expect(now.getByRole("listitem")).toHaveText([
			"Taklif Qabul qilinadi",
			"Savol Qabul qilinadi",
		]);
		await button(page, "Vaqtincha yopish").click();
		await expect(dialog(page)).toContainText(
			"Yangi buyurtma, savol va taklif qabul qilinmaydi. Ochiq ishlar davom etadi: 2 ta buyurtma, 3 ta savol. Javobsiz 1 ta taklifni qabul qilib bo‘lmaydi",
		);
		await dialog(page).getByRole("button", { name: "Bekor qilish" }).click();
		expect(store.calls).toEqual([]);
		await button(page, "Vaqtincha yopish").click();
		await dialog(page)
			.getByRole("button", { name: "Yopish", exact: true })
			.click();
		await expect(now).toContainText("Vaqtincha yopiq");
		await expect(now.getByRole("listitem")).toHaveText([
			"Taklif Yopiq",
			"Savol Yopiq",
		]);
		await expect(now).toContainText(
			"Yakunlash kerak: 2 ta buyurtma, 1 ta javobsiz taklif, 3 ta savol",
		);
		expect(store.calls).toEqual([
			["state", { expected_version: 1, state: "paused" }],
		]);
		expect(await overflow(page)).toBe(0);
		await shot(page, `savdo-holati-${width}`);
		await button(page, "Savdoni qayta ochish").click();
		await expect(dialog(page)).toContainText(
			"Sotuvchi ma’lumotlari va oferta ilovada tekshirilmagan",
		);
		await expect(dialog(page)).toContainText("Fiskal chek va to‘lov hisobini");
		await dialog(page).getByRole("button", { name: "Ochish" }).click();
		await expect(now).toContainText("Buyurtmalar ochiq");
		expect(store.calls[1]).toEqual([
			"state",
			{ expected_version: 2, state: "live" },
		]);
	});

test("B05: a store opens only inquiries while money is not ready", async ({
	page,
}) => {
	const store = await open(page, {
		state: "draft",
		ready: ["product", "bot", "question_test"],
	});
	const now = card(page, "Hozirgi holat");
	// Orders are not ready, so nothing offers to open them.
	await expect(button(page, "Buyurtmalarni ochish")).toHaveCount(0);
	await expect(button(page, "Vaqtincha yopish")).toHaveCount(0);
	await expect(
		now.getByRole("link", { name: "Savdo shartlarini belgilash" }),
	).toHaveAttribute("href", "/terms");
	await button(page, "Faqat so‘rovlarni ochish").click();
	await expect(dialog(page)).toContainText(
		"Yangi buyurtma, taklif va uning to‘lovi yopiq bo‘ladi",
	);
	await expect(dialog(page)).toContainText(
		"maxfiylik shartlari tekshirilmagan",
	);
	await expect(dialog(page)).not.toContainText("Fiskal chek");
	await dialog(page).getByRole("button", { name: "Ochish" }).click();
	await expect(now).toContainText("So‘rovlar ochiq");
	await expect(now.getByRole("listitem")).toHaveText([
		"Buyurtma Yopiq",
		"Savol Qabul qilinadi",
	]);
	expect(store.calls).toEqual([
		["state", { expected_version: 1, state: "inquiries_only" }],
	]);
});

test("P7 pilot readiness remains unverified in Russian on mobile", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	const store = await open(page, { state: "draft" });
	const list = card(page, "Готовность");
	const legal = list
		.getByRole("listitem")
		.filter({ hasText: "Продавец и оферта" });
	await expect(legal).toContainText("Не проверено");
	await expect(legal).toContainText("фискальный чек и счёт для оплаты");
	await button(page, "Открыть заказы").click();
	await expect(dialog(page)).toContainText(
		"Данные продавца и оферта в приложении не проверены",
	);
	await expect(dialog(page)).toContainText("фискальный чек и счёт для оплаты");
	await expect(
		dialog(page).getByRole("button", { name: "Отмена" }),
	).toBeVisible();
	expect(await overflow(page)).toBe(0);
	await shot(page, "pilot-readiness-ru-390");
	await dialog(page).getByRole("button", { name: "Отмена" }).click();
	expect(store.calls).toEqual([]);
});

test("B11: a service that does not work is not ready in an open store", async ({
	page,
}) => {
	const off = {
		status: "error",
		issues: [{ code: "METHOD_OFF", path: "terms.payments[0].method" }],
	};
	await open(page, {
		changed: {
			sales_policy: off,
			bot: {
				status: "error",
				issues: [{ code: "BOT_TOKEN_REVOKED", path: "bot" }],
			},
			question_test: { status: "unavailable" },
		},
	});
	const now = card(page, "Hozirgi holat");
	await expect(now.getByRole("alert")).toHaveText(
		"Savdo ochiq, lekin ba’zi xizmatlar ishlamayapti.",
	);
	await expect(now.getByRole("listitem").first()).toHaveText("Buyurtma Yopiq");
	const list = card(page, "Tayyorlik ro‘yxati");
	await expect(list).toContainText("2 / 6");
	const row = (name: string) =>
		list.getByRole("listitem").filter({ hasText: name });
	await expect(row("Savdo shartlari")).toContainText(
		"Bu to‘lov usuli o‘chirilgan",
	);
	await expect(row("Telegram bot")).toContainText("Bot kaliti ishlamayapti");
	await expect(row("Sinov savoli")).toContainText(
		"Xabarlar xizmati hozir ishlamayapti",
	);
	for (const name of ["Savdo shartlari", "Telegram bot", "Sinov savoli"])
		await expect(row(name).getByText("Tayyor", { exact: true })).toHaveCount(0);
	await expect(row("Mahsulot").getByText("Tayyor")).toBeVisible();
	// The panel cannot check the offer, so it is never ready.
	await expect(row("Sotuvchi va oferta")).toContainText("Tekshirilmagan");
	await expect(row("Sotuvchi va oferta")).toContainText(
		"Ilova buni hozircha tekshirmaydi",
	);

	// The first page says the same and leads to the first repair.
	await page.goto(origin);
	const first = page.getByRole("region", { name: "Savdo holati" });
	await expect(first).toContainText("ba’zi xizmatlar ishlamayapti");
	await expect(first.getByRole("link").first()).toHaveText(
		"Savdo shartlarini tuzatish",
	);
});

test("the questions are open, closed or out of order", async ({ page }) => {
	const now = card(page, "Hozirgi holat");
	const item = now.getByRole("listitem").filter({ hasText: "Savol" });
	await open(page);
	await expect(item).toContainText("Qabul qilinadi");
	await open(page, { consultation: false });
	await expect(item).toContainText("Yopiq");
	await expect(
		now.getByRole("link", { name: "Savdo shartlarini o‘zgartirish" }),
	).toHaveAttribute("href", "/terms");
	await open(page, { silent: "BOT_TOKEN_REVOKED" });
	await expect(item).toContainText("Ishlamayapti");
	await expect(now).toContainText("Bot kaliti ishlamayapti.");
	await expect(
		now.getByRole("link", { name: "Kalitni almashtirish" }),
	).toHaveAttribute("href", "/bot");
	await expect(
		card(page, "Menyu bo‘limlari")
			.getByRole("listitem")
			.filter({ hasText: "Xabarlar" }),
	).toContainText("Savollar kelmayapti");
});

test("a refused change shows the reason and the state of the server", async ({
	page,
}) => {
	const store = await open(page);
	await expect(button(page, "Vaqtincha yopish")).toBeVisible();
	store.refusal = [409, "STALE_STATE"];
	store.options = { ...store.options, version: 5 };
	await button(page, "Vaqtincha yopish").click();
	await dialog(page)
		.getByRole("button", { name: "Yopish", exact: true })
		.click();
	await expect(page.getByRole("alert")).toContainText("boshqa joyda o‘zgardi");
	await button(page, "Vaqtincha yopish").click();
	await dialog(page)
		.getByRole("button", { name: "Yopish", exact: true })
		.click();
	await expect(card(page, "Hozirgi holat")).toContainText("Vaqtincha yopiq");
	expect(store.calls.map(([, body]) => body)).toEqual([
		{ expected_version: 1, state: "paused" },
		{ expected_version: 5, state: "paused" },
	]);
});

test("only the owner changes the state", async ({ page }) => {
	await open(page, {
		permissions: ["store.read", "store.settings_update", "catalog.read"],
	});
	await expect(
		page.getByText("Savdo holatini faqat do‘kon egasi o‘zgartiradi"),
	).toBeVisible();
	await expect(button(page, "Vaqtincha yopish")).toHaveCount(0);
});

test("a hidden section leaves the menu, and its work stays in view", async ({
	page,
}) => {
	const store = await open(page, {
		work: { questions: 2 },
		consultation: false,
	});
	const menu = page.getByRole("navigation").first();
	await expect(menu.getByRole("link", { name: "Xabarlar" })).toBeVisible();
	const row = card(page, "Menyu bo‘limlari")
		.getByRole("listitem")
		.filter({ hasText: "Xabarlar" });
	// Off for new work and hidden in the menu are two settings.
	await expect(row).toContainText("Yangi ish uchun o‘chirilgan");
	await expect(row).toContainText("Yakunlash kerak: 2");
	const shown = page.getByRole("switch", {
		name: "Xabarlar menyuda ko‘rinsin",
	});
	await expect(shown).toBeChecked();
	await shown.click();
	await expect(shown).not.toBeChecked();
	await expect(menu.getByRole("link", { name: "Xabarlar" })).toHaveCount(0);
	await expect(menu.getByRole("link", { name: "Ombor" })).toBeVisible();
	expect(store.calls).toEqual([["sections", { hidden: ["messages"] }]]);

	await page.goto(origin);
	const left = page.getByRole("region", { name: "Savdo holati" });
	await expect(left).toContainText("Yashirilgan bo‘limda yakunlash kerak");
	await left.getByRole("link", { name: "Xabarlar (2)" }).click();
	await expect(page).toHaveURL(`${origin}/messages`);
	await page.goto(`${origin}/menu`);
	await expect(
		page.getByRole("main").getByRole("link", { name: "Ombor" }),
	).toBeVisible();
	await expect(
		page.getByRole("main").getByRole("link", { name: "Xabarlar" }),
	).toHaveCount(0);
});

for (const [industry, label] of [
	["clothing", "Birinchi modelni qo‘shish"],
	["flowers", "Guldasta qo‘shish"],
	["other", "Mahsulot qo‘shish"],
])
	test(`the first action of ${industry}`, async ({ page }) => {
		await open(page, {
			path_: "",
			state: "draft",
			ready: [],
			setup: "done",
			industry,
		});
		const first = page.getByRole("region", { name: "Nimadan boshlaysiz" });
		await expect(first.getByRole("link").first()).toHaveText(label);
		await expect(first).toContainText(
			"Savdo shartlari → Telegram bot → Sinov buyurtmasi",
		);
	});

test("a store that sells without a problem has no reminder", async ({
	page,
}) => {
	const answer = page.waitForResponse("**/sales-state");
	await open(page, { path_: "" });
	await answer;
	await expect(page.getByText("E’tibor talab qiladi")).toBeVisible();
	await expect(page.getByRole("region", { name: "Savdo holati" })).toHaveCount(
		0,
	);
});
