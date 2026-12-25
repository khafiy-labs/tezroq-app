import { expect, type Page, test } from "@playwright/test";
import { api, codesOn, main, origin, second, store } from "./product-api";

type Row = {
	variant_id: string;
	product_name: string;
	unit: string;
	sku: string;
	combination: string[];
	on_hand: string;
	reserved: string;
};
const shirt: Row = {
	variant_id: "v-1",
	product_name: "Oxford ko‘ylak",
	unit: "dona",
	sku: "OX-M",
	combination: ["O‘lcham", "M", "Rang", "Qora"],
	on_hand: "10.000000",
	reserved: "2.000000",
};
const rice: Row = {
	variant_id: "v-2",
	product_name: "Guruch",
	unit: "kg",
	sku: "GR",
	combination: [],
	on_hand: "0",
	reserved: "0",
};
type Sent = { key: string; body: Record<string, string> };

/** A store whose stock changes like on the server. */
async function open(
	page: Page,
	path = `/inventory?warehouse=${main.id}`,
	options: {
		permissions?: string[];
		/** Runs before a movement. Its answer replaces the normal one. */
		before?: (n: number) => { status: number; code: string } | "lost" | void;
	} = {},
) {
	const rows = [structuredClone(shirt), structuredClone(rice)];
	const asked: URLSearchParams[] = [];
	const sent: Sent[] = [];
	const history: Record<string, string>[] = [];
	const keys = new Set<string>();
	await page.route("**/*", (route) => {
		const { pathname, hostname, searchParams } = new URL(route.request().url());
		if (hostname !== "admin.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: store,
							name: "Atlas",
							active: true,
							permissions: options.permissions ?? [
								"inventory.read",
								"inventory.adjust",
							],
						},
					],
				},
			});
		if (pathname === `${api}inventory/warehouses`)
			return route.fulfill({
				json: { items: [main, second], next_cursor: "" },
			});
		if (pathname === `${api}inventory/movements`) {
			if (route.request().method() === "GET")
				return route.fulfill({
					json: {
						items: history.filter(
							(item) => item.variant_id === searchParams.get("variant_id"),
						),
						next_cursor: "",
					},
				});
			const body = route.request().postDataJSON();
			const key = route.request().headers()["idempotency-key"];
			sent.push({ key, body });
			const answer = options.before?.(sent.length);
			if (answer && answer !== "lost")
				return route.fulfill({
					status: answer.status,
					json: { code: answer.code },
				});
			const row = rows.find((item) => item.variant_id === body.variant_id);
			if (row && !keys.has(key)) {
				keys.add(key);
				const now = Number(row.on_hand);
				const typed = Number(body.quantity);
				const next =
					body.kind === "count"
						? typed
						: now + (body.kind === "issue" ? -typed : typed);
				row.on_hand = String(next);
				history.unshift({
					id: String(history.length),
					variant_id: row.variant_id,
					kind: body.kind,
					hand_delta: (next - now).toFixed(6),
					reserved_delta: "0.000000",
					created_at: "2026-12-23T10:00:00Z",
				});
			}
			return answer === "lost"
				? route.abort("connectionreset")
				: route.fulfill({ status: 201, json: body });
		}
		if (pathname !== `${api}inventory`) return route.fulfill({ json: {} });
		asked.push(searchParams);
		const q = (searchParams.get("q") ?? "").toLowerCase();
		return route.fulfill({
			json: {
				items: rows
					.filter((row) =>
						`${row.product_name} ${row.sku}`.toLowerCase().includes(q),
					)
					.map((row) => ({
						...row,
						available: String(Number(row.on_hand) - Number(row.reserved)),
					})),
				next_cursor: "",
			},
		});
	});
	await page.goto(origin + path);
	return { rows, asked, sent };
}
const line = (page: Page, name: string) =>
	page.locator("tbody tr").filter({ hasText: name });
const dialog = (page: Page) =>
	page.getByRole("dialog", { name: "Qoldiqni o‘zgartirish" });
async function edit(page: Page, name = "Oxford ko‘ylak") {
	await line(page, name)
		.getByRole("button", { name: `${name}`, exact: false })
		.click();
	await expect(dialog(page)).toBeVisible();
}

test("the warehouse lists each product with its variant and unit", async ({
	page,
}) => {
	const { asked } = await open(page);
	await expect(line(page, "Oxford ko‘ylak")).toContainText("Qora M");
	await expect(line(page, "Oxford ko‘ylak")).toContainText("10 dona");
	await expect(line(page, "Oxford ko‘ylak")).toContainText("8 dona");
	await expect(line(page, "Guruch")).toContainText("0 kg");
	expect(asked[0].get("all")).toBe("true");
});

for (const language of ["uz", "ru"])
	for (const width of [1440, 360])
		test(`the warehouse shows no codes and finds a product by its code: ${language} ${width}`, async ({
			page,
		}) => {
			await page.addInitScript(
				(value) => localStorage.setItem("tezroq:lang", value),
				language,
			);
			await page.setViewportSize({ width, height: 844 });
			const { asked } = await open(page);
			await expect(line(page, "Oxford ko‘ylak")).toBeVisible();
			expect(await codesOn(page, ["OX-M"])).toEqual([]);
			await line(page, "Oxford ko‘ylak").getByRole("button").click();
			await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
			await expect(page.getByRole("dialog")).toContainText("Qora M");
			expect(await codesOn(page, ["OX-M"])).toEqual([]);
			await page.keyboard.press("Escape");
			await page.getByRole("searchbox").fill("ox-m");
			await expect(line(page, "Guruch")).toHaveCount(0);
			await expect(line(page, "Oxford ko‘ylak")).toBeVisible();
			expect(asked.at(-1)?.get("q")).toBe("ox-m");
		});

