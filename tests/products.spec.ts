import { expect, test, type Page } from "@playwright/test";
import {
	all,
	api,
	button,
	field,
	main,
	openSettings,
	origin,
	overflow,
	second,
	serve,
	shirt,
	shot,
	store,
} from "./product-api";

async function open(page: Page, width = 1440) {
	await page.setViewportSize({ width, height: 844 });
	await page.goto(`${origin}/products/new`);
	await expect(
		page.getByRole("heading", { level: 1, name: "Yangi mahsulot" }),
	).toBeVisible();
	await expect(
		page.getByLabel("Kategoriya").locator("option").first(),
	).toHaveText("Kategoriyani tanlang");
}
async function fillRequired(page: Page) {
	await page.getByLabel("Nomi").fill("Paxta ko‘ylak");
	await page.getByLabel("Kategoriya").selectOption("cat-1");
}
for (const width of [1440, 768, 390, 360])
	test(`the product list at ${width}`, async ({ page }) => {
		const { errors } = await serve(page);
		const row = (id: string, name: string, status: string, price?: string) => ({
			id,
			name,
			status,
			category_id: "cat-1",
			unit: "dona",
			price: price ? { amount_minor: price, currency: "UZS" } : null,
			price_varies: id === "2",
		});
		await page.route(`**${api}products*`, (route) =>
			route.fulfill({
				json: new URL(route.request().url()).searchParams.has("cursor")
					? { items: [row("3", "Sharf", "archived")], next_cursor: "" }
					: {
							items: [
								row("1", "Paxta ko‘ylak uzun yengli", "draft"),
								row("2", "Shim", "published", "18900000"),
							],
							next_cursor: "next",
						},
			}),
		);
		await page.setViewportSize({ width, height: 844 });
		await page.goto(`${origin}/products`);
		const rows = page.locator("tbody tr");
		await expect(rows).toHaveCount(2);
		await expect(page.getByRole("main")).not.toContainText("Atlas");
		await expect(rows.nth(0)).toContainText("Qoralama");
		await expect(rows.nth(0)).toContainText("—");
		await expect(rows.nth(1)).toContainText("Sotuvda");
		await expect(rows.nth(1)).toContainText(/189\s000\sso‘m dan/);
		expect(await overflow(page)).toBe(0);
		// The header names the page after the store. The page starts with its buttons.
		await expect(
			page.getByRole("banner").getByRole("heading", { level: 1 }),
		).toHaveText("Mahsulotlar");
		await expect(page.locator("main h1")).toHaveCount(0);
		const middles = await Promise.all(
			[
				button(page, "Yangilash"),
				page.getByRole("link", { name: "Yangi mahsulot" }),
			].map(async (item) => {
				const box = await item.boundingBox();
				return box ? box.y + box.height / 2 : Number.NaN;
			}),
		);
		for (const middle of middles)
			expect(Math.abs(middle - middles[0])).toBeLessThanOrEqual(1);
		// Phones keep the 44px targets.
		for (const item of [
			button(page, "Yangilash"),
			page.getByRole("link", { name: "Yangi mahsulot" }),
		])
			expect((await item.boundingBox())?.height).toBe(width < 768 ? 44 : 36);
		await shot(page, `mahsulotlar-${width}`);
		// The last column opens the product without a scroll of the table.
		const edit = rows.nth(1).getByRole("link", { name: "Tahrirlash" });
		await expect(edit).toHaveAttribute("href", "/products/2");
		await expect(edit).toHaveAccessibleDescription("Shim");
		await expect(edit).toBeInViewport({ ratio: 1 });
		const category = rows.nth(1).getByRole("cell").nth(1);
		if (width === 1440) await expect(category).toContainText("Erkaklar");
		await shot(page, `list-${width}`);
		await button(page, "Keyingi").click();
		await expect(rows).toHaveCount(1);
		await expect(rows).toContainText("Arxivda");
		await expect(rows.getByRole("link", { name: "Ko‘rish" })).toBeVisible();
		await button(page, "Oldingi").click();
		await expect(rows).toHaveCount(2);
		await page.getByRole("link", { name: "Yangi mahsulot" }).click();
		await expect(page).toHaveURL(`${origin}/products/new`);
		expect(errors).toEqual([]);
	});

test("an employee without the write permission opens a product to read it", async ({
	page,
}) => {
	await serve(page, {
		permissions: ["catalog.read"],
		products: [shirt()],
	});
	await page.goto(`${origin}/products`);
	await expect(page.getByRole("link", { name: "Tahrirlash" })).toHaveCount(0);
	await page.getByRole("link", { name: "Ko‘rish" }).click();
	await expect(page).toHaveURL(`${origin}/products/shirt`);
	await expect(
		page.getByRole("heading", { level: 2, name: "Paxta ko‘ylak" }),
	).toBeVisible();
});

