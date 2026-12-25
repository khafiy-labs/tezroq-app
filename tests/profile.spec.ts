import { expect, type Page, test } from "@playwright/test";
import { delivery, offered, pickup, sells } from "./options-mock";

// The API here follows contracts/openapi/buyer.yaml and customers.yaml.
// database/profile_test.go runs the same rules against the real API.
const origin = "https://profile.test";
const id = "11111111-2222-3333-4444-555555555555";
const empty = {
	saved: false,
	name: "Ali Valiyev",
	phone: "",
	phone_verified: false,
	username: "ali_v",
	telegram_phone: "",
	can_request_contact: true,
	addresses: [] as { address: string; zone: string }[],
	recipients: [] as {
		name: string;
		phone: string;
		address: string;
		zone: string;
	}[],
};
const kept = {
	...empty,
	saved: true,
	name: "Ali aka",
	phone: "+998901234567",
	addresses: [
		{ address: "Chilonzor 9", zone: "Chilonzor" },
		{ address: "Sergeli 1, 2-kirish, 14-xonadon", zone: "Sergeli" },
	],
	recipients: [
		{
			name: "Vali",
			phone: "+998901112244",
			address: "Yunusobod 4",
			zone: "Chilonzor",
		},
	],
};

async function shop(
	page: Page,
	profile: typeof empty,
	{ telegram = true, shares = true } = {},
) {
	const state = {
		profile,
		status: 200,
		delay: 0,
		reads: 0,
		deleted: 0,
		/** Phone that the bot gets when the buyer agrees. */
		contact: "",
		orders: [] as Record<string, unknown>[],
	};
	await page.setViewportSize({ width: 360, height: 780 });
	// Without signed data there is no account, and the shop keeps only a draft.
	await page.addInitScript(
		({ shares, telegram }) => {
			const button = {
				show() {},
				hide() {},
				onClick() {},
				offClick() {},
				setParams() {},
				showProgress() {},
				hideProgress() {},
			};
			Object.assign(window, {
				Telegram: {
					WebApp: {
						platform: "android",
						initData: !telegram
							? ""
							: new URLSearchParams({
									auth_date: "1",
									// The page must take the name from the server and not from here.
									user: JSON.stringify({ id: 7001, first_name: "Soxta" }),
									hash: "proof",
								}).toString(),
						initDataUnsafe: telegram
							? { user: { id: 7001, first_name: "Soxta" } }
							: {},
						colorScheme: "light",
						ready() {},
						expand() {},
						onEvent() {},
						offEvent() {},
						isVersionAtLeast: () => true,
						requestContact: (done: (ok: boolean) => void) =>
							setTimeout(() => done(shares), 50),
						BackButton: button,
						MainButton: button,
						SettingsButton: button,
					},
				},
			});
		},
		{ shares, telegram },
	);
	await page.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (!path.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/storefront/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		if (path.startsWith("/api/v1/auth/")) return route.fulfill({ status: 204 });
		if (path.endsWith("/products/" + id))
			return route.fulfill({
				json: {
					id,
					name: "Atlas",
					variants: [
						{ id: "v1", combination: ["size", "XL"], price_minor: "12500000" },
					],
				},
			});
		if (path.endsWith("/products") || path.endsWith("/categories"))
			return route.fulfill({ json: { items: [] } });
		if (path.endsWith("/shop/atlas"))
			return route.fulfill({
				json: {
					name: "Atlas",
					open: true,
					require_name: true,
					require_phone: true,
					comment: false,
					...sells(
						pickup,
						delivery({ Chilonzor: "1500000", Sergeli: "2500000" }),
					),
				},
			});
		expect(request.headers()["x-telegram-user"]).toBe("7001");
		if (path.endsWith("/me/contact")) {
			expect(request.postData()).toBe("{}");
			if (shares)
				state.profile = { ...state.profile, telegram_phone: state.contact };
			return route.fulfill({ json: { requested: true } });
		}
		if (path.endsWith("/me/profile")) {
			if (request.method() === "DELETE") {
				state.deleted++;
				state.profile = empty;
				return route.fulfill({ json: { saved: false } });
			}
			state.reads++;
			if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
			return state.status === 200
				? route.fulfill({ json: state.profile })
				: route.fulfill({
						status: state.status,
						json: { error: { code: "X", fields: [] } },
					});
		}
		if (path.endsWith("/checkout/preview"))
			return route.fulfill({
				json: {
					pricing_revision: "rev",
					merchandise_minor: "12500000",
					delivery_minor: "0",
					total_minor: "12500000",
					...offered(request.postDataJSON()),
				},
			});
		if (path.endsWith("/checkout")) {
			state.orders.push(request.postDataJSON());
			return route.fulfill({ status: 201, json: { order_id: "o1" } });
		}
		return route.fulfill({
			json: { order_id: "o1", status: "pending", total_minor: "1", lines: [] },
		});
	});
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	return state;
}
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name });
const checkout = (page: Page) => button(page, "Rasmiylashtirish").click();
const next = (page: Page) => button(page, /Davom etish/).click();
const keep = (page: Page) => page.getByText("Keyingi buyurtma uchun saqlash");
const name = (page: Page) => page.getByLabel("Ismingiz");
const phone = (page: Page) => page.getByLabel("Telefon", { exact: true });
const address = (page: Page) => page.getByLabel("Yetkazish manzili");
async function order(page: Page) {
	await next(page);
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
}
/** The page fits the phone. The picture goes to the report. */
async function shot(page: Page, file: string) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		page.viewportSize()?.width,
	);
	await page.screenshot({
		path: test.info().outputPath(file + ".png"),
		fullPage: true,
	});
}

