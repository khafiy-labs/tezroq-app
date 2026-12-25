import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import {
	cash,
	delivery as deliver,
	offered,
	pickup,
	sells,
} from "./options-mock";
import { back } from "./telegram-mock";

// The API here follows contracts/openapi/buyer.yaml. database/buyer_test.go runs
// the same flow against the real API, and real phones are a separate manual check.
const origin = "https://order.test";
const zoned = deliver({ Chilonzor: "1500000" });
const id = "11111111-2222-3333-4444-555555555555";
const orderID = "99999999-2222-3333-4444-555555555555";
const initData = (user: number) =>
	new URLSearchParams({
		auth_date: "1",
		user: JSON.stringify({ id: user }),
		hash: "proof" + user,
	}).toString();

type Reply = { status: number; json?: object } | "lost";
async function shop(
	page: Page | BrowserContext,
	{
		delivery = true,
		user = 7001,
		ways = undefined as object[] | undefined,
	} = {},
) {
	await page.addInitScript(
		({ data, user }) => {
			const clicks: (() => void)[] = [];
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
				__tg: { click: () => clicks.at(-1)?.() },
				Telegram: {
					WebApp: {
						platform: "android",
						initData: data,
						initDataUnsafe: { user: { id: user } },
						colorScheme: "light",
						ready() {},
						expand() {},
						onEvent() {},
						offEvent() {},
						BackButton: {
							...button,
							onClick: (f: () => void) => clicks.push(f),
						},
						MainButton: button,
						SettingsButton: button,
					},
				},
			});
		},
		{ data: initData(user), user },
	);
	const state = {
		auth: [] as string[],
		orders: [] as { key: string; body: Record<string, unknown> }[],
		tests: [] as { key: string; body: Record<string, unknown> }[],
		status: "pending",
		/** Who placed the order and who receives it. */
		people: undefined as object | undefined,
		payment: undefined as object | undefined,
		deliveryStatus: undefined as string | undefined,
		open: true,
		testing: false,
		state: undefined as string | undefined,
		comment: false,
		consultation: false,
		salesPath: "direct",
		industry: undefined as string | undefined,
		askDate: undefined as boolean | undefined,
		inquiries: [] as { key: string; body: Record<string, unknown> }[],
		inquiryLost: false,
		/** The store takes no question, whatever its terms say. */
		silent: false,
		/** Refuses the next questions with this code. */
		inquiryRefused: undefined as string | undefined,
		quoteOffer: undefined as any,
		quoteAccepts: [] as number[],
		quoteStaleOnce: false,
		/** The saved order is a pickup. */
		pickup: false,
		pickupStatus: undefined as
			| { due_at: string; handed_at?: string | null }
			| undefined,
		// Answers for the next checkouts. An empty list accepts the order.
		replies: [] as Reply[],
		preview: undefined as Reply | undefined,
		session: true,
		refreshSession: false,
		/** Telegram ID of the only tester of a draft store. */
		admits: undefined as string | undefined,
		refused: [] as string[],
		/** More variants of the product. */
		variants: [] as object[],
	};
	const line = {
		variant_id: "v1",
		name: "Atlas",
		options: ["XL"],
		quantity: "2",
		total_minor: "25000000",
	};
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
		const answer = (reply: Reply) =>
			reply === "lost" ? route.abort() : route.fulfill(reply);
		if (path.startsWith("/api/v1/auth/")) {
			state.auth.push(path.slice(13));
			if (path.endsWith("/refresh") && state.refreshSession)
				state.session = true;
			return route.fulfill({ status: 204 });
		}
		// A draft answers only the session of its tester.
		if (
			state.admits !== undefined &&
			path.startsWith("/api/v1/shop/") &&
			request.headers()["x-telegram-user"] !== state.admits
		) {
			state.refused.push(path);
			return route.fulfill({
				status: 404,
				json: { error: { code: "NOT_FOUND", fields: [] } },
			});
		}
		if (path.endsWith("/products/" + id))
			return route.fulfill({
				json: {
					id,
					name: "Atlas",
					variants: [
						{ id: "v1", combination: ["size", "XL"], price_minor: "12500000" },
						...state.variants,
					],
				},
			});
		if (path.endsWith("/products") || path.endsWith("/categories"))
			return route.fulfill({ json: { items: [] } });
		if (path.endsWith("/shop/atlas"))
			return route.fulfill({
				json: {
					name: "Atlas",
					open: state.open,
					state: state.state,
					require_name: true,
					require_phone: true,
					comment: state.comment,
					...sells(...(ways ?? (delivery ? [pickup, zoned] : [pickup]))),
					consultation: state.consultation,
					sales_path: state.salesPath,
					industry: state.industry,
					ask_date: state.askDate,
					inquiries:
						!state.silent &&
						(state.consultation ||
							state.salesPath === "quote" ||
							state.state === "inquiries_only"),
				},
			});
		expect(request.headers()["x-telegram-user"]).toBe(String(user));
		if (!state.session)
			return route.fulfill({
				status: 401,
				json: { error: { code: "UNAUTHORIZED", fields: [] } },
			});
		if (path.endsWith("/me/test-mode"))
			return route.fulfill({ json: { test: state.testing } });
		if (path.endsWith("/me/chat/inquiries")) {
			state.inquiries.push({
				key: request.headers()["idempotency-key"] ?? "",
				body: request.postDataJSON(),
			});
			if (state.inquiryRefused)
				return route.fulfill({
					status: 409,
					json: { error: { code: state.inquiryRefused, fields: [] } },
				});
			if (state.inquiryLost) {
				state.inquiryLost = false;
				return route.abort();
			}
			return route.fulfill({
				json: { id: "question-1", conversation_id: "conversation-1" },
			});
		}
		if (path.endsWith("/me/quotes"))
			return route.fulfill({
				json: { items: state.quoteOffer ? [state.quoteOffer] : [] },
			});
		if (path.includes("/me/quotes/") && path.endsWith("/accept")) {
			state.quoteAccepts.push(request.postDataJSON().version);
			if (state.quoteStaleOnce) {
				state.quoteStaleOnce = false;
				state.quoteOffer = {
					...state.quoteOffer,
					version: 2,
					agreement: {
						...state.quoteOffer.agreement,
						lines: state.quoteOffer.agreement.lines.map(
							(line: { unit_minor: string }) => ({
								...line,
								unit_minor: "22500000",
							}),
						),
						total_minor: String(
							45000000n + BigInt(state.quoteOffer.agreement.delivery_minor),
						),
						due_minor: String(
							45000000n + BigInt(state.quoteOffer.agreement.delivery_minor),
						),
					},
				};
				return route.fulfill({
					status: 409,
					json: { error: { code: "QUOTE_VERSION_STALE", fields: [] } },
				});
			}
			return route.fulfill({ json: { order_id: orderID } });
		}
		if (path.includes("/me/quotes/"))
			return route.fulfill({ json: { offer: state.quoteOffer } });
		if (path.endsWith("/me/chat"))
			return route.fulfill({ json: { enabled: true, state: "not_started" } });
		if (path.endsWith("/checkout/preview"))
			return answer(
				state.preview ?? {
					status: 200,
					json: {
						pricing_revision: "rev",
						merchandise_minor: "25000000",
						delivery_minor: delivery ? "1500000" : "0",
						total_minor: delivery ? "26500000" : "25000000",
						...offered(request.postDataJSON()),
					},
				},
			);
		if (path.endsWith("/checkout/test")) {
			state.tests.push({
				key: request.headers()["idempotency-key"] ?? "",
				body: request.postDataJSON(),
			});
			return answer(
				state.replies.shift() ?? {
					status: 200,
					json: { test: true, total_minor: "26500000" },
				},
			);
		}
		if (path.endsWith("/checkout")) {
			state.orders.push({
				key: request.headers()["idempotency-key"] ?? "",
				body: request.postDataJSON(),
			});
			return answer(
				state.replies.shift() ?? { status: 201, json: { order_id: orderID } },
			);
		}
		const order = {
			order_id: orderID,
			order_number: 1001,
			status: state.status,
			total_minor: "26500000",
			lines: [line],
		};
		if (path.endsWith("/me/orders"))
			return route.fulfill({
				json: {
					items: [{ ...order, created_at: "2026-12-22T10:00:00Z" }],
					next_cursor: null,
				},
			});
		return route.fulfill({
			json: {
				...order,
				...state.people,
				payment: state.payment,
				delivery: !state.pickup,
				delivery_status: state.deliveryStatus,
				pickup: state.pickupStatus,
				hold_time_zone: "Asia/Tashkent",
				delivery_minor: "1500000",
				advance_minor: "0",
				address: "Chilonzor 9",
				history: [{ status: state.status, at: "2026-12-22T10:00:00Z" }],
			},
		});
	});
	return state;
}
/** Opens the product link and stops at the last checkout step. */
async function review(page: Page, delivery = true) {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByLabel("Ko‘paytirish").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await contact(page, delivery);
}
/** Fills the checkout form from the cart. */
async function contact(page: Page, delivery = true) {
	await page.getByRole("button", { name: "Rasmiylashtirish" }).click();
	await page.getByLabel("Ismingiz").fill("Ali");
	await page.getByLabel("Telefon").fill("+998 90 123 45 67");
	if (delivery) {
		await page.getByRole("button", { name: "Yetkazish" }).click();
		await page.getByText("Chilonzor", { exact: true }).click();
		await expect(page.getByRole("radio", { name: /Chilonzor/ })).toBeChecked();
		await page.getByLabel("Yetkazish manzili").fill("Chilonzor 9");
	}
	await page.getByText(/Davom etish/).click();
}
const send = (page: Page) =>
	page.getByRole("button", { name: "Buyurtma berish" });

