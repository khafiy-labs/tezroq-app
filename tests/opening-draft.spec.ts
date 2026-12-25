import { expect, type Page, test } from "@playwright/test";
import {
	device,
	draft,
	draftKey,
	fresh,
	heading,
	job,
	next,
	origin,
	pick,
	type Server,
	serve,
} from "./opening-api";
import { button, overflow, shirt, shot } from "./product-api";

const state = (page: Page, name: string) =>
	expect(page.locator(`[data-draft=${name}]`)).toBeVisible();
/** The browser must keep neither the draft nor a token. */
const nothingStored = async (page: Page, ...texts: string[]) => {
	const stored = await page.evaluate(() =>
		JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
	);
	for (const text of texts) expect(stored).not.toContain(text);
};
const twice = (b: HTMLButtonElement) => {
	b.click();
	b.click();
};
const nameOf = (page: Page) =>
	page.getByRole("textbox", { name: "Nomi", exact: true });
const categoryOf = (page: Page) =>
	page.getByRole("combobox", { name: "Kategoriya", exact: true });
const fillProduct = async (page: Page) => {
	await nameOf(page).fill("Atlas ko‘ylak");
	await categoryOf(page).selectOption("cat-1");
	await page.getByLabel("Sotuv narxi").fill("189 000");
	await page.getByLabel("Boshlang‘ich qoldiq").fill("5");
	await page.getByLabel("Tavsif").fill("Yozgi");
};
const receipts = (s: Server) => [...s.receipts.keys()];

test("the name of a new store survives a refresh and opens on another device", async ({
	page,
	browser,
}) => {
	const s = fresh();
	await serve(page, s);
	await page.goto(origin);
	await expect(page.locator("[data-draft]")).toHaveCount(0);
	await page.getByLabel("Do‘kon nomi").fill("Atlas");
	await state(page, "saving");
	await state(page, "saved");
	await pick(page, "Kiyim");
	await expect.poll(() => s.typed.store.values.industry).toBe("clothing");
	await page.reload();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Atlas");
	await expect(page.getByRole("radio", { name: "Kiyim" })).toBeChecked();
	await nothingStored(page, "Atlas", "clothing", draftKey);

	const phone = await device(browser, s, 360);
	await phone.goto(origin);
	await expect(phone.getByLabel("Do‘kon nomi")).toHaveValue("Atlas");
	await phone.context().close();
});

test("a lost answer, a refresh and a double click open one store", async ({
	page,
}) => {
	const s = fresh();
	s.replies = [502];
	await serve(page, s);
	await page.goto(origin);
	await page.getByLabel("Do‘kon nomi").fill("Atlas");
	await pick(page, "Kiyim");
	await next(page).evaluate(twice);
	await expect(page.getByRole("alert")).toBeVisible();
	await page.reload();
	await next(page).evaluate(twice);
	await expect(page).toHaveURL(`${origin}/open/store`);
	expect(s.created.map(({ key }) => key)).toEqual([draftKey]);
	expect(s.typed.store.values).toEqual({});
});

test("the answers and the address of step 1 come back", async ({ page }) => {
	const s = draft("store", { domain: true });
	await serve(page, s);
	await page.goto(origin);
	await pick(page, /Tayyor mahsulot/);
	await page
		.getByRole("textbox", { name: "Do‘kon manzili" })
		.fill("atlas-market-2");
	// The page saves at once when it closes.
	await page.reload();
	await expect(
		page.getByRole("radio", { name: /Tayyor mahsulot sotaman/ }),
	).toBeChecked();
	await expect(
		page.getByRole("textbox", { name: "Do‘kon manzili" }),
	).toHaveValue("atlas-market-2");
	await nothingStored(page, "atlas-market-2");
	expect(s.saved).toHaveLength(0);
	await button(page, "Manzilni saqlash").click();
	await expect(page.getByText("Manzil saqlandi")).toBeVisible();
	await pick(page, /O‘zi rasmiylashtiradi/);
	await next(page).click();
	await expect(heading(page)).toHaveText("Birinchi mahsulot");
	await expect.poll(() => s.typed.store.values).toEqual({});
	expect(s.answers).toMatchObject({ preparation: "ready", purchase: "self" });
});

