import { expect, type Page, test } from "@playwright/test";
import {
	bot,
	draft,
	fresh,
	heading,
	job,
	next,
	origin,
	pick,
	ready,
	serve,
} from "./opening-api";
import { button, overflow, shirt, shot } from "./product-api";

const titles = {
	store: "Do‘koningiz haqida",
	product: "Birinchi mahsulot",
	sales: "Olish va to‘lov",
	telegram: "Telegram va ishga tushirish",
};
const at = async (page: Page, step: keyof typeof titles) => {
	await expect(page).toHaveURL(`${origin}/open/${step}`);
	await expect(heading(page)).toHaveText(titles[step]);
	await expect(page.locator("[aria-current=step]")).toHaveCount(1);
};
const panel = async (page: Page) => {
	await expect(page).toHaveURL(`${origin}/`);
	await expect(page.getByText("E’tibor talab qiladi")).toBeVisible();
};

for (const width of [360, 1440])
	test(`a new owner goes from the first question to the panel at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 860 });
		const state = fresh();
		await serve(page, state);
		await page.goto(origin);
		await page.getByLabel("Do‘kon nomi").fill("Atlas");
		await pick(page, "Kiyim");
		await shot(page, `opening-new-${width}`);
		await next(page).click();
		await at(page, "store");
		await pick(page, /Tayyor mahsulot/);
		await pick(page, /O‘zi rasmiylashtiradi/);
		await shot(page, `opening-store-${width}`);
		await next(page).click();

		await at(page, "product");
		// A draft of the product does not finish the step.
		await page.getByLabel("Nomi").fill("Paxta ko‘ylak");
		await page.getByLabel("Kategoriya").selectOption("cat-1");
		await button(page, "Qoralama saqlash").click();
		await expect(
			page.getByText("Davom etish uchun mahsulotni sotuvga chiqaring"),
		).toBeVisible();
		await page.getByLabel("Sotuv narxi").fill("189000");
		expect(await overflow(page)).toBe(0);
		await shot(page, `opening-product-${width}`);
		await button(page, "Sotuvga chiqarish").click();

		await at(page, "sales");
		// Step 1 already asked how the buyer orders.
		await expect(page.getByRole("radio")).toHaveCount(0);
		await next(page).click();
		await expect(
			page.getByText("Buyurtmani olishning kamida bitta usulini yoqing"),
		).toBeVisible();
		await page.getByRole("switch", { name: "Olib ketish" }).check();
		await page.getByLabel("Manzil").fill("Chilonzor 9");
		await page.getByLabel("Ish vaqti").fill("9:00–20:00");
		await page.getByLabel("Naqd pul").selectOption("receipt");
		expect(await overflow(page)).toBe(0);
		await shot(page, `opening-sales-${width}`);
		await next(page).click();

		await at(page, "telegram");
		await expect(button(page, "Do‘konni ishga tushirish")).toHaveCount(0);
		await shot(page, `opening-telegram-${width}`);
		state.bot = bot;
		await page.reload();
		await expect(page.getByRole("main")).toContainText("@atlas_bot");
		expect(await overflow(page)).toBe(0);
		await shot(page, `opening-launch-${width}`);
		await button(page, "Do‘konni ishga tushirish").click();

		await expect(page).toHaveURL(`${origin}/open/done`);
		await expect(heading(page)).toHaveText("Do‘koningiz ishga tushdi");
		await expect(
			page.getByText("https://t.me/atlas_bot?startapp=store-draft"),
		).toBeVisible();
		expect(await overflow(page)).toBe(0);
		await shot(page, `opening-done-${width}`);
		await page.getByRole("link", { name: "Panelga o‘tish" }).click();
		await panel(page);
		expect(state.launches).toEqual([{ expected_version: 0, state: "live" }]);
		expect(state.products).toHaveLength(1);
		expect(state.storefront).toMatchObject({ pickup_address: "Chilonzor 9" });

		// The flow never comes back.
		await page.goto(`${origin}/open/store`);
		await panel(page);
		expect(state.errors).toEqual([]);
	});

for (const step of ["store", "product", "sales", "telegram"] as const)
	test(`an old draft continues at ${step}`, async ({ page }) => {
		await serve(page, draft(step));
		await page.goto(origin);
		await at(page, step);
		// A step after the current one stays closed.
		await page.goto(`${origin}/open/telegram`);
		await at(page, step);
		// The panel does not open under the flow.
		await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(
			0,
		);
	});

test("a saved draft product opens again", async ({ page }) => {
	const state = draft("product", {
		products: [shirt({ status: "draft" })],
	});
	await serve(page, state);
	await page.goto(origin);
	await at(page, "product");
	await expect(page.getByLabel("Nomi")).toHaveValue("Paxta ko‘ylak");
	await expect(
		page.getByText("Davom etish uchun mahsulotni sotuvga chiqaring"),
	).toBeVisible();
	await button(page, "Sotuvga chiqarish").click();
	await at(page, "sales");
	expect(state.products).toHaveLength(1);
});

test("the old pages of a draft open the matching step", async ({ page }) => {
	await serve(page, draft("launch"));
	for (const [old, step] of [
		["terms", "sales"],
		["products/new", "product"],
		["bot", "telegram"],
		["sales", "telegram"],
		["", "telegram"],
	] as const) {
		await page.goto(`${origin}/${old}`);
		await at(page, step);
	}
});

test("Back, Refresh and the step list keep the page", async ({ page }) => {
	await serve(page, draft("telegram"));
	await page.goto(origin);
	await at(page, "telegram");
	await page.getByRole("link", { name: /Do‘kon/ }).click();
	await at(page, "store");
	await page.reload();
	await at(page, "store");
	await next(page).click();
	await at(page, "product");
	await expect(page.getByText("Mahsulot sotuvda")).toBeVisible();
	await page.goBack();
	await at(page, "store");
	await page.goBack();
	await at(page, "telegram");
});

test("the launch requires real readiness, not trial orders", async ({
	page,
}) => {
	const state = draft("launch");
	await serve(page, state);
	await page.goto(origin);
	await at(page, "telegram");
	const launch = button(page, "Do‘konni ishga tushirish");
	await expect(launch).toBeEnabled();
	await expect(page.getByRole("main")).not.toContainText("Sinov buyurtmasi");
	expect(state.tested).toBe(false);
	state.refusal = [409, "STORE_NOT_READY"];
	await launch.click();
	await expect(page.getByRole("alert")).toContainText("hali tayyor emas");
	await at(page, "telegram");
	await launch.click();
	await expect(heading(page)).toHaveText("Do‘koningiz ishga tushdi");
	expect(state.launches).toHaveLength(2);
});

test("a bot that Telegram did not accept stays in the step", async ({
	page,
}) => {
	const state = draft("launch", {
		tested: true,
		bot: { ...bot, synced_at: null, pending: ["webhook"] },
	});
	await serve(page, state);
	await page.goto(origin);
	await at(page, "telegram");
	await expect(button(page, "Do‘konni ishga tushirish")).toBeDisabled();
	await expect(page.getByText("Bot xabarlarini qabul qilish")).toBeVisible();
	state.bot = { ...bot, pending: ["webhook"] };
	await button(page, "Qayta yuborish").click();
	await expect(button(page, "Do‘konni ishga tushirish")).toBeEnabled();
});

test("an openable bot menu is required before the first launch", async ({
	page,
}) => {
	const state = draft("launch", { bot: { ...bot, pending: ["menu"] } });
	await serve(page, state);
	await page.goto(origin);
	await at(page, "telegram");
	await expect(button(page, "Do‘konni ishga tushirish")).toBeDisabled();
	await button(page, "Qayta yuborish").click();
	await expect(button(page, "Do‘konni ishga tushirish")).toBeEnabled();
});
test("the success screen shows the own address of the store", async ({
	page,
}) => {
	const state = draft("launch", {
		tested: true,
		domain: true,
		addressSet: true,
		slug: "atlas-market",
	});
	await serve(page, state);
	await page.goto(origin);
	await button(page, "Do‘konni ishga tushirish").click();
	await expect(
		page.getByText("https://atlas-market.example.org"),
	).toBeVisible();
});

for (const [name, change] of [
	["a live store", { launched: true, state: "live" }],
	["a paused store", { launched: true, state: "paused" }],
	["a store older than the flow", { guided: false, state: "paused" }],
] as const)
	test(`${name} opens the panel`, async ({ page }) => {
		const state = draft("launch", { tested: true, ...change });
		await serve(page, state);
		await page.goto(origin);
		await panel(page);
		await page.goto(`${origin}/open`);
		await panel(page);
		await page.goto(`${origin}/open/sales`);
		await panel(page);
		await page.goto(`${origin}/terms`);
		await expect(page).toHaveURL(`${origin}/terms`);
		await expect(page.getByLabel("Ish vaqti")).toBeVisible();
	});

test("a paused store has no success screen", async ({ page }) => {
	await serve(page, draft("launch", { launched: true, state: "paused" }));
	await page.goto(`${origin}/open/done`);
	await panel(page);
});

test("an employee opens an own store and keeps the job", async ({ page }) => {
	const state = fresh();
	state.jobs = [job()];
	await serve(page, state);
	await page.goto(`${origin}/menu`);
	await page.getByRole("link", { name: "O‘z do‘konimni ochish" }).click();
	await expect(page).toHaveURL(`${origin}/open`);
	await expect(page.getByRole("main")).toContainText("xodimligingiz saqlanadi");
	await page.getByRole("link", { name: "Panelga qaytish" }).click();
	await expect(page).toHaveURL(`${origin}/`);
	await page.goto(`${origin}/open`);
	await page.getByLabel("Do‘kon nomi").fill("Atlas");
	await pick(page, "Kiyim");
	await next(page).click();
	await at(page, "store");
	await expect(
		page.getByRole("banner").locator("#active-store option:enabled"),
	).toHaveText(["Bahor", "Atlas"]);
});

test("another member of a draft store stays in the panel", async ({ page }) => {
	// Two members share the store. The owner sees the flow, and the manager does not.
	const state = draft("sales");
	await serve(page, state);
	await page.goto(origin);
	await at(page, "sales");
	state.role = "manager";
	await page.goto(origin);
	await panel(page);
	await page.goto(`${origin}/terms`);
	await expect(page).toHaveURL(`${origin}/terms`);
});

test("a quote store also selects a way to receive and to pay", async ({
	page,
}) => {
	const state = draft("sales", {
		terms: {
			...ready,
			path: "quote",
			consultation: true,
			pickup: false,
			payments: [],
		},
	});
	await serve(page, state);
	await page.goto(origin);
	await at(page, "sales");
	await next(page).click();
	await expect(
		page.getByText("Buyurtmani olishning kamida bitta usulini yoqing"),
	).toBeVisible();
	await page.getByRole("switch", { name: "Olib ketish" }).check();
	await page.getByLabel("Manzil").fill("Chilonzor 9");
	await page.getByLabel("Ish vaqti").fill("9:00–20:00");
	await expect(page.getByLabel("Naqd pul")).toHaveValue("receipt");
	await page.getByLabel("Naqd pul").selectOption("");
	await next(page).click();
	await expect(
		page.getByText("Kamida bitta to‘lov usulini tanlang"),
	).toBeVisible();
	await page.getByLabel("Naqd pul").selectOption("receipt");
	await next(page).click();
	await at(page, "telegram");
	expect(state.terms?.path).toBe("quote");
});

test("a draft cannot enter seller panel by deep link", async ({ page }) => {
	await serve(page, draft("product"));
	for (const path of [
		"orders",
		"customers",
		"reports",
		"inventory",
		"staff",
		"messages",
	]) {
		await page.goto(`${origin}/${path}`);
		await at(page, "product");
		await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(
			0,
		);
	}
});

test("a new owner deep link starts the store questions", async ({ page }) => {
	await serve(page, fresh());
	await page.goto(`${origin}/orders`);
	await expect(page.getByLabel("Do‘kon nomi")).toBeVisible();
	await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(0);
});

test("desktop setup has a centered modal with separate scrollable content", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await serve(page, fresh());
	await page.goto(origin);
	await expect(page.getByLabel("Do‘kon nomi")).toBeVisible();
	const window = page.locator("[data-opening-window]");
	const box = await window.boundingBox();
	expect(box?.width).toBeGreaterThanOrEqual(880);
	expect(box?.width).toBeLessThanOrEqual(960);
	expect(box?.height).toBeLessThanOrEqual(810);
	const nav = await page
		.getByRole("navigation", { name: "Qadamlar" })
		.boundingBox();
	const form = await page.locator("[data-opening-content]").boundingBox();
	expect((nav?.x ?? 0) + (nav?.width ?? 0)).toBeLessThanOrEqual(form?.x ?? 0);
	await page.getByLabel("Do‘kon nomi").focus();
	await expect(page.getByLabel("Do‘kon nomi")).toBeFocused();
	await page.keyboard.type("Saqlangan do‘kon");
	await expect(button(page, "Saqlab chiqish")).toBeVisible();
	expect(await overflow(page)).toBe(0);
});

test("desktop Later flushes the draft and leaves without opening the panel", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const state = fresh();
	await serve(page, state);
	await page.route("**/api/v1/auth/logout", (route) =>
		route.fulfill({ status: 204 }),
	);
	await page.goto(origin);
	await page.getByLabel("Do‘kon nomi").fill("Saqlangan do‘kon");
	await pick(page, "Kiyim");
	await button(page, "Saqlab chiqish").click();
	await expect(page.getByRole("alertdialog")).toContainText(
		"Qayta kirganda sozlashni davom ettirasiz",
	);
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "Saqlab chiqish" })
		.click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	expect(state.typed.store.values).toMatchObject({
		name: "Saqlangan do‘kon",
		industry: "clothing",
	});
	await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(0);
});

test("desktop opening remains readable in Russian dark mode", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1024, height: 768 });
	await page.addInitScript(() => {
		localStorage.setItem("tezroq:lang", "ru");
		localStorage.setItem("tezroq:theme", "dark");
	});
	await serve(page, draft("product"));
	await page.goto(origin);
	await expect(
		page.getByRole("heading", { name: "Первый товар" }),
	).toBeVisible();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	expect(
		await page
			.locator("[data-opening-content]")
			.evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBe(0);
	await page.getByRole("textbox", { name: "Название", exact: true }).focus();
	await expect(
		page.getByRole("textbox", { name: "Название", exact: true }),
	).toBeFocused();
	if (process.env.SCREENSHOTS)
		await page.screenshot({
			path: `${process.env.SCREENSHOTS}/recovery-190-desktop.png`,
		});
});

for (const width of [320, 360, 390, 430]) {
	test(`mobile setup progress, input and browser back at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 780 });
		await serve(page, draft("telegram"));
		await page.goto(origin);
		await at(page, "telegram");
		await expect(page.locator("[data-opening-progress]")).toHaveText("4/4");
		expect(await overflow(page)).toBe(0);
		await page.getByRole("link", { name: /Mahsulot/ }).click();
		await at(page, "product");
		await expect(page.locator("[data-opening-progress]")).toHaveText("2/4");
		expect(await overflow(page)).toBe(0);
		await page.goBack();
		await at(page, "telegram");
		await page.getByRole("link", { name: /Do‘kon/ }).click();
		await at(page, "store");
		await expect(page.locator("[data-opening-progress]")).toHaveText("1/4");
		expect(await overflow(page)).toBe(0);
		await expect(button(page, "Saqlab chiqish")).toBeVisible();
	});
}

