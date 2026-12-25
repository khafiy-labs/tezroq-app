import { expect, test } from "@playwright/test";
import {
	device,
	draft,
	fresh,
	heading,
	next,
	origin,
	pick,
	serve,
} from "./opening-api";
import { overflow } from "./product-api";

// Step 1 of the opening flow. The fake API follows contracts/openapi/setup.yaml.
// database/setup_test.go runs the same rules against the real API.
for (const width of [320, 360, 390, 1440])
	test(`the owner opens a store and tells how it sells at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 740 });
		const state = fresh();
		await serve(page, state);
		await page.goto(origin);
		await expect(page).toHaveURL(`${origin}/open`);
		await expect(heading(page)).toHaveText("Do‘koningiz haqida");
		// The panel is not a part of the flow.
		await expect(page.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(
			0,
		);
		await page.getByLabel("Do‘kon nomi").fill(" Rayhon Cakes ");
		await pick(page, "Qandolat");
		expect(await overflow(page)).toBe(0);
		await next(page).click();

		await expect(page).toHaveURL(`${origin}/open/store`);
		expect(state.created[0].body).toEqual({
			name: "Rayhon Cakes",
			industry: "confectionery",
			locale: "uz-Latn",
		});
		// The flow does not ask for the name and the industry again.
		await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
		await expect(page.getByRole("main")).toContainText("Rayhon Cakes");
		await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
		await pick(page, /Buyurtma tushgach/);
		await pick(page, "Sanani so‘rash");
		await pick(page, /Avval kelishish/);
		await expect(page.getByText(/narx va muddatni kelishasiz/)).toBeVisible();
		expect(await overflow(page)).toBe(0);
		await next(page).click();

		await expect(page).toHaveURL(`${origin}/open/product`);
		await expect(heading(page)).toHaveText("Birinchi mahsulot");
		expect(state.answers).toEqual({
			industry: "confectionery",
			preparation: "made",
			date: true,
			purchase: "quote",
		});
		expect(state.finished).toBe(1);
		await page.reload();
		await expect(heading(page)).toHaveText("Birinchi mahsulot");
		expect(state.created).toHaveLength(1);
		expect(state.errors).toEqual([]);
	});

test("a computer continues the draft of the phone", async ({ browser }) => {
	const state = fresh();
	const small = await device(browser, state, 390);
	await small.goto(origin);
	await small.getByLabel("Do‘kon nomi").fill("Atlas");
	await pick(small, "Kiyim");
	await next(small).click();
	await pick(small, /Tayyor mahsulot/);
	await pick(small, "Ha, rang va o‘lcham bo‘yicha");
	await pick(small, /O‘zi rasmiylashtiradi/);
	await next(small).click();
	await expect(heading(small)).toHaveText("Birinchi mahsulot");
	await small.context().close();

	const page = await device(browser, state, 1440);
	await page.goto(origin);
	await expect(page).toHaveURL(`${origin}/open/product`);
	await page.getByRole("link", { name: "Orqaga" }).click();
	await expect(page).toHaveURL(`${origin}/open/store`);
	await expect(
		page.getByRole("radio", { name: /Tayyor mahsulot sotaman/ }),
	).toBeChecked();
	await expect(
		page.getByRole("radio", { name: "Ha, rang va o‘lcham bo‘yicha" }),
	).toBeChecked();
	await page.getByRole("button", { name: "O‘zgartirish" }).click();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Atlas");
	// Nothing changed, so the server gets no new version.
	await next(page).click();
	await expect(page).toHaveURL(`${origin}/open/product`);
	expect(state.saved).toHaveLength(1);
	expect(state.created).toHaveLength(1);
	await page.context().close();
});

test("a new industry keeps the selected options and the name can change", async ({
	page,
}) => {
	const state = draft("store", {
		answers: { industry: "clothing", preparation: "both", variants: true },
	});
	await serve(page, state);
	await page.goto(origin);
	await page.getByRole("button", { name: "O‘zgartirish" }).click();
	await page.getByLabel("Do‘kon nomi").fill("Gulzor");
	await pick(page, "Gullar");
	// The new industry recommends the date and selects nothing.
	const date = page.getByRole("radio", { name: "Sanani so‘rash" });
	await expect(date).toBeVisible();
	await expect(date).not.toBeChecked();
	await expect(
		page.getByRole("radio", { name: "Variantlarni qo‘shish" }),
	).toBeChecked();
	await pick(page, /O‘zi buyurtma beradi yoki avval savol yozadi/);
	await next(page).click();
	await expect(heading(page)).toHaveText("Birinchi mahsulot");
	expect(state.name).toBe("Gulzor");
	expect(state.answers).toEqual({
		industry: "flowers",
		preparation: "both",
		variants: true,
		purchase: "both",
	});
});

test("a confectioner with ready products gives no date", async ({ page }) => {
	const state = draft("store", { answers: { industry: "confectionery" } });
	await serve(page, state);
	await page.goto(origin);
	const date = page.getByRole("radio", { name: "Sanani so‘rash" });
	await expect(date).toBeVisible();
	await pick(page, /Tayyor mahsulot/);
	await expect(date).toBeHidden();
	await pick(page, /O‘zi rasmiylashtiradi/);
	await next(page).click();
	await expect(heading(page)).toHaveText("Birinchi mahsulot");
	expect(state.answers).toEqual({
		industry: "confectionery",
		preparation: "ready",
		purchase: "self",
	});
});

test("an error and a double tap keep the answers and one store", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 400 });
	const state = fresh();
	state.replies = [502, "lost"];
	await serve(page, state);
	await page.goto(origin);
	await next(page).click();
	const title = page.getByLabel("Do‘kon nomi");
	await expect(title).toBeFocused();
	await expect(title).toBeInViewport();
	await expect(page.getByText("Do‘kon nomini kiriting")).toBeVisible();
	await title.fill("Atlas");
	await next(page).click();
	await expect(page.getByText("Bitta javobni tanlang")).toBeVisible();
	await expect(page.getByRole("radio", { name: "Kiyim" })).toBeFocused();
	await pick(page, "Kiyim");
	const twice = (b: HTMLButtonElement) => {
		b.click();
		b.click();
	};
	await next(page).evaluate(twice);
	await expect(page.getByRole("alert")).toContainText("ekranda qoldi");
	await expect(title).toHaveValue("Atlas");
	const again = page.getByRole("button", { name: "Qayta urinish" });
	await again.click();
	await expect.poll(() => state.created.length).toBe(1);
	await expect(page.getByRole("alert")).toBeVisible();
	await again.click();
	await expect(page).toHaveURL(`${origin}/open/store`);
	expect(state.created).toHaveLength(2);
	expect(state.created[1]).toEqual(state.created[0]);
	expect(state.created[0].key).toBeTruthy();

	await next(page).click();
	await expect(page.getByText("Bitta javobni tanlang")).toHaveCount(2);
	await pick(page, /Tayyorini ham sotaman/);
	await pick(page, /O‘zi buyurtma beradi yoki avval savol yozadi/);
	// The answers are saved, and the end of the questions fails.
	state.replies = ["lost"];
	await next(page).evaluate(twice);
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await again.click();
	await expect(heading(page)).toHaveText("Birinchi mahsulot");
	expect(state.saved).toHaveLength(1);
	expect(state.finished).toBe(1);
});

test("a retry in the other language asks for the same store", async ({
	page,
}) => {
	const state = fresh();
	state.replies = ["lost"];
	await serve(page, state);
	await page.goto(origin);
	await page.getByLabel("Do‘kon nomi").fill("Atlas");
	await pick(page, "Gullar");
	await next(page).click();
	await expect(page.getByRole("alert")).toBeVisible();
	await page.getByRole("button", { name: "Русский" }).click();
	await page.getByRole("button", { name: "Повторить" }).click();
	await expect(page).toHaveURL(`${origin}/open/store`);
	const [first, second] = state.created;
	expect(second.key).toBe(first.key);
	expect(second.body).toEqual({ ...(first.body as object), locale: "ru" });
});

test("answers of another device are shown before a new try", async ({
	page,
}) => {
	const state = draft("store", { version: 1 });
	await serve(page, state);
	await page.goto(origin);
	await pick(page, /Tayyor mahsulot/);
	await pick(page, /O‘zi rasmiylashtiradi/);
	state.version = 2;
	state.answers = { industry: "clothing", variants: false };
	await next(page).click();
	await expect(page.getByRole("alert")).toContainText("boshqa qurilmada");
	await expect(
		page.getByRole("radio", { name: "Hozircha kerak emas" }).first(),
	).toBeChecked();
	await expect(
		page.getByRole("radio", { name: /Tayyor mahsulot sotaman/ }),
	).toBeChecked();
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(heading(page)).toHaveText("Birinchi mahsulot");
	expect(state.answers).toEqual({
		industry: "clothing",
		variants: false,
		preparation: "ready",
		purchase: "self",
	});
});

// A25/B13: realistic reduced viewport (the part of a mobile screen left by
// a keyboard), not a claim about a real OS keyboard. The same step is
// exercised in both locales, with three active business configurations.
for (const ru of [false, true])
	for (const [width, kind, industry, preparation, purchase, path] of [
		[
			360,
			"clothing",
			["Kiyim", "Одежда"],
			["Tayyor mahsulot sotaman", "Продаю готовые товары"],
			["O‘zi rasmiylashtiradi", "Оформляет сам"],
			"self",
		],
		[
			390,
			"confectionery",
			["Qandolat", "Кондитерские изделия"],
			["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
			[
				"O‘zi buyurtma beradi yoki avval savol yozadi",
				"Заказывает сам или сначала задаёт вопрос",
			],
			"both",
		],
		[
			1440,
			"furniture",
			["Mebel", "Мебель"],
			["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
			["Avval kelishish", "Сначала договориться"],
			"quote",
		],
	] as const)
		test(`P7 setup ${kind} ${width} ${ru ? "RU" : "UZ"}`, async ({
			page,
		}, info) => {
			const state = fresh();
			const i = ru ? 1 : 0;
			await page.setViewportSize({ width, height: width < 768 ? 390 : 900 });
			await page.addInitScript(
				(r) => localStorage.setItem("tezroq:lang", r ? "ru" : "uz-Latn"),
				ru,
			);
			await serve(page, state);
			await page.goto(origin);
			const go = page.getByRole("button", {
				name: ru ? "Продолжить" : "Davom etish",
			});
			const title = page.getByLabel(ru ? "Название магазина" : "Do‘kon nomi");
			await go.click();
			await expect(title).toBeFocused();
			await expect(title).toBeInViewport();
			await page.screenshot({ path: info.outputPath("validation.png") });
			await title.fill("P7 Test");
			await go.click();
			await expect(
				page.getByText(ru ? "Выберите один ответ" : "Bitta javobni tanlang"),
			).toBeVisible();
			await page.getByRole("radio", { name: industry[i] }).check();
			expect(await overflow(page)).toBe(0);
			await go.click();
			await page.getByRole("radio", { name: preparation[i] }).check();
			await page.getByRole("radio", { name: new RegExp(purchase[i]) }).check();
			expect(await overflow(page)).toBe(0);
			await page.screenshot({ path: info.outputPath("sale-path.png") });
			await go.evaluate((b: HTMLButtonElement) => {
				b.click();
				b.click();
			});
			await expect(heading(page)).toHaveText(
				ru ? "Первый товар" : "Birinchi mahsulot",
			);
			expect(state.finished).toBe(1);
			expect(state.created).toHaveLength(1);
			expect(state.answers.industry).toBe(kind);
			// The server names the starter categories in the language of the panel.
			const locale = ru ? "ru" : "uz-Latn";
			expect(state.created[0].body).toMatchObject({ locale });
			expect(state.locales).toEqual([locale]);
			expect(state.answers.purchase).toBe(path);
		});
