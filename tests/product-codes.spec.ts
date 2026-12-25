import { expect, test, type Page } from "@playwright/test";
import {
	all,
	black,
	button,
	codesOn,
	field,
	openSettings,
	origin,
	overflow,
	serve,
	shirt,
	shot,
	variant,
} from "./product-api";

const words = {
	uz: {
		name: "Nomi",
		category: "Kategoriya",
		price: "Sotuv narxi",
		variants: "Variantlar",
		attribute: "Xususiyat nomi",
		add: (name: string) =>
			name === "Rang"
				? "Rang qo‘shish"
				: name === "O‘lcham"
					? "O‘lcham qo‘shish"
					: `${name}: yangisini qo‘shish`,
		save: "Qoralama saqlash",
		publish: "Sotuvga chiqarish",
		published: "Mahsulot sotuvga chiqarildi",
		more: "Boshqa amallar",
		copy: "Nusxalash",
		code: "Mahsulot kodi",
		barcode: "Shtrix-kod",
	},
	ru: {
		name: "Название",
		category: "Категория",
		price: "Цена продажи",
		variants: "Варианты",
		attribute: "Название свойства",
		add: (name: string) =>
			name === "Цвет"
				? "Добавить цвет"
				: name === "Размер"
					? "Добавить размер"
					: `${name}: добавить ещё`,
		save: "Сохранить черновик",
		publish: "Выставить на продажу",
		published: "Товар выставлен на продажу",
		more: "Другие действия",
		copy: "Копировать",
		code: "Код товара",
		barcode: "Штрихкод",
	},
};
type Language = keyof typeof words;
async function speak(page: Page, language: Language, width: number) {
	await page.addInitScript(
		(value) => localStorage.setItem("tezroq:lang", value),
		language,
	);
	await page.setViewportSize({ width, height: 844 });
}
const nameField = (page: Page, language: Language) =>
	page.getByRole("textbox", { name: words[language].name, exact: true });
async function openNew(page: Page, language: Language = "uz") {
	await page.goto(`${origin}/products/new`);
	await expect(
		page.getByLabel(words[language].category).locator("option"),
	).not.toHaveCount(1);
}
async function fill(page: Page, language: Language = "uz") {
	await nameField(page, language).fill("Paxta ko‘ylak");
	await page.getByLabel(words[language].category).selectOption("cat-1");
	await page.getByLabel(words[language].price).fill("189000");
}
async function sizes(page: Page, language: Language = "uz") {
	const t = words[language];
	await page.getByRole("switch", { name: t.variants }).check();
	await page.getByLabel(t.attribute).fill("Size");
	await button(page, t.add("Size")).click();
	await page.keyboard.type("S,M,L,XL");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Escape");
	await expect(page.getByRole("switch", { name: "XL" })).toBeChecked();
}