test("the product form comes back after Back, a refresh and on another device", async ({
	page,
	browser,
}) => {
	const s = draft("product");
	await serve(page, s);
	await page.goto(origin);
	await fillProduct(page);
	await page.getByRole("link", { name: "Orqaga" }).click();
	await expect(heading(page)).toHaveText("Do‘koningiz haqida");
	await page.goBack();
	await expect(nameOf(page)).toHaveValue("Atlas ko‘ylak");
	await page.reload();
	await expect(page.getByLabel("Sotuv narxi")).toHaveValue(/189\s000/);
	await expect(page.getByLabel("Tavsif")).toHaveValue("Yozgi");
	await expect(page.getByText("Saqlanmagan o‘zgarishlar bor")).toHaveCount(0);
	await nothingStored(page, "Atlas ko‘ylak");
	const version = s.typed.product.version;

	const phone = await device(browser, s, 360);
	await phone.goto(origin);
	await expect(phone.getByLabel("Boshlang‘ich qoldiq")).toHaveValue("5");
	await expect(categoryOf(phone)).toHaveValue("cat-1");
	// A second window that only reads does not make the first one old.
	await phone.waitForTimeout(1200);
	expect(s.typed.product.version).toBe(version);
	await phone.context().close();

	await button(page, "Sotuvga chiqarish").evaluate(twice);
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products).toHaveLength(1);
	expect(s.products[0].status).toBe("published");
	expect(s.receipts.size).toBe(1);
	await expect.poll(() => s.typed.product.values).toEqual({});
});

for (const lost of ["products", "inventory/movements"])
	test(`a lost answer of ${lost} and a refresh make no copy`, async ({
		page,
	}) => {
		const s = draft("product");
		await serve(page, s);
		s.after = ({ method, path }) =>
			method === "POST" && path === lost ? "lost" : undefined;
		await page.goto(origin);
		await fillProduct(page);
		await button(page, "Sotuvga chiqarish").click();
		await expect(page.getByText(/Javob kelmadi. Internetni/)).toBeVisible();
		expect(s.products).toHaveLength(1);
		s.after = undefined;
		await page.reload();
		await expect(nameOf(page)).toHaveValue("Atlas ko‘ylak");
		await expect(page.getByLabel("Boshlang‘ich qoldiq")).toHaveValue("5");
		// The owner corrects the price before the retry.
		await page.getByLabel("Sotuv narxi").fill("150 000");
		await button(page, "Sotuvga chiqarish").click();
		await expect(heading(page)).toHaveText("Olish va to‘lov");
		expect(s.products).toHaveLength(1);
		expect(s.products[0].variants[0].price_minor).toBe("15000000");
		expect(receipts(s)).toEqual([`opening:${s.products[0].variants[0].id}`]);
	});

test("a changed first quantity never adds a second receipt", async ({
	page,
}) => {
	const s = draft("product");
	await serve(page, s);
	s.after = ({ path }) => (path === "inventory/movements" ? "lost" : undefined);
	await page.goto(origin);
	await fillProduct(page);
	await button(page, "Sotuvga chiqarish").click();
	await expect(page.getByText(/Javob kelmadi. Internetni/)).toBeVisible();
	s.after = undefined;
	await page.reload();
	await page.getByLabel("Boshlang‘ich qoldiq").fill("7");
	await button(page, "Sotuvga chiqarish").click();
	await expect(
		page.getByText(/Qoldiq avvalroq omborga yozilgan/),
	).toBeVisible();
	await button(page, "Sotuvga chiqarish").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.receipts.size).toBe(1);
	expect([...s.receipts.values()][0]).toContain('"quantity":"5"');
});

