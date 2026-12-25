import { expect, test, type Page } from "@playwright/test";
import {
	all,
	black,
	button,
	field,
	main,
	men,
	openSettings,
	origin,
	overflow,
	second,
	serve,
	shirt,
	shirts,
	shot,
	variant,
} from "./product-api";

type Options = Parameters<typeof serve>[1];
async function edit(page: Page, options: Options = {}, width = 390) {
	const server = await serve(page, { products: [shirt()], ...options });
	await page.setViewportSize({ width, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
	await expect(page.getByLabel("Kategoriya")).toHaveValue("cat-1");
	return server;
}
const nameField = (page: Page) =>
	page.getByRole("textbox", { name: "Nomi", exact: true });
const save = (page: Page) => button(page, "O‘zgarishlarni saqlash").click();
const alert = (page: Page) => page.getByRole("alert");
const row = (page: Page, name: string) =>
	page.getByRole("button", { name: new RegExp(`^${name} .*(so‘m|[Nn]arx)`) });
/** Everything that the employee typed on the page. */
const entries = (page: Page) =>
	page
		.locator("form")
		.locator("input:not([type=file]), select")
		.evaluateAll((nodes) =>
			nodes.map((node) => {
				const input = node as HTMLInputElement;
				return input.type === "checkbox" ? String(input.checked) : input.value;
			}),
		);

for (const width of [1440, 390])
	test(`the list opens a product and only the changes are sent at ${width}`, async ({
		page,
	}) => {
		const { products, writes, errors } = await serve(page, {
			products: [shirt()],
			permissions: [...all, "product.cost_read"],
			cost: { amount_minor: "11200000", currency: "UZS" },
			stock: { plain: { "wh-1": "24.000000" } },
		});
		await page.setViewportSize({ width, height: 844 });
		await page.goto(`${origin}/products`);
		await page.getByRole("link", { name: "Paxta ko‘ylak" }).click();
		await expect(page).toHaveURL(`${origin}/products/shirt`);
		await expect(
			page.getByRole("heading", { level: 2, name: "Paxta ko‘ylak" }),
		).toBeVisible();
		await expect(page.getByLabel("Sotuv narxi")).toHaveValue(/^189\s000$/);
		await expect(page.getByLabel("Shtrix-kod")).toHaveCount(0);
		await openSettings(page);
		await expect(field(page, "Mahsulot kodi")).toHaveValue("KOY-014");
		await expect(field(page, "Shtrix-kod")).toHaveValue("4780012345678");
		await openSettings(page);
		await expect(page.getByLabel("Tannarx")).toHaveValue(/^112\s000$/);
		await expect(page.getByLabel("Tannarx")).not.toBeEditable();
		await expect(
			page.getByRole("heading", { name: "Qoldiq: 24 dona" }),
		).toBeVisible();
		await expect(page.getByLabel("Boshlang‘ich qoldiq")).toHaveCount(0);
		await expect(
			page.getByRole("link", { name: "Omborda ochish" }),
		).toHaveAttribute(
			"href",
			`/inventory?${new URLSearchParams({ warehouse: "wh-1", q: "Paxta ko‘ylak" })}`,
		);
		await expect(button(page, "O‘zgarishlarni saqlash")).toBeDisabled();
		expect(await overflow(page)).toBe(0);
		await shot(page, `tahrirlash-oddiy-${width}`);

		await nameField(page).fill("Paxta ko‘ylak 2");
		await save(page);
		await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
		await page.getByLabel("Sotuv narxi").fill("199000");
		await save(page);
		await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
		expect(writes().map(({ path, raw, match }) => [path, raw, match])).toEqual([
			["products/shirt", '{"name":"Paxta ko‘ylak 2"}', "1"],
			["variants/plain", '{"price_minor":"19900000"}', "1"],
		]);
		expect(products[0].variants[0].price_minor).toBe("19900000");
		expect(errors).toEqual([]);
	});

for (const width of [1440, 390])
	test(`a variant can be added and deleted but not renamed at ${width}`, async ({
		page,
	}) => {
		const { products, writes, errors } = await edit(
			page,
			{
				products: [
					shirt({
						variants: black().map((item) =>
							item.id === "XL" ? { ...item, price_minor: "19900000" } : item,
						),
					}),
				],
				warehouses: [main, second],
				stock: { S: { "wh-1": "6", "wh-2": "1.5" }, M: { "wh-2": "12" } },
			},
			width,
		);
		await expect(
			page.getByRole("switch", { name: "Variantlar" }),
		).toBeDisabled();
		for (const input of await page.getByLabel("Xususiyat nomi").all())
			await expect(input).toBeDisabled();
		await expect(
			page.getByRole("button", { name: /Qiymatni olib tashlash/ }),
		).toHaveCount(0);
		await expect(button(page, "Yana xususiyat qo‘shish")).toHaveCount(0);
		await expect(page.getByLabel("Umumiy narx")).toHaveValue(/^189\s000$/);
		await expect(
			page.getByRole("heading", { name: "Qoldiq: 19,5 dona" }),
		).toBeVisible();
		await expect(page.getByLabel(/^Qora S Qoldiq/)).toHaveCount(0);
		const item = page.getByRole("listitem");
		if (width === 390) await row(page, "Qora S").click();
		await expect(item.filter({ hasText: "Qora S" }).last()).toContainText(
			"7,5",
		);
		expect(await overflow(page)).toBe(0);
		await shot(page, `tahrirlash-variantli-${width}`);

		await button(page, "Rang: qiymat qo‘shish").click();
		await page.keyboard.type("Oq,");
		await page.keyboard.press("Escape");
		// A value without a saved variant can still go.
		await expect(button(page, "Qiymatni olib tashlash: Oq")).toBeVisible();
		for (const size of ["S", "L", "XL"])
			await page.getByRole("switch", { name: `Oq ${size}` }).uncheck();
		await page.getByRole("switch", { name: "Qora L", exact: true }).uncheck();
		await expect(
			page.getByText("Saqlaganda sotuvdan olinadi: Qora L"),
		).toBeVisible();
		await save(page);
		await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
		expect(
			writes().map(({ method, path, match }) => [method, path, match]),
		).toEqual([
			["DELETE", "variants/L", "1"],
			["POST", "variants", undefined],
		]);
		expect(JSON.parse(writes()[1].raw)).toEqual({
			product_id: "shirt",
			options: { Rang: "Oq", "O‘lcham": "M" },
			price_minor: "18900000",
			extras: {},
		});
		expect(products[0].variants).toHaveLength(4);
		// "Oq" has a saved variant now, and "L" has none.
		await expect(button(page, "Qiymatni olib tashlash: Oq")).toHaveCount(0);
		await expect(button(page, "Qiymatni olib tashlash: L")).toBeVisible();
		expect(errors).toEqual([]);
	});

test("a variant with stock leaves the sale and comes back", async ({
	page,
}) => {
	const { products, writes } = await edit(page, {
		products: [shirt({ variants: black() })],
		// The server keeps a variant with stock or an order.
		before: ({ method }) =>
			method === "DELETE" ? { status: 422, code: "INVALID_INPUT" } : undefined,
	});
	const small = page.getByRole("switch", { name: "Qora S" });
	const sale = () => products[0].variants.map(({ active }) => active ?? true);
	await small.uncheck();
	await expect(
		page.getByText("Saqlaganda sotuvdan olinadi: Qora S"),
	).toBeVisible();
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	await expect(alert(page)).toHaveCount(0);
	expect(writes().map(({ method, path, raw }) => [method, path, raw])).toEqual([
		["DELETE", "variants/S", ""],
		["PATCH", "variants/S", '{"active":false}'],
	]);
	expect(sale()).toEqual([false, true, true, true]);
	// The variant is off sale now, so the page announces no removal.
	await expect(page.getByText(/Saqlaganda sotuvdan olinadi/)).toHaveCount(0);
	await page.reload();
	await expect(small).not.toBeChecked();
	await small.check();
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(sale()).toEqual([true, true, true, true]);
	expect(products[0].variants).toHaveLength(4);
});

test("wrong fields are counted at the top and the first one gets the focus", async ({
	page,
}) => {
	const { writes } = await edit(page);
	await page.getByLabel("Kategoriya").selectOption("");
	await nameField(page).fill("");
	await page.getByLabel("Sotuv narxi").fill("12a");
	const typed = await entries(page);
	await save(page);
	await expect(alert(page)).toContainText("3 ta maydonni tuzating");
	await expect(alert(page)).toContainText("Nomi, Kategoriya, Sotuv narxi");
	await expect(nameField(page)).toBeFocused();
	await expect(page.getByLabel("Sotuv narxi")).toHaveAccessibleDescription(
		/Narxni raqam bilan yozing/,
	);
	expect(await entries(page)).toEqual(typed);
	expect(writes()).toEqual([]);
	await shot(page, "xatolar-390");
	await nameField(page).fill("Yangi nom");
	await expect(alert(page)).toContainText("2 ta maydonni tuzating");
});

test("a taken code marks its own field and is not a conflict", async ({
	page,
}) => {
	const { products } = await edit(page, {
		products: [
			shirt({ variants: black() }),
			shirt({ id: "other", variants: [variant("other", { sku: "BAND-1" })] }),
		],
	});
	await openSettings(page);
	const sku = field(page, "Qora M Mahsulot kodi");
	await sku.fill("BAND-1");
	await nameField(page).fill("Yangi nom");
	const typed = await entries(page);
	// The error opens the settings again.
	await openSettings(page);
	await expect(sku).toHaveCount(0);
	await save(page);
	await expect(sku).toBeFocused();
	await expect(sku).toHaveAccessibleDescription(/Bu kod do‘konda ishlatilgan/);
	await expect(page.locator("[aria-invalid=true]")).toHaveCount(1);
	await expect(alert(page)).toContainText("1 ta maydonni tuzating");
	await expect(alert(page)).toContainText("Qora M mahsulot kodi");
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
	expect(await entries(page)).toEqual(typed);
	await shot(page, "kod-band-390");
	await sku.fill("KOY-014-QOR-M2");
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(products[0].variants[1].sku).toBe("KOY-014-QOR-M2");
});

for (const status of [500, 0])
	test(`two of four prices fail with ${status} and only they are sent again`, async ({
		page,
	}) => {
		let broken = true;
		const { products, writes } = await edit(page, {
			products: [
				shirt({ status: "draft", variants: black({ price_minor: null }) }),
			],
			before: ({ method, path }) =>
				broken && method === "PATCH" && /variants\/(L|XL)$/.test(path)
					? { status, code: "CATALOG_FAILED" }
					: undefined,
		});
		await page.getByLabel("Umumiy narx").fill("189000");
		await page.getByLabel("Umumiy narx").blur();
		const typed = await entries(page);
		await button(page, "Qoralama saqlash").click();
		await expect(alert(page)).toContainText(
			"Mahsulot saqlandi, 2 ta narx saqlanmadi",
		);
		await expect(alert(page)).toContainText(
			"Qora L, Qora XL narxi yozilmay qoldi. Mahsulot qoralamada turibdi.",
		);
		await expect(alert(page)).toBeFocused();
		await expect(
			page.getByText("Narxlar: 4 tadan 2 tasi saqlandi"),
		).toBeVisible();
		await expect(row(page, "Qora XL")).toContainText("Narx saqlanmadi");
		await expect(row(page, "Qora M")).toContainText(/189\s000/);
		expect(await entries(page)).toEqual(typed);
		expect(await overflow(page)).toBe(0);
		await shot(page, `yarim-saqlangan-${status}-390`);
		await expect(button(page, "E’lon qilish")).toBeDisabled();
		broken = false;
		const before = writes().length;
		await button(page, "Narxlarni qayta saqlash").click();
		await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
		await expect(alert(page)).toHaveCount(0);
		expect(
			writes()
				.slice(before)
				.map(({ path, raw }) => [path, raw]),
		).toEqual([
			["variants/L", '{"price_minor":"18900000"}'],
			["variants/XL", '{"price_minor":"18900000"}'],
		]);
		expect(products[0].variants.map((v) => v.price_minor)).toEqual(
			Array(4).fill("18900000"),
		);
	});

test("a conflict shows the differences and keeps the typed text", async ({
	page,
}) => {
	const { products, writes } = await edit(page);
	await nameField(page).fill("Mening nomim");
	await openSettings(page);
	await page.getByLabel("Shtrix-kod").fill("111");
	// Another employee saves the same product.
	Object.assign(products[0], { version: 7, name: "Uning nomi", unit: "kg" });
	Object.assign(products[0].variants[0], {
		version: 9,
		price_minor: "25000000",
	});
	const typed = await entries(page);
	await save(page);
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("Mahsulot siz ochgandan keyin o‘zgargan");
	await expect(page.locator("[aria-invalid=true]")).toHaveCount(0);
	await shot(page, "toqnashuv-390");
	await button(page, "Formaga qaytish").click();
	await expect(dialog).toHaveCount(0);
	expect(await entries(page)).toEqual(typed);
	expect(products[0].name).toBe("Uning nomi");
	await save(page);
	await button(page, "Yangilash").click();
	await expect(dialog).toHaveCount(0);
	await expect(nameField(page)).toHaveValue("Mening nomim");
	await expect(page.getByLabel("Shtrix-kod")).toHaveValue("111");
	// The fields that this employee did not touch take the new version.
	await expect(page.getByLabel("Birlik")).toHaveValue("kg");
	await expect(page.getByLabel("Sotuv narxi")).toHaveValue(/^250\s000$/);
	const differences = page
		.getByRole("list", { name: "Yangi versiya olindi" })
		.getByRole("listitem");
	await expect(differences).toHaveCount(3);
	await expect(differences.nth(0)).toContainText("Serverda: Uning nomi");
	await expect(differences.nth(0)).toContainText("Formada: Mening nomim");
	await expect(differences.nth(2)).toContainText(/Serverda: 250\s000/);
	await shot(page, "toqnashuv-farqlar-390");
	const before = writes().length;
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(
		writes()
			.slice(before)
			.map(({ raw, match }) => [raw, match]),
	).toEqual([
		['{"name":"Mening nomim"}', "7"],
		['{"barcode":"111"}', "9"],
	]);
	expect(products[0]).toMatchObject({
		name: "Mening nomim",
		unit: "kg",
		variants: [{ barcode: "111", price_minor: "25000000" }],
	});
});

test("a conflict merges the variants cell by cell", async ({ page }) => {
	const { products } = await edit(page, {
		products: [shirt({ variants: black() })],
	});
	await row(page, "Qora S").click();
	await field(page, "Qora S Narx, so‘m").fill("150000");
	await page.getByRole("switch", { name: "Qora XL" }).uncheck();
	const [small, medium] = products[0].variants;
	Object.assign(small, { version: 2, price_minor: "17000000", sku: "YANGI-S" });
	Object.assign(medium, { version: 2, barcode: "222" });
	products[0].variants.push(
		variant("white", {
			sku: "KOY-014-OQ-S",
			combination: ["O‘lcham", "S", "Rang", "Oq"],
		}),
	);
	await save(page);
	await button(page, "Yangilash").click();
	await expect(field(page, "Qora S Narx, so‘m")).toHaveValue(/^150\s000$/);
	await openSettings(page);
	await expect(field(page, "Qora S Mahsulot kodi")).toHaveValue("YANGI-S");
	await openSettings(page);
	await expect(page.getByRole("switch", { name: "Oq S" })).toBeChecked();
	await expect(page.getByRole("switch", { name: "Oq M" })).not.toBeChecked();
	await expect(page.getByRole("switch", { name: "Qora XL" })).not.toBeChecked();
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(
		products[0].variants.map((v) => [v.sku, v.price_minor, v.barcode]),
	).toEqual([
		["YANGI-S", "15000000", null],
		["KOY-014-QOR-M", "18900000", "222"],
		["KOY-014-QOR-L", "18900000", null],
		["KOY-014-OQ-S", "18900000", "4780012345678"],
	]);
});

test("a lost answer of the own save is not a conflict", async ({ page }) => {
	let lose = true;
	const { products, writes } = await edit(page, {
		after: ({ method }) => {
			if (method === "GET" || !lose) return;
			lose = false;
			return "lost";
		},
	});
	await nameField(page).fill("Yangi nom");
	await openSettings(page);
	await page.getByLabel("Shtrix-kod").fill("111");
	const typed = await entries(page);
	await save(page);
	await expect(alert(page)).toContainText("Internet aloqasi uzildi");
	expect(await entries(page)).toEqual(typed);
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(writes().map(({ path }) => path)).toEqual([
		"products/shirt",
		"variants/plain",
	]);
	expect(products[0].name).toBe("Yangi nom");
});

test("the cost needs its permission and the stock link opens the warehouse", async ({
	page,
}) => {
	const id = "e0000000-0000-4000-8000-000000000001";
	const { calls } = await edit(page, {
		cost: { amount_minor: "11200000", currency: "UZS" },
		warehouses: [{ ...main, id }, second],
	});
	await expect(page.getByLabel("Tannarx")).toHaveCount(0);
	await page.getByRole("link", { name: "Omborda ochish" }).click();
	await expect(page.getByRole("combobox", { name: "Ombor" })).toHaveValue(id);
	await expect
		.poll(() => calls.filter(({ path }) => path === "inventory").length)
		.toBe(3);
});

test("the extras of variants change only when the employee changes them", async ({
	page,
}) => {
	const box = { "Sovg‘a qutisi": { Minor: 2500000, OncePerLine: true } };
	const [small, medium] = black();
	const { writes } = await edit(page, {
		products: [shirt({ variants: [{ ...small, extras: box }, medium] })],
	});
	await expect(page.getByLabel("Qo‘shimcha narxi")).toHaveValue(/^25\s000$/);
	await page.getByLabel("Umumiy narx").fill("100000");
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	await page.getByLabel("Qo‘shimcha narxi").fill("30000");
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	const extras =
		'{"extras":{"Sovg‘a qutisi":{"Minor":3000000,"OncePerLine":true}}}';
	expect(writes().map(({ raw }) => raw)).toEqual([
		'{"price_minor":"10000000"}',
		'{"price_minor":"10000000"}',
		extras,
		extras,
	]);
});

test("the product limit keeps the form", async ({ page }) => {
	await serve(page, {
		before: ({ method, path }) =>
			method === "POST" && path === "products"
				? { status: 422, code: "PRODUCT_LIMIT" }
				: undefined,
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/new`);
	await nameField(page).fill("Paxta ko‘ylak");
	await page.getByLabel("Kategoriya").selectOption("cat-1");
	await page.getByLabel("Sotuv narxi").fill("189000");
	await page.getByLabel("Sotuv narxi").blur();
	const typed = await entries(page);
	await button(page, "Qoralama saqlash").click();
	await expect(alert(page)).toContainText("Mahsulot limiti tugagan");
	await expect(alert(page)).toContainText("Bu mahsulot saqlanmadi.");
	await expect(
		page.getByRole("link", { name: "Tariflarni ko‘rish" }),
	).toHaveAttribute("target", "_blank");
	expect(await entries(page)).toEqual(typed);
	await shot(page, "limit-390");
});

test("the plan limit keeps the form and is not a conflict", async ({
	page,
}) => {
	const plan = {
		metric: "skus",
		used: 200,
		limit: 200,
		reset_at: null,
		allowed_action: "deactivate_variant",
	};
	await edit(page, {
		before: ({ method, path }) =>
			method === "PATCH" && path.startsWith("products/")
				? { status: 409, code: "LIMIT_REACHED", plan }
				: undefined,
	});
	await nameField(page).fill("Yangi nom");
	const typed = await entries(page);
	await save(page);
	await expect(alert(page)).toContainText(
		"Variantlar: tarif limiti yetmaydi (200 / 200). Keraksiz variantni o‘chiring.",
	);
	await expect(
		alert(page).getByRole("link", { name: "Tariflarni ko‘rish" }),
	).toHaveAttribute("target", "_blank");
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
	expect(await entries(page)).toEqual(typed);
});

test("without internet the form stays and the save waits", async ({
	page,
	context,
}) => {
	const { products } = await edit(page);
	await nameField(page).fill("Yangi nom");
	const typed = await entries(page);
	await context.setOffline(true);
	await expect(page.getByText("Internet yo‘q. Yozganlaringiz")).toBeVisible();
	await expect(button(page, "O‘zgarishlarni saqlash")).toBeDisabled();
	expect(await entries(page)).toEqual(typed);
	expect(await overflow(page)).toBe(0);
	await shot(page, "internet-yoq-390");
	await context.setOffline(false);
	await expect(page.getByText("Internet yo‘q. Yozganlaringiz")).toHaveCount(0);
	await save(page);
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	expect(products[0].name).toBe("Yangi nom");
});

test("the page shows its shape while the product loads", async ({ page }) => {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await serve(page, { products: [shirt()] });
	await page.route("**/products/shirt", async (route) => {
		if (route.request().resourceType() === "document") return route.fallback();
		await held;
		return route.fallback();
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	await expect(page.getByText("Mahsulot yuklanmoqda")).toBeAttached();
	await expect(page.locator("form")).toHaveCount(0);
	await shot(page, "yuklanish-390");
	release();
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
	await expect(page.getByText("Mahsulot yuklanmoqda")).toHaveCount(0);
});

test("a missing product and a failed load have different pages", async ({
	page,
}) => {
	let broken = false;
	await serve(page, {
		products: [shirt()],
		before: ({ path }) =>
			broken && path === "products/shirt"
				? { status: 500, code: "CATALOG_FAILED" }
				: undefined,
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/missing`);
	await expect(page.getByText("Topilmadi")).toBeVisible();
	await shot(page, "topilmadi-390");
	await page.getByRole("link", { name: "Mahsulotlarni ochish" }).click();
	await expect(page).toHaveURL(`${origin}/products`);
	broken = true;
	await page.goto(`${origin}/products/shirt`);
	await expect(alert(page)).toContainText("Mahsulotni yuklab bo‘lmadi");
	broken = false;
	await button(page, "Qayta urinish").click();
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
});

test("an employee without catalog.read cannot open a product", async ({
	page,
}) => {
	const { calls } = await serve(page, {
		products: [shirt()],
		permissions: ["order.read"],
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	await expect(page.getByText("Ruxsatingiz yo‘q")).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Bosh sahifaga o‘tish" }),
	).toBeVisible();
	expect(calls.map(({ path }) => path)).not.toContain("products/shirt");
	await shot(page, "ruxsat-yoq-390");
});

test("an employee without catalog.write only sees the product", async ({
	page,
}) => {
	const { writes, errors } = await serve(page, {
		products: [
			shirt({
				images: [{ id: "link-1", media_id: "photo", version: "1" }],
			}),
		],
		permissions: ["catalog.read", "inventory.read"],
		cost: { amount_minor: "11200000", currency: "UZS" },
		stock: { plain: { "wh-1": "24" } },
	});
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	const content = page.getByRole("main");
	await expect(content).toContainText("Siz faqat ko‘ra olasiz");
	await expect(content).toContainText("Erkaklar › Ko‘ylaklar");
	await expect(content).toContainText(/189\s000\sso‘m/);
	await expect(content).toContainText("24 dona");
	await expect(content).toContainText("Rasm 1");
	await expect(content).not.toContainText("Tannarx");
	await expect(content).not.toContainText("112");
	await expect(content.locator("input, select, form")).toHaveCount(0);
	await expect(content.locator("button")).toHaveText([
		/^Qo‘shimcha sozlamalar/,
	]);
	await expect(content).not.toContainText(/KOY-014|4780012345678/);
	expect(await overflow(page)).toBe(0);
	await shot(page, "faqat-korish-390");
	await openSettings(page);
	await expect(content).toContainText("KOY-014");
	await expect(content).toContainText("4780012345678");
	await expect(content.locator("input, select, form")).toHaveCount(0);
	expect(writes()).toEqual([]);
	expect(errors).toEqual([]);
});

test("the edit page and its conflict are in Russian too", async ({ page }) => {
	const { products } = await edit(page, { categories: [men, shirts] }, 1440);
	await page.getByRole("button", { name: "Русский" }).click();
	await page.getByLabel("Название").fill("Рубашка");
	Object.assign(products[0], { version: 2, name: "Сорочка" });
	await button(page, "Сохранить изменения").click();
	await expect(page.getByRole("alertdialog")).toContainText(
		"Товар изменился после того, как вы его открыли",
	);
	await button(page, "Обновить").click();
	await expect(alert(page)).toContainText("На сервере: Сорочка");
	await expect(alert(page)).toContainText("В форме: Рубашка");
	await shot(page, "toqnashuv-farqlar-ru-1440");
});