for (const language of ["uz", "ru"] as const)
	for (const width of [1440, 360]) {
		const t = words[language];
		test(`a simple product goes on sale without a code: ${language} ${width}`, async ({
			page,
		}) => {
			await speak(page, language, width);
			const { products, writes, errors } = await serve(page);
			await openNew(page, language);
			expect(await codesOn(page)).toEqual([]);
			// The errors of an empty form ask for no code.
			await button(page, t.save).click();
			await expect(nameField(page, language)).toBeFocused();
			expect(await codesOn(page)).toEqual([]);
			await fill(page, language);
			await shot(page, `kodsiz-oddiy-${language}-${width}`);
			await button(page, t.publish).click();
			await expect(page.getByText(t.published)).toBeVisible();
			expect(await codesOn(page)).toEqual([]);
			expect(await overflow(page)).toBe(0);
			expect(JSON.parse(writes()[0].raw)).toEqual({
				name: "Paxta ko‘ylak",
				category: "cat-1",
				unit: "dona",
			});
			expect(products).toMatchObject([
				{ status: "published", variants: [{ sku: "T-1", barcode: null }] },
			]);
			expect(errors).toEqual([]);
		});

		test(`four variants go on sale without codes: ${language} ${width}`, async ({
			page,
		}) => {
			await speak(page, language, width);
			const { products, writes } = await serve(page);
			await openNew(page, language);
			await fill(page, language);
			await sizes(page, language);
			expect(await codesOn(page)).toEqual([]);
			await shot(page, `kodsiz-variantlar-${language}-${width}`);
			await button(page, t.publish).click();
			await expect(page.getByText(t.published)).toBeVisible();
			expect(await codesOn(page)).toEqual([]);
			expect(JSON.parse(writes()[0].raw).variants).toEqual(
				["S", "M", "L", "XL"].map((Size) => ({ options: { Size } })),
			);
			expect(products[0].variants.map(({ sku }) => sku)).toEqual([
				"T-1",
				"T-2",
				"T-3",
				"T-4",
			]);
		});

		test(`a saved product and its copy show no codes: ${language} ${width}`, async ({
			page,
		}) => {
			await speak(page, language, width);
			const barcode = "4780012345678";
			const products = [
				shirt(),
				shirt({ id: "many", variants: black({ barcode }) }),
				shirt({ id: "old", status: "archived" }),
			];
			await serve(page, { products });
			const codes = ["KOY-014", barcode];
			for (const id of ["shirt", "many"]) {
				await page.goto(`${origin}/products/${id}`);
				await expect(nameField(page, language)).toHaveValue("Paxta ko‘ylak");
				expect(await codesOn(page, codes), id).toEqual([]);
			}
			const more = button(page, t.more);
			if (await more.isVisible()) {
				await more.click();
				await page.getByRole("menuitem", { name: t.copy }).click();
			} else await button(page, t.copy).click();
			await expect(page.getByRole("alertdialog")).toBeVisible();
			expect(await codesOn(page, codes)).toEqual([]);
			await shot(page, `kodsiz-nusxa-${language}-${width}`);

			// An archived product has no form.
			await page.goto(`${origin}/products/old`);
			await expect(page.getByRole("main")).toContainText("Paxta ko‘ylak");
			await expect(page.locator("form")).toHaveCount(0);
			expect(await codesOn(page, codes)).toEqual([]);
			await openSettings(page);
			await expect(page.getByRole("main")).toContainText(t.code);
			await expect(page.getByRole("main")).toContainText("KOY-014");
			await expect(page.getByRole("main")).toContainText(barcode);
			await shot(page, `korish-kodlar-${language}-${width}`);
		});

		test(`the opened settings take an own code and a barcode: ${language} ${width}`, async ({
			page,
		}) => {
			await speak(page, language, width);
			const { products } = await serve(page);
			await openNew(page, language);
			await fill(page, language);
			await openSettings(page);
			await expect(field(page, t.code)).toHaveValue("");
			await expect(field(page, t.barcode)).toHaveValue("");
			await shot(page, `sozlamalar-bosh-${language}-${width}`);
			await field(page, t.code).fill("KOY-014");
			await field(page, t.barcode).fill("4780012345678");
			expect(await overflow(page)).toBe(0);
			await button(page, t.save).click();
			await expect
				.poll(() => products[0]?.variants[0])
				.toMatchObject({ sku: "KOY-014", barcode: "4780012345678" });
		});
	}

test("a rename and a repeated save keep the code", async ({ page }) => {
	const { products, writes } = await serve(page);
	await openNew(page);
	await fill(page);
	const save = async () => {
		await button(page, "Qoralama saqlash").click();
		await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	};
	await save();
	await nameField(page, "uz").fill("Boshqa nom");
	await save();
	expect(products).toMatchObject([
		{ name: "Boshqa nom", variants: [{ sku: "T-1" }] },
	]);
	expect(writes().some(({ raw }) => raw.includes("sku"))).toBe(false);
	await openSettings(page);
	await expect(field(page, "Mahsulot kodi")).toHaveValue("T-1");
});

test("a change after a lost answer makes no second product", async ({
	page,
}) => {
	let lose = true;
	const { products, writes } = await serve(page, {
		after: ({ path }) => {
			if (path !== "products" || !lose) return;
			lose = false;
			return "lost";
		},
	});
	await openNew(page);
	await fill(page);
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await nameField(page, "uz").fill("Boshqa nom");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products).toMatchObject([
		{ name: "Boshqa nom", variants: [{ sku: "T-1" }] },
	]);
	const creates = writes().filter(({ path }) => path === "products");
	expect(creates).toHaveLength(2);
	expect(creates[1]).toEqual(creates[0]);
});

test("the settings stay usable at 320 px with long codes", async ({ page }) => {
	await speak(page, "ru", 320);
	const long = "ZAVOD-KOLLEKSIYA-2026-PAXTA-KOYLAK-QORA-XL-0001";
	await serve(page, {
		products: [
			shirt({ variants: black({ barcode: long }) }),
			shirt({
				id: "old",
				status: "archived",
				variants: [variant("old", { sku: long, barcode: long })],
			}),
		],
		permissions: all,
	});
	await page.goto(`${origin}/products/shirt`);
	await expect(nameField(page, "ru")).toHaveValue("Paxta ko‘ylak");
	await openSettings(page);
	await expect(field(page, "Qora XL Код товара")).toHaveValue("KOY-014-QOR-XL");
	expect(await overflow(page)).toBe(0);
	await shot(page, "sozlamalar-variantlar-ru-320");
	await page.goto(`${origin}/products/old`);
	await openSettings(page);
	await expect(page.getByRole("main")).toContainText(long);
	expect(await overflow(page)).toBe(0);
});
