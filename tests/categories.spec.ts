import { expect, type Page, test } from "@playwright/test";
import {
	button,
	men,
	origin,
	overflow,
	serve,
	shirt,
	shirts,
} from "./product-api";

const photo = {
	name: "cover.png",
	mimeType: "image/png",
	buffer: Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
		"base64",
	),
};
const write = ["catalog.read", "catalog.write", "media.write"];
async function open(page: Page, width = 1440) {
	await page.setViewportSize({ width, height: 844 });
	await page.goto(origin + "/categories");
	await expect(
		page.getByRole("navigation", { name: "Mahsulotlar" }),
	).toBeVisible();
}
const rows = (page: Page) => page.getByRole("main").getByRole("listitem");

for (const width of [360, 1440])
	test(`the tabs select what the create button adds at ${width}`, async ({
		page,
	}) => {
		const { errors } = await serve(page, { products: [shirt()] });
		await page.setViewportSize({ width, height: 844 });
		await page.goto(origin + "/products");
		const tabs = page.getByRole("navigation", { name: "Mahsulotlar" });
		await expect(
			page.getByRole("link", { name: "Yangi mahsulot" }),
		).toBeVisible();
		await expect(button(page, "Yangi kategoriya")).toHaveCount(0);
		await tabs.getByRole("link", { name: "Kategoriyalar" }).click();
		await expect(page).toHaveURL(origin + "/categories");
		await expect(button(page, "Yangi kategoriya")).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Yangi mahsulot" }),
		).toHaveCount(0);
		await expect(rows(page)).toHaveText(["Erkaklar", "Ko‘ylaklar"]);
		expect(await overflow(page)).toBe(0);
		await tabs.getByRole("link", { name: "Mahsulotlar" }).click();
		await expect(page.getByRole("cell").first()).toContainText("Paxta");
		expect(errors).toEqual([]);
	});

test("a category gets a parent and an image, then changes", async ({
	page,
}) => {
	const { categories, writes } = await serve(page, { permissions: write });
	await open(page, 390);
	await button(page, "Erkaklar: ichiga qo‘shish").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByLabel("Qaysi kategoriya ichida")).toHaveValue(
		"cat-0",
	);
	await button(page, "Kategoriya yaratish").click();
	await expect(dialog).toContainText("Majburiy maydon");
	await dialog.getByLabel("Kategoriya nomi").fill("ko‘ylaklar");
	await button(page, "Kategoriya yaratish").click();
	await expect(dialog).toContainText("shunday nomli kategoriya bor");
	expect(writes()).toEqual([]);
	await dialog.getByLabel("Kategoriya nomi").fill("Shimlar");
	await dialog.locator("input[type=file]").setInputFiles(photo);
	await button(page, "Kategoriya yaratish").click();
	await expect(dialog).toHaveCount(0);
	await expect(button(page, "Erkaklar: ichiga qo‘shish")).toBeFocused();
	expect(categories.at(-1)).toMatchObject({
		name: "Shimlar",
		parent_id: "cat-0",
		media_id: "media-1",
	});
	await expect(rows(page)).toHaveText(["Erkaklar", "Ko‘ylaklar", "Shimlar"]);
	await expect(rows(page).last().locator("img")).toHaveAttribute(
		"src",
		/media-1/,
	);

	await button(page, "Shimlar: tahrirlash").click();
	await dialog.getByLabel("Qaysi kategoriya ichida").selectOption("");
	await button(page, "O‘chirish").click();
	await button(page, "Saqlash").click();
	await expect(dialog).toHaveCount(0);
	expect(JSON.parse(writes().at(-1)?.raw ?? "")).toEqual({
		parent_id: "",
		media_id: "",
	});
	expect(categories.at(-1)).toMatchObject({ parent_id: null, media_id: null });
});