for (const width of [1440, 768, 390])
	test(`a draft needs only the API fields at ${width}`, async ({ page }) => {
		const { products, writes, errors } = await serve(page);
		await open(page, width);
		await expect(button(page, "Sotuvga chiqarish")).toBeDisabled();
		await button(page, "Qoralama saqlash").click();
		await expect(page.getByLabel("Nomi")).toBeFocused();
		await expect(page.getByText("Majburiy maydon")).toHaveCount(2);
		expect(writes()).toEqual([]);
		await fillRequired(page);
		await button(page, "Qo‘shimcha qo‘shish").click();
		expect(await overflow(page)).toBe(0);
		if (width === 390) {
			for (const item of await page
				.locator(":not(select) > button:visible")
				.all()) {
				const box = await item.boundingBox();
				expect(
					box?.height,
					(await item.textContent()) ?? "",
				).toBeGreaterThanOrEqual(44);
			}
			await expect(
				page.getByText("Sotuvga chiqarish uchun kerak: Sotuv narxi"),
			).toBeVisible();
		} else
			await expect(
				page.getByRole("heading", { name: "Sotuvga chiqarish uchun kerak" }),
			).toBeVisible();
		await page.getByRole("button", { name: /olib tashlash/ }).click();
		await button(page, "Qoralama saqlash").click();
		await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
		expect(writes().map(({ method, path }) => `${method} ${path}`)).toEqual([
			"POST products",
		]);
		expect(JSON.parse(writes()[0].raw)).toEqual({
			name: "Paxta ko‘ylak",
			category: "cat-1",
			unit: "dona",
		});
		expect(writes()[0].key).toBeTruthy();
		expect(products[0].status).toBe("draft");
		expect(errors).toEqual([]);
	});

test("a cake in kg is saved with price, extras and stock and then published", async ({
	page,
}) => {
	const { products, writes } = await serve(page);
	await open(page, 390);
	await fillRequired(page);
	await button(page, "kg").click();
	await expect(page.getByText("1 kg uchun")).toBeVisible();
	await page.getByLabel("Sotuv narxi").fill("189 000");
	await page.getByLabel("Boshlang‘ich qoldiq").fill("3,5");
	await expect(page.getByText("Asosiy ombor")).toHaveCount(0);
	await button(page, "Qo‘shimcha qo‘shish").click();
	await expect(page.getByLabel("Qo‘shimcha nomi")).toBeFocused();
	await page.getByLabel("Qo‘shimcha nomi").fill("Yozuvli bezak");
	await page.getByLabel("Qo‘shimcha narxi").fill("25000");
	await page.getByLabel("Hisoblash").selectOption("Satrga bir marta");
	await button(page, "Qo‘shimcha qo‘shish").click();
	await page.getByLabel("Qo‘shimcha nomi").last().fill("Yong‘oq");
	// The text holds more digits than a JavaScript number.
	await page.getByLabel("Qo‘shimcha narxi").last().fill("90071992547409,93");
	await button(page, "Sotuvga chiqarish").click();
	await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();
	const [create, variant, receipt, publish] = writes();
	expect(writes()).toHaveLength(4);
	expect(create.path).toBe("products");
	expect(JSON.parse(create.raw).unit).toBe("kg");
	expect(variant.path).toBe("variants/variant-1");
	expect(variant.raw).toBe(
		'{"price_minor":"18900000","extras":{"Yozuvli bezak":{"Minor":2500000,"OncePerLine":true},"Yong‘oq":{"Minor":9007199254740993,"OncePerLine":false}}}',
	);
	expect(receipt.path).toBe("inventory/movements");
	expect(receipt.key).toBeTruthy();
	expect(JSON.parse(receipt.raw)).toEqual({
		warehouse_id: "wh-1",
		variant_id: "variant-1",
		kind: "receipt",
		quantity: "3.5",
	});
	expect(publish.raw).toBe('{"status":"published"}');
	expect(products[0].status).toBe("published");
	await expect(
		page.getByRole("link", { name: "Vitrinada ochish" }),
	).toHaveAttribute(
		"href",
		"https://t.me/demo_bot/shop?startapp=atlas-chilonzor_product-1",
	);
	await expect(button(page, "O‘zgarishlarni saqlash")).toBeDisabled();
	expect(await overflow(page)).toBe(0);
});

test("a store without a Mini App link gets no link to the product", async ({
	page,
}) => {
	await serve(page, { link: "" });
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("189 000");
	const settings = page.waitForResponse(/\/settings$/);
	await button(page, "Sotuvga chiqarish").click();
	await (await settings).finished();
	await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Vitrinada ochish" }),
	).toHaveCount(0);
});

test("two fast clicks create one product and one receipt", async ({ page }) => {
	let release = () => {};
	const held = new Promise<undefined>((resolve) => {
		release = () => resolve(undefined);
	});
	const { products, receipts, writes } = await serve(page, {
		after: ({ path }) => (path === "products" ? held : undefined),
	});
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Boshlang‘ich qoldiq").fill("24");
	await button(page, "Qoralama saqlash").evaluate((node: HTMLElement) => {
		node.click();
		node.click();
	});
	await expect(button(page, "Saqlanmoqda…")).toBeDisabled();
	await expect(page.getByText("Sahifani yopmang")).toBeVisible();
	release();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	await expect(page.getByLabel("Boshlang‘ich qoldiq")).toBeDisabled();
	// A later save repeats neither the product nor the receipt.
	await page.getByLabel("Nomi").fill("Paxta ko‘ylak 2");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products.map(({ name }) => name)).toEqual(["Paxta ko‘ylak 2"]);
	expect(receipts.size).toBe(1);
	expect(writes().filter(({ path }) => path === "products")).toHaveLength(1);
});

