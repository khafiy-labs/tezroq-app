import { expect, test, type Page } from "@playwright/test";
import { mockTelegram } from "./telegram-mock";
import {
	all,
	button,
	field,
	origin,
	overflow,
	serve,
	shirt,
} from "./product-api";

const cotton = { name: "Material", value: "100% paxta" };
const brand = { name: "Brend", value: "Atlas" };
const text = "Yengil ko‘ylak.\nYozda kiyishga qulay.";

async function edit(page: Page, change = {}, options = {}) {
	const server = await serve(page, { products: [shirt(change)], ...options });
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	return server;
}
/** The label has the text of the field inside, so the role finds it. */
const description = (page: Page) =>
	page.getByRole("textbox", { name: "Tavsif", exact: true });
const snap = (page: Page, name: string) =>
	page.screenshot({
		path: test.info().outputPath(`${name}.png`),
		fullPage: true,
	});

for (const width of [1440, 360])
	test(`a new product gets a description and characteristics at ${width}`, async ({
		page,
	}) => {
		const { products, writes, errors } = await serve(page);
		await page.setViewportSize({ width, height: 844 });
		await page.goto(`${origin}/products/new`);
		await page.getByLabel("Nomi").fill("Paxta ko‘ylak");
		await page.getByLabel("Kategoriya").selectOption("cat-1");
		await page.getByLabel("SKU").fill("KOY-014");
		await description(page).fill(` ${text}\n`);
		for (const [at, item] of [cotton, brand].entries()) {
			await button(page, "Xususiyat qo‘shish").click();
			await expect(field(page, "Xususiyat").nth(at)).toBeFocused();
			await field(page, "Xususiyat").nth(at).fill(` ${item.name} `);
			await field(page, "Qiymati").nth(at).fill(item.value);
		}
		// An empty row is not saved and is not an error.
		await button(page, "Xususiyat qo‘shish").click();
		expect(await overflow(page)).toBeLessThanOrEqual(0);
		await snap(page, `form-${width}`);
		await button(page, "Qoralama saqlash").click();
		await expect(page.getByText(/^Qoralama saqlandi/)).toBeVisible();
		expect(JSON.parse(writes()[0].raw)).toMatchObject({
			description: text,
			characteristics: [cotton, brand],
		});
		expect(products[0].characteristics).toEqual([cotton, brand]);
		expect(errors).toEqual([]);
	});

test("a saved product sends only the changed text", async ({ page }) => {
	const { writes, products } = await edit(page, {
		description: text,
		characteristics: [cotton, brand],
	});
	const save = button(page, "O‘zgarishlarni saqlash");
	await expect(description(page)).toHaveValue(text);
	await expect(field(page, "Xususiyat")).toHaveCount(2);
	await expect(save).toBeDisabled();

	await field(page, "Qiymati").first().fill("");
	await save.click();
	await expect(field(page, "Qiymati").first()).toBeFocused();
	await expect(page.getByText("Majburiy maydon")).toBeVisible();
	expect(writes()).toEqual([]);

	await button(page, "Xususiyat qatorini o‘chirish: Material").click();
	await expect(button(page, "Xususiyat qo‘shish")).toBeFocused();
	await save.click();
	await expect(page.getByText("O‘zgarishlar saqlandi")).toBeVisible();
	await description(page).fill("");
	await save.click();
	await expect.poll(() => writes().length).toBe(2);
	await expect(save).toBeDisabled();
	expect(writes().map(({ raw }) => JSON.parse(raw))).toEqual([
		{ characteristics: [brand] },
		{ description: "" },
	]);
	expect(products[0].name).toBe("Paxta ko‘ylak");
});

test("a conflict keeps the typed description and takes the new list", async ({
	page,
}) => {
	const { products } = await edit(page, { characteristics: [cotton] });
	await description(page).fill("Mening matnim");
	Object.assign(products[0], {
		version: 7,
		description: "Uning matni",
		characteristics: [brand],
	});
	await button(page, "O‘zgarishlarni saqlash").click();
	await button(page, "Yangilash").click();
	await expect(description(page)).toHaveValue("Mening matnim");
	await expect(field(page, "Xususiyat")).toHaveValue("Brend");
	const differences = page
		.getByRole("list", { name: "Yangi versiya olindi" })
		.getByRole("listitem");
	await expect(differences).toHaveCount(2);
	await expect(differences.nth(0)).toContainText("Serverda: Uning matni");
	await expect(differences.nth(1)).toContainText("Serverda: Brend: Atlas");
});

test("an employee without the write permission reads the text", async ({
	page,
}) => {
	await edit(
		page,
		{ description: text, characteristics: [cotton] },
		{ permissions: all.filter((name) => name !== "catalog.write") },
	);
	await expect(
		page.getByRole("heading", { name: "Tavsif va xususiyatlar" }),
	).toBeVisible();
	await expect(page.getByText(text)).toBeVisible();
	await expect(page.getByText(cotton.value)).toBeVisible();
	await expect(page.getByRole("textbox")).toHaveCount(0);
});

const id = "11111111-2222-3333-4444-555555555555";
for (const [theme, width] of [
	["light", 390],
	["dark", 390],
	["light", 1280],
] as const)
	test(`the buyer reads the text: ${theme} ${width}`, async ({ page }) => {
		let filled = true;
		await page.setViewportSize({ width, height: 900 });
		await page.route("**/*", (route) => {
			const { pathname } = new URL(route.request().url());
			if (pathname.includes("/products/"))
				return route.fulfill({
					json: {
						id,
						name: "Paxta ko‘ylak",
						image_urls: [],
						variants: [
							{ id: "v", combination: ["size", "XL"], price_minor: "24900000" },
						],
						...(filled && {
							description: `${text}\n${"a".repeat(80)}`,
							characteristics: [
								cotton,
								brand,
								{ name: "Ishlab chiqarilgan mamlakat", value: "O‘zbekiston" },
							],
						}),
					},
				});
			if (pathname.startsWith("/api/"))
				return route.fulfill({ json: { name: "Atlas", items: [] } });
			return route.fulfill({
				path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		});
		await page.addInitScript(mockTelegram, { scheme: theme });
		await page.goto(`${origin}/?startapp=atlas_${id}`);
		const about = page.getByRole("heading", { name: "Tavsif" });
		await expect(about).toBeVisible();
		await expect(page.getByText(/Yozda kiyishga qulay/)).toHaveCSS(
			"white-space",
			"pre-line",
		);
		await expect(page.getByRole("term")).toHaveText([
			"Material",
			"Brend",
			"Ishlab chiqarilgan mamlakat",
		]);
		expect(await overflow(page)).toBeLessThanOrEqual(0);
		await snap(page, `buyer-${theme}-${width}`);

		filled = false;
		await page.reload();
		await expect(page.getByText("XL")).toBeVisible();
		await expect(about).toHaveCount(0);
		await expect(
			page.getByRole("heading", { name: "Xususiyatlar" }),
		).toHaveCount(0);
	});