test("the older window gets a message and loads the newer values", async ({
	page,
	browser,
}) => {
	const s = draft("product");
	await serve(page, s);
	const phone = await device(browser, s, 360);
	await page.goto(origin);
	await phone.goto(origin);
	await fillProduct(page);
	await nameOf(page).blur();
	await state(page, "saved");
	await expect.poll(() => s.typed.product.values.description).toBe("Yozgi");
	await fillProduct(phone);
	await nameOf(phone).fill("Boshqa nom");
	await state(phone, "conflict");
	await expect(phone.getByText(/boshqa oynada yoki qurilmada/)).toBeVisible();
	expect(await overflow(phone)).toBe(0);
	await shot(phone, "draft-conflict-360");
	await button(phone, "Sotuvga chiqarish").click();
	await expect(phone.locator("[data-draft=conflict]")).toBeVisible();
	expect(s.products).toHaveLength(0);
	expect(s.typed.product.values.name).toBe("Atlas ko‘ylak");
	await button(phone, "Yangilash").click();
	await expect(nameOf(phone)).toHaveValue("Atlas ko‘ylak");
	await state(phone, "saved");
	// Both windows have the key of one product now.
	await button(phone, "Sotuvga chiqarish").click();
	await expect(heading(phone)).toHaveText("Olish va to‘lov");
	await button(page, "Sotuvga chiqarish").click();
	expect(s.products).toHaveLength(1);
	expect(s.receipts.size).toBe(1);
	await phone.context().close();
});

test("a failed save has a retry, and a lost one is not a conflict", async ({
	page,
}) => {
	const s = draft("sales");
	await serve(page, s);
	await page.goto(origin);
	s.draftReplies = [503, 503];
	await page.getByRole("switch", { name: "Olib ketish" }).check();
	await state(page, "failed");
	await expect(page.getByRole("switch", { name: "Olib ketish" })).toBeChecked();
	s.draftReplies = [];
	await button(page, "Qayta urinish").click();
	await state(page, "saved");
	expect(s.typed.sales.values).toEqual({ pickup: true });
	s.draftReplies = ["lost"];
	await page.getByLabel("Ish vaqti").fill("9:00");
	await page.getByLabel("Manzil").focus();
	await state(page, "failed");
	await page.getByLabel("Manzil").fill("Chilonzor 9");
	await page.getByLabel("Ish vaqti").focus();
	await state(page, "saved");
	await page.getByLabel("Naqd pul").first().selectOption("receipt");
	await expect
		.poll(() => s.typed.sales.values.payments)
		.toEqual([
			expect.objectContaining({
				fulfillment: "pickup",
				method: "cash",
				timing: "receipt",
			}),
			expect.objectContaining({
				fulfillment: "delivery",
				method: "cash",
				timing: "receipt",
			}),
		]);
	await page.reload();
	await expect(page.getByLabel("Manzil")).toHaveValue("Chilonzor 9");
	await expect(page.getByLabel("Ish vaqti")).toHaveValue("9:00");
	await expect(page.getByLabel("Naqd pul").first()).toHaveValue("receipt");
	await next(page).click();
	await expect(heading(page)).toHaveText("Telegram va ishga tushirish");
	await expect.poll(() => s.typed.sales.values).toEqual({});
	expect(s.storefront).toMatchObject({ pickup_address: "Chilonzor 9" });
});

test("a change without internet is saved after the connection", async ({
	page,
	context,
}) => {
	const s = draft("product");
	await serve(page, s);
	await page.goto(origin);
	await expect(nameOf(page)).toBeVisible();
	await context.setOffline(true);
	await nameOf(page).fill("Atlas ko‘ylak");
	await state(page, "offline");
	await expect(page.getByText(/Internet yo‘q/)).toHaveCount(1);
	await context.setOffline(false);
	await state(page, "saved");
	expect(s.typed.product.values.name).toBe("Atlas ko‘ylak");
});

