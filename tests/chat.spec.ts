import { expect, type Page, test } from "@playwright/test";
import { pickup, sells } from "./options-mock";

// The API here follows contracts/openapi/chat.yaml. database/chat_test.go runs
// the same states against the real API and a fake Telegram.
const orderID = "99999999-2222-3333-4444-555555555555";
const order = {
	order_id: orderID,
	order_number: 1001,
	status: "pending",
	currency: "UZS",
	total_minor: "100000",
	paid_minor: "0",
	version: 1,
	lines: [],
};
const serve = async (
	page: Page,
	app: "storefront" | "admin",
	api: (path: string, method: string, body: string) => object,
) => {
	await page.route("**/*", (route) => {
		const { hostname, pathname } = new URL(route.request().url());
		if (hostname !== "chat.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/${app}/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		const { http = 200, ...json } = api(
			pathname.slice(8),
			route.request().method(),
			route.request().postData() ?? "",
		) as { http?: number };
		return route.fulfill(
			http === 204 ? { status: http } : { status: http, json },
		);
	});
};

async function buyer(page: Page, chat: { enabled: boolean; state: string }) {
	const sent: string[] = [];
	let refusal = "";
	await page.addInitScript(
		({ id, initData }) => {
			const none = () => {};
			const button = {
				show: none,
				hide: none,
				onClick: none,
				offClick: none,
				setParams: none,
				showProgress: none,
				hideProgress: none,
			};
			const links: string[] = [];
			sessionStorage.setItem("tezroq:order", id);
			Object.assign(window, {
				__links: links,
				Telegram: {
					WebApp: {
						platform: "android",
						initData,
						ready: none,
						expand: none,
						onEvent: none,
						offEvent: none,
						setHeaderColor: none,
						openTelegramLink: (url: string) => links.push(url),
						BackButton: button,
						MainButton: button,
						SettingsButton: button,
					},
				},
			});
		},
		{
			id: orderID,
			initData: new URLSearchParams({
				user: '{"id":7001}',
				hash: "proof",
			}).toString(),
		},
	);
	await serve(page, "storefront", (path, method, body) => {
		if (path.endsWith("/me/chat")) {
			if (method === "GET") return chat;
			sent.push(body);
			return refusal
				? { http: 429, error: { code: refusal } }
				: { http: 201, url: "https://t.me/atlas_bot?start=TOKEN" };
		}
		if (path.includes("/me/orders/"))
			return {
				...order,
				delivery: false,
				delivery_minor: "0",
				advance_minor: "0",
				address: null,
				history: [{ status: "pending", at: "2026-12-22T10:00:00Z" }],
			};
		if (path.startsWith("auth/")) return { http: 204 };
		return { name: "Atlas", open: true, items: [], ...sells(pickup) };
	});
	await page.goto("https://chat.test/?tgWebAppStartParam=atlas");
	await expect(page.getByRole("link", { name: "Savatcha" })).toBeVisible();
	await page.goto("https://chat.test/status");
	await expect(
		page.getByRole("heading", { name: "Do‘kon tasdig‘i kutilmoqda" }),
	).toBeVisible();
	return {
		sent,
		refuse: (code: string) => {
			refusal = code;
		},
	};
}

test("the buyer opens the bot for this order", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const chat = { enabled: true, state: "not_started" };
	const state = await buyer(page, chat);
	const open = page.getByRole("button", { name: "Botni ochish" });
	state.refuse("TOO_MANY_LINKS");
	await open.click();
	await expect(page.getByRole("alert")).toContainText("10 daqiqadan");
	state.refuse("");
	await open.click();
	await expect
		.poll(() =>
			page.evaluate(() => (window as unknown as { __links: string[] }).__links),
		)
		.toEqual(["https://t.me/atlas_bot?start=TOKEN"]);
	expect(state.sent.map((body) => JSON.parse(body))).toEqual([
		{ order_id: orderID },
		{ order_id: orderID },
	]);
	// The state changes when the buyer comes back from the bot.
	const back = () =>
		page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	chat.state = "blocked";
	await back();
	await expect(page.getByText("Siz botni bloklagansiz")).toBeVisible();
	await expect(open).toBeVisible();
	chat.state = "linked";
	await back();
	await expect(
		page.getByRole("button", { name: "Sotuvchiga yozish" }),
	).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
});

test("the order page hides chats that are off", async ({ page }) => {
	await buyer(page, { enabled: false, state: "not_started" });
	await expect(page.getByRole("button", { name: "Botni ochish" })).toHaveCount(
		0,
	);
});

for (const [state, text] of [
	["not_started", "Bot birinchi bo‘lib yoza olmaydi"],
	["blocked", "xabar jo‘natilmaydi"],
	["no_telegram", "telefon orqali"],
	["linked", "Bot ulangan"],
	["off", ""],
])
	test(`the seller sees the chat state ${state}`, async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 740 });
		let reply: object = { state, sent: true, error: "" };
		await serve(page, "admin", (path) => {
			if (path === "stores")
				return { stores: [{ store_id: "shop", name: "Test", active: true }] };
			if (path.endsWith("/chat/check")) return reply;
			if (path.endsWith("/chat"))
				return state === "off"
					? { enabled: false, state: "not_started" }
					: { enabled: true, state };
			if (path.endsWith(`/orders/${orderID}`))
				return { ...order, contact: "Ali" };
			if (path.endsWith("/orders")) return { orders: [order] };
			return { items: [], capabilities: {}, layers: {}, members: [] };
		});
		await page.goto("https://chat.test/orders");
		await page.getByText("№1001").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByText("Ali", { exact: true })).toBeVisible();
		if (state === "off") {
			await expect(dialog.getByText("Telegram")).toHaveCount(0);
			return;
		}
		await expect(dialog).toContainText(text);
		// No state promises that the buyer got or read a message.
		await expect(dialog).not.toContainText(/yetkazildi|o‘qildi/i);
		if (state !== "linked") return;
		const check = dialog.getByRole("button", { name: "Aloqani tekshirish" });
		await check.click();
		await expect(dialog).toContainText("bot mijozga yoza oladi");
		reply = { state: "linked", sent: false, error: "BOT_UNAVAILABLE" };
		await check.click();
		await expect(dialog.getByRole("alert")).toContainText("Jo‘natilmadi");
		reply = { state: "blocked", sent: false, error: "BOT_BLOCKED" };
		await check.click();
		await expect(dialog.getByRole("alert")).toContainText("bloklagan");
		await expect(dialog.getByText("Bot bloklangan")).toBeVisible();
	});