test("mobile first product uses numeric inputs and permits image selection", async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await serve(page, draft("product"));
	await page.goto(origin);
	await at(page, "product");
	const price = page.getByRole("textbox", { name: "Sotuv narxi", exact: true });
	await expect(price).toHaveAttribute("inputmode", "decimal");
	const stock = page.getByRole("textbox", {
		name: "Boshlang‘ich qoldiq",
		exact: true,
	});
	await expect(stock).toHaveAttribute("inputmode", "decimal");
	await expect(page.locator('input[type="file"]').first()).toHaveAttribute(
		"accept",
		/image\//,
	);
	await price.focus();
	await expect(price).toBeFocused();
	await price.fill("85000");
	await stock.fill("5");
	expect(await overflow(page)).toBe(0);
});

test("recommended answers fill omissions and do not overwrite a manual choice", async ({
	page,
}) => {
	const s = draft("store");
	await serve(page, s);
	await page.goto(origin);
	await pick(page, /Buyurtma tushgach/);
	await button(page, "Tavsiyalarni qo‘llash").click();
	await expect(
		page.getByRole("radio", { name: /Buyurtma tushgach/ }),
	).toBeChecked();
	await expect(
		page.getByRole("radio", { name: /O‘zi rasmiylashtiradi/ }),
	).toBeChecked();
	await expect(
		page.getByRole("radio", { name: /Ha, rang va o‘lcham bo‘yicha/ }),
	).toBeChecked();
	await expect
		.poll(() => s.typed.store.values)
		.toMatchObject({
			preparation: "made",
			purchase: "self",
			variants: true,
			date: false,
		});
});