test("the return from Telegram keeps the names, and no token is kept", async ({
	page,
}) => {
	const s = draft("telegram", { managed: true });
	await serve(page, s);
	await page.route("**/bot/managed", (route) =>
		route.fulfill({ json: { enabled: true, request: null } }),
	);
	await page.goto(origin);
	await page.getByLabel("Bot nomi").fill("Atlas do‘koni");
	await page.getByLabel("Bot foydalanuvchi nomi").fill("atlas_market_bot");
	await page.reload();
	await expect(page.getByLabel("Bot nomi")).toHaveValue("Atlas do‘koni");
	await expect(page.getByLabel("Bot foydalanuvchi nomi")).toHaveValue(
		"atlas_market_bot",
	);
	await button(page, "Mavjud botni ulash").click();
	const token = `987654321:${"A".repeat(35)}`;
	await page.getByLabel("Bot kaliti").fill(token);
	await expect.poll(() => s.typed.telegram.values.mode).toBe("existing");
	await page.waitForTimeout(1000);
	expect(JSON.stringify(s.drafts)).not.toContain(token);
	await nothingStored(page, token);
	await page.reload();
	await expect(page.getByLabel("Bot kaliti")).toHaveValue("");
	// A token in a wrong field stays out of the server.
	await button(page, "Yangi bot yaratish").click();
	await page.getByLabel("Bot nomi").fill(token);
	await state(page, "refused");
	expect(JSON.stringify(s.drafts)).not.toContain(token);
});

test("leaving the flow asks when the last change is not saved", async ({
	page,
}) => {
	const s = fresh();
	s.jobs = [job()];
	await serve(page, s);
	await page.goto(`${origin}/open`);
	s.draftReplies = [503, 503, 503, 503];
	await page.getByLabel("Do‘kon nomi").fill("Atlas");
	await state(page, "failed");
	s.draftReplies = [503, 503, 503];
	await page.getByRole("link", { name: "Panelga qaytish" }).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("Saqlamasdan chiqasizmi?");
	await dialog.getByRole("button", { name: "Qolish" }).click();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Atlas");
	s.draftReplies = [];
	await page.getByRole("link", { name: "Panelga qaytish" }).click();
	await expect(page).toHaveURL(`${origin}/`);
	expect(s.typed.store.values).toEqual({ name: "Atlas" });
});

test("a deleted category and a deleted photo do not block the product", async ({
	page,
}) => {
	const s = draft("product");
	s.typed.product = {
		version: 1,
		values: {
			request_key: "00000000-1870-4000-8000-000000000001",
			name: "Atlas ko‘ylak",
			category: "gone",
			unit: "dona",
			price: "1 000",
			images: ["media-old"],
		},
	};
	await serve(page, s);
	await page.goto(origin);
	await expect(categoryOf(page)).toHaveValue("");
	await expect(page.getByText(/Rasm saqlanmagan/)).toBeVisible();
	await categoryOf(page).selectOption("cat-1");
	await button(page, "Sotuvga chiqarish").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products[0]).toMatchObject({ category_id: "cat-1", images: [] });
});

test("a failed read of the draft has a retry", async ({ page }) => {
	const s = draft("product", { products: [shirt({ status: "draft" })] });
	await serve(page, s);
	let broken = true;
	await page.route("**/setup/draft", (route) =>
		broken ? route.fulfill({ status: 503 }) : route.fallback(),
	);
	await page.goto(origin);
	await expect(button(page, "Qayta urinish")).toBeVisible();
	broken = false;
	await button(page, "Qayta urinish").click();
	await expect(nameOf(page)).toHaveValue("Paxta ko‘ylak");
});