test("product link to a confirmed order in the history", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.setViewportSize({ width: 390, height: 800 });
	const state = await shop(page);
	await review(page);
	// The total and the payment at the receipt.
	await expect(page.getByText(/265\s000/)).toHaveCount(2);
	// Two taps in one frame.
	await send(page).evaluate((b: HTMLButtonElement) => {
		b.click();
		b.click();
	});
	await expect(page).toHaveURL(`${origin}/status`);
	await expect(
		page.getByText("Do‘kon tasdig‘i kutilmoqda").first(),
	).toBeVisible();
	expect(state.orders).toHaveLength(1);
	expect(state.orders[0].key).toMatch(/^[0-9a-f]{64}$/);
	expect(state.orders[0].body).toEqual({
		lines: [{ variant_id: "v1", quantity: "2" }],
		name: "Ali",
		phone: "+998 90 123 45 67",
		delivery: { address: "Chilonzor 9", zone: "Chilonzor" },
		fulfillment_option_id: zoned.option_id,
		payment_option_id: cash.option_id,
		pricing_revision: "rev",
	});
	expect(
		await page.evaluate(() =>
			JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
		),
	).not.toContain("Chilonzor 9");
	state.status = "confirmed";
	await expect(page.getByRole("listitem").nth(1)).toHaveText("Tasdiqlandi");
	await back(page);
	await expect(page.getByText("Tasdiqlandi")).toBeVisible();
	await page.getByRole("button", { name: /Atlas × 2/ }).click();
	await expect(page.getByText("Chilonzor 9")).toBeVisible();
	await page.reload();
	await expect(page.getByText("Tasdiqlandi").first()).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
	// The signed data is used once, even after a reload.
	expect(state.auth).toEqual(["telegram"]);
	await back(page);
	await page.getByRole("link", { name: "Savatcha" }).click();
	await expect(page.getByText("Savatcha bo‘sh")).toBeVisible();
	expect(errors).toEqual([]);
});

test("the store can ask for a comment", async ({ page }) => {
	const state = await shop(page);
	state.comment = true;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await page.getByRole("button", { name: "Rasmiylashtirish" }).click();
	await page.getByLabel("Ismingiz").fill("Ali");
	await page.getByLabel("Telefon").fill("+998 90 123 45 67");
	await page.getByLabel("Buyurtmaga izoh").fill(" Qo‘ng‘iroq qiling ");
	await page.getByText(/Davom etish/).click();
	await expect(page.getByText("Qo‘ng‘iroq qiling")).toBeVisible();
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[0].body.comment).toBe("Qo‘ng‘iroq qiling");
});

test("a retry after a lost answer repeats the key", async ({ page }) => {
	const state = await shop(page);
	state.replies = ["lost"];
	await review(page);
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders).toHaveLength(2);
	expect(state.orders[1]).toEqual(state.orders[0]);
	// The same basket ordered again later is a new order.
	await review(page);
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[2].key).not.toBe(state.orders[0].key);
});

test("a retry after the Mini App was closed repeats the key", async ({
	page,
	context,
}) => {
	const state = await shop(context);
	state.replies = ["lost"];
	await review(page);
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await page.close();
	const reopened = await context.newPage();
	await reopened.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await reopened.getByRole("link", { name: "Savatcha" }).click();
	await contact(reopened);
	await send(reopened).click();
	await expect(reopened).toHaveURL(`${origin}/status`);
	expect(state.orders).toHaveLength(2);
	expect(state.orders[1]).toEqual(state.orders[0]);
});

test("refusals are explained and keep the basket", async ({ page }) => {
	const state = await shop(page);
	const refuse = (code: string, fields: object[] = []): Reply => ({
		status: 409,
		json: { error: { code, fields } },
	});
	state.replies = [
		refuse("PRICE_CHANGED"),
		refuse("INSUFFICIENT_STOCK", [{ variant_id: "v1", available: "1" }]),
	];
	await review(page);
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("o‘zgardi");
	await expect(send(page)).toBeDisabled();
	await page.getByRole("button", { name: "Qayta tekshirish" }).click();
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("faqat 1 ta qoldi");
	// The buyer corrects the quantity without a new form.
	await page.getByRole("button", { name: "Sonini 1 taga tushirish" }).click();
	await expect(page.getByText("XL × 1")).toBeVisible();
	await expect(send(page)).toBeEnabled();
	state.session = false;
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("qayta oching");
	await back(page);
	await back(page);
	await expect(page.getByText("Atlas")).toBeVisible();
});

test("the second buyer of the last unit takes a remaining variant", async ({
	page,
}) => {
	const state = await shop(page);
	state.variants = [
		{ id: "v2", combination: ["size", "L"], price_minor: "13000000" },
	];
	const remaining = [
		{
			variant_id: "v2",
			options: ["L"],
			price_minor: "13000000",
			available: "1",
		},
		// Less than one piece is not for sale here.
		{
			variant_id: "v3",
			options: ["M"],
			price_minor: "13000000",
			available: "0.5",
		},
	];
	state.replies = [
		{
			status: 409,
			json: {
				error: {
					code: "INSUFFICIENT_STOCK",
					fields: [{ variant_id: "v1", available: "0", remaining }],
				},
			},
		},
	];
	await review(page);
	await send(page).click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Atlas: tugagan.");
	await expect(alert).toContainText("Boshqa variantni olish mumkin");
	await expect(alert.getByRole("button", { name: "Atlas, M" })).toHaveCount(0);
	await expect(send(page)).toBeDisabled();
	await alert.getByRole("button", { name: "Atlas, L" }).click();
	// The buyer sees the new variant and its quantity before the order.
	await expect(page.getByText("L × 1", { exact: true })).toBeVisible();
	await expect(alert).toHaveCount(0);
	expect(state.orders).toHaveLength(1);
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[1]?.body.lines).toEqual([
		{ variant_id: "v2", quantity: "1" },
	]);
});