test("a repeated save continues after every lost answer", async ({ page }) => {
	const lost = new Set<string>();
	const { products, receipts, writes } = await serve(page, {
		after: ({ method, path, raw }) => {
			const step = `${method} ${path} ${raw.includes("published")}`;
			if (lost.has(step)) return;
			lost.add(step);
			return "lost";
		},
	});
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("189000");
	await page.getByLabel("Boshlang‘ich qoldiq").fill("24");
	// The form finds a lost price by itself and continues with the stock.
	for (const steps of [1, 3]) {
		await button(page, "Sotuvga chiqarish").click();
		await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
		expect(lost.size).toBe(steps);
	}
	// The last answer is lost too, but the next request shows the new status.
	await button(page, "Sotuvga chiqarish").click();
	await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();
	expect(lost.size).toBe(4);
	expect(products).toHaveLength(1);
	expect(products[0]).toMatchObject({
		status: "published",
		variants: [{ price_minor: "18900000" }],
	});
	expect(receipts.size).toBe(1);
	// The repeated request has the same key, so the server makes one product.
	const creates = writes().filter(({ path }) => path === "products");
	expect(creates).toHaveLength(2);
	expect(creates[1]).toEqual(creates[0]);
});

test("a taken code is shown on its field", async ({ page }) => {
	const { products } = await serve(page, {
		before: ({ method, path, raw }) =>
			method === "POST" && path === "products" && raw.includes("KOY-014")
				? { status: 409, code: "SKU_TAKEN" }
				: undefined,
	});
	await open(page);
	await fillRequired(page);
	await openSettings(page);
	const sku = field(page, "Mahsulot kodi");
	await sku.fill("KOY-014");
	await openSettings(page);
	await expect(sku).toHaveCount(0);
	await button(page, "Qoralama saqlash").click();
	await expect(sku).toBeFocused();
	await expect(sku).toHaveAccessibleDescription(/Bu kod do‘konda ishlatilgan/);
	await sku.fill("KOY-015");
	await expect(sku).not.toHaveAttribute("aria-invalid");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products).toHaveLength(1);
});

test("wrong numbers stop the save", async ({ page }) => {
	const { writes } = await serve(page);
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("12a");
	await page.getByLabel("Boshlang‘ich qoldiq").fill("3,5");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Narxni raqam bilan yozing")).toBeVisible();
	await expect(page.getByText("Dona butun son bo‘ladi")).toBeVisible();
	expect(writes()).toEqual([]);
});

test("the first category is created inside the form", async ({ page }) => {
	const { writes } = await serve(page, { categories: [] });
	await open(page, 390);
	await page.getByLabel("Nomi").fill("Paxta ko‘ylak");
	await button(page, "Kategoriya yaratish").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Birinchi kategoriyani yarating");
	await dialog.getByLabel("Kategoriya nomi").fill("Ko‘ylaklar");
	await page.keyboard.press("Enter");
	await expect(dialog).toHaveCount(0);
	const category = page.getByLabel("Kategoriya");
	await expect(category).toHaveValue("cat-new");
	await expect(category).toBeFocused();
	await expect(page.getByLabel("Nomi")).toHaveValue("Paxta ko‘ylak");
	expect(writes().map(({ path }) => path)).toEqual(["categories"]);
});

test("an employee selects one of several warehouses", async ({ page }) => {
	const { receipts } = await serve(page, { warehouses: [main, second] });
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Boshlang‘ich qoldiq").fill("5");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByLabel("Ombor")).toBeFocused();
	await page.getByLabel("Ombor").selectOption("wh-2");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect([...receipts.values()].map((raw) => JSON.parse(raw))).toMatchObject([
		{ warehouse_id: "wh-2", quantity: "5" },
	]);
});

test("permissions hide the stock field and the form", async ({ page }) => {
	const { calls } = await serve(page, {
		permissions: ["catalog.read", "catalog.write", "inventory.read"],
	});
	await open(page);
	await expect(page.getByLabel("Sotuv narxi")).toBeVisible();
	await expect(page.getByLabel("Boshlang‘ich qoldiq")).toHaveCount(0);
	expect(calls.map(({ path }) => path)).not.toContain("inventory/warehouses");
	await page.unrouteAll();
	await serve(page, { permissions: ["catalog.read"] });
	await page.goto(`${origin}/products`);
	await expect(page.getByText("Hali mahsulot yo‘q")).toBeVisible();
	await expect(page.getByRole("link", { name: "Yangi mahsulot" })).toHaveCount(
		0,
	);
	await page.goto(`${origin}/products/new`);
	await expect(page.getByText("ruxsatingiz yo‘q")).toBeVisible();
	await expect(page.locator("form")).toHaveCount(0);
});