for (const [width, ru, dark] of [
	[320, false, true],
	[360, false, false],
	[360, true, true],
	[1440, false, true],
	[1440, true, false],
] as const)
	test(`states of the draft ${width} ${ru ? "RU" : "UZ"} ${dark ? "dark" : "light"}`, async ({
		page,
		context,
	}) => {
		const s = draft("product");
		await page.setViewportSize({ width, height: 800 });
		await page.addInitScript(
			([lang, theme]) => {
				localStorage.setItem("tezroq:lang", lang);
				localStorage.setItem("tezroq:theme", theme);
			},
			[ru ? "ru" : "uz-Latn", dark ? "dark" : "light"],
		);
		await serve(page, s);
		await page.goto(origin);
		const name = page.getByRole("textbox", {
			name: ru ? "Название" : "Nomi",
			exact: true,
		});
		const take = async (state: string) => {
			expect(await overflow(page)).toBe(0);
			await shot(
				page,
				`draft-${state}-${width}-${ru ? "ru" : "uz"}-${dark ? "dark" : "light"}`,
			);
		};
		await name.fill("Atlas");
		await state(page, "saved");
		await take("saved");
		s.draftReplies = [503];
		await name.fill("Atlas 2");
		await state(page, "failed");
		await take("failed");
		await context.setOffline(true);
		await state(page, "offline");
		await take("offline");
		await context.setOffline(false);
		await state(page, "saved");
		s.typed.product = { version: 9, values: { name: "Yangi" } };
		await name.fill("Atlas 3");
		await state(page, "conflict");
		await take("conflict");
	});

test("unsaved shop name suggests a new address, but manual choice stays", async ({
	page,
}) => {
	const s = draft("store", { domain: true });
	await serve(page, s);
	await page.goto(origin);
	await button(page, "O‘zgartirish").click();
	await page.getByLabel("Do‘kon nomi").fill("Новый магазин");
	const address = page.getByRole("textbox", { name: "Do‘kon manzili" });
	await expect(address).toHaveValue("novyy-magazin");
	expect(s.name).toBe("Atlas");
	await address.fill("admin");
	await expect(page.getByText("Bu nomdan foydalanib bo‘lmaydi.")).toBeVisible();
	await button(page, "novyy-magazin-2").click();
	await expect(address).toHaveValue("novyy-magazin-2");
	await page.getByLabel("Do‘kon nomi").fill("Other shop");
	await expect(address).toHaveValue("novyy-magazin-2");
	await expect.poll(() => s.typed.store.values.address).toBe("novyy-magazin-2");
	await page.reload();
	await expect(address).toHaveValue("novyy-magazin-2");
});

for (const mode of ["free", "fixed"] as const) {
	test(`configure delivery fee in onboarding: ${mode}`, async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 780 });
		const s = draft("sales");
		await serve(page, s);
		await page.goto(origin);
		await page.getByRole("switch", { name: "Yetkazib berish" }).check();
		await next(page).click();
		await expect(
			page.getByText("Bepul yetkazish yoki musbat narxni tanlang."),
		).toBeVisible();
		await pick(page, mode === "free" ? "Bepul" : "Belgilangan narx");
		if (mode === "fixed")
			await page
				.getByRole("textbox", { name: "Yetkazib berish narxi" })
				.fill("25000");
		await page.getByLabel("Naqd pul").selectOption("receipt");
		await expect.poll(() => s.typed.sales.values.delivery_mode).toBe(mode);
		if (mode === "fixed")
			await expect
				.poll(() => s.typed.sales.values.delivery_price)
				.toBe("25000");
		await expect
			.poll(() => s.typed.sales.values.payments)
			.toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						fulfillment: "delivery",
						method: "cash",
						timing: "receipt",
					}),
				]),
			);
		await page.reload();
		if (mode === "fixed")
			await expect(
				page.getByRole("textbox", { name: "Yetkazib berish narxi" }),
			).toHaveValue("25000");
		await expect(
			page.getByRole("radio", {
				name: mode === "free" ? "Bepul" : "Belgilangan narx",
			}),
		).toBeChecked();
		expect(await overflow(page)).toBe(0);
		await next(page).click();
		await expect(heading(page)).toHaveText("Telegram va ishga tushirish");
		expect(s.deliveryRate.amount_minor).toBe(mode === "free" ? "0" : "2500000");
		expect(s.terms?.delivery).toBe(true);
	});
}