test("a closed store without delivery says so in the form", async ({
	page,
}) => {
	const state = await shop(page, { delivery: false });
	state.open = false;
	state.preview = {
		status: 409,
		json: { error: { code: "STORE_CLOSED", fields: [] } },
	};
	await review(page, false);
	await expect(page.getByRole("alert")).toContainText("hozir yopiq");
	await expect(send(page)).toBeDisabled();
	await page.getByRole("button", { name: "O‘zgartirish" }).click();
	await expect(page.getByRole("button", { name: "Olib ketish" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Yetkazish" })).toHaveCount(0);
	await expect(page.getByText("hozir yetkazib bermaydi")).toBeVisible();
	await expect(page.getByRole("alert")).toContainText("hozir yopiq");
});

for (const [state, text] of [
	["inquiries_only", "faqat savollarga javob beradi"],
	["paused", "Do‘kon vaqtincha yopiq"],
	["draft", "hali ochilmagan"],
])
	test(`the buyer learns that the store is ${state}`, async ({ page }) => {
		const store = await shop(page);
		store.open = false;
		store.state = state;
		if (state === "draft") store.admits = "7001";
		store.preview = {
			status: 409,
			json: { error: { code: "STORE_CLOSED", fields: [] } },
		};
		await page.goto(`${origin}/?startapp=atlas`);
		await expect(page.getByText(text)).toBeVisible();
		if (state === "inquiries_only") {
			await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
			await page.getByText("XL").click();
			await page.getByLabel("Ko‘paytirish").click();
			await page.getByText("Savatchaga qo‘shish").click();
			await page.getByText("Savatchani ochish").click();
			await expect(
				page.getByRole("button", { name: "Savolni yuborish" }),
			).toBeVisible();
			await expect(
				page.getByRole("button", { name: "Rasmiylashtirish" }),
			).toHaveCount(0);
			await expect(page.getByText("Keyingi bosqichda")).toHaveCount(0);
			expect(store.orders).toEqual([]);
			return;
		}
		await review(page, false);
		await expect(send(page)).toBeDisabled();
		await page.getByRole("button", { name: "O‘zgartirish" }).click();
		await expect(page.getByRole("alert")).toContainText(text);
		expect(store.orders).toEqual([]);
	});

test("a draft store opens only for its tester", async ({ page }) => {
	const store = await shop(page);
	store.open = false;
	store.testing = true;
	store.state = "draft";
	store.admits = "7002";
	await page.goto(`${origin}/?startapp=atlas`);
	await expect(page.getByText("Havola mavjud emas")).toBeVisible();
	await expect(page.getByText("hali ochilmagan")).toHaveCount(0);
	// The API got the account of the buyer and refused it too.
	expect(store.refused.filter((path) => path.endsWith("/products"))).toEqual([
		"/api/v1/shop/atlas/products",
		"/api/v1/shop/atlas/products",
	]);
	store.admits = "7001";
	await page.reload();
	await expect(page.getByText("Sinov rejimi", { exact: true })).toBeVisible();
	await expect(page.getByText("hali ochilmagan")).toHaveCount(0);
	await expect(page.getByText("Havola mavjud emas")).toHaveCount(0);
});

test("the buyer sees where and when to take the order", async ({ page }) => {
	const state = await shop(page);
	state.pickup = true;
	const place = page.getByText(/Chilonzor 9, 12-uy\s+Har kuni 9:00–20:00/);
	await review(page, false);
	await expect(place).toBeVisible();
	await page.getByRole("button", { name: "O‘zgartirish" }).click();
	await expect(place).toBeVisible();
	await page.getByRole("button", { name: "Yetkazish" }).click();
	await expect(place).toHaveCount(0);
	await page.getByRole("button", { name: "Olib ketish" }).click();
	await page.getByText(/Davom etish/).click();
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[0].body).toMatchObject({
		fulfillment_option_id: pickup.option_id,
	});
	expect(state.orders[0].body).not.toHaveProperty("delivery");
	await expect(place).toBeVisible();
});

test("a store that only delivers hides pickup", async ({ page }) => {
	const state = await shop(page, { ways: [zoned] });
	await review(page);
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[0].body).toMatchObject({
		delivery: { address: "Chilonzor 9", zone: "Chilonzor" },
		fulfillment_option_id: zoned.option_id,
		payment_option_id: cash.option_id,
	});
	await page.goto(`${origin}/checkout`);
	await expect(page.getByRole("button", { name: "Olib ketish" })).toHaveCount(
		0,
	);
});

for (const [code, title, next] of [
	["SALES_TERMS_CHANGED", "Shartlar o‘zgardi", "Qayta tekshirish"],
	[
		"FULFILLMENT_UNAVAILABLE",
		"Olish usuli mavjud emas",
		"Boshqa usulni tanlash",
	],
	["QUOTE_REQUIRED", "Narx kelishiladi", "Qayta tekshirish"],
	["ORDER_UNAVAILABLE", "Do‘konga yozing", "Qayta tekshirish"],
])
	test(`${code} tells the buyer what to do`, async ({ page }) => {
		const state = await shop(page);
		state.consultation = true;
		state.replies.push({
			status: 409,
			json: { error: { code, fields: [] } },
		});
		await review(page);
		await send(page).click();
		await expect(page.getByRole("alert")).toContainText(title);
		await expect(send(page)).toBeDisabled();
		await page.getByRole("button", { name: next }).click();
		await expect(page.getByRole("alert")).toHaveCount(0);
		expect(state.orders).toHaveLength(1);
	});

for (const [questions, text] of [
	[false, "Bu hududga yetkazish narxi hali yo‘q. Boshqa usulni tanlang."],
	[
		true,
		"Bu hududga yetkazish narxi hali yo‘q. Boshqa usulni tanlang yoki do‘konga yozing.",
	],
] as const)
	test(`a zone without a price says what to do, questions ${questions ? "open" : "closed"}`, async ({
		page,
	}) => {
		const state = await shop(page);
		state.consultation = questions;
		state.replies.push({
			status: 422,
			json: {
				error: { code: "INVALID_FIELD", fields: [{ path: "delivery" }] },
			},
		});
		await review(page);
		await send(page).click();
		const alert = page.getByRole("alert");
		await expect(alert).toContainText("Yetkazish narxi yo‘q");
		await expect(alert).toContainText(text);
		await expect(send(page)).toBeDisabled();
		await alert.getByRole("button", { name: "Boshqa usulni tanlash" }).click();
		await expect(page).toHaveURL(`${origin}/checkout`);
		await expect(page.getByLabel("Yetkazish manzili")).toHaveValue(
			"Chilonzor 9",
		);
	});

test("a store without a place for an order takes an inquiry", async ({
	page,
}) => {
	const state = await shop(page);
	state.consultation = true;
	const inquiries: Record<string, unknown>[] = [];
	await page.route("**/me/chat/inquiries", (route) => {
		inquiries.push(route.request().postDataJSON());
		return route.fulfill({ status: 200, json: { id: "inquiry-1" } });
	});
	state.replies.push({
		status: 409,
		json: { error: { code: "ORDER_UNAVAILABLE", fields: [] } },
	});
	await review(page);
	await send(page).click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Savatcha saqlanib turadi");
	// The buyer learns nothing about the plan of the store.
	await expect(page.locator("body")).not.toContainText(/tarif|limit|kvota/i);
	await page
		.getByRole("button", { name: "Savolni yuborish", exact: true })
		.click();
	await expect(page.getByText("Savol yuborildi.")).toBeVisible();
	expect(inquiries).toHaveLength(1);
	expect(inquiries[0].lines).toMatchObject([{ quantity: "2" }]);
	expect(state.orders).toHaveLength(1);
});

test("the seller confirms and cancels an order", async ({ page }) => {
	const moves: { key: string; body: Record<string, unknown> }[] = [];
	const order = { status: "pending", version: 1 };
	let refuse = true;
	await page.route("**/*", (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		if (pathname.endsWith("/transitions")) {
			const body = request.postDataJSON();
			moves.push({ key: request.headers()["idempotency-key"] ?? "", body });
			if (refuse) {
				refuse = false;
				return route.fulfill({ status: 409, json: { error: {} } });
			}
			order.status = body.status;
			order.version++;
			return route.fulfill({ json: { order_id: orderID } });
		}
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "shop",
							name: "Test",
							active: true,
							permissions: ["order.read", "order.update"],
						},
					],
				},
			});
		const row = {
			order_id: orderID,
			order_number: 1001,
			currency: "UZS",
			total_minor: "26500000",
			paid_minor: "0",
			...order,
		};
		if (pathname.endsWith("/orders"))
			return route.fulfill({ json: { orders: [row] } });
		if (pathname.endsWith("/orders/" + orderID))
			return route.fulfill({
				json: {
					...row,
					lines: [{ sku: "a", name: "Atlas", quantity: "2", unit: "dona" }],
					contact: "Ali, +998901234567",
					recipient_name: "Vali",
					orderer: { name: "Ali", phone: "+998901234567" },
					recipient: { name: "Vali", phone: "+998907654321" },
					other_recipient: true,
					address: "Chilonzor 9",
				},
			});
		return route.fulfill({ json: { items: [] } });
	});
	await page.goto("https://admin.test/orders");
	await page.getByText("№1001").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Ali, +998901234567");
	await expect(dialog).toContainText("Vali");
	await dialog.getByRole("button", { name: "Buyurtmani tasdiqlash" }).click();
	await expect(dialog.getByRole("alert")).toContainText("Bajarilmadi");
	await dialog.getByRole("button", { name: "Buyurtmani tasdiqlash" }).click();
	await expect(
		dialog.getByRole("button", { name: "Tayyorlashni boshlash" }),
	).toBeVisible();
	expect(moves[0].body).toEqual({
		expected_version: 1,
		status: "confirmed",
		reason: "Admin panel",
	});
	expect(moves[1]).toEqual(moves[0]);
	await dialog.getByRole("button", { name: "Buyurtmani bekor qilish" }).click();
	await dialog.getByLabel("Bekor qilish sababi").fill("Xaridor so‘radi");
	await dialog.getByRole("button", { name: "Buyurtmani bekor qilish" }).click();
	await expect(dialog.getByRole("button", { name: "Yopish" })).toBeVisible();
	await expect(
		dialog.getByRole("button", { name: "Buyurtmani bekor qilish" }),
	).toHaveCount(0);
	expect(moves[2].body).toMatchObject({
		expected_version: 2,
		status: "cancelled",
		reason: "Xaridor so‘radi",
	});
	await dialog.getByRole("button", { name: "Yopish" }).click();
	await expect(page.locator("tbody")).toContainText("Bekor qilingan");
});