test("the keyboard fills and publishes the whole form", async ({ page }) => {
	const { products } = await serve(page, { warehouses: [main, second] });
	await open(page);
	const keys = page.keyboard;
	const next = async (locator = page.locator(":focus")) => {
		await keys.press("Tab");
		await expect(locator).toBeFocused();
		// The sticky panels must not cover the focused control.
		expect(
			await page.evaluate(() => {
				const node = document.activeElement as HTMLElement;
				const { x, y, width, height } = node.getBoundingClientRect();
				const top = document.elementFromPoint(x + width / 2, y + height / 2);
				return !!top && (node.contains(top) || !!top.closest("label"));
			}),
		).toBe(true);
	};
	await page.getByRole("link", { name: "Mahsulotlar" }).last().focus();
	await next(page.getByLabel("Nomi"));
	await keys.type("Medovik");
	await next(page.getByLabel("Kategoriya"));
	await keys.type("Erkaklar");
	await next(button(page, "Kategoriya yaratish"));
	await next(page.getByLabel("Birlik"));
	await next(button(page, "dona"));
	await next(button(page, "kg"));
	await keys.press("Space");
	await next(button(page, "litr"));
	await next(button(page, "metr"));
	await next(page.getByLabel("Sotuv narxi"));
	await keys.type("140000");
	await next(page.getByLabel("Boshlang‘ich qoldiq"));
	await keys.type("3,5");
	await next(page.getByLabel("Ombor"));
	await keys.type("Chilonzor");
	await next(page.getByRole("switch", { name: "Variantlar" }));
	await next(page.getByLabel("Tavsif"));
	await keys.type("Asalli tort");
	await next(button(page, "Xususiyat qo‘shish"));
	await next(button(page, "Qo‘shimcha qo‘shish"));
	await keys.press("Enter");
	await expect(page.getByLabel("Qo‘shimcha nomi")).toBeFocused();
	await keys.type("Yong‘oq");
	await next(page.getByLabel("Qo‘shimcha narxi"));
	await keys.type("12000");
	await next(page.getByLabel("Hisoblash"));
	await next(page.getByRole("button", { name: /olib tashlash/ }));
	await next(page.getByRole("button", { name: /^Qo‘shimcha sozlamalar/ }));
	await keys.press("Enter");
	await next(field(page, "Mahsulot kodi"));
	await keys.type("TORT-003");
	await next(field(page, "Shtrix-kod"));
	await keys.type("4780012345678");
	// A scanner types Enter. It must not save the form.
	await keys.press("Enter");
	await next(button(page, "Qoralama saqlash"));
	await next(button(page, "Sotuvga chiqarish"));
	await keys.press("Enter");
	await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();
	expect(products).toMatchObject([
		{
			name: "Medovik",
			unit: "kg",
			description: "Asalli tort",
			status: "published",
			variants: [
				{
					sku: "TORT-003",
					barcode: "4780012345678",
					price_minor: "14000000",
					extras: { "Yong‘oq": { Minor: 1200000, OncePerLine: false } },
				},
			],
		},
	]);
	expect(products[0].category_id).not.toBe("");
});

test("a language change keeps the form and the unit code", async ({ page }) => {
	const { products } = await serve(page);
	await open(page);
	await fillRequired(page);
	await page.getByRole("button", { name: "Русский" }).click();
	await expect(field(page, "Название*")).toHaveValue("Paxta ko‘ylak");
	await expect(field(page, "Единица измерения*")).toHaveValue("штука");
	await expect(page.getByText("За 1 штуку")).toBeVisible();
	await page.getByLabel("Единица измерения").fill("кг");
	await button(page, "Сохранить черновик").click();
	await expect(page.getByText("Черновик сохранён")).toBeVisible();
	expect(products[0].unit).toBe("kg");
	await page.getByLabel("Единица измерения").fill("большая коробка");
	await button(page, "Сохранить черновик").click();
	await expect.poll(() => products[0].unit).toBe("большая коробка");
});

const variantSwitch = (page: Page) =>
	page.getByRole("switch", { name: "Variantlar" });
/** Adds the values of the attribute with this position. */
async function addValues(page: Page, at: number, name: string, values: string) {
	const label = page.getByLabel("Xususiyat nomi").nth(at);
	await label.fill(name);
	await button(
		page,
		name === "Rang"
			? "Rang qo‘shish"
			: name === "O‘lcham"
				? "O‘lcham qo‘shish"
				: `${name}: yangisini qo‘shish`,
	).click();
	await page.keyboard.type(values);
	await page.keyboard.press("Enter");
	await page.keyboard.press("Escape");
}
async function shirts12(page: Page) {
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("189 000");
	await variantSwitch(page).check();
	await addValues(page, 0, "Rang", "Qora, Oq, Ko‘k");
	await button(page, "Yana xususiyat qo‘shish").click();
	await addValues(page, 1, "O‘lcham", "S,M,L,XL");
	await expect(page.getByText("12 tadan 12 tasi yoqilgan")).toBeVisible();
	await page.getByRole("switch", { name: "Oq XL" }).uncheck();
	await page.getByRole("switch", { name: "Ko‘k S" }).uncheck();
	await expect(page.getByText("12 tadan 10 tasi yoqilgan")).toBeVisible();
}