test("first order suggests the Telegram name and saves only on request", async ({
	page,
}) => {
	const state = await shop(page, empty, { shares: false });
	await checkout(page);
	await expect(name(page)).toHaveValue("Ali Valiyev");
	await expect(page.getByText("Telegram: @ali_v")).toBeVisible();
	await expect(phone(page)).toHaveValue("");
	// Pickup asks for no address.
	await expect(address(page)).toHaveCount(0);
	await expect(button(page, "Saqlangan ma’lumotni o‘chirish")).toHaveCount(0);
	// The buyer refuses, so the phone is typed.
	await button(page, "Raqamni Telegramdan olish").click();
	await expect(page.getByText("Raqam olinmadi")).toBeVisible();
	await shot(page, "first-360");
	await phone(page).fill("90 123 45 67");
	await expect(page.getByText("Raqamni Telegram tasdiqlagan.")).toHaveCount(0);
	await order(page);
	expect(state.orders[0]).toMatchObject({
		name: "Ali Valiyev",
		phone: "90 123 45 67",
	});
	expect(state.orders[0]).not.toHaveProperty("save");
	expect(state.orders[0]).not.toHaveProperty("delivery");
});

test("the phone from Telegram comes from the server", async ({ page }) => {
	const state = await shop(page, { ...empty, username: "" });
	state.contact = "+998909998877";
	await checkout(page);
	await button(page, "Raqamni Telegramdan olish").click();
	// An account without a username orders in the same way.
	await expect(page.getByText("Telegram: @")).toHaveCount(0);
	await expect(phone(page)).toHaveValue("+998909998877");
	await expect(page.getByText("Raqamni Telegram tasdiqlagan.")).toBeVisible();
	await keep(page).click();
	await order(page);
	expect(state.orders[0]).toMatchObject({ phone: "+998909998877", save: true });
	expect(
		await page.evaluate(() =>
			JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
		),
	).not.toContain("9998877");
});