test("cash is default once for both delivery and pickup", async ({ page }) => {
	const s = draft("sales");
	await serve(page, s);
	await page.goto(origin);
	await page.getByRole("switch", { name: "Olib ketish" }).check();
	await page.getByLabel("Manzil").fill("Chilonzor 9");
	await page.getByLabel("Ish vaqti").fill("9:00–20:00");
	await page.getByRole("switch", { name: "Yetkazib berish" }).check();
	await pick(page, "Bepul");
	await expect(page.getByLabel("Naqd pul")).toHaveCount(1);
	await expect(page.getByLabel("Naqd pul")).toHaveValue("receipt");
	await expect(page.getByLabel("Karta yoki bankka o‘tkazma")).toHaveCount(0);
	await next(page).click();
	await expect(heading(page)).toHaveText("Telegram va ishga tushirish");
	expect(s.terms?.payments).toEqual([
		expect.objectContaining({
			method: "cash",
			timing: "receipt",
			fulfillments: ["pickup", "delivery"],
		}),
	]);
});

test("the older divergent payment settings require explicit unification", async ({
	page,
}) => {
	const s = draft("sales", {
		deliveryRate: { kind: "flat", amount_minor: "0", revision: "a".repeat(64) },
		storefront: { pickup_address: "Chilonzor", pickup_hours: "9:00–20:00" },
		terms: {
			path: "direct",
			consultation: false,
			pickup: true,
			delivery: true,
			payments: [
				{ method: "cash", timing: "receipt", fulfillments: ["pickup"] },
				{ method: "transfer", timing: "full", fulfillments: ["delivery"] },
			],
		},
	});
	await serve(page, s);
	await page.goto(origin);
	await next(page).click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	await expect(button(page, "To‘lov shartlarini birlashtirish")).toBeVisible();
	await button(page, "To‘lov shartlarini birlashtirish").click();
	await expect(button(page, "To‘lov shartlarini birlashtirish")).toHaveCount(0);
	await next(page).click();
	await expect(heading(page)).toHaveText("Telegram va ishga tushirish");
	expect(s.terms?.payments).toEqual([
		expect.objectContaining({
			method: "cash",
			timing: "receipt",
			fulfillments: ["pickup", "delivery"],
		}),
	]);
});

test("manual Telegram creation and fresh bot consent are safe in opening", async ({
	page,
}) => {
	const s = draft("telegram", { managed: false });
	await serve(page, s);
	const token = "987654321:" + "A".repeat(35);
	const writes: unknown[] = [];
	await page.route("**/bot/preview", (route) =>
		route.fulfill({
			json: {
				username: "atlas_bot",
				connected: false,
				in_use: false,
				has_webhook: false,
				foreign_webhook: false,
				revision: "test-revision",
				current: {
					name_uz: "Old name",
					has_photo: true,
					photo_data: "data:image/jpeg;base64,/9j/",
				},
				defaults: { name_uz: "Atlas", photo: "initials", menu_text: "Do‘kon" },
			},
		}),
	);
	await page.route("**/stores/*/bot", (route) => {
		if (route.request().method() !== "PUT") return route.fallback();
		writes.push(route.request().postDataJSON());
		return route.fulfill({
			status: 409,
			json: { error: { code: "BOT_IN_USE" } },
		});
	});
	await page.goto(origin);
	await expect(page.getByRole("link", { name: "@BotFather" })).toBeVisible();
	await page.getByLabel("Bot nomi").fill("Atlas do‘koni");
	await page.getByLabel("Bot foydalanuvchi nomi").fill("atlas_market_bot");
	await page.reload();
	await expect(page.getByLabel("Bot foydalanuvchi nomi")).toHaveValue(
		"atlas_market_bot",
	);
	await button(page, "Mavjud botni ulash").click();
	await page.getByLabel("Bot kaliti").fill(token);
	await button(page, "Botni tekshirish").click();
	await expect(page.getByText("Hozir: Old name")).toBeVisible();
	await expect(page.getByAltText("Botning hozirgi rasmi")).toBeVisible();
	await expect(button(page, "Ulash")).toBeDisabled();
	await page
		.getByRole("checkbox", { name: /menyu tugmasi almashishiga roziman/ })
		.check();
	await button(page, "Ulash").click();
	await expect.poll(() => writes.length).toBe(1);
	expect(writes[0]).toMatchObject({ token, revision: "test-revision" });
	await nothingStored(page, token);
	expect(JSON.stringify(s.drafts)).not.toContain(token);
});