for (const width of [1440, 768, 390])
	test(`ten of twelve variants are saved with their prices at ${width}`, async ({
		page,
	}) => {
		const { products, receipts, writes, errors } = await serve(page);
		await open(page, width);
		await shirts12(page);
		expect(await overflow(page)).toBe(0);
		const row = (name: string) =>
			page.getByRole("button", { name: new RegExp(`^${name} .*so‘m`) });
		// Narrow cards hide the fields until the row opens.
		const wide = await field(page, "Qora XL Narx, so‘m").isVisible();
		expect(wide).toBe(width === 1440);
		if (!wide) {
			await row("Qora S").click();
			await row("Qora XL").click();
		}
		await field(page, "Qora XL Narx, so‘m").fill("199000");
		await field(page, "Qora S Qoldiq, dona").fill("6");
		// A change of the shared values keeps the edits.
		await page.getByLabel("Umumiy narx").fill("179000");
		await page.getByLabel("Nomi", { exact: false }).first().focus();
		await expect(field(page, "Qora XL Narx, so‘m")).toHaveValue(/^199\s000$/);
		await expect(field(page, "Qora S Narx, so‘m")).toHaveValue(/^179\s000$/);
		await openSettings(page);
		await expect(field(page, "Qora S Mahsulot kodi")).toHaveValue("");
		await field(page, "Qora XL Mahsulot kodi").fill("MAXSUS-XL");
		await field(page, "Qora S Shtrix-kod").fill("4780012345678");
		expect(await overflow(page)).toBe(0);
		if (width === 390)
			for (const item of await page
				.locator(":not(select) > button:visible")
				.all()) {
				const box = await item.boundingBox();
				expect(
					box?.height,
					(await item.textContent()) ?? "",
				).toBeGreaterThanOrEqual(44);
			}
		await shot(page, `variantlar-2-xususiyat-${width}`);
		await button(page, "Sotuvga chiqarish").click();
		await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();

		const sent = JSON.parse(writes()[0].raw).variants;
		expect(sent).toHaveLength(10);
		expect(sent[0]).toEqual({
			barcode: "4780012345678",
			options: { Rang: "Qora", "O‘lcham": "S" },
		});
		expect(sent.map(({ sku }: { sku?: string }) => sku)).toEqual(
			sent.map((_: object, i: number) => (i === 3 ? "MAXSUS-XL" : undefined)),
		);
		const names = sent.map(({ options }: { options: object }) =>
			Object.values(options).join(" "),
		);
		expect(names).not.toContain("Oq XL");
		expect(names).not.toContain("Ko‘k S");
		expect(
			Object.fromEntries(
				products[0].variants.map((v) => [
					`${v.combination[3]} ${v.combination[1]}`,
					v.price_minor,
				]),
			),
		).toEqual({
			"Qora S": "17900000",
			"Qora M": "17900000",
			"Qora L": "17900000",
			"Qora XL": "19900000",
			"Oq S": "17900000",
			"Oq M": "17900000",
			"Oq L": "17900000",
			"Ko‘k M": "17900000",
			"Ko‘k L": "17900000",
			"Ko‘k XL": "17900000",
		});
		// The open settings show the codes that the server gave.
		const { sku } = products[0].variants[0];
		expect(sku).toMatch(/^T-\d+$/);
		await expect(field(page, "Qora S Mahsulot kodi")).toHaveValue(sku);
		await expect(field(page, "Qora XL Mahsulot kodi")).toHaveValue("MAXSUS-XL");
		expect([...receipts.values()].map((raw) => JSON.parse(raw))).toEqual([
			{
				warehouse_id: "wh-1",
				variant_id: products[0].variants[0].id,
				kind: "receipt",
				quantity: "6",
			},
		]);
		// The stock is in the warehouse, so its variant must stay.
		await expect(variantSwitch(page)).toBeDisabled();
		await expect(page.getByRole("switch", { name: "Qora S" })).toBeDisabled();
		await expect(page.getByRole("switch", { name: "Qora M" })).toBeEnabled();
		expect(errors).toEqual([]);
	});

test("one attribute gives a list", async ({ page }) => {
	const { products } = await serve(page);
	await open(page, 390);
	await fillRequired(page);
	await variantSwitch(page).check();
	await addValues(page, 0, "O‘lcham", "S,M,L,XL");
	await expect(page.locator("table")).toHaveCount(0);
	await page.getByRole("switch", { name: "XL" }).uncheck();
	await expect(page.getByText("4 tadan 3 tasi yoqilgan")).toBeVisible();
	expect(await overflow(page)).toBe(0);
	await shot(page, "variantlar-1-xususiyat-390");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products[0].variants.map(({ combination }) => combination)).toEqual([
		["O‘lcham", "S"],
		["O‘lcham", "M"],
		["O‘lcham", "L"],
	]);
});

test("three attributes give a list", async ({ page }) => {
	const { products } = await serve(page);
	await open(page, 390);
	await fillRequired(page);
	await variantSwitch(page).check();
	await addValues(page, 0, "Rang", "Qora,Oq");
	await button(page, "Yana xususiyat qo‘shish").click();
	await addValues(page, 1, "O‘lcham", "S,M");
	await expect(page.locator("table")).toHaveCount(1);
	await button(page, "Yana xususiyat qo‘shish").click();
	await expect(button(page, "Yana xususiyat qo‘shish")).toHaveCount(0);
	await addValues(page, 2, "Yeng", "Kalta yeng,Uzun yeng");
	await expect(page.locator("table")).toHaveCount(0);
	await page.getByRole("switch", { name: "Oq, M, Uzun yeng" }).uncheck();
	await expect(page.getByText("8 tadan 7 tasi yoqilgan")).toBeVisible();
	expect(await overflow(page)).toBe(0);
	await shot(page, "variantlar-3-xususiyat-390");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products[0].variants).toHaveLength(7);
	expect(products[0].variants[0]).toMatchObject({
		combination: ["O‘lcham", "S", "Rang", "Qora", "Yeng", "Kalta yeng"],
	});
});

