import { expect, test, type Page } from "@playwright/test";
import {
	black,
	button,
	origin,
	serve,
	shirt,
	store,
	variant,
} from "./product-api";

type Options = Parameters<typeof serve>[1];
const nameField = (page: Page) =>
	page.getByRole("textbox", { name: "Nomi", exact: true });
const dialog = (page: Page) => page.getByRole("alertdialog");
const draft = (change = {}) => shirt({ status: "draft", ...change });
async function edit(page: Page, options: Options = {}, width = 390) {
	const server = await serve(page, { products: [shirt()], ...options });
	await page.setViewportSize({ width, height: 844 });
	await page.goto(`${origin}/products`);
	await page.getByRole("link", { name: "Paxta ko‘ylak" }).first().click();
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
	return server;
}
const back = (page: Page) =>
	page.getByRole("main").getByRole("link", { name: "Mahsulotlar" });
/** The item is in a menu on a phone. */
async function choose(page: Page, name: string) {
	const more = button(page, "Boshqa amallar");
	if (!(await more.isVisible())) return button(page, name).click();
	await more.click();
	await page.getByRole("menuitem", { name, exact: true }).click();
}
const focusInside = (page: Page) =>
	dialog(page).evaluate((node) => node.contains(document.activeElement));
/** The focus goes around inside the dialog, and Escape gives it back. */
async function keepsFocus(page: Page, opener: string) {
	await expect.poll(() => focusInside(page)).toBe(true);
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press(i < 4 ? "Tab" : "Shift+Tab");
		await expect.poll(() => focusInside(page)).toBe(true);
	}
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toHaveCount(0);
	await expect(button(page, opener)).toBeFocused();
}

test("without a change nothing asks before leaving", async ({ page }) => {
	const { writes } = await edit(page);
	await nameField(page).fill("Boshqa nom");
	await page.getByRole("switch", { name: "Variantlar" }).check();
	await page.getByRole("switch", { name: "Variantlar" }).uncheck();
	await nameField(page).fill("Paxta ko‘ylak");
	await back(page).click();
	await expect(page).toHaveURL(`${origin}/products`);
	await page.goto(`${origin}/products/new`);
	await back(page).click();
	await expect(page).toHaveURL(`${origin}/products`);
	await expect(dialog(page)).toHaveCount(0);
	expect(writes()).toEqual([]);
});

test("the employee returns to the form and then leaves without a save", async ({
	page,
}) => {
	const { products, writes, errors } = await edit(page);
	await nameField(page).fill("Yangi nom");
	await back(page).click();
	await expect(dialog(page)).toContainText("O‘zgarishlarni saqlab chiqasizmi?");
	await expect(dialog(page)).toContainText(
		"Saqlamasangiz, «Yangi nom» uchun yozganlaringiz yo‘qoladi.",
	);
	await button(page, "Formaga qaytish").click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(page).toHaveURL(`${origin}/products/shirt`);
	await expect(nameField(page)).toHaveValue("Yangi nom");
	await expect(back(page)).toBeFocused();
	// The back button of the browser asks too, and Escape stays.
	await page.goBack();
	await expect.poll(() => focusInside(page)).toBe(true);
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toHaveCount(0);
	await expect(page).toHaveURL(`${origin}/products/shirt`);
	await expect(nameField(page)).toHaveValue("Yangi nom");

	await page.goBack();
	await button(page, "Saqlamay chiqish").click();
	await expect(page).toHaveURL(`${origin}/products`);
	await expect(dialog(page)).toHaveCount(0);
	expect(writes()).toEqual([]);
	expect(products[0].name).toBe("Paxta ko‘ylak");
	expect(errors).toEqual([]);
});