test("opening shows a short first product form and single category selector, not advanced codes", async ({
	page,
}) => {
	const s = draft("product");
	await serve(page, s);
	await page.route("**/categories?**", (route) =>
		route.fulfill({
			json: {
				items: [
					{
						id: "cat-1",
						name: "Ko‘ylaklar",
						parent_id: null,
						display_name: "Ko‘ylaklar",
					},
				],
			},
		}),
	);
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(origin);
	await nameOf(page).fill("Paxta ko‘ylak");
	await categoryOf(page).selectOption("cat-1");
	await expect(
		page.getByRole("group", { name: "Tavsiya kategoriyalari" }),
	).toHaveCount(0);
	await expect(categoryOf(page)).toHaveValue("cat-1");
	await expect(page.getByText("Qo‘shimcha sozlamalar")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Xususiyat qo‘shish" }),
	).toHaveCount(0);
	await expect(page.getByLabel("Tavsif")).toHaveAttribute("rows", "2");
	await page.getByLabel("Sotuv narxi").fill("85000");
	await page.getByLabel("Boshlang‘ich qoldiq").fill("5");
	await button(page, "Sotuvga chiqarish").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products).toHaveLength(1);
	expect(s.products[0].variants[0].sku).toBeTruthy();
	expect(s.receipts.size).toBe(1);
	await page.getByRole("link", { name: "Orqaga" }).click();
	await expect(nameOf(page)).toHaveValue("Paxta ko‘ylak");
	expect(s.products).toHaveLength(1);
	expect(s.receipts.size).toBe(1);
	expect(await overflow(page)).toBe(0);
});

test("a made-to-order first product has no initial stock field", async ({
	page,
}) => {
	const s = draft("product", {
		answers: {
			industry: "confectionery",
			preparation: "made",
			purchase: "quote",
			variants: false,
			date: true,
		},
	});
	await serve(page, s);
	await page.goto(origin);
	await expect(nameOf(page)).toBeVisible();
	await expect(page.getByLabel("Boshlang‘ich qoldiq")).toHaveCount(0);
	await nameOf(page).fill("Tort");
	await categoryOf(page).selectOption("cat-1");
	await page.getByLabel("Sotuv narxi").fill("85000");
	await button(page, "Sotuvga chiqarish").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products).toHaveLength(1);
	expect(s.receipts.size).toBe(0);
});