test("the seller records payments and hands over an order", async ({
	page,
}) => {
	const payments: { key: string; body: Record<string, string> }[] = [];
	const order = { status: "ready", version: 4, paid: 0 };
	let permissions = ["order.read", "order.update"];
	let lost = true;
	await page.route("**/*", (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		if (pathname.endsWith("/payments")) {
			const body = request.postDataJSON();
			const key = request.headers()["idempotency-key"] ?? "";
			const known = payments.some((x) => x.key === key);
			payments.push({ key, body });
			if (!known) order.paid += Number(body.amount_minor);
			if (lost) {
				lost = false;
				return route.abort();
			}
			return route.fulfill({ status: 201, json: { id: key } });
		}
		if (pathname.endsWith("/transitions")) {
			order.status = request.postDataJSON().status;
			order.version++;
			return route.fulfill({ json: { order_id: orderID } });
		}
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{ store_id: "shop", name: "Test", active: true, permissions },
					],
				},
			});
		const row = {
			order_id: orderID,
			order_number: 1001,
			currency: "UZS",
			total_minor: "26500000",
			status: order.status,
			version: order.version,
		};
		if (pathname.endsWith("/orders"))
			return route.fulfill({ json: { orders: [row] } });
		if (pathname.endsWith("/orders/" + orderID))
			return route.fulfill({
				json: { ...row, paid_minor: String(order.paid), lines: [] },
			});
		return route.fulfill({ json: { items: [] } });
	});
	const dialog = page.getByRole("dialog");
	const accept = dialog.getByRole("button", { name: "To‘lovni qabul qilish" });
	const save = dialog.getByRole("button", { name: "To‘lovni saqlash" });
	const handOver = dialog.getByRole("button", {
		name: "Topshirilganini belgilash",
	});
	await page.goto("https://admin.test/orders");
	await page.getByText("№1001").click();
	await expect(handOver).toBeDisabled();
	await expect(accept).toHaveCount(0);

	permissions = [...permissions, "finance.record"];
	await page.reload();
	await page.getByText("№1001").click();
	await accept.click();
	const amount = dialog.getByLabel("Summa");
	await expect(amount).toHaveValue(/^265\s000$/);
	await amount.fill("265001");
	await save.click();
	await expect(dialog.getByRole("alert")).toContainText("oshmagan");
	expect(payments).toHaveLength(0);

	// The first answer is lost, so the retry must not record a second receipt.
	await amount.fill("100000");
	await save.click();
	await expect(dialog.getByRole("alert")).toContainText("Qayta urining");
	await save.click();
	await expect(dialog).toContainText(/Hali to‘lanmagan165\s000/);
	expect(payments).toHaveLength(2);
	expect(payments[1]).toEqual(payments[0]);
	await expect(handOver).toBeDisabled();

	await accept.click();
	await dialog.getByLabel("Usul").selectOption("bank");
	await save.click();
	await expect(dialog.getByRole("alert")).toContainText(
		"Bank o‘tkazmasi raqamini",
	);
	expect(payments).toHaveLength(2);
	await dialog.getByLabel("Bank o‘tkazmasi raqami").fill("QR-17");
	await save.click();
	await expect(handOver).toBeEnabled();
	await expect(accept).toHaveCount(0);
	expect(payments[2].key).not.toBe(payments[0].key);
	expect(payments[2].body).toEqual({
		amount_minor: "16500000",
		currency: "UZS",
		method: "bank",
		reference: "QR-17",
		confirmed: true,
	});
	await handOver.click();
	await expect(handOver).toHaveCount(0);
	await dialog.getByRole("button", { name: "Yopish" }).click();
	await expect(page.locator("tbody")).toContainText("Yakunlangan");
});

test("the form marks wrong fields and a load failure can be retried", async ({
	page,
}) => {
	const state = await shop(page);
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await page.getByRole("button", { name: "Rasmiylashtirish" }).click();
	await page.getByRole("button", { name: "Yetkazish" }).click();
	await expect(page.getByRole("button", { name: /Davom etish/ })).toContainText(
		"Hududni tanlang",
	);
	await expect(
		page.getByRole("button", { name: /Davom etish/ }),
	).not.toContainText(/125\s000/);
	await page.getByText("Boshqa odam qabul qiladi").click();
	const next = page.getByRole("button", { name: /Davom etish/ });
	await next.click();
	await expect(page.getByLabel("Ismingiz")).toBeFocused();
	await expect(page.getByRole("alert")).toHaveCount(6);
	await expect(page.getByText("Hududni tanlang.")).toBeVisible();
	await page.getByLabel("Ismingiz").fill("Ali");
	await page.getByLabel("Telefon", { exact: true }).fill("+998 90 123 45");
	await next.click();
	await expect(page.getByLabel("Telefon", { exact: true })).toBeFocused();
	await page.getByLabel("Telefon", { exact: true }).fill("90 123-45-67");
	await page.getByText("Boshqa odam qabul qiladi").click();
	// The fee of the zone is in the total before the server answers.
	await page.getByText("Chilonzor", { exact: true }).click();
	await expect(next).toContainText(/140\s000/);
	await page.getByLabel("Yetkazish manzili").fill("Chilonzor 9");
	await next.click();
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders).toHaveLength(1);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);

	await back(page);
	await page.route("**/me/orders", (route) => route.abort());
	await page.reload();
	await expect(page.getByRole("alert")).toContainText("Buyurtmalar yuklanmadi");
	await page.unroute("**/me/orders");
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(page.getByRole("button", { name: /Atlas × 2/ })).toBeVisible();
});

test("the orders open at once on the next visit", async ({ page }) => {
	const state = await shop(page);
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	const menu = (name: string) =>
		page.getByRole("navigation").getByRole("link", { name });
	const card = page.getByRole("button", { name: /Atlas × 2/ });
	const loading = page.getByText("Yuklanmoqda…");
	await menu("Buyurtmalarim").click();
	await card.click();
	await expect(page.getByText("Chilonzor 9")).toBeVisible();
	await back(page);
	await expect(card).toBeVisible();
	await menu("Savatcha").click();
	await expect(page.getByText("Savatcha bo‘sh")).toBeVisible();

	// The answers wait, so only the kept orders can show.
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route("**/me/orders**", async (route) => {
		await gate;
		await route.fallback();
	});
	state.status = "confirmed";
	await menu("Buyurtmalarim").click();
	await expect(card).toContainText("Do‘kon tasdig‘i kutilmoqda");
	await expect(loading).toHaveCount(0);
	await card.click();
	await expect(page.getByText("Chilonzor 9")).toBeVisible();
	await expect(loading).toHaveCount(0);
	await back(page);
	await expect(card).toBeVisible();

	// The new status comes without a loader, and the card stays single.
	release();
	await expect(card).toContainText("Tasdiqlandi");
	await expect(card).toHaveCount(1);
	const stored = await page.evaluate(() =>
		JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
	);
	expect(stored).not.toContain("Atlas ×");
	expect(stored).not.toContain("Chilonzor 9");
});

test("changed contact after a lost checkout response recovers the existing order", async ({
	page,
	context,
}) => {
	const state = await shop(context);
	state.replies = [
		"lost",
		{
			status: 409,
			json: {
				error: {
					code: "IDEMPOTENCY_KEY_REUSED",
					fields: [{ path: "order_id", order_id: orderID }],
				},
			},
		},
	];
	await review(page);
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await page.close();
	const reopened = await context.newPage();
	await reopened.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await reopened.getByRole("link", { name: "Savatcha" }).click();
	await reopened.getByRole("button", { name: "Rasmiylashtirish" }).click();
	await reopened.getByLabel("Ismingiz").fill("Boshqa ism");
	await reopened.getByLabel("Telefon").fill("+998 90 123 45 67");
	await reopened.getByText(/Davom etish/).click();
	// The mock store offers delivery; default pickup is allowed.
	await send(reopened).click();
	await expect(reopened.getByRole("alert")).toContainText(
		"Avvalgi buyurtma topildi",
	);
	expect(state.orders).toHaveLength(2);
	expect(state.orders[1].key).toBe(state.orders[0].key);
	expect(state.orders[1].body.name).not.toBe(state.orders[0].body.name);
	await reopened.getByRole("button", { name: "Buyurtmani ko‘rish" }).click();
	await expect(reopened).toHaveURL(`${origin}/status`);
});

test("a rejected buyer session refreshes once before retrying checkout", async ({
	page,
}) => {
	const state = await shop(page);
	await review(page);
	state.session = false;
	state.refreshSession = true;
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.auth.filter((x) => x === "refresh")).toHaveLength(1);
	expect(state.orders).toHaveLength(1);
});