for (const [industry, preparation, purchase, variants, date] of [
	["clothing", "ready", "self", true, false],
	["confectionery", "made", "quote", true, true],
	["cosmetics", "ready", "self", true, false],
	["flowers", "both", "both", true, true],
	["furniture", "made", "quote", false, true],
	["other", "ready", "self", false, false],
] as const) {
	test(`recommendations respect business type: ${industry}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 780 });
		const s = draft("store", { answers: { industry } });
		await serve(page, s);
		await page.goto(origin);
		await button(page, "Tavsiyalarni qo‘llash").click();
		await expect
			.poll(() => s.typed.store.values)
			.toMatchObject({ preparation, purchase, variants, date });
		expect(await overflow(page)).toBe(0);
	});
}

test("recommendations keep an explicit no choice", async ({ page }) => {
	const s = draft("store", {
		answers: { industry: "clothing", variants: false, date: false },
	});
	await serve(page, s);
	await page.goto(origin);
	await button(page, "Tavsiyalarni qo‘llash").click();
	await expect
		.poll(() => s.typed.store.values)
		.toMatchObject({ preparation: "ready", purchase: "self" });
	expect(s.typed.store.values.variants).toBeUndefined();
	await expect(
		page.getByRole("radio", { name: "Hozircha kerak emas" }).first(),
	).toBeChecked();
});

for (const [industry, uz, ru] of [
	["clothing", ["Rang", "O‘lcham"], ["Цвет", "Размер"]],
	["confectionery", ["Vazn", "Ta’m"], ["Вес", "Вкус"]],
	["cosmetics", ["Rang", "Hajm"], ["Цвет", "Объём"]],
	["flowers", ["Rang", "Hajm"], ["Цвет", "Объём"]],
] as const) {
	for (const language of ["uz", "ru"] as const) {
		test(`suggested attributes ${industry} ${language}`, async ({ page }) => {
			await page.setViewportSize({
				width: language === "uz" ? 360 : 1440,
				height: 840,
			});
			if (language === "ru")
				await page.addInitScript(() =>
					localStorage.setItem("tezroq:lang", "ru"),
				);
			await serve(
				page,
				draft("product", {
					answers: {
						industry,
						preparation: "ready",
						purchase: "self",
						variants: true,
					},
				}),
			);
			await page.goto(origin);
			const fields = page.getByRole("textbox", {
				name: language === "uz" ? "Xususiyat nomi" : "Название свойства",
			});
			await expect(fields).toHaveCount(1);
			await page
				.locator("details summary")
				.filter({ hasText: (language === "uz" ? uz : ru)[1] })
				.click();
			await expect(fields).toHaveCount(2);
			await expect(fields.nth(0)).toHaveValue((language === "uz" ? uz : ru)[0]);
			await expect(fields.nth(1)).toHaveValue((language === "uz" ? uz : ru)[1]);
			expect(await overflow(page)).toBe(0);
		});
	}
}

test("edit and add categories on the first step without leaving onboarding", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await serve(page, draft("store"));
	await page.goto(origin);
	await at(page, "store");
	await button(page, "Ko‘ylaklar: tahrirlash").click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Kategoriya nomi").fill("Maxsus");
	await button(page, "Saqlash").click();
	await expect(dialog).toHaveCount(0);
	await expect(button(page, "Maxsus: tahrirlash")).toBeVisible();
	await button(page, "Yangi kategoriya").click();
	await dialog.getByLabel("Kategoriya nomi").fill("Yangi toifa");
	await button(page, "Kategoriya yaratish").click();
	await expect(button(page, "Yangi toifa: o‘chirish")).toBeVisible();
	await button(page, "Yangi toifa: o‘chirish").click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "O‘chirish", exact: true })
		.click();
	await expect(button(page, "Yangi toifa: tahrirlash")).toHaveCount(0);
	await at(page, "store");
	expect(await overflow(page)).toBe(0);
});

test("apply changed business category suggestions without advancing the first step", async ({
	page,
}) => {
	const s = draft("store");
	await serve(page, s);
	await page.goto(origin);
	await button(page, "O‘zgartirish").click();
	await pick(page, "Gullar");
	await button(page, "Kategoriyalar tavsiyasini yangilash").click();
	await expect.poll(() => s.saved.at(-1)?.industry).toBe("flowers");
	await expect(button(page, "Kategoriyalar tavsiyasini yangilash")).toHaveCount(
		0,
	);
	await at(page, "store");
});

test("seller category display uses interface language without changing saved name", async ({
	page,
}) => {
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	await serve(page, draft("store"));
	await page.route("**/api/v1/stores/*/categories?**", (route) => {
		const locale = new URL(route.request().url()).searchParams.get("locale");
		expect(locale).toBe("ru");
		return route.fulfill({
			json: {
				items: [
					{
						id: "cat-x",
						name: "Ko‘ylaklar",
						display_name: "Платья",
						parent_id: null,
						version: "1",
					},
				],
				next_cursor: "",
			},
		});
	});
	await page.goto(origin);
	await expect(
		page.getByRole("button", { name: "Платья: изменить" }),
	).toBeVisible();
});

test("success and first-sale guide share only the server's own Telegram link", async ({
	page,
	context,
}) => {
	const state = draft("launch", { bot: { ...bot, has_main_app: false } });
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await serve(page, state);
	await page.goto(origin);
	await button(page, "Do‘konni ishga tushirish").click();
	await expect(heading(page)).toHaveText("Do‘koningiz ishga tushdi");
	const own = "https://t.me/atlas_bot";
	await expect(
		page.getByRole("link", { name: "Do‘konni ochish" }),
	).toHaveAttribute("href", own);
	await expect(
		page.getByRole("link", { name: "Telegramda ulashish" }),
	).toHaveAttribute(
		"href",
		`https://t.me/share/url?url=${encodeURIComponent(own)}`,
	);
	await button(page, "Nusxalash").click();
	await expect(button(page, "Nusxalandi")).toBeVisible();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(own);
	await page.getByRole("link", { name: "Panelga o‘tish" }).click();
	await expect(
		page.getByRole("heading", { name: "Birinchi buyurtmagacha" }),
	).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Mahsulot qo‘shish", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Buyurtmalarga o‘tish" }),
	).toBeVisible();
});