test("a repeated code in the form stops the save", async ({ page }) => {
	const { products, writes } = await serve(page);
	await open(page, 390);
	await shirts12(page);
	await openSettings(page);
	await field(page, "Qora S Mahsulot kodi").fill("KOY-014");
	await field(page, "Qora M Mahsulot kodi").fill("KOY-014");
	// The error shows before a save, also on the closed settings.
	await expect(page.getByText("Bu kod formada takrorlangan")).toHaveCount(2);
	await openSettings(page);
	await expect(
		page.getByRole("button", { name: /^Qo‘shimcha sozlamalar.*Xato bor/ }),
	).toBeVisible();
	await button(page, "Qoralama saqlash").click();
	await expect(field(page, "Qora S Mahsulot kodi")).toBeFocused();
	expect(writes()).toEqual([]);
	await shot(page, "variantlar-takror-kod-390");
	// The server gives the code of an empty field.
	await field(page, "Qora M Mahsulot kodi").fill("");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products[0].variants).toHaveLength(10);
	const [small, medium] = products[0].variants;
	expect(small.sku).toBe("KOY-014");
	await expect(field(page, "Qora M Mahsulot kodi")).toHaveValue(medium.sku);
	// A saved variant always has a code, so an empty field takes it again.
	await field(page, "Qora M Mahsulot kodi").fill("");
	await field(page, "Qora M Mahsulot kodi").blur();
	await expect(field(page, "Qora M Mahsulot kodi")).toHaveValue(medium.sku);
});

test("a code that the store has is shown on its variant", async ({ page }) => {
	let refuse = true;
	const { products } = await serve(page, {
		before: ({ method, path }) =>
			refuse && method === "POST" && path === "products"
				? { status: 409, code: "SKU_TAKEN", sku: "KOY-014" }
				: undefined,
	});
	await open(page, 390);
	await shirts12(page);
	await openSettings(page);
	const sku = field(page, "Oq M Mahsulot kodi");
	await sku.fill("KOY-014");
	await openSettings(page);
	await button(page, "Qoralama saqlash").click();
	await expect(sku).toBeFocused();
	await expect(sku).toHaveAccessibleDescription(/Bu kod do‘konda ishlatilgan/);
	refuse = false;
	await sku.fill("KOY-015");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products).toHaveLength(1);
});

test("variants without values or names stop the save", async ({ page }) => {
	const { writes } = await serve(page);
	await open(page);
	await fillRequired(page);
	await variantSwitch(page).check();
	await button(page, "Qoralama saqlash").click();
	await expect(button(page, "Rang qo‘shish")).toBeFocused();
	await expect(page.getByText(/Kamida bitta variant kiriting/)).toBeVisible();
	await addValues(page, 0, "Rang", "Oq");
	await button(page, "Yana xususiyat qo‘shish").click();
	await addValues(page, 1, "O‘lcham", "S");
	await page.getByLabel("Xususiyat nomi").last().fill("Rang");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByLabel("Xususiyat nomi").last()).toBeFocused();
	await expect(page.getByText("Bu nomli xususiyat bor")).toBeVisible();
	await page.getByLabel("Xususiyat nomi").last().fill("O‘lcham");
	await page.getByRole("switch", { name: "Oq S" }).uncheck();
	await button(page, "Qoralama saqlash").click();
	await expect(
		page.getByText("Qaysi rang va o‘lcham sotuvda ekanini belgilang."),
	).toBeVisible();
	expect(writes()).toEqual([]);
});

test("a later save changes only the variants that differ", async ({ page }) => {
	const lost = new Set<string>();
	const { products, writes } = await serve(page, {
		// The first answer of every kind of change is lost.
		after: ({ method, path }) => {
			const kind = `${method} ${path.split("/")[0]}`;
			if (lost.has(kind)) return;
			lost.add(kind);
			return "lost";
		},
	});
	await open(page);
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("1000");
	await variantSwitch(page).check();
	await addValues(page, 0, "Rang", "Qora,Oq");
	const save = async () => {
		const saved = page.getByText("Qoralama saqlandi");
		await expect(async () => {
			await button(page, "Qoralama saqlash").click();
			await expect(saved).toBeVisible({ timeout: 1000 });
		}).toPass();
	};
	await save();
	expect(products).toHaveLength(1);
	const [, white] = products[0].variants;
	const before = writes().length;
	await button(page, "Qiymatni olib tashlash: Qora").click();
	await button(page, "Rang qo‘shish").click();
	await page.keyboard.type("Ko‘k,");
	await page.keyboard.press("Escape");
	await save();
	expect(products[0].variants).toMatchObject([
		{ id: white.id, sku: "T-2", price_minor: "100000" },
		{
			sku: "T-3",
			price_minor: "100000",
			combination: ["Rang", "Ko‘k"],
		},
	]);
	expect(
		writes()
			.slice(before)
			.map(({ method, path }) => `${method} ${path.split("/")[0]}`),
	).toEqual(["DELETE variants", "POST variants"]);
	// Without variants the product has one plain variant.
	await variantSwitch(page).uncheck();
	await save();
	expect(products[0].variants).toMatchObject([
		{ sku: "T-4", price_minor: "100000", combination: [] },
	]);
});