test("a repeat order fills the form, and a refresh keeps it", async ({
	page,
}) => {
	const state = await shop(page, kept);
	await checkout(page);
	await expect(name(page)).toHaveValue("Ali aka");
	await expect(phone(page)).toHaveValue("+998901234567");
	await button(page, "Yetkazish").click();
	await expect(address(page)).toHaveValue("Chilonzor 9");
	await expect(page.getByRole("radio", { name: /Chilonzor/ })).toBeChecked();
	// Everything is saved, so there is nothing to ask.
	await expect(keep(page)).toHaveCount(0);
	await shot(page, "repeat-360");
	await page.reload();
	await expect(name(page)).toHaveValue("Ali aka");
	await button(page, "Yetkazish").click();
	// A saved address or a new one.
	await button(page, /Sergeli 1/).click();
	await expect(page.getByRole("radio", { name: /Sergeli/ })).toBeChecked();
	await button(page, "Yangi manzil").click();
	await expect(address(page)).toHaveValue("");
	await address(page).fill("Olmazor 3");
	await page.getByText("Chilonzor", { exact: true }).click();
	await keep(page).click();
	// Back from the last step the form is the same.
	await next(page);
	await button(page, "O‘zgartirish").click();
	await expect(address(page)).toHaveValue("Olmazor 3");
	await order(page);
	expect(state.orders[0]).toMatchObject({
		name: "Ali aka",
		delivery: { address: "Olmazor 3", zone: "Chilonzor" },
		save: true,
	});
});

test("an order for another person keeps the own address apart", async ({
	page,
}) => {
	const state = await shop(page, kept);
	await checkout(page);
	await button(page, "Yetkazish").click();
	await expect(address(page)).toHaveValue("Chilonzor 9");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await expect(address(page)).toHaveValue("");
	await button(page, /Vali/).click();
	await expect(address(page)).toHaveValue("Yunusobod 4");
	await expect(name(page)).toHaveValue("Ali aka");
	await shot(page, "recipient-360");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await expect(address(page)).toHaveValue("Chilonzor 9");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await button(page, /Vali/).click();
	await order(page);
	expect(state.orders[0]).toMatchObject({
		name: "Ali aka",
		phone: "+998901234567",
		recipient: { name: "Vali", phone: "+998901112244" },
		delivery: { address: "Yunusobod 4", zone: "Chilonzor" },
	});
	expect(state.orders[0]).not.toHaveProperty("save");
});

test("the buyer deletes the saved data and still orders", async ({ page }) => {
	const state = await shop(page, kept);
	await checkout(page);
	await button(page, "Saqlangan ma’lumotni o‘chirish").click();
	await button(page, "Yo‘q").click();
	expect(state.deleted).toBe(0);
	await button(page, "Saqlangan ma’lumotni o‘chirish").click();
	await button(page, "O‘chirish").click();
	await expect(page.getByText("Saqlangan ma’lumot o‘chirildi.")).toBeVisible();
	expect(state.deleted).toBe(1);
	await button(page, "Yetkazish").click();
	await expect(button(page, /Sergeli 1/)).toHaveCount(0);
	await order(page);
	expect(state.orders[0]).not.toHaveProperty("save");
});

test("a slow or failed profile never blocks the order", async ({ page }) => {
	const state = await shop(page, kept);
	state.delay = 800;
	await checkout(page);
	await expect(page.getByText("Ma’lumotlaringiz yuklanmoqda…")).toBeVisible();
	await name(page).fill("Yozilgan");
	await expect(phone(page)).toHaveValue("+998901234567");
	// The answer does not replace the typed name.
	await expect(name(page)).toHaveValue("Yozilgan");
	await expect(keep(page)).toBeVisible();

	state.delay = 0;
	state.status = 500;
	await page.reload();
	await expect(page.getByText("Ma’lumotlaringiz yuklanmadi.")).toBeVisible();
	await shot(page, "error-360");
	await name(page).fill("Ali");
	await phone(page).fill("901234567");
	state.status = 200;
	await button(page, "qayta urining").click();
	await expect(page.getByText("Ma’lumotlaringiz yuklanmadi.")).toHaveCount(0);
	await expect(name(page)).toHaveValue("Ali");
	await order(page);
	expect(state.orders).toHaveLength(1);
});

test("a visitor without a Telegram account gets the ordinary form", async ({
	page,
}) => {
	const state = await shop(page, kept, { telegram: false });
	await checkout(page);
	await expect(name(page)).toHaveValue("");
	await expect(keep(page)).toHaveCount(0);
	await expect(button(page, "Raqamni Telegramdan olish")).toHaveCount(0);
	expect(state.reads).toBe(0);
	await name(page).fill("Mehmon");
	await phone(page).fill("901234567");
	await next(page);
	await expect(button(page, "Qoralamani saqlash")).toBeEnabled();
});