test("a category cannot move into itself", async ({ page }) => {
	await serve(page);
	await open(page);
	await button(page, "Erkaklar: tahrirlash").click();
	await expect(
		page.getByLabel("Qaysi kategoriya ichida").locator("option"),
	).toHaveText(["Asosiy daraja"]);
	// This employee cannot upload images.
	await expect(button(page, "Rasm yuklash")).toHaveCount(0);
});

test("a changed category keeps the typed text", async ({ page }) => {
	const { categories } = await serve(page);
	await open(page);
	await button(page, "Ko‘ylaklar: tahrirlash").click();
	categories[1].version = "9";
	const name = page.getByLabel("Kategoriya nomi");
	await name.fill("Futbolkalar");
	await button(page, "Saqlash").click();
	await expect(page.getByRole("alert")).toContainText("shu orada o‘zgardi");
	await expect(name).toHaveValue("Futbolkalar");
	await expect(async () => {
		await button(page, "Saqlash").click();
		await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 500 });
	}).toPass();
	expect(categories[1].name).toBe("Futbolkalar");
});

test("only an empty category is deleted", async ({ page }) => {
	const { categories } = await serve(page, {
		categories: [men, shirts, { id: "free", name: "Bo‘sh", parent_id: null }],
		products: [shirt()],
	});
	await open(page);
	const dialog = page.getByRole("alertdialog");
	await button(page, "Erkaklar: o‘chirish").click();
	await expect(dialog).toContainText("Ichida boshqa kategoriyalar bor");
	await expect(button(page, "O‘chirish")).toBeDisabled();
	await button(page, "Qaytish").click();
	await button(page, "Ko‘ylaklar: o‘chirish").click();
	await button(page, "O‘chirish").click();
	await expect(dialog.getByRole("alert")).toContainText("mahsulot bor");
	await button(page, "Qaytish").click();
	await button(page, "Bo‘sh: o‘chirish").click();
	await button(page, "O‘chirish").click();
	await expect(dialog).toHaveCount(0);
	await expect(button(page, "Yangi kategoriya")).toBeFocused();
	expect(categories.map(({ id }) => id)).toEqual(["cat-0", "cat-1"]);
});

test("a lost answer does not create a second category", async ({ page }) => {
	let lose = true;
	const { categories } = await serve(page, {
		categories: [],
		after: ({ method, path }) => {
			if (!lose || method !== "POST" || path !== "categories") return;
			lose = false;
			return "lost";
		},
	});
	await open(page);
	await expect(page.getByRole("main")).toContainText("Hali kategoriya yo‘q");
	await button(page, "Yangi kategoriya").click();
	await page.getByLabel("Kategoriya nomi").fill("Ko‘ylaklar");
	await button(page, "Kategoriya yaratish").click();
	await expect(page.getByRole("alert")).toBeVisible();
	await button(page, "Kategoriya yaratish").click();
	await expect(rows(page)).toHaveText(["Ko‘ylaklar"]);
	expect(categories).toHaveLength(1);
});

test("a reader sees the categories without actions", async ({ page }) => {
	await serve(page, { permissions: ["catalog.read"] });
	await open(page);
	await expect(rows(page)).toHaveCount(2);
	await expect(rows(page).getByRole("button")).toHaveCount(0);
	await expect(button(page, "Yangi kategoriya")).toHaveCount(0);
});

test("the product form adds one more category", async ({ page }) => {
	await serve(page);
	await page.goto(origin + "/products/new");
	await button(page, "Kategoriya yaratish").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("Yangi kategoriya");
	await dialog.getByLabel("Kategoriya nomi").fill("Shimlar");
	await dialog.getByLabel("Qaysi kategoriya ichida").selectOption("cat-0");
	await page.keyboard.press("Tab");
	await dialog.getByRole("button", { name: "Kategoriya yaratish" }).click();
	await expect(dialog).toHaveCount(0);
	const category = page.getByLabel("Kategoriya");
	await expect(category).toHaveValue("cat-new");
	await expect(category).toBeFocused();
});
