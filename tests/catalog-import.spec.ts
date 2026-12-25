import { expect, test } from "@playwright/test";
import { origin, overflow, serve, shirt } from "./product-api";

const file = {
	name: "products.csv",
	mimeType: "text/csv",
	buffer: Buffer.from(
		"group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2\nshirt,Paxta,dona,A,,50000,5,Rang,Oq,,",
	),
};
for (const width of [360, 1440]) {
	test(`catalog import preview and explicit commit ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await serve(page, { products: [shirt()] });
		const requests: string[] = [];
		await page.route("**/catalog-import/**", async (route) => {
			const req = route.request(),
				url = new URL(req.url());
			requests.push(url.pathname.split("/").at(-1) ?? "");
			expect(req.postDataBuffer()).toEqual(file.buffer);
			expect(url.searchParams.get("category")).toBe("cat-1");
			expect(url.searchParams.get("warehouse")).toBe("wh-1");
			if (url.pathname.endsWith("preview")) {
				return route.fulfill({
					json: {
						rows: [
							{
								line: 2,
								sku: "A",
								name: "Paxta",
								price_minor: "5000000",
								stock: "5",
								options: { Rang: "Oq" },
							},
						],
						current: [{}],
						issues: [],
						token: "one-preview",
					},
				});
			}
			expect(url.searchParams.get("token")).toBe("one-preview");
			return route.fulfill({ json: { rows: 1, mode: "create" } });
		});
		await page.goto(`${origin}/products`);
		await page.getByRole("button", { name: "Import", exact: true }).click();
		const dialog = page.getByRole("dialog", { name: "Excel importi" });
		await expect(dialog).toBeVisible();
		await dialog.getByLabel("Kategoriya").selectOption("cat-1");
		await dialog.getByLabel("Ombor (qoldiq bo‘lsa)").selectOption("wh-1");
		await dialog.locator("input[type=file]").setInputFiles(file);
		await expect(
			dialog.getByRole("button", { name: "Tasdiqlab saqlash" }),
		).toBeDisabled();
		await dialog
			.getByRole("button", { name: "Tekshirish", exact: true })
			.click();
		await expect(
			dialog.getByText("Paxta", { exact: false }).first(),
		).toBeVisible();
		expect(requests).toEqual(["preview"]);
		await dialog.getByRole("button", { name: "Tasdiqlab saqlash" }).click();
		await expect(dialog.getByText("1 qator saqlandi.")).toBeVisible();
		expect(requests).toEqual(["preview", "commit"]);
		expect(await overflow(page)).toBe(0);
	});
}

test("invalid preview cannot be committed and read-only staff see no import", async ({
	page,
}) => {
	await serve(page, { products: [shirt()] });
	await page.route("**/catalog-import/**", (route) =>
		route.fulfill({
			json: {
				rows: [],
				current: [],
				issues: [{ line: 2, code: "SKU_EXISTS" }],
			},
		}),
	);
	await page.goto(`${origin}/products`);
	await page.getByRole("button", { name: "Import", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Kategoriya").selectOption("cat-1");
	await dialog.locator("input[type=file]").setInputFiles(file);
	await dialog.getByRole("button", { name: "Tekshirish", exact: true }).click();
	await expect(
		dialog.getByText(/Bu kodli mahsulot do‘konda bor/),
	).toBeVisible();
	await expect(
		dialog.getByRole("button", { name: "Tasdiqlab saqlash" }),
	).toBeDisabled();
});
test("the plan limit keeps the checked rows of an import", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await serve(page, { products: [shirt()] });
	const plan = {
		metric: "import_rows",
		used: 15,
		limit: 20,
		reset_at: "2026-12-31T19:00:00Z",
		allowed_action: "request_plan",
	};
	let commits = 0;
	await page.route("**/catalog-import/**", (route) => {
		if (route.request().url().includes("/preview"))
			return route.fulfill({
				json: {
					rows: [{ line: 2, sku: "A", name: "Paxta", price_minor: "5000000" }],
					current: [{}],
					issues: [],
					token: "one",
				},
			});
		commits++;
		return route.fulfill({
			status: 409,
			json: { error: { code: "LIMIT_REACHED" }, plan },
		});
	});
	await page.goto(`${origin}/products`);
	await page.getByRole("button", { name: "Import", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Kategoriya").selectOption("cat-1");
	await dialog.locator("input[type=file]").setInputFiles(file);
	await dialog.getByRole("button", { name: "Tekshirish", exact: true }).click();
	const commit = dialog.getByRole("button", { name: "Tasdiqlab saqlash" });
	await commit.click();
	await expect(dialog.getByRole("alert")).toContainText(
		"Import qatorlari, oyiga: tarif limiti yetmaydi (15 / 20). Limit 01.01.2027 kuni yangilanadi.",
	);
	await expect(
		dialog.getByRole("link", { name: "Tariflarni ko‘rish" }),
	).toHaveAttribute("target", "_blank");
	await expect(dialog.getByText("2. Paxta")).toBeVisible();
	await expect(commit).toBeDisabled();
	expect(commits).toBe(1);
	expect(await overflow(page)).toBe(0);
});
test("read-only staff cannot import", async ({ page }) => {
	await serve(page, { products: [shirt()], permissions: ["catalog.read"] });
	await page.goto(`${origin}/products`);
	await expect(
		page.getByRole("link", { name: "Paxta ko‘ylak", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Import", exact: true }),
	).toHaveCount(0);
});

test("update preview shows before and after, failed commit requires a new review", async ({
	page,
}) => {
	await serve(page, { products: [shirt()] });
	let previews = 0,
		commits = 0;
	await page.route("**/catalog-import/**", (route) => {
		const url = new URL(route.request().url());
		expect(url.searchParams.get("mode")).toBe("update");
		if (url.pathname.endsWith("preview")) {
			previews++;
			return route.fulfill({
				json: {
					rows: [
						{ line: 2, sku: "SHIRT-S", price_minor: "6000000", stock: "7" },
					],
					issues: [],
					current: [
						{
							current_price_minor: "5000000",
							current_stock: "5.000000",
							reserved: "2.000000",
						},
					],
					token: "versioned",
				},
			});
		}
		commits++;
		return route.fulfill({
			status: 409,
			json: { error: { code: "IMPORT_CHANGED" } },
		});
	});
	await page.goto(`${origin}/products`);
	await page.getByRole("button", { name: "Import", exact: true }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Rejim").selectOption("update");
	await dialog.getByLabel("Ombor (qoldiq bo‘lsa)").selectOption("wh-1");
	await dialog.locator("input[type=file]").setInputFiles({
		name: "update.csv",
		mimeType: "text/csv",
		buffer: Buffer.from("sku,price,stock\nSHIRT-S,60000,7"),
	});
	await dialog.getByRole("button", { name: "Tekshirish", exact: true }).click();
	await expect(dialog.getByText(/5\.000000.*→.*7/)).toBeVisible();
	await dialog.getByRole("button", { name: "Tasdiqlab saqlash" }).click();
	await expect(dialog.getByRole("alert")).toContainText("Qayta tekshiring");
	await expect(
		dialog.getByRole("button", { name: "Tasdiqlab saqlash" }),
	).toBeDisabled();
	expect([previews, commits]).toEqual([1, 1]);
});
