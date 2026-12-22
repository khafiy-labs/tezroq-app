import { expect, test, type Page, type Route } from "@playwright/test";

const origin = "https://admin.test";
const store = "a1000000-0000-4000-8000-000000000001";
const api = `/api/v1/stores/${store}/`;
const all = [
	"catalog.read",
	"catalog.write",
	"inventory.read",
	"inventory.adjust",
];
const shirts = { id: "cat-1", name: "Ko‘ylaklar", parent_id: "cat-0" };
const men = { id: "cat-0", name: "Erkaklar", parent_id: null };
const main = { id: "wh-1", name: "Asosiy ombor", branch_name: "Chilonzor" };
const second = { id: "wh-2", name: "Zaxira", branch_name: "Yunusobod" };

type Product = {
	id: string;
	version: number;
	name: string;
	category_id: string;
	unit: string;
	status: string;
	variant: {
		id: string;
		version: number;
		sku: string;
		barcode: string | null;
		price_minor: string | null;
		extras: object;
	};
};
type Call = {
	method: string;
	path: string;
	raw: string;
	key?: string;
};

/** A small copy of the API rules: unique SKU, If-Match versions and idempotent receipts. */
async function serve(
	page: Page,
	options: {
		permissions?: string[];
		categories?: { id: string; name: string; parent_id: string | null }[];
		warehouses?: object[];
		/** Runs after the change. "lost" drops the answer. */
		after?: (call: Call) => "lost" | undefined | Promise<undefined>;
		/** Runs before the change. A status refuses the request. */
		before?: (call: Call) => { status: number; code: string } | undefined;
	} = {},
) {
	const {
		permissions = all,
		categories = [men, shirts],
		warehouses = [main],
	} = options;
	const products: Product[] = [];
	const receipts = new Map<string, string>();
	const calls: Call[] = [];
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	const fail = (route: Route, status: number, code: string) =>
		route.fulfill({ status, json: { error: { code, fields: [] } } });
	await page.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		if (!url.pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${
					url.pathname.startsWith("/assets/") ? url.pathname : "/index.html"
				}`,
			});
		if (url.pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							organization_id: "org",
							store_id: store,
							name: "Atlas",
							slug: "atlas-chilonzor",
							active: true,
							permissions,
						},
					],
				},
			});
		if (!url.pathname.startsWith(api)) return route.fulfill({ json: {} });
		const path = url.pathname.slice(api.length);
		const method = request.method();
		const raw = request.postData() ?? "";
		const call = {
			method,
			path,
			raw,
			key: request.headers()["idempotency-key"],
		};
		calls.push(call);
		const refusal = options.before?.(call);
		if (refusal) return fail(route, refusal.status, refusal.code);
		const body = raw ? JSON.parse(raw) : {};
		const match = Number(request.headers()["if-match"]);
		const [kind, id] = path.split("/");
		let json: object = {};
		if (method === "GET") {
			if (path === "categories") json = { items: categories, next_cursor: "" };
			else if (path === "inventory/warehouses")
				json = { items: warehouses, next_cursor: "" };
			else if (path === "products")
				json = {
					items: products
						.filter((p) => p.name.includes(url.searchParams.get("q") ?? ""))
						.map(({ variant, ...p }) => ({
							...p,
							price: variant.price_minor && {
								amount_minor: variant.price_minor,
								currency: "UZS",
							},
							price_varies: false,
						})),
					next_cursor: "",
				};
			else if (kind === "products") {
				const found = products.find((p) => p.id === id);
				if (!found) return fail(route, 404, "NOT_FOUND");
				const { variant, version, ...rest } = found;
				json = {
					...rest,
					version: String(version),
					variants: [{ ...variant, version: String(variant.version) }],
				};
			}
			return route.fulfill({ json });
		}
		if (path === "categories") {
			const created = { id: "cat-new", name: body.name, parent_id: null };
			categories.push(created);
			json = { id: created.id };
		} else if (path === "products") {
			if (products.some((p) => p.variant.sku === body.sku))
				return fail(route, 409, "SKU_TAKEN");
			const number = products.length + 1;
			products.push({
				id: `product-${number}`,
				version: 1,
				name: body.name,
				category_id: body.category,
				unit: body.unit,
				status: "draft",
				variant: {
					id: `variant-${number}`,
					version: 1,
					sku: body.sku,
					barcode: body.barcode ?? null,
					price_minor: null,
					extras: {},
				},
			});
			json = { id: `product-${number}` };
		} else if (path === "inventory/movements") {
			const seen = receipts.get(call.key ?? "");
			if (!call.key || (seen !== undefined && seen !== raw))
				return fail(route, 409, "CONFLICT");
			receipts.set(call.key, raw);
			json = body;
		} else {
			const product = products.find((p) => p.id === id || p.variant.id === id);
			if (!product) return fail(route, 404, "NOT_FOUND");
			const target = kind === "products" ? product : product.variant;
			if (match !== target.version) return fail(route, 409, "CONFLICT");
			target.version++;
			if (body.category) product.category_id = body.category;
			for (const key of ["name", "unit", "status"] as const)
				if (body[key]) product[key] = body[key];
			for (const key of ["sku", "barcode", "price_minor", "extras"] as const)
				if (body[key] !== undefined)
					Object.assign(product.variant, { [key]: body[key] });
			json = { id };
		}
		if ((await options.after?.(call)) === "lost") return route.abort();
		return route.fulfill({ status: method === "POST" ? 201 : 200, json });
	});
	const writes = () => calls.filter(({ method }) => method !== "GET");
	return { products, receipts, calls, writes, errors };
}

const field = (page: Page, name: string) =>
	page.getByLabel(name, { exact: true });
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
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
	await page.getByLabel("SKU").fill("KOY-014");
}
const overflow = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

for (const width of [1440, 768, 390])
	test(`the product list at ${width}`, async ({ page }) => {
		const { errors } = await serve(page);
		const row = (id: string, name: string, status: string, price?: string) => ({
			id,
			name,
			status,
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
		await expect(rows.nth(1)).toContainText("E’lon qilingan");
		await expect(rows.nth(1)).toContainText(/189\s000\sso‘m dan/);
		expect(await overflow(page)).toBe(0);
		await button(page, "Keyingi").click();
		await expect(rows).toHaveCount(1);
		await expect(rows).toContainText("Arxivda");
		await button(page, "Oldingi").click();
		await expect(rows).toHaveCount(2);
		await page.getByRole("link", { name: "Yangi mahsulot" }).click();
		await expect(page).toHaveURL(`${origin}/products/new`);
		expect(errors).toEqual([]);
	});

for (const width of [1440, 768, 390])
	test(`a draft needs only the API fields at ${width}`, async ({ page }) => {
		const { products, writes, errors } = await serve(page);
		await open(page, width);
		await expect(button(page, "E’lon qilish")).toBeDisabled();
		await button(page, "Qoralama saqlash").click();
		await expect(page.getByLabel("Nomi")).toBeFocused();
		await expect(page.getByText("Majburiy maydon")).toHaveCount(3);
		expect(writes()).toEqual([]);
		await fillRequired(page);
		await button(page, "Qo‘shimcha qo‘shish").click();
		expect(await overflow(page)).toBe(0);
		if (width === 390) {
			for (const item of await page.locator("button:visible").all()) {
				const box = await item.boundingBox();
				expect(
					box?.height,
					(await item.textContent()) ?? "",
				).toBeGreaterThanOrEqual(44);
			}
			await expect(
				page.getByText("E’lon uchun kerak: Sotuv narxi"),
			).toBeVisible();
		} else
			await expect(
				page.getByRole("heading", { name: "E’lon uchun kerak" }),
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
			sku: "KOY-014",
		});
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
	await expect(page.getByText("Ixtiyoriy. Ombor: Asosiy ombor")).toBeVisible();
	await button(page, "Qo‘shimcha qo‘shish").click();
	await expect(page.getByLabel("Qo‘shimcha nomi")).toBeFocused();
	await page.getByLabel("Qo‘shimcha nomi").fill("Yozuvli bezak");
	await page.getByLabel("Qo‘shimcha narxi").fill("25000");
	await page.getByLabel("Hisoblash").selectOption("Satrga bir marta");
	await button(page, "Qo‘shimcha qo‘shish").click();
	await page.getByLabel("Qo‘shimcha nomi").last().fill("Yong‘oq");
	// The text holds more digits than a JavaScript number.
	await page.getByLabel("Qo‘shimcha narxi").last().fill("90071992547409,93");
	await button(page, "E’lon qilish").click();
	await expect(page.getByText("Mahsulot e’lon qilindi")).toBeVisible();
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
	).toHaveAttribute("href", "/?startapp=atlas-chilonzor_product-1");
	await expect(button(page, "O‘zgarishlarni saqlash")).toBeDisabled();
	expect(await overflow(page)).toBe(0);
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
	for (let i = 1; i <= 4; i++) {
		await button(page, "E’lon qilish").click();
		await expect(page.getByRole("alert")).toContainText("Internet aloqasi");
		expect(lost.size).toBe(i);
	}
	await button(page, "E’lon qilish").click();
	await expect(page.getByText("Mahsulot e’lon qilindi")).toBeVisible();
	expect(products).toHaveLength(1);
	expect(products[0]).toMatchObject({
		status: "published",
		variant: { price_minor: "18900000" },
	});
	expect(receipts.size).toBe(1);
	expect(writes().filter(({ path }) => path === "products")).toHaveLength(1);
});

test("a taken SKU is shown on its field", async ({ page }) => {
	const { products } = await serve(page, {
		before: ({ method, path, raw }) =>
			method === "POST" && path === "products" && raw.includes("KOY-014")
				? { status: 409, code: "SKU_TAKEN" }
				: undefined,
	});
	await open(page);
	await fillRequired(page);
	await button(page, "Qoralama saqlash").click();
	const sku = page.getByLabel("SKU");
	await expect(sku).toBeFocused();
	await expect(sku).toHaveAccessibleDescription(/Bu SKU do‘konda bor/);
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
	await next(page.getByLabel("Birlik"));
	await next(button(page, "dona"));
	await next(button(page, "kg"));
	await keys.press("Space");
	await next(button(page, "litr"));
	await next(button(page, "metr"));
	await next(page.getByLabel("SKU"));
	await keys.type("TORT-003");
	await next(page.getByLabel("Shtrix-kod"));
	await keys.type("4780012345678");
	// A scanner types Enter. It must not save the form.
	await keys.press("Enter");
	await next(page.getByLabel("Sotuv narxi"));
	await keys.type("140000");
	await next(page.getByLabel("Boshlang‘ich qoldiq"));
	await keys.type("3,5");
	await next(page.getByLabel("Ombor"));
	await keys.type("Chilonzor");
	await next(button(page, "Qo‘shimcha qo‘shish"));
	await keys.press("Enter");
	await expect(page.getByLabel("Qo‘shimcha nomi")).toBeFocused();
	await keys.type("Yong‘oq");
	await next(page.getByLabel("Qo‘shimcha narxi"));
	await keys.type("12000");
	await next(page.getByLabel("Hisoblash"));
	await next(page.getByRole("button", { name: /olib tashlash/ }));
	await next(button(page, "Qo‘shimcha qo‘shish"));
	await next(button(page, "Qoralama saqlash"));
	await next(button(page, "E’lon qilish"));
	await keys.press("Enter");
	await expect(page.getByText("Mahsulot e’lon qilindi")).toBeVisible();
	expect(products).toMatchObject([
		{
			name: "Medovik",
			unit: "kg",
			status: "published",
			variant: {
				sku: "TORT-003",
				barcode: "4780012345678",
				price_minor: "14000000",
				extras: { "Yong‘oq": { Minor: 1200000, OncePerLine: false } },
			},
		},
	]);
	expect(products[0].category_id).not.toBe("");
});

test("a language change keeps the form and the unit code", async ({ page }) => {
	const { products } = await serve(page);
	await open(page);
	await fillRequired(page);
	await page.getByRole("combobox", { name: "Til" }).selectOption("ru");
	await expect(field(page, "Название*")).toHaveValue("Paxta ko‘ylak");
	await expect(field(page, "Единица измерения*")).toHaveValue("штука");
	await expect(page.getByText("За 1 штука")).toBeVisible();
	await page.getByLabel("Единица измерения").fill("кг");
	await button(page, "Сохранить черновик").click();
	await expect(page.getByText("Черновик сохранён")).toBeVisible();
	expect(products[0].unit).toBe("kg");
	await page.getByLabel("Единица измерения").fill("большая коробка");
	await button(page, "Сохранить черновик").click();
	await expect.poll(() => products[0].unit).toBe("большая коробка");
});