const uploader = [...all, "media.write"];
// It has the shape of a card, so it needs no cut.
const pixel = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAFCAIAAADtz9qMAAAAEElEQVR42mOYluIGRwxkcAAzLhkB6+9juQAAAABJRU5ErkJggg==",
	"base64",
);
const picture = (name: string, mimeType = "image/jpeg", bytes = 2048) => ({
	name,
	mimeType,
	// Browsers ignore the bytes after the end of a PNG.
	buffer: Buffer.concat([pixel, Buffer.alloc(bytes - pixel.length)]),
});
const files = (page: Page) => page.locator("input[type=file]");
const item = (page: Page, name: string) =>
	page.getByRole("listitem").filter({ hasText: name });

test("two images upload at a time and the save waits", async ({ page }) => {
	const waiting: (() => void)[] = [];
	const { products, calls, media } = await serve(page, {
		permissions: uploader,
		after: ({ path }) =>
			path.endsWith("/complete")
				? new Promise<undefined>((resolve) => {
						waiting.push(() => resolve(undefined));
					})
				: undefined,
	});
	await open(page, 390);
	await fillRequired(page);
	await page.getByLabel("Sotuv narxi").fill("1000");
	await files(page).setInputFiles([
		picture("old.jpg"),
		picture("orqa.png", "image/png"),
		picture("yon.webp", "image/webp"),
	]);
	await expect.poll(() => waiting.length).toBe(2);
	await expect(item(page, "old.jpg")).toContainText(/Yuklanmoqda, \d+%/);
	await expect(item(page, "yon.webp")).toContainText("Navbatda");
	expect(calls.filter(({ path }) => path === "media/uploads")).toHaveLength(2);
	await expect(button(page, "Qoralama saqlash")).toBeDisabled();
	await expect(button(page, "Sotuvga chiqarish")).toBeDisabled();
	await expect(
		page.getByText("3 ta rasm yuklanishini kuting yoki olib tashlang"),
	).toBeVisible();
	waiting[0]();
	await expect.poll(() => waiting.length).toBe(3);
	// The first two uploads can reach the server in any order.
	await expect(
		page.getByRole("listitem").filter({ hasText: /Tayyor, 2\sKB/ }),
	).toHaveCount(1);
	waiting[1]();
	await expect(
		page.getByText("yon.webp yuklanishini kuting yoki olib tashlang"),
	).toBeVisible();
	waiting[2]();
	await expect(button(page, "Sotuvga chiqarish")).toBeEnabled();
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	const links = () => products[0].images.map(({ media_id }) => media_id);
	expect(links().sort()).toEqual([...media.keys()].sort());
	// A later save adds and removes links.
	await button(page, "orqa.png: olib tashlash").click();
	await files(page).setInputFiles(picture("yorliq.jpg"));
	await expect.poll(() => waiting.length).toBe(4);
	waiting[3]();
	await expect(button(page, "Qoralama saqlash")).toBeEnabled();
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(links()).toHaveLength(3);
	expect(links()).toContain("media-4");
});

test("the percent follows the sent bytes", async ({ page }) => {
	// A routed request reports no steps, so the test gives them.
	await page.addInitScript(() => {
		XMLHttpRequest.prototype.send = function () {
			this.upload.dispatchEvent(
				new ProgressEvent("progress", { loaded: 62, total: 100 }),
			);
		};
	});
	await serve(page, { permissions: uploader });
	await open(page, 390);
	await files(page).setInputFiles(picture("orqa.jpg"));
	await expect(item(page, "orqa.jpg")).toContainText("Yuklanmoqda, 62%");
	await shot(page, "rasmlar-yuklanmoqda-390");
	// The seller can remove an image instead of the wait.
	await button(page, "orqa.jpg: olib tashlash").click();
	await expect(button(page, "Qoralama saqlash")).toBeEnabled();
});

test("wrong files stay in the browser and a lost image uploads again", async ({
	page,
}) => {
	let offline = true;
	const { calls, media } = await serve(page, {
		permissions: uploader,
		after: ({ path }) => {
			// The second image loses its answer once, but the server has the file.
			if (path !== "media/media-2/complete" || !offline) return;
			offline = false;
			return "lost";
		},
	});
	await open(page, 390);
	await fillRequired(page);
	await files(page).setInputFiles([
		picture("old.jpg"),
		picture("yorliq.png", "image/png"),
		picture("katalog.pdf", "application/pdf"),
		picture("studiya.jpg", "image/jpeg", 14 * 1024 * 1024),
	]);
	await expect(item(page, "katalog.pdf")).toContainText(
		"Bu rasm emas. JPG, PNG yoki WebP tanlang",
	);
	await expect(item(page, "studiya.jpg")).toContainText(
		/14\sMB. Rasm 10 MB dan oshmasin/,
	);
	await expect(item(page, "old.jpg")).toContainText("Tayyor");
	await expect(item(page, "yorliq.png")).toContainText(
		"Yuklanmadi, internet uzildi",
	);
	expect(media.size).toBe(2);
	expect(await overflow(page)).toBe(0);
	await expect(page.getByRole("button", { name: /qayta yuklash/ })).toHaveCount(
		1,
	);
	await shot(page, "rasmlar-xato-390");
	await button(page, "yorliq.png: qayta yuklash").click();
	await expect(item(page, "yorliq.png")).toContainText("Tayyor");
	expect(media.size).toBe(2);
	expect(
		calls.filter(({ path }) => path === "media/media-1/complete"),
	).toHaveLength(1);
});