test("the draft is saved before leaving, or its error is shown", async ({
	page,
}) => {
	const { products } = await serve(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/new`);
	await nameField(page).fill("Paxta ko‘ylak");
	await page.getByLabel("Kategoriya").selectOption("cat-1");
	await back(page).click();
	await expect(dialog(page)).toContainText("Qoralamani saqlab chiqasizmi?");
	const save = dialog(page).getByRole("button", { name: "Qoralama saqlash" });
	await save.click();
	// The SKU is missing, so the page stays.
	await expect(dialog(page)).toHaveCount(0);
	await expect(page.getByLabel("SKU")).toBeFocused();
	await expect(page).toHaveURL(`${origin}/products/new`);
	await page.getByLabel("SKU").fill("KOY-014");
	await back(page).click();
	await save.click();
	await expect(page).toHaveURL(`${origin}/products`);
	await expect(dialog(page)).toHaveCount(0);
	expect(products).toMatchObject([{ name: "Paxta ko‘ylak", status: "draft" }]);
});

test("without internet the draft cannot be saved but the form can be left", async ({
	page,
	context,
}) => {
	await edit(page);
	await nameField(page).fill("Yangi nom");
	await context.setOffline(true);
	await back(page).click();
	await expect(dialog(page)).toContainText("Internet yo‘q");
	await expect(
		dialog(page).getByRole("button", { name: "O‘zgarishlarni saqlash" }),
	).toBeDisabled();
	await expect(button(page, "Saqlamay chiqish")).toBeEnabled();
});

test("closing the browser tab warns only about unsaved changes", async ({
	page,
}) => {
	await edit(page);
	const asked: string[] = [];
	page.on("dialog", (box) => {
		asked.push(box.type());
		void box.accept();
	});
	// The browser asks only after an action of the employee.
	await nameField(page).click();
	await page.reload();
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
	expect(asked).toEqual([]);
	await nameField(page).fill("Yangi nom");
	await page.reload();
	await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
	expect(asked).toEqual(["beforeunload"]);
});

test("a change of the store and a sign-out ask too", async ({ page }) => {
	await serve(page, { products: [shirt()] });
	const other = "a1000000-0000-4000-8000-000000000002";
	const sent: string[] = [];
	await page.route("**/api/v1/stores", (route) =>
		route.fulfill({
			json: {
				stores: [store, other].map((store_id, i) => ({
					organization_id: "org",
					store_id,
					name: `Do‘kon ${i + 1}`,
					active: i === 0,
					permissions: ["catalog.read", "catalog.write"],
				})),
			},
		}),
	);
	await page.route(/session\/store|auth\/logout/, (route) => {
		sent.push(new URL(route.request().url()).pathname);
		return route.fulfill({ status: 204 });
	});
	await page.setViewportSize({ width: 1440, height: 844 });
	await page.goto(`${origin}/products/shirt`);
	await nameField(page).fill("Yangi nom");
	const stores = page.getByRole("combobox", { name: "Do‘kon" });
	await stores.selectOption(other);
	await button(page, "Formaga qaytish").click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(stores).toHaveValue(store);
	await button(page, "Hisob").click();
	await button(page, "Chiqish").click();
	await button(page, "Formaga qaytish").click();
	await expect(dialog(page)).toHaveCount(0);
	await button(page, "Bekor qilish").click();
	await expect(nameField(page)).toHaveValue("Yangi nom");
	expect(sent).toEqual([]);
	await button(page, "Hisob").click();
	await button(page, "Chiqish").click();
	await button(page, "Saqlamay chiqish").click();
	await expect(page).toHaveURL(`${origin}/sign-in`);
	expect(sent).toEqual(["/api/v1/auth/logout"]);
});

for (const width of [1440, 390])
	test(`a copy asks for a SKU prefix and opens as a draft at ${width}`, async ({
		page,
	}) => {
		const { products, writes, errors } = await edit(
			page,
			{
				products: [
					shirt({ variants: black() }),
					shirt({
						id: "other",
						name: "Boshqa",
						variants: [variant("other", { sku: "BAND-KOY-014-QOR-M" })],
					}),
				],
			},
			width,
		);
		await choose(page, "Nusxalash");
		await expect(dialog(page)).toContainText("«Paxta ko‘ylak» nusxasini");
		await keepsFocus(page, width === 390 ? "Boshqa amallar" : "Nusxalash");
		await nameField(page).fill("Saqlanmagan nom");
		await choose(page, "Nusxalash");
		await expect(dialog(page)).toContainText("Saqlanmagan o‘zgarishlar");
		const prefix = dialog(page).getByLabel("SKU prefiksi");
		await expect(prefix).toBeFocused();
		await button(page, "Nusxa yaratish").click();
		await expect(prefix).toHaveAccessibleDescription(/Majburiy maydon/);
		await prefix.fill("BAND");
		await expect(prefix).toHaveAccessibleDescription(
			"Yangi SKU: BAND-KOY-014-QOR-L va yana 3 ta",
		);
		await prefix.press("Enter");
		await expect(prefix).toHaveAccessibleDescription(
			/BAND-KOY-014-QOR-M do‘konda bor\. Boshqa prefiks yozing/,
		);
		await expect(prefix).toHaveValue("BAND");
		expect(products).toHaveLength(2);
		// A typed hyphen is not repeated.
		await prefix.fill(" YOZ- ");
		await button(page, "Nusxa yaratish").click();
		await expect(page).toHaveURL(/\/products\/product-\d+$/);
		await expect(dialog(page)).toHaveCount(0);
		await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
		await expect(page.getByRole("main")).toContainText("Qoralama");
		expect(products[2]).toMatchObject({ status: "draft" });
		expect(products[2].variants[0].sku).toBe("YOZ-KOY-014-QOR-S");
		expect(writes().map(({ path, raw, match }) => [path, raw, match])).toEqual([
			["products/shirt/copy", '{"prefix":"BAND-"}', "1"],
			["products/shirt/copy", '{"prefix":"YOZ-"}', "1"],
		]);
		expect(errors).toEqual([]);
	});

test("a copy whose answer was lost is found again", async ({ page }) => {
	let lost = true;
	const { products } = await edit(page, {
		after: ({ path }) => {
			if (!path.endsWith("/copy") || !lost) return;
			lost = false;
			return "lost";
		},
	});
	await choose(page, "Nusxalash");
	await page.getByLabel("SKU prefiksi").fill("YOZ");
	await button(page, "Nusxa yaratish").click();
	await expect(dialog(page)).toContainText("Internet aloqasi uzildi");
	await button(page, "Nusxa yaratish").click();
	await expect(page).toHaveURL(/\/products\/product-\d+$/);
	expect(products).toHaveLength(2);
});

for (const width of [1440, 390])
	test(`an archived product is only shown at ${width}`, async ({ page }) => {
		const { products, writes, errors } = await edit(page, {}, width);
		await choose(page, "Arxivlash");
		await expect(dialog(page)).toContainText(
			"«Paxta ko‘ylak»ni arxivlaysizmi?",
		);
		await expect(dialog(page)).toContainText("Uni arxivdan qaytarib bo‘lmaydi");
		await keepsFocus(page, width === 390 ? "Boshqa amallar" : "Arxivlash");
		expect(writes()).toEqual([]);
		await nameField(page).fill("Saqlanmagan nom");
		await choose(page, "Arxivlash");
		await expect(dialog(page)).toContainText(
			"Saqlanmagan o‘zgarishlar yo‘qoladi",
		);
		await dialog(page).getByRole("button", { name: "Arxivlash" }).click();
		const content = page.getByRole("main");
		await expect(content).toContainText("Mahsulot arxivda.");
		await expect(content).toBeFocused();
		await expect(content.locator("form, input, select")).toHaveCount(0);
		await expect(button(page, "Arxivlash")).toHaveCount(0);
		expect(products[0]).toMatchObject({
			status: "archived",
			name: "Paxta ko‘ylak",
		});
		expect(writes().map(({ raw, match }) => [raw, match])).toEqual([
			['{"status":"archived"}', "1"],
		]);
		await page.reload();
		await expect(content).toContainText("Mahsulot arxivda.");
		await expect(content.locator("form, input, select")).toHaveCount(0);
		await choose(page, "Nusxalash");
		await page.getByLabel("SKU prefiksi").fill("YOZ");
		await button(page, "Nusxa yaratish").click();
		await expect(nameField(page)).toHaveValue("Paxta ko‘ylak");
		expect(products[1].status).toBe("draft");
		expect(errors).toEqual([]);
	});

test("only a draft can be deleted", async ({ page }) => {
	const { products, writes } = await edit(page, {
		products: [draft(), shirt({ id: "live", name: "Sotuvda" })],
	});
	await choose(page, "O‘chirish");
	await expect(dialog(page)).toContainText(
		"«Paxta ko‘ylak» qoralamasini o‘chirasizmi?",
	);
	await keepsFocus(page, "Boshqa amallar");
	expect(writes()).toEqual([]);
	await nameField(page).fill("Saqlanmagan nom");
	await choose(page, "O‘chirish");
	await dialog(page).getByRole("button", { name: "O‘chirish" }).click();
	await expect(page).toHaveURL(`${origin}/products`);
	await expect(dialog(page)).toHaveCount(0);
	expect(products.map(({ id }) => id)).toEqual(["live"]);
	await page.getByRole("link", { name: "Sotuvda" }).click();
	await button(page, "Boshqa amallar").click();
	await expect(page.getByRole("menuitem")).toHaveText([
		"Nusxalash",
		"Arxivlash",
	]);
});

test("a refused delete stays in the dialog", async ({ page }) => {
	await edit(page, {
		products: [draft()],
		before: ({ method }) =>
			method === "DELETE" ? { status: 422, code: "INVALID_INPUT" } : undefined,
	});
	await choose(page, "O‘chirish");
	await dialog(page).getByRole("button", { name: "O‘chirish" }).click();
	await expect(dialog(page).getByRole("alert")).toContainText(
		"Mahsulotda qoldiq yoki buyurtma bor",
	);
	await expect(page).toHaveURL(`${origin}/products/shirt`);
});

test("an action on a changed product opens the conflict", async ({ page }) => {
	const { products } = await edit(page);
	Object.assign(products[0], { version: 5, status: "archived" });
	await choose(page, "Arxivlash");
	await dialog(page).getByRole("button", { name: "Arxivlash" }).click();
	await expect(dialog(page)).toContainText(
		"Mahsulot siz ochgandan keyin o‘zgargan",
	);
	await button(page, "Yangilash").click();
	await expect(page.getByRole("main")).toContainText("Mahsulot arxivda.");
	await expect(dialog(page)).toHaveCount(0);
});

test("a product of this page gets the actions after its first save", async ({
	page,
}) => {
	const { products } = await serve(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${origin}/products/new`);
	await expect(button(page, "Boshqa amallar")).toHaveCount(0);
	await nameField(page).fill("Paxta ko‘ylak");
	await page.getByLabel("Kategoriya").selectOption("cat-1");
	await page.getByLabel("SKU").fill("KOY-014");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	await choose(page, "Arxivlash");
	await dialog(page).getByRole("button", { name: "Arxivlash" }).click();
	await expect(page).toHaveURL(`${origin}/products/product-1`);
	await expect(page.getByRole("main")).toContainText("Mahsulot arxivda.");
	expect(products[0].status).toBe("archived");
});