test("success omits any link if the authorized link is no longer available", async ({
	page,
}) => {
	const state = draft("launch");
	await serve(page, state);
	await page.route("**/onboarding/v2", async (route) => {
		if (!state.launched) return route.fallback();
		return route.fulfill({
			json: {
				enabled: false,
				required: false,
				domain: "",
				slug: "store-draft",
				suggested: "atlas",
				address_set: false,
				complete: true,
				skipped: false,
				alternatives: [],
				bot_ready: false,
				main_app: false,
				bot_username: "unconnected_bot",
			},
		});
	});
	await page.goto(origin);
	await button(page, "Do‘konni ishga tushirish").click();
	await expect(heading(page)).toHaveText("Do‘koningiz ishga tushdi");
	await expect(page.getByText(/Havola hozircha ochilmaydi/)).toBeVisible();
	await expect(page.getByRole("link", { name: "Do‘konni ochish" })).toHaveCount(
		0,
	);
	await expect(
		page.getByRole("link", { name: "Telegramda ulashish" }),
	).toHaveCount(0);
});

test("short desktop opening keeps the draft status and footer in scroll flow", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1024, height: 640 });
	await serve(page, draft("product"));
	await page.goto(origin);
	await at(page, "product");
	const content = page.locator("[data-opening-content]");
	const exit = button(page, "Saqlab chiqish");
	await expect(exit).toBeVisible();
	await expect(exit.locator("..")).not.toHaveCSS("position", "sticky");
	await content.evaluate((el) => {
		el.scrollTop = el.scrollHeight;
	});
	await expect(button(page, "Sotuvga chiqarish")).toBeInViewport();
	await expect(
		button(page, "Sotuvga chiqarish").locator("../.."),
	).not.toHaveCSS("position", "sticky");
	await expect(await overflow(page)).toBe(0);
});

for (const step of ["product", "telegram"] as const)
	test(`save and exit explains logout and resumes ${step} after sign-in`, async ({
		page,
		browser,
	}) => {
		const s = draft(step);
		await page.setViewportSize({ width: 1024, height: 640 });
		await serve(page, s);
		await page.route("**/api/v1/auth/logout", (route) =>
			route.fulfill({ status: 204 }),
		);
		await page.goto(origin);
		await at(page, step);
		await button(page, "Saqlab chiqish").click();
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Qolish" })
			.click();
		await at(page, step);
		await button(page, "Saqlab chiqish").click();
		await page
			.getByRole("alertdialog")
			.getByRole("button", { name: "Saqlab chiqish" })
			.click();
		await expect(page).toHaveURL(origin + "/sign-in");
		expect(s.launched).toBe(false);
		const another = await browser.newPage();
		try {
			await serve(another, s);
			await another.goto(origin);
			await at(another, step);
		} finally {
			await another.close();
		}
	});