test("an upload over the server limit waits and continues", async ({
	page,
}) => {
	let refusals = 1;
	const { media } = await serve(page, {
		permissions: uploader,
		before: ({ path }) =>
			path.endsWith("/complete") && refusals-- > 0
				? { status: 429, code: "UPLOAD_LIMIT" }
				: undefined,
	});
	await open(page);
	await files(page).setInputFiles(picture("old.jpg"));
	await expect(item(page, "old.jpg")).toContainText("Tayyor");
	expect([...media.values()]).toEqual([true]);
});

test("files can be dropped on a computer", async ({ page }) => {
	const { media } = await serve(page, { permissions: uploader });
	await open(page);
	const drop = (selector: string, name: string) =>
		page
			.locator(selector)
			.first()
			.evaluate((node, fileName) => {
				const data = new DataTransfer();
				data.items.add(new File(["x"], fileName, { type: "image/png" }));
				const event = new DragEvent("drop", {
					dataTransfer: data,
					bubbles: true,
					cancelable: true,
				});
				node.dispatchEvent(event);
				return event.defaultPrevented;
			}, name);
	await expect(page.getByText("yoki shu yerga tashlang")).toBeVisible();
	expect(await drop("button:has-text('Rasm tanlang')", "old.png")).toBe(true);
	await expect(item(page, "old.png")).toContainText("Tayyor");
	// A miss must not open the file in place of the form.
	expect(await drop("h1", "xato.png")).toBe(true);
	await expect(page.getByText("xato.png")).toHaveCount(0);
	expect(media.size).toBe(1);
	await button(page, "old.png: olib tashlash").click();
	await files(page).setInputFiles([picture("old.jpg"), picture("orqa.jpg")]);
	await expect(page.getByText(/^Tayyor, /)).toHaveCount(2);
	await shot(page, "rasmlar-1440");
});

test("an employee without media.write sees no upload", async ({ page }) => {
	await serve(page);
	await open(page);
	await expect(page.getByRole("heading", { name: "Rasmlar" })).toHaveCount(0);
	await expect(files(page)).toHaveCount(0);
});

test("a large photo is cut to the shape of a card before the upload", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const sent: Blob[] = [];
		Object.assign(window, { sent });
		const { send } = XMLHttpRequest.prototype;
		XMLHttpRequest.prototype.send = function (body) {
			if (body instanceof Blob) sent.push(body);
			return send.call(this, body);
		};
	});
	await serve(page, { permissions: uploader });
	await open(page, 390);
	const draw = (type: string) =>
		page.evaluate(async (format) => {
			const canvas = document.createElement("canvas");
			canvas.width = 3000;
			canvas.height = 2000;
			const context = canvas.getContext("2d") as CanvasRenderingContext2D;
			for (let i = 0; i < 6000; i++) {
				context.fillStyle = `hsl(${(i * 37) % 360} 60% ${30 + (i % 50)}%)`;
				context.fillRect((i * 97) % 2900, (i * 61) % 2000, 90, 70);
			}
			// Noise makes the file as heavy as a real photo.
			const noise = context.createImageData(1000, 800);
			for (let i = 0; i < noise.data.length; i++)
				noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
			context.putImageData(noise, 500, 500);
			context.clearRect(0, 0, 200, 200);
			return canvas.toDataURL(format, 1).split(",")[1];
		}, type);
	const photos = [
		{ name: "foto.jpg", mimeType: "image/jpeg" },
		{ name: "shaffof.png", mimeType: "image/png" },
	];
	for (const photo of photos) {
		const buffer = Buffer.from(await draw(photo.mimeType), "base64");
		expect(buffer.length).toBeGreaterThan(300 * 1024);
		await files(page).setInputFiles({ ...photo, buffer });
		const dialog = page.getByRole("dialog", { name: "Rasmni qirqing" });
		if (photo === photos[0]) {
			// A cancelled image never leaves the browser.
			await dialog.getByRole("button", { name: "Bekor qilish" }).click();
			await expect(dialog).toHaveCount(0);
			await expect(item(page, photo.name)).toHaveCount(0);
			await files(page).setInputFiles({ ...photo, buffer });
			await dialog.getByLabel("Kattalashtirish").fill("2");
			await shot(page, "rasm-qirqish-390");
		}
		await dialog.getByRole("button", { name: "Qirqish" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(item(page, photo.name)).toContainText("Tayyor");
	}
	const sent = await page.evaluate(() =>
		Promise.all(
			(window as unknown as { sent: Blob[] }).sent.map(async (blob) => {
				const { width, height } = await createImageBitmap(blob);
				const bytes = new Uint8Array(await blob.arrayBuffer());
				return { type: blob.type, width, height, bytes: [...bytes] };
			}),
		),
	);
	expect(sent.map(({ bytes: _, ...rest }) => rest)).toEqual([
		// Zoom 2 leaves half of the height of 2000 pixels.
		{ type: "image/jpeg", width: 800, height: 1000 },
		{ type: "image/webp", width: 1280, height: 1600 },
	]);
});