test("a tester checks the order, and no order appears", async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 390, height: 800 });
	const state = await shop(page);
	state.open = false;
	state.testing = true;
	await page.goto(origin + "/?startapp=atlas");
	await expect(page.getByText("Sinov rejimi", { exact: true })).toBeVisible();
	await expect(page.getByText("Do‘kon hozir yopiq")).toHaveCount(0);
	const priced = {
		pricing_revision: "rev",
		merchandise_minor: "25000000",
		delivery_minor: "1500000",
		total_minor: "26500000",
		...offered({ delivery: {} }),
	};
	state.preview = { status: 200, json: { ...priced, test: true } };
	await review(page);
	await expect(page.getByText("Sinov rejimi", { exact: true })).toBeVisible();
	await expect(send(page)).toHaveCount(0);
	const submit = page.getByRole("button", {
		name: "Sinov buyurtmasini yuborish",
	});
	await submit.click();
	await expect(page.getByText("Haqiqiy buyurtma yaratilmadi")).toBeVisible();
	await page.screenshot({ path: info.outputPath("test.png"), fullPage: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
	await page.getByRole("button", { name: "Yana sinash" }).click();
	await expect(page).toHaveURL(origin + "/");
	await expect(page.getByText("Sinov rejimi", { exact: true })).toBeVisible();
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Savatcha" })
		.click();
	await expect(page.getByText("Sinov rejimi", { exact: true })).toBeVisible();
	await contact(page);
	await submit.click();
	await expect.poll(() => state.tests.length).toBe(2);
	expect(state.tests[0].key).not.toBe(state.tests[1].key);
	expect(state.tests[0].body).toMatchObject({ pricing_revision: "rev" });
	expect(state.orders).toEqual([]);
	await page.getByRole("button", { name: "Yana sinash" }).click();
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Savatcha" })
		.click();
	await contact(page);
	await expect(submit).toBeEnabled();
	state.replies = [
		{ status: 409, json: { error: { code: "TEST_ENDED", fields: [] } } },
	];
	state.testing = false;
	state.open = true;
	state.preview = { status: 200, json: { ...priced, test: false } };
	await submit.click();
	await expect(page.getByText(/Sinov rejimi tugagan/).first()).toBeVisible();
	await expect(send(page)).toHaveCount(0);
	expect(state.orders).toEqual([]);
	expect(state.tests).toHaveLength(3);
});

test("buyer sees physical pickup before payment is completed", async ({
	page,
}) => {
	const state = await shop(page);
	state.pickup = true;
	state.status = "ready";
	state.pickupStatus = {
		due_at: "2026-12-25T08:00:00Z",
		handed_at: "2026-12-24T08:30:00Z",
	};
	await review(page, false);
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	await expect(
		page.getByRole("heading", { name: "Topshirildi", exact: true }),
	).toBeVisible();
	await expect(
		page.getByText(/Hisob-kitob yakunlanishi kutilmoqda/),
	).toBeVisible();
});

for (const width of [360, 390, 1440])
	test(
		"consultation keeps basket and links only the eventual purchase " + width,
		async ({ page }) => {
			await page.setViewportSize({ width, height: 800 });
			const state = await shop(page, { delivery: false });
			state.consultation = true;
			state.inquiryLost = true;
			await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
			await page.getByText("XL").click();
			await page.getByLabel("Ko‘paytirish").click();
			await page.getByText("Savatchaga qo‘shish").click();
			await page.getByText("Savatchani ochish").click();
			await page
				.getByRole("button", { name: "Savol berish", exact: true })
				.click();
			await page.getByLabel("Savolingiz").fill("Qachon tayyor?");
			await page.getByRole("button", { name: "Savolni yuborish" }).click();
			await expect(page.getByRole("alert")).toBeVisible();
			await page.getByRole("button", { name: "Savolni yuborish" }).click();
			await expect(
				page.getByRole("status").filter({ hasText: "Savol yuborildi" }),
			).toBeVisible();
			expect(state.inquiries.length).toBe(2);
			expect(state.inquiries[0]).toEqual(state.inquiries[1]);
			expect(state.inquiries[0].body.lines).toEqual([
				{ variant_id: "v1", quantity: "2" },
			]);
			expect(state.orders.length).toBe(0);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await contact(page, false);
			await send(page).click();
			await expect.poll(() => state.orders.length).toBe(1);
			expect(state.orders[0].body.inquiry_id).toBe("question-1");
		},
	);