const customer = {
	id: "c1",
	display_name: "Ali aka",
	contacts: ["+998901234567"],
	phones: [{ phone: "+998901234567", verified: true }],
	addresses: [{ address: "Chilonzor 9", zone: "Chilonzor" }],
	telegram: { username: "ali_v" },
	saved: true,
	marketing: false,
};
async function panel(page: Page, role: string, permissions: string[]) {
	const state = { customer, status: 200, deleted: 0 };
	await page.route("**/*", (route) => {
		const request = route.request();
		const { pathname, origin: from } = new URL(request.url());
		if (from !== origin) return route.abort();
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
						{ store_id: "shop", name: "Test", active: true, role, permissions },
					],
				},
			});
		if (pathname.endsWith("/customers"))
			return route.fulfill({
				json: {
					items: [{ id: "c1", display_name: "Ali aka" }],
					next_cursor: null,
				},
			});
		if (pathname.endsWith("/customers/c1/profile")) {
			state.deleted++;
			state.customer = {
				...customer,
				display_name: "Telegram",
				contacts: [],
				phones: [],
				addresses: [],
				saved: false,
			};
			return route.fulfill({ json: { saved: false } });
		}
		if (pathname.endsWith("/customers/c1/orders"))
			return route.fulfill({
				json: {
					items: [
						{
							id: "order-older",
							order_number: 1001,
							status: "completed",
							currency: "UZS",
							amount_minor: "12500000",
							created_at: "2026-12-01T10:00:00Z",
						},
						{
							id: "order-newer",
							order_number: 1002,
							status: "pending",
							currency: "UZS",
							amount_minor: "24500000",
							created_at: "2026-12-23T10:00:00Z",
						},
					],
					next_cursor: null,
				},
			});
		if (pathname.endsWith("/customers/c1"))
			return route.fulfill(
				state.status === 200
					? { json: state.customer }
					: { status: state.status, json: { error: { code: "X" } } },
			);
		if (pathname.endsWith("/orders/order-newer/chat"))
			return route.fulfill({ json: { enabled: true, state: "linked" } });
		return route.fulfill({ json: { items: [], capabilities: {} } });
	});
	return state;
}

for (const width of [360, 1280])
	test(`the seller sees the customer card at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const state = await panel(page, "owner", ["customer.read", "order.read"]);
		await page.goto(origin + "/customers");
		await button(page, "Ali aka").click();
		const card = page.getByRole("dialog");
		await expect(card).toContainText("+998901234567");
		await expect(card).toContainText("Telegram tasdiqlagan");
		await expect(card).toContainText("Chilonzor, Chilonzor 9");
		await expect(card.getByRole("link", { name: "@ali_v" })).toHaveAttribute(
			"href",
			"https://t.me/ali_v",
		);
		// The chat state belongs to the newest order.
		await expect(card).toContainText("Bot ulangan");
		await expect(card.getByRole("button", { name: /^№/ })).toHaveText([
			"№1002",
			"№1001",
		]);
		await shot(page, `admin-${width}`);
		await card.getByRole("button", { name: /o‘chirish/ }).click();
		await card.getByRole("button", { name: "O‘chirish", exact: true }).click();
		await expect(card).toContainText("Mijoz telefonni saqlamagan");
		await expect(card.getByRole("button", { name: /o‘chirish/i })).toHaveCount(
			0,
		);
		expect(state.deleted).toBe(1);
	});

test("a seller cannot delete, and a refusal is explained", async ({ page }) => {
	const state = await panel(page, "seller", ["customer.read"]);
	await page.goto(origin + "/customers");
	await button(page, "Ali aka").click();
	const card = page.getByRole("dialog");
	await expect(card).toContainText("+998901234567");
	await expect(card).not.toContainText("Buyurtmalar");
	await expect(card.getByRole("button", { name: /o‘chirish/ })).toHaveCount(0);
	await button(page, "Yopish").click();
	state.status = 403;
	await button(page, "Ali aka").click();
	await expect(card.getByRole("alert")).toContainText("Ruxsat yo‘q");
	state.status = 200;
	await card.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(card).toContainText("+998901234567");
});