test("a receipt, an issue and a count change the stock", async ({ page }) => {
	const { sent } = await open(page);
	await edit(page);
	const quantity = dialog(page).getByRole("textbox");
	await expect(quantity).toBeFocused();
	await expect(dialog(page)).toContainText("Hali o‘zgarish yo‘q");
	await quantity.fill("5");
	await expect(dialog(page)).toContainText("Saqlangach omborda: 15 dona");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(line(page, "Oxford ko‘ylak")).toContainText("15 dona");
	await expect(line(page, "Oxford ko‘ylak").getByRole("button")).toBeFocused();

	await edit(page);
	await expect(
		dialog(page).getByRole("region", { name: "Oxirgi o‘zgarishlar" }),
	).toContainText("+5 dona");
	await dialog(page).getByText("Chiqim", { exact: true }).click();
	await dialog(page).getByLabel("Nechta chiqdi").fill("3");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(line(page, "Oxford ko‘ylak")).toContainText("12 dona");

	await edit(page);
	await expect(
		dialog(page).getByRole("region", { name: "Oxirgi o‘zgarishlar" }),
	).toContainText("−3 dona");
	await dialog(page).getByText("Sanoq", { exact: true }).click();
	await dialog(page).getByLabel("Sanab chiqilgan miqdor").fill("7");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(line(page, "Oxford ko‘ylak")).toContainText("7 dona");
	expect(sent.map(({ body }) => [body.kind, body.quantity])).toEqual([
		["receipt", "5"],
		["issue", "3"],
		["count", "7"],
	]);
	expect(sent[0].body).toMatchObject({
		warehouse_id: main.id,
		variant_id: shirt.variant_id,
	});
	expect(new Set(sent.map(({ key }) => key)).size).toBe(3);
});

test("a wrong quantity stays in the dialog", async ({ page }) => {
	const { sent } = await open(page);
	await edit(page);
	const quantity = dialog(page).getByRole("textbox");
	const save = dialog(page).getByRole("button", { name: "Saqlash" });
	await save.click();
	await expect(dialog(page)).toContainText("Miqdorni kiriting");
	await quantity.fill("0");
	await save.click();
	await expect(dialog(page)).toContainText("noldan katta");
	await quantity.fill("1,5");
	await save.click();
	await expect(dialog(page)).toContainText("Butun son kiriting");
	await dialog(page).getByText("Chiqim", { exact: true }).click();
	await quantity.fill("9");
	await save.click();
	await expect(dialog(page)).toContainText("Ko‘pi bilan 8 dona");
	await dialog(page).getByText("Sanoq", { exact: true }).click();
	await quantity.fill("1");
	await save.click();
	await expect(dialog(page)).toContainText("Kamida 2 dona");
	await expect(quantity).toBeFocused();
	expect(sent).toEqual([]);
});

test("a product by weight takes its first receipt with a fraction", async ({
	page,
}) => {
	const { sent } = await open(page);
	await edit(page, "Guruch");
	await dialog(page).getByRole("textbox").fill("2,5");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(line(page, "Guruch")).toContainText("2,5 kg");
	expect(sent[0].body.quantity).toBe("2.5");
});

test("a retry after a lost answer counts once", async ({ page }) => {
	const { sent } = await open(page, undefined, {
		before: (n) => (n === 1 ? "lost" : undefined),
	});
	await edit(page);
	await dialog(page).getByRole("textbox").fill("5");
	const save = dialog(page).getByRole("button", { name: "Saqlash" });
	await save.click();
	await expect(dialog(page).getByRole("alert")).toContainText(
		"ikki marta yozilmaydi",
	);
	await save.click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(line(page, "Oxford ko‘ylak")).toContainText("15 dona");
	expect(sent[1]).toEqual(sent[0]);
});

test("a conflict shows the new stock and keeps the typed quantity", async ({
	page,
}) => {
	const state = await open(page, undefined, {
		before: (n) => {
			if (n > 1) return;
			state.rows[0].on_hand = "4";
			return { status: 409, code: "INSUFFICIENT_STOCK" };
		},
	});
	await edit(page);
	await dialog(page).getByText("Chiqim", { exact: true }).click();
	await dialog(page).getByRole("textbox").fill("5");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(dialog(page).getByRole("alert")).toContainText(
		"Qoldiq shu orada o‘zgardi",
	);
	await expect(dialog(page)).toContainText("4 dona");
	await expect(dialog(page).getByRole("textbox")).toHaveValue("5");
	await dialog(page).getByRole("button", { name: "Saqlash" }).click();
	await expect(dialog(page)).toContainText("Ko‘pi bilan 2 dona");
});

test("an employee without the permission reads the stock only", async ({
	page,
}) => {
	await open(page, undefined, { permissions: ["inventory.read"] });
	await expect(line(page, "Oxford ko‘ylak")).toBeVisible();
	await expect(page.locator("tbody").getByRole("button")).toHaveCount(0);
});

test("the server searches the stock, also from the link of a product", async ({
	page,
}) => {
	const { asked } = await open(
		page,
		`/inventory?warehouse=${main.id}&q=Guruch`,
	);
	const search = page.getByRole("searchbox");
	await expect(search).toHaveValue("Guruch");
	await expect(line(page, "Guruch")).toBeVisible();
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await search.fill("ox-m");
	await expect(line(page, "Oxford ko‘ylak")).toBeVisible();
	await search.fill("yo‘q narsa");
	await expect(page.getByRole("status")).toContainText("Natija topilmadi");
	expect(asked.map((query) => query.get("q"))).toEqual([
		"Guruch",
		"ox-m",
		"yo‘q narsa",
	]);
});