test("quote and inquiries-only do not show checkout action", async ({
	page,
}) => {
	const state = await shop(page, { delivery: false });
	state.salesPath = "quote";
	state.consultation = true;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await expect(
		page.getByRole("button", { name: "Savolni yuborish" }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Rasmiylashtirish" }),
	).toHaveCount(0);
	await expect(
		page.getByText("Keyingi bosqichda", { exact: true }),
	).toHaveCount(0);
	await expect(
		page.getByText("Narxni kelishish", { exact: true }),
	).toBeVisible();
	state.salesPath = "direct";
	state.state = "inquiries_only";
	state.open = false;
	await page.reload();
	await expect(
		page.getByRole("button", { name: "Savolni yuborish" }),
	).toBeVisible();
	await expect(page.getByText("Narxni kelishish", { exact: true })).toHaveCount(
		0,
	);
	await expect(
		page.getByRole("button", { name: "Rasmiylashtirish" }),
	).toHaveCount(0);
});

const ask = (page: Page) =>
	page.getByRole("button", { name: "Savol berish", exact: true });
/** The control is on the screen and no other element is over its middle. */
const uncovered = (control: Locator) =>
	control.evaluate((element) => {
		const { x, y, width, height } = element.getBoundingClientRect();
		const top = document.elementFromPoint(x + width / 2, y + height / 2);
		return !!top && element.contains(top);
	});
async function fillCart(page: Page) {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
}

test("a store that takes no questions has no button for them", async ({
	page,
}) => {
	const state = await shop(page, { delivery: false });
	state.consultation = true;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await expect(ask(page)).toBeVisible();
	state.silent = true;
	await fillCart(page);
	await expect(
		page.getByRole("button", { name: "Rasmiylashtirish" }),
	).toBeVisible();
	await expect(ask(page)).toHaveCount(0);
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await expect(page.getByRole("searchbox")).toBeVisible();
	await expect(ask(page)).toHaveCount(0);

	// A store that sells only by an answer explains it and offers no form.
	state.state = "inquiries_only";
	state.open = false;
	await page.reload();
	await expect(
		page.getByText("Do‘kon hozir buyurtma va savol qabul qilmayapti."),
	).toBeVisible();
	await expect(ask(page)).toHaveCount(0);
	await page.getByRole("link", { name: "Savatcha" }).click();
	await expect(
		page.getByText("Do‘kon hozir savol qabul qilmayapti."),
	).toBeVisible();
	await expect(page.getByLabel("Savolingiz")).toHaveCount(0);
	expect(state.inquiries).toHaveLength(0);
});

for (const code of ["STORE_CLOSED", "CHAT_DISABLED"])
	test(`the text of an open question stays after ${code}`, async ({ page }) => {
		const state = await shop(page, { delivery: false });
		state.consultation = true;
		await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
		await ask(page).click();
		const text = page.getByLabel("Savolingiz");
		await text.fill("Shanbaga ulguradimi?");
		state.silent = true;
		state.inquiryRefused = code;
		await page.getByRole("button", { name: "Savolni yuborish" }).click();
		await expect(page.getByRole("alert")).toContainText(
			"Do‘kon hozir savol qabul qilmayapti. Matningiz o‘chmadi",
		);
		await expect(text).toHaveValue("Shanbaga ulguradimi?");
		// The other pages have no button, and the text waits in the catalog.
		await page.getByRole("button", { name: "Yopish" }).waitFor();
		await page.evaluate(() => history.pushState({}, "", "/history"));
		await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate")));
		await expect(text).toHaveCount(0);
		await page.goBack();
		await expect(text).toHaveValue("Shanbaga ulguradimi?");
		// The same question goes out once the service works.
		state.silent = false;
		state.inquiryRefused = undefined;
		await page.getByRole("button", { name: "Qayta yuborish" }).click();
		await expect(
			page.getByRole("status").filter({ hasText: "Savol yuborildi" }),
		).toBeVisible();
		expect(state.inquiries).toHaveLength(2);
		expect(state.inquiries[0]).toEqual(state.inquiries[1]);
	});

for (const [width, height] of [
	[320, 420],
	[360, 400],
	[1440, 900],
])
	test(`nothing covers an open question ${width}x${height}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 800 });
		const state = await shop(page, { delivery: false });
		state.consultation = true;
		await fillCart(page);
		const order = page.getByRole("button", { name: "Rasmiylashtirish" });
		const menu = page.getByRole("navigation");
		await expect(order).toBeVisible();
		await ask(page).click();
		const text = page.getByLabel("Savolingiz");
		await expect(text).toBeFocused();
		await expect(order).toBeHidden();
		await expect(menu).toBeHidden();
		// The keyboard of the phone takes the lower part of the screen.
		await page.setViewportSize({ width, height });
		await expect.poll(() => uncovered(text)).toBe(true);
		const send = page.getByRole("button", { name: "Savolni yuborish" });
		await text.fill("Yetkazib berasizmi?");
		await expect.poll(() => uncovered(send)).toBe(true);
		await page.screenshot({ path: info.outputPath("question.png") });
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.getByRole("button", { name: "Yopish" }).click();
		await expect(order).toBeVisible();
		await expect(menu).toBeVisible();
	});

test("the form of a quote store hides the menu only during the input", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const state = await shop(page, { delivery: false });
	state.salesPath = "quote";
	await fillCart(page);
	const text = page.getByLabel("Savolingiz");
	const menu = page.getByRole("navigation");
	await expect(menu).toBeVisible();
	await text.focus();
	await page.setViewportSize({ width: 360, height: 400 });
	await expect(menu).toBeHidden();
	await expect.poll(() => uncovered(text)).toBe(true);
	await expect
		.poll(() =>
			uncovered(page.getByRole("button", { name: "Savolni yuborish" })),
		)
		.toBe(true);
	await text.blur();
	await expect(menu).toBeVisible();
});

test("a failed order without questions does not ask for a request", async ({
	page,
}) => {
	const state = await shop(page, { delivery: false });
	state.preview = {
		status: 409,
		json: { error: { code: "ORDER_UNAVAILABLE", fields: [] } },
	};
	await fillCart(page);
	await contact(page, false);
	await expect(page.getByRole("alert")).toContainText(
		"Buyurtma hozir qabul qilinmaydi",
	);
	await expect(page.getByLabel("Savolingiz")).toHaveCount(0);
	state.consultation = true;
	await page.getByRole("button", { name: "Qayta tekshirish" }).click();
	await expect(page.getByRole("alert")).toContainText("Do‘konga yozing");
	await expect(page.getByLabel("Savolingiz")).toBeVisible();
});

for (const width of [360, 390, 1440])
	for (const ru of [false, true])
		test(
			"buyer quote link shows terms and needs fresh consent after version change " +
				width +
				(ru ? " RU" : " UZ"),
			async ({ page }, info) => {
				await page.setViewportSize({ width, height: 800 });
				await page.addInitScript(
					(r) => sessionStorage.setItem("tezroq:lang", r ? "ru" : "uz-Latn"),
					ru,
				);
				const say = (uz: string, rus: string) => (ru ? rus : uz);
				const delivery = width === 390;
				const state = await shop(page, { delivery });
				state.salesPath = "quote";
				state.consultation = true;
				state.quoteStaleOnce = true;
				const quoteID = "aaaaaaaa-2222-4333-8444-000000000017";
				state.quoteOffer = {
					id: quoteID,
					inquiry_id: "question-1",
					version: 1,
					status: "quoted",
					valid_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
					agreement: {
						lines: [
							{
								name: "Atlas",
								quantity: 2,
								unit_minor: "20000000",
								discount_minor: "0",
								unit: "dona",
							},
						],
						fulfillment: delivery ? "delivery" : "pickup",
						address: "Navoiy 1",
						phone: delivery ? "+998901112233" : undefined,
						delivery_minor: delivery ? "1500000" : "0",
						ready_at: new Date(Date.now() + 96 * 3600 * 1000).toISOString(),
						requested_date: "2027-01-06",
						method: "transfer",
						timing: "full",
						advance_percent: 100,
						total_minor: delivery ? "41500000" : "40000000",
						due_minor: delivery ? "41500000" : "40000000",
						currency: "UZS",
					},
				};
				await page.goto(`${origin}/?startapp=atlas_q_${quoteID}`);
				await expect(page).toHaveURL(`${origin}/history`);
				await expect(
					page.getByRole("region", {
						name: say("Narx takliflari", "Предложения цены"),
					}),
				).toBeVisible();
				await expect(
					page
						.getByRole("region", {
							name: say("Narx takliflari", "Предложения цены"),
						})
						.getByText("Atlas × 2", { exact: true }),
				).toBeVisible();
				await expect(
					page
						.getByRole("region", {
							name: say("Narx takliflari", "Предложения цены"),
						})
						.getByText(/Navoiy 1/),
				).toBeVisible();
				await expect(
					page.getByText(say("1-taklif", "Предложение 1"), { exact: true }),
				).toBeVisible();
				await expect(
					page.getByText(
						say(
							"Siz tanlagan kun: 06.01.2027",
							"Выбранный вами день: 06.01.2027",
						),
					),
				).toBeVisible();
				await expect(
					page.getByText(
						ru
							? /место в календаре не занято/
							: /kalendarda joy band qilinmagan/,
					),
				).toBeVisible();
				await page
					.getByRole("button", {
						name: say("Qabul qilish va buyurtma berish", "Принять и заказать"),
					})
					.click();
				await expect(page.getByRole("alert")).toContainText(
					say("Shartlar o‘zgardi", "Условия изменились"),
				);
				await expect(
					page.getByText(say("Mahsulotlar", "Товары"), { exact: true }),
				).toBeVisible();
				await expect(
					page.getByText(say("Narx taklifi", "Предложение цены"), {
						exact: true,
					}),
				).toBeVisible();
				await expect(
					page.getByText(say("Yetkazish", "Доставка"), { exact: true }),
				).toHaveCount(delivery ? 1 : 0);
				await expect(
					page.getByText(say("Qabul qiluvchi telefoni", "Телефон получателя"), {
						exact: false,
					}),
				).toHaveCount(delivery ? 1 : 0);
				await expect(
					page.getByText(delivery ? /465\s000/ : /450\s000/).first(),
				).toBeVisible();
				await page.screenshot({ path: info.outputPath("updated-offer.png") });
				await expect(
					page.getByText(say("2-taklif", "Предложение 2"), { exact: true }),
				).toBeVisible();
				await expect(
					page.getByRole("button", {
						name: say("Qabul qilish va buyurtma berish", "Принять и заказать"),
					}),
				).toBeDisabled();
				await page
					.getByRole("button", {
						name: say(
							"Yangi shartlarni ko‘rdim",
							"Я ознакомился с новыми условиями",
						),
					})
					.click();
				expect(state.quoteAccepts).toEqual([1]);
				expect(
					await page.evaluate(() => document.documentElement.scrollWidth),
				).toBe(width);
				await page
					.getByRole("button", {
						name: say("Qabul qilish va buyurtma berish", "Принять и заказать"),
					})
					.click();
				await expect(page).toHaveURL(`${origin}/status`);
				expect(state.quoteAccepts).toEqual([1, 2]);
			},
		);

test("buyer request dates are wishes and survive lost-response retries on mobile", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const state = await shop(page, { delivery: false });
	state.salesPath = "quote";
	state.consultation = true;
	state.inquiryLost = true;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	const requestDate = new Date(Date.now() + 5 * 86400000)
		.toISOString()
		.slice(0, 10);
	await page
		.getByLabel("Buyurtma qaysi kunga kerak? (ixtiyoriy)")
		.fill(requestDate);
	await page.getByLabel("Savolingiz").fill("Shu sanaga tayyor bo‘ladimi?");
	await expect(
		page.getByText("Do‘kon kunni narx taklifida tasdiqlaydi."),
	).toBeVisible();
	await page.getByRole("button", { name: "Savolni yuborish" }).click();
	await expect(page.getByRole("alert")).toBeVisible();
	await page.getByRole("button", { name: "Savolni yuborish" }).click();
	await expect(page.getByRole("status")).toContainText("Savol yuborildi");
	expect(state.inquiries[0]).toEqual(state.inquiries[1]);
	expect(state.inquiries[0].body.requested_date).toBe(requestDate);
	expect(state.orders).toHaveLength(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
});

for (const [industry, label, askDate] of [
	["confectionery", "Tort qaysi kunga kerak?", true],
	["flowers", "Gullar qaysi kunga kerak?", true],
	["furniture", "Mebelni qaysi kunga yetkazish kerak?", true],
	["clothing", "Buyurtma qaysi kunga kerak?", false],
] as const) {
	test("buyer contextual date question: " + industry, async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 800 });
		const state = await shop(page, { delivery: false });
		state.salesPath = "quote";
		state.consultation = true;
		state.industry = industry;
		state.askDate = askDate;
		await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
		await page.getByText("XL").click();
		await page.getByText("Savatchaga qo‘shish").click();
		await page.getByText("Savatchani ochish").click();
		await expect(page.getByLabel(label + " (ixtiyoriy)")).toHaveCount(
			askDate ? 1 : 0,
		);
		await page.getByLabel("Savolingiz").fill("Savolim bor");
		await page.getByRole("button", { name: "Savolni yuborish" }).click();
		await expect(page.getByRole("status")).toContainText("Savol yuborildi");
		expect(state.inquiries[0].body.requested_date).toBeUndefined();
	});
}
for (const width of [390, 1440])
	test(
		"seller production review and rework are explicit " + width,
		async ({ page }) => {
			await page.setViewportSize({ width, height: 900 });
			const history = [
				{
					version: 1,
					status: "queued",
					reason: "order_confirmed",
					at: new Date().toISOString(),
				},
			];
			const task = { id: "work-task", version: 1, status: "queued", history };
			const order = { status: "processing", version: 3 };
			const moves: any[] = [];
			await page.route("**/*", (route) => {
				const request = route.request(),
					{ pathname } = new URL(request.url());
				if (!pathname.startsWith("/api/"))
					return route.fulfill({
						path:
							"apps/admin/dist" +
							(pathname.startsWith("/assets/") ? pathname : "/index.html"),
					});
				if (
					pathname.includes("/production-tasks/") &&
					pathname.endsWith("/transitions")
				) {
					const d = request.postDataJSON();
					moves.push(d);
					task.version++;
					task.status = d.status;
					history.push({
						version: task.version,
						status: d.status,
						reason: d.reason,
						at: new Date().toISOString(),
					});
					return route.fulfill({ json: { id: task.id } });
				}
				if (pathname.endsWith("/transitions")) {
					order.status = request.postDataJSON().status;
					order.version++;
					return route.fulfill({ json: { order_id: orderID } });
				}
				if (pathname === "/api/v1/stores")
					return route.fulfill({
						json: {
							stores: [
								{
									store_id: "shop",
									name: "Test",
									active: true,
									permissions: ["order.read", "order.update"],
								},
							],
						},
					});
				const row = {
					order_id: orderID,
					order_number: 1001,
					currency: "UZS",
					total_minor: "32000000",
					paid_minor: "9600000",
					...order,
				};
				if (pathname.endsWith("/orders"))
					return route.fulfill({ json: { orders: [row] } });
				if (pathname.endsWith("/orders/" + orderID))
					return route.fulfill({
						json: {
							...row,
							lines: [],
							work: {
								requested_date: "2027-01-02",
								ready_at: "2027-01-03T09:00:00Z",
								scheduled: false,
								custom_lines: [
									{
										name: "Individual tort",
										quantity: "1",
										unit: "dona",
										total_minor: "30000000",
									},
								],
							},
							production: task,
						},
					});
				return route.fulfill({ json: { items: [] } });
			});
			await page.goto("https://admin.test/orders");
			await page.getByText("№1001").click();
			const dialog = page.getByRole("dialog");
			await expect(dialog).toContainText("Individual tort");
			await expect(dialog).toContainText("Mijozga kerak bo‘lgan kun");
			await expect(dialog).toContainText("Kelishilgan kun va vaqt");
			await expect(
				dialog.getByRole("button", {
					name: "Tayyor deb belgilash",
					exact: true,
				}),
			).toBeDisabled();
			await dialog.getByRole("button", { name: "Ishni boshlash" }).click();
			await dialog
				.getByRole("button", { name: "Tekshiruvga yuborish" })
				.click();
			await dialog
				.getByRole("button", { name: "Qayta ishlash", exact: true })
				.click();
			await expect(
				dialog.getByRole("button", { name: "Qayta ishlashga yuborish" }),
			).toBeDisabled();
			await dialog
				.getByLabel("Qayta ishlash sababi")
				.fill("O‘lchamni tekshiring");
			await dialog
				.getByRole("button", { name: "Qayta ishlashga yuborish" })
				.click();
			await dialog
				.getByRole("button", { name: "Tekshiruvga yuborish" })
				.click();
			await dialog.getByRole("button", { name: "Tekshiruvdan o‘tdi" }).click();
			await expect(
				dialog.getByRole("button", {
					name: "Tayyor deb belgilash",
					exact: true,
				}),
			).toBeEnabled();
			await dialog.getByText("Tayyorlash tarixi", { exact: true }).click();
			await expect(dialog).toContainText("O‘lchamni tekshiring");
			expect(moves[2]).toMatchObject({
				status: "active",
				reason: "O‘lchamni tekshiring",
			});
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		},
	);

test("a changed delivery tariff shows the old and new fee and requires fresh consent", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 800 });
	const state = await shop(page);
	await review(page);
	await expect(page.getByText(/265\s000/)).toHaveCount(2);
	state.replies.push({
		status: 409,
		json: { error: { code: "PRICE_CHANGED", fields: [] } },
	});
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("o‘zgardi");
	expect(state.orders).toHaveLength(1);
	state.preview = {
		status: 200,
		json: {
			pricing_revision: "revised-delivery",
			merchandise_minor: "25000000",
			delivery_minor: "2500000",
			total_minor: "27500000",
			...offered({ delivery: {} }),
		},
	};
	await page.getByRole("button", { name: "Qayta tekshirish" }).click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Yetkazish narxi");
	await expect(alert).toContainText(/15\s000/);
	await expect(alert).toContainText(/25\s000/);
	await expect(alert).toContainText(/275\s000/);
	await expect(send(page)).toBeDisabled();
	expect(state.orders).toHaveLength(1);
	await page.getByRole("button", { name: "Yangi shartlarga roziman" }).click();
	await expect(send(page)).toBeEnabled();
	expect(state.orders).toHaveLength(1);
	await send(page).click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders).toHaveLength(2);
	expect(state.orders[1].body.pricing_revision).toBe("revised-delivery");
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
});

test("buyer sees actual courier progress separately from order status", async ({
	page,
}) => {
	test.setTimeout(75000);
	await page.setViewportSize({ width: 390, height: 800 });
	const s = await shop(page);
	await review(page);
	await send(page).click();
	await expect(page).toHaveURL(origin + "/status");
	s.status = "ready";
	s.deliveryStatus = "on_road";
	await expect(
		page.getByRole("heading", { name: "Yo‘lda", exact: true }),
	).toBeVisible({ timeout: 23000 });
	s.deliveryStatus = "delivered";
	await expect(
		page.getByRole("heading", { name: "Topshirildi", exact: true }),
	).toBeVisible({ timeout: 23000 });
	await expect(
		page.getByText(
			"Buyurtma topshirildi. Hisob-kitob yakunlanishi kutilmoqda.",
		),
	).toBeVisible();
	s.status = "completed";
	await expect(
		page.getByRole("heading", { name: "Yakunlandi", exact: true }),
	).toBeVisible({ timeout: 23000 });
});

// A25/B13: simulate the smaller keyboard-occupied visible area. The buyer can
// correct an invalid phone, keep the explicit pickup choice, and submit once.
// Real keyboard/Telegram host behavior still requires a device pilot.
for (const width of [360, 390, 1440]) {
	for (const ru of [false, true]) {
		test(`P7 buyer validation and cash pickup ${width} ${ru ? "RU" : "UZ"}`, async ({
			page,
		}, info) => {
			await page.setViewportSize({ width, height: 800 });
			await page.addInitScript(
				(r) => sessionStorage.setItem("tezroq:lang", r ? "ru" : "uz-Latn"),
				ru,
			);
			const state = await shop(page, { delivery: false });
			state.pickup = true;
			await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
			await page.getByText("XL").click();
			await page.getByLabel(ru ? "Увеличить" : "Ko‘paytirish").click();
			await page
				.getByText(ru ? "Добавить в корзину" : "Savatchaga qo‘shish", {
					exact: true,
				})
				.click();
			await page
				.getByText(ru ? "Открыть" : "Savatchani ochish", { exact: true })
				.click();
			await page
				.getByRole("button", {
					name: ru ? "Перейти к оформлению" : "Rasmiylashtirish",
				})
				.click();
			const name = page.getByLabel(ru ? "Ваше имя" : "Ismingiz");
			const phone = page.getByLabel(ru ? "Телефон" : "Telefon", {
				exact: true,
			});
			const next = page.getByRole("button", {
				name: ru ? /Продолжить/ : /Davom etish/,
			});
			await name.focus();
			if (width < 768) await page.setViewportSize({ width, height: 390 });
			await next.click();
			await expect(name).toBeFocused();
			await expect(name).toBeInViewport();
			await name.fill("P7 Buyer");
			await phone.fill("90 123-45");
			await next.click();
			await expect(phone).toBeFocused();
			await expect(phone).toBeInViewport();
			await expect(phone).toHaveAttribute("aria-invalid", "true");
			await expect(
				page.getByText(
					ru
						? "Введите номер полностью, например +998 90 123 45 67."
						: "Raqamni to‘liq yozing, masalan +998 90 123 45 67.",
				),
			).toBeVisible();
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
			await page.screenshot({ path: info.outputPath("phone-validation.png") });
			await phone.fill("90 123-45-67");
			await expect(phone).toHaveAttribute("aria-invalid", "false");
			await expect(
				page.getByRole("button", {
					name: ru ? "Доставка" : "Yetkazish",
					exact: true,
				}),
			).toHaveCount(0);
			await next.click();
			await expect(page).toHaveURL(`${origin}/confirm`);
			await page.setViewportSize({ width, height: 800 });
			const submit = page.getByRole("button", {
				name: ru ? "Оформить заказ" : "Buyurtma berish",
			});
			await expect(submit).toBeEnabled();
			await expect(page.getByText(/XL × 2/)).toBeVisible();
			await expect(page.getByText(/250\s000/).first()).toBeVisible();
			await page.screenshot({ path: info.outputPath("cash-pickup.png") });
			await submit.evaluate((b: HTMLButtonElement) => {
				b.click();
				b.click();
			});
			await expect(page).toHaveURL(`${origin}/status`);
			expect(state.orders).toHaveLength(1);
			expect(state.orders[0].body).toMatchObject({
				fulfillment_option_id: pickup.option_id,
				lines: [{ variant_id: "v1", quantity: "2" }],
			});
			expect(state.orders[0].body).not.toHaveProperty("delivery");
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		});
	}
}

test("buyer sees unresolved CLICK payment and does not pay again", async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const state = await shop(page);
	state.payment = {
		method: "click",
		status: "unpaid",
		due_minor: "26500000",
		paid_minor: "0",
		refunded_minor: "0",
		provider_pending: true,
		instruction: "",
		details: null,
		attempt: null,
	};
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await page
		.getByRole("navigation")
		.getByRole("link", { name: "Buyurtmalarim" })
		.click();
	await page.getByRole("button", { name: /Atlas × 2/ }).click();
	await expect(
		page.getByText(/To‘lov tekshirilmoqda. Hozircha qayta to‘lamang/),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /To‘lash|Chek yuborish/ }),
	).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
	await page.screenshot({ path: info.outputPath("click-buyer-pending.png") });
});

for (const { ru, width } of [
	{ ru: false, width: 320 },
	{ ru: true, width: 360 },
	{ ru: false, width: 1440 },
])
	test(`the buyer orders for another person with checked phones ${ru ? "ru" : "uz"} ${width}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 800 });
		const say = (uz: string, rus: string) => (ru ? rus : uz);
		const state = await shop(page);
		await page.addInitScript(
			(lang) => sessionStorage.setItem("tezroq:lang", lang),
			ru ? "ru" : "uz-Latn",
		);
		await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
		await page.getByText("XL").click();
		await page
			.getByText(say("Savatchaga qo‘shish", "Добавить в корзину"))
			.click();
		await page
			.getByText(say("Savatchani ochish", "Открыть"), { exact: true })
			.click();
		await page
			.getByRole("button", {
				name: say("Rasmiylashtirish", "Перейти к оформлению"),
			})
			.click();
		const phone = page.locator("#phone");
		const theirs = page.locator("#recipientPhone");
		const next = page.getByRole("button", {
			name: say("Davom etish", "Продолжить"),
		});
		await page.locator("#name").fill("Ali");
		await page
			.getByText(
				say("Boshqa odam qabul qiladi", "Заказ получит другой человек"),
			)
			.click();
		await page.locator("#recipient").fill("Vali");
		await next.click();
		const under = (field: string) => page.locator(`#${field}-error`);
		await expect(under("phone")).toHaveText(
			say("Telefon raqamini yozing.", "Введите номер телефона."),
		);
		const zeros = say(
			"Raqam faqat nollardan iborat bo‘lmaydi.",
			"Номер не может состоять из одних нулей.",
		);
		for (const text of ["000000000", "+998 00 000 00 00", "00 000 00 00"]) {
			await phone.fill(text);
			await expect(under("phone")).toHaveText(zeros);
		}
		for (const text of ["90 123", "abc", "+998 01 234 56 78", "0"])
			for (const input of [phone, theirs]) {
				await input.fill(text);
				await expect(input).toHaveAttribute("aria-invalid", "true");
			}
		await expect(under("recipientPhone")).toHaveText(zeros);
		await phone.fill("+998 01 234 56 78");
		await expect(under("phone")).toHaveText(
			say(
				"Raqamni to‘liq yozing, masalan +998 90 123 45 67.",
				"Введите номер полностью, например +998 90 123 45 67.",
			),
		);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.screenshot({ path: info.outputPath("phones.png") });
		await phone.fill("90 123-45-67");
		await theirs.fill("+998 90 765 43 21");
		await expect(under("phone")).toHaveCount(0);

		// The server has the last word, and its answer appears under the field.
		state.preview = {
			status: 422,
			json: {
				error: { code: "INVALID_FIELD", fields: [{ path: "recipient.phone" }] },
			},
		};
		await next.click();
		await page
			.getByRole("button", {
				name: say("Ma’lumotni o‘zgartirish", "Изменить данные"),
			})
			.click();
		await expect(theirs).toHaveAttribute("aria-invalid", "true");
		await expect(under("recipientPhone")).toBeVisible();
		await expect(phone).toHaveAttribute("aria-invalid", "false");
		state.preview = undefined;
		await theirs.fill("+998 90 765 43 22");
		await next.click();

		// Both people are on the last step and in the order.
		const main = page.getByRole("main");
		await expect(main).toContainText("Ali, 90 123-45-67");
		await expect(main).toContainText("Vali, +998 90 765 43 22");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.screenshot({
			path: info.outputPath("confirm.png"),
			fullPage: true,
		});
		state.people = {
			orderer: { name: "Ali", phone: "+998901234567" },
			recipient: { name: "Vali", phone: "+998907654322" },
			other_recipient: true,
		};
		await page
			.getByRole("button", { name: say("Buyurtma berish", "Оформить заказ") })
			.click();
		await expect(page).toHaveURL(`${origin}/status`);
		expect(state.orders[0].body).toMatchObject({
			name: "Ali",
			phone: "90 123-45-67",
			recipient: { name: "Vali", phone: "+998 90 765 43 22" },
		});
		await expect(main).toContainText(say("Buyurtma №1001", "Заказ №1001"));
		await expect(main).toContainText(
			say(
				"SizAli, +998901234567Qabul qiluvchiVali, +998907654322",
				"ВыAli, +998901234567ПолучательVali, +998907654322",
			),
		);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.screenshot({
			path: info.outputPath("order.png"),
			fullPage: true,
		});
		await back(page);
		await expect(page.getByRole("button", { name: /№1001/ })).toBeVisible();
		await page.screenshot({ path: info.outputPath("orders.png") });
	});

