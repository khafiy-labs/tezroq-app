import { expect, type Page, test } from "@playwright/test";
import { api, main, origin, second, store } from "./product-api";

const two = [main, second];
/** A store with rows that name their warehouse. Records the query of every row request. */
async function open(
	page: Page,
	path: string,
	options: {
		warehouses?: (typeof main)[];
		/** Status of the warehouse list for each request. */
		list?: () => number;
		rows?: () => number;
	} = {},
) {
	const asked: URLSearchParams[] = [];
	await page.route("**/*", (route) => {
		const { pathname, hostname, searchParams } = new URL(route.request().url());
		if (hostname !== "admin.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: { stores: [{ store_id: store, name: "Atlas", active: true }] },
			});
		if (pathname === `${api}inventory/warehouses`)
			return route.fulfill({
				status: options.list?.() ?? 200,
				json: { items: options.warehouses ?? two, next_cursor: "" },
			});
		if (![`${api}inventory`, `${api}inventory/reservations`].includes(pathname))
			return route.fulfill({ json: { items: [], next_cursor: "" } });
		asked.push(searchParams);
		const warehouse = searchParams.get("warehouse_id");
		const cursor = searchParams.get("cursor") ?? "first";
		return route.fulfill({
			status: options.rows?.() ?? 200,
			json: {
				items: [
					{ id: "r", variant_id: `${warehouse}-${cursor}`, status: "active" },
				],
				next_cursor: cursor === "first" ? "more" : "",
			},
		});
	});
	await page.goto(origin + path);
	return { asked, ids: () => asked.map((query) => query.get("warehouse_id")) };
}
const picker = (page: Page) => page.getByRole("combobox", { name: "Ombor" });
const rows = (page: Page) => page.locator("tbody");

for (const [path, link] of [
	["/inventory", "Ombor"],
	["/reservations", "Band qilingan"],
]) {
	test(`${path} from the menu asks for a warehouse and follows the selection`, async ({
		page,
	}) => {
		const { asked, ids } = await open(page, "/menu");
		await page
			.getByRole("main")
			.getByRole("link", { name: "Mahsulotlar", exact: true })
			.click();
		await page
			.getByRole("main")
			.getByRole("link", { name: link, exact: true })
			.click();
		await expect(picker(page)).toHaveValue("");
		await expect(picker(page).locator("option")).toHaveText([
			"Omborni tanlang",
			"Chilonzor › Asosiy ombor",
			"Yunusobod › Zaxira",
		]);
		await expect(page.getByRole("status")).toContainText("Omborni tanlang");
		await expect(page.getByRole("textbox")).toHaveCount(0);
		expect(asked).toEqual([]);

		await picker(page).selectOption(main.id);
		await expect(rows(page)).toContainText("wh-1-first");
		await page.getByRole("button", { name: "Keyingi" }).click();
		await expect(rows(page)).toContainText("wh-1-more");
		// The cursor of the first warehouse must not reach the second one.
		await picker(page).selectOption(second.id);
		await expect(rows(page)).toContainText("wh-2-first");
		await expect(rows(page)).not.toContainText("wh-1");
		expect(ids()).toEqual(["wh-1", "wh-1", "wh-2"]);
		expect(asked[2].has("cursor")).toBe(false);
	});

	test(`${path} opens the warehouse of the link`, async ({ page }) => {
		const { ids } = await open(page, `${path}?warehouse=${second.id}`);
		await expect(picker(page)).toHaveValue(second.id);
		await expect(rows(page)).toContainText("wh-2-first");
		expect(ids()).toEqual(["wh-2"]);
	});

	test(`${path} without a warehouse says so`, async ({ page }) => {
		const { asked } = await open(page, path, { warehouses: [] });
		await expect(page.getByText("Siz uchun ochiq ombor yo‘q")).toBeVisible();
		await expect(picker(page)).toHaveCount(0);
		expect(asked).toEqual([]);
	});

	test(`${path} loads the list again after an error`, async ({ page }) => {
		let status = 500;
		const { asked } = await open(page, path, { list: () => status });
		await expect(page.getByRole("alert")).toContainText(
			"Omborlar ro‘yxati yuklanmadi",
		);
		expect(asked).toEqual([]);
		status = 200;
		await page.getByRole("button", { name: "Qayta urinish" }).click();
		await expect(picker(page)).toBeVisible();
	});
}

test("a link to an unknown warehouse asks for another one", async ({
	page,
}) => {
	const { asked } = await open(page, "/inventory?warehouse=other");
	await expect(picker(page)).toHaveValue("");
	expect(asked).toEqual([]);
});

for (const path of [
	"/inventory",
	"/reservations",
	"/inventory?warehouse=other",
])
	test(`${path} opens the only warehouse without a selection`, async ({
		page,
	}) => {
		const { ids } = await open(page, path, { warehouses: [main] });
		await expect(rows(page)).toContainText("wh-1-first");
		await expect(picker(page)).toHaveCount(0);
		await expect(page.getByRole("main")).not.toContainText("Asosiy ombor");
		expect(ids()).toEqual(["wh-1"]);
	});

test("the selection stays when the rows fail or the list is refused", async ({
	page,
}) => {
	let list = 200;
	let status = 500;
	await open(page, `/inventory?warehouse=${main.id}`, {
		list: () => list,
		rows: () => status,
	});
	await expect(page.getByRole("alert")).toContainText(
		"Ma’lumotlarni yuklab bo‘lmadi",
	);
	await expect(picker(page)).toHaveValue(main.id);
	status = 200;
	await picker(page).selectOption(second.id);
	await expect(rows(page)).toContainText("wh-2-first");
	list = 403;
	await page.reload();
	await expect(page.getByRole("alert")).toContainText("Ruxsat yo‘q");
});