for (const width of [360, 1440]) {
	test(`opening variants visible add, exact stock and shared price ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 850 });
		const s = draft("product", {
			answers: {
				industry: "clothing",
				preparation: "ready",
				purchase: "self",
				variants: true,
			},
		});
		await serve(page, s);
		await page.goto(origin);
		await nameOf(page).fill("Paxta ko‘ylak");
		await categoryOf(page).selectOption("cat-1");
		await page.getByLabel("Umumiy narx").fill("85000");
		await button(page, "Rang qo‘shish").click();
		await page.getByRole("textbox", { name: "Rang qo‘shish" }).fill("Oq,Qora");
		await button(page, "Rang qo‘shish: Qo‘shish").click();
		await button(page, "Sotuvga chiqarish").click();
		await expect(
			page.getByText("O‘lcham: Kamida bitta variant kiriting"),
		).toBeVisible();
		expect(s.products).toHaveLength(0);
		// The invalid collapsed attribute opens automatically.
		await expect(button(page, "O‘lcham qo‘shish")).toBeVisible();
		await button(page, "O‘lcham qo‘shish").click();
		await page.getByRole("textbox", { name: "O‘lcham qo‘shish" }).fill("M,L");
		await button(page, "O‘lcham qo‘shish: Qo‘shish").click();
		for (const [index, row] of ["Oq M", "Oq L", "Qora M", "Qora L"].entries()) {
			await expect(page.getByRole("switch", { name: row })).toBeChecked();
			const stock = page.getByLabel(row + " Qoldiq, dona");
			if (!(await stock.isVisible()))
				await page.getByRole("button", { name: new RegExp("^" + row) }).click();
			await stock.fill(String(index + 1));
			if (index === 3) await page.getByLabel(row + " Narx, so‘m").fill("90000");
		}
		await expect(
			page.getByText("Jami boshlang‘ich qoldiq: 10 dona"),
		).toBeVisible();
		await button(page, "Sotuvga chiqarish").click();
		await expect(heading(page)).toHaveText("Olish va to‘lov");
		expect(s.products).toHaveLength(1);
		expect(s.products[0].variants.map((v) => v.price_minor)).toEqual([
			"8500000",
			"8500000",
			"8500000",
			"9000000",
		]);
		expect(new Set(s.products[0].variants.map((v) => v.sku)).size).toBe(4);
		expect(s.receipts.size).toBe(4);
		expect(await overflow(page)).toBe(0);
	});
}

test("a published opening product can receive its first stock on return", async ({
	page,
}) => {
	const s = draft("sales", { products: [shirt()] });
	await serve(page, s);
	await page.goto(origin + "/open/product");
	await expect(page.getByLabel("Boshlang‘ich qoldiq")).toBeVisible();
	await page.getByLabel("Boshlang‘ich qoldiq").fill("5");
	await button(page, "O‘zgarishlarni saqlash").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products).toHaveLength(1);
	expect(s.receipts.size).toBe(1);
});

test("1024x640 draft store can archive its first published product and create a replacement", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1024, height: 640 });
	const s = draft("sales", {
		products: [shirt({ name: "TEST — atirgul guldastasi" })],
	});
	await serve(page, s);
	await page.goto(origin + "/open/product");
	await expect(nameOf(page)).toHaveValue("TEST — atirgul guldastasi");
	await expect(
		page.getByText("Do‘kon ishga tushmaguncha mijozlar uni ko‘rmaydi", {
			exact: false,
		}),
	).toBeVisible();
	await expect(page.getByRole("link", { name: "Omborda ochish" })).toHaveCount(
		0,
	);
	await expect(
		page.getByText("Ombor boshqaruvi do‘kon ishga tushgach ochiladi", {
			exact: false,
		}),
	).toBeVisible();
	await button(page, "Sotuvdan olish").click();
	await expect(page.getByRole("alertdialog")).toBeVisible();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Sotuvdan olish" })
		.click();
	await expect.poll(() => s.products[0].status).toBe("archived");
	await expect(nameOf(page)).toHaveValue("");
	await expect(page).toHaveURL(origin + "/open/product");
	await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(0);
	await page.reload();
	await expect(nameOf(page)).toHaveValue("");
	await fillProduct(page);
	await button(page, "Sotuvga chiqarish").click();
	await expect(heading(page)).toHaveText("Olish va to‘lov");
	expect(s.products.filter((p) => p.status === "published")).toHaveLength(1);
	expect(s.launched).toBe(false);
	expect(await overflow(page)).toBe(0);
});

test("a saved draft product can be deleted without opening the store", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1024, height: 640 });
	const s = draft("product", { products: [shirt({ status: "draft" })] });
	await serve(page, s);
	await page.goto(origin + "/open/product");
	await expect(nameOf(page)).toHaveValue("Paxta ko‘ylak");
	await button(page, "O‘chirish").click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "O‘chirish" })
		.click();
	await expect.poll(() => s.products.length).toBe(0);
	await expect(nameOf(page)).toHaveValue("");
	await page.reload();
	await expect(nameOf(page)).toHaveValue("");
	expect(s.launched).toBe(false);
});