for (const width of [360, 1440])
	test(`the seller sees the number and both people at ${width}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 900 });
		const asked: string[] = [];
		const row = {
			order_id: orderID,
			order_number: 1001,
			status: "completed",
			currency: "UZS",
			total_minor: "26500000",
			paid_minor: "0",
			version: 1,
			created_at: "2026-12-24T10:00:00Z",
			customer_name: "Ali",
			recipient_name: "Vali",
		};
		await page.route("**/*", (route) => {
			const { pathname, searchParams } = new URL(route.request().url());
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
								name: "Test",
								active: true,
								permissions: ["order.read", "customer.read"],
							},
						],
					},
				});
			if (pathname.endsWith("/orders")) {
				asked.push(searchParams.get("q") ?? "");
				return route.fulfill({ json: { orders: [row] } });
			}
			if (pathname.endsWith("/orders/" + orderID))
				return route.fulfill({
					json: {
						...row,
						lines: [],
						delivery: true,
						address: "Chilonzor 9",
						customer_name: "Telegramdagi nom",
						contact: "Ali, +998901234567",
						recipient_phone: "+998907654321",
						orderer: { name: "Ali", phone: "+998901234567" },
						recipient: { name: "Vali", phone: "+998907654321" },
						other_recipient: true,
					},
				});
			return route.fulfill({ json: { items: [] } });
		});
		await page.goto("https://admin.test/orders");
		await page.getByRole("searchbox").fill("№1001");
		await expect.poll(() => asked.at(-1)).toBe("№1001");
		const item = page.getByRole("row").filter({ hasText: "№1001" });
		await expect(item).toContainText("Ali");
		await expect(item).toContainText("Qabul qiluvchi: Vali");
		await page.screenshot({ path: info.outputPath("list.png") });
		await item.getByRole("button", { name: "№1001", exact: true }).click();
		const dialog = page.getByRole("dialog");
		await expect(
			dialog.getByRole("heading", { name: "Buyurtma №1001" }),
		).toBeVisible();
		await expect(dialog.locator("dl").last()).toContainText(
			"MijozAli, +998901234567Mijoz profiliTelegramdagi nomQabul qiluvchiVali, +998907654321",
		);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await dialog.locator("dl").last().scrollIntoViewIfNeeded();
		await page.screenshot({ path: info.outputPath("detail.png") });
	});
