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
	images: { id: string; media_id: string; version: string }[];
	variants: {
		id: string;
		version: number;
		sku: string;
		barcode: string | null;
		price_minor: string | null;
		combination: string[];
		extras: object;
	}[];
};
type Call = {
	method: string;
	path: string;
	raw: string;
	key?: string;
};

/** A small copy of the API rules: unique SKU, If-Match versions, idempotent receipts and uploads. */
async function serve(
	page: Page,
	options: {
		permissions?: string[];
		categories?: { id: string; name: string; parent_id: string | null }[];
		warehouses?: object[];
		/** Runs after the change. "lost" drops the answer. */
		after?: (call: Call) => "lost" | undefined | Promise<undefined>;
		/** Runs before the change. A status refuses the request. */
		before?: (
			call: Call,
		) => { status: number; code: string; sku?: string } | undefined;
	} = {},
) {
	const {
		permissions = all,
		categories = [men, shirts],
		warehouses = [main],
	} = options;
	const products: Product[] = [];
	const receipts = new Map<string, string>();
	/** Reserved media, and true after the upload. */
	const media = new Map<string, boolean>();
	let next = 0;
	const variant = (
		body: { sku: string; barcode?: string; options?: Record<string, string> },
		more = {},
	) => ({
		id: `variant-${++next}`,
		version: 1,
		sku: body.sku,
		barcode: body.barcode ?? null,
		price_minor: null,
		combination: Object.entries(body.options ?? {})
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.flat(),
		extras: {},
		...more,
	});
	const taken = (sku: string) =>
		products.some((p) => p.variants.some((v) => v.sku === sku));
	const calls: Call[] = [];
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	const fail = (route: Route, status: number, code: string, sku = "") =>
		route.fulfill({
			status,
			json: {
				error: { code, fields: sku ? [{ path: "sku", value: sku }] : [] },
			},
		});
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
		if (refusal) return fail(route, refusal.status, refusal.code, refusal.sku);
		const [kind, id] = path.split("/");
		if (kind === "media") {
			if (path === "media/uploads") {
				const created = `media-${media.size + 1}`;
				media.set(created, false);
				if ((await options.after?.(call)) === "lost") return route.abort();
				return route.fulfill({ status: 201, json: { id: created } });
			}
			if (!media.has(id)) return fail(route, 404, "NOT_FOUND");
			if (method === "GET")
				return media.get(id)
					? route.fulfill({ json: { id } })
					: fail(route, 404, "NOT_FOUND");
			if (media.get(id)) return fail(route, 409, "ALREADY_COMPLETE");
			media.set(id, true);
			if ((await options.after?.(call)) === "lost") return route.abort();
			return route.fulfill({ json: { id, url: "", preview_url: "" } });
		}
		const body = raw ? JSON.parse(raw) : {};
		const match = Number(request.headers()["if-match"]);
		let json: object = {};
		if (method === "GET") {
			if (path === "categories") json = { items: categories, next_cursor: "" };
			else if (path === "inventory/warehouses")
				json = { items: warehouses, next_cursor: "" };
			else if (path === "products")
				json = {
					items: products
						.filter((p) => p.name.includes(url.searchParams.get("q") ?? ""))
						.map(({ id, name, unit, status }) => ({ id, name, unit, status })),
					next_cursor: "",
				};
			else if (kind === "products") {
				const found = products.find((p) => p.id === id);
				if (!found) return fail(route, 404, "NOT_FOUND");
				const { variants, images, version, ...rest } = found;
				json = {
					...rest,
					version: String(version),
					product_images: images,
					variants: variants.length
						? variants.map((v) => ({ ...v, version: String(v.version) }))
						: null,
				};
			}
			return route.fulfill({ json });
		}
		if (path === "categories") {
			const created = { id: "cat-new", name: body.name, parent_id: null };
			categories.push(created);
			json = { id: created.id };
		} else if (path === "products") {
			const wanted: { sku: string }[] = body.variants ?? [body];
			for (const { sku } of wanted)
				if (taken(sku)) return fail(route, 409, "SKU_TAKEN", sku);
			const number = products.length + 1;
			products.push({
				id: `product-${number}`,
				version: 1,
				name: body.name,
				category_id: body.category,
				unit: body.unit,
				status: "draft",
				images: (body.images ?? []).map((media_id: string) => ({
					id: `link-${media_id}`,
					media_id,
					version: "1",
				})),
				variants: wanted.map((item) => variant(item)),
			});
			json = { id: `product-${number}` };
		} else if (path === "inventory/movements") {
			const seen = receipts.get(call.key ?? "");
			if (!call.key || (seen !== undefined && seen !== raw))
				return fail(route, 409, "CONFLICT");
			receipts.set(call.key, raw);
			json = body;
		} else if (path === "images" || path === "variants") {
			const product = products.find((p) => p.id === body.product_id);
			if (!product) return fail(route, 404, "NOT_FOUND");
			if (path === "images") {
				const { media_id } = body;
				product.images.push({ id: `link-${media_id}`, media_id, version: "1" });
			} else {
				if (taken(body.sku)) return fail(route, 409, "SKU_TAKEN", body.sku);
				const { price_minor = null, extras } = body;
				product.variants.push(variant(body, { price_minor, extras }));
				json = { id: product.variants.at(-1)?.id };
			}
		} else if (kind === "images") {
			for (const product of products)
				product.images = product.images.filter((image) => image.id !== id);
		} else {
			const product = products.find(
				(p) => p.id === id || p.variants.some((v) => v.id === id),
			);
			const found = product?.variants.find((v) => v.id === id);
			const target = found ?? product;
			if (!product || !target) return fail(route, 404, "NOT_FOUND");
			if (match !== target.version) return fail(route, 409, "CONFLICT");
			if (method === "DELETE") {
				product.variants = product.variants.filter((v) => v !== found);
				return route.fulfill({ json: { id } });
			}
			if (body.sku && body.sku !== found?.sku && taken(body.sku))
				return fail(route, 409, "SKU_TAKEN", body.sku);
			target.version++;
			if (body.category) product.category_id = body.category;
			for (const key of ["name", "unit", "status"] as const)
				if (body[key]) product[key] = body[key];
			for (const key of ["sku", "barcode", "price_minor", "extras"] as const)
				if (found && body[key] !== undefined)
					Object.assign(found, { [key]: body[key] });
			json = { id };
		}
		if ((await options.after?.(call)) === "lost") return route.abort();
		return route.fulfill({ status: method === "POST" ? 201 : 200, json });
	});
	const writes = () => calls.filter(({ method }) => method !== "GET");
	return { products, receipts, media, calls, writes, errors };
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
		variants: [{ price_minor: "18900000" }],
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
	await next(page.getByRole("switch", { name: "Variantlar" }));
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

const shots = process.env.SCREENSHOTS;
/** Screenshots go to Linear, so a normal run does not make them. */
async function shot(page: Page, name: string) {
	if (!shots) return;
	// The sticky panel must not cover the middle of a full page.
	const height = await page.evaluate(() => document.body.scrollHeight);
	const size = page.viewportSize();
	await page.setViewportSize({ width: size?.width ?? 1440, height });
	await page.screenshot({ path: `${shots}/${name}.png` });
	if (size) await page.setViewportSize(size);
}
const variantSwitch = (page: Page) =>
	page.getByRole("switch", { name: "Variantlar" });
/** Adds the values of the attribute with this position. */
async function addValues(page: Page, at: number, name: string, values: string) {
	const label = page.getByLabel("Xususiyat nomi").nth(at);
	await label.fill(name);
	await button(page, `${name}: qiymat qo‘shish`).click();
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
			page.getByRole("button", { name: new RegExp(`^${name} KOY`) });
		// Narrow cards hide the fields until the row opens.
		const wide = await field(page, "Qora XL Narx, so‘m").isVisible();
		expect(wide).toBe(width === 1440);
		if (!wide) {
			await row("Qora S").click();
			await row("Qora XL").click();
		}
		await field(page, "Qora XL Narx, so‘m").fill("199000");
		await field(page, "Qora XL SKU").fill("MAXSUS-XL");
		await field(page, "Qora S Shtrix-kod").fill("4780012345678");
		await field(page, "Qora S Qoldiq, dona").fill("6");
		// A change of the shared values keeps the edits.
		await page.getByLabel("Umumiy narx").fill("179000");
		await page.getByLabel("SKU boshlanishi").fill("KOY-015");
		await page.getByLabel("Nomi", { exact: false }).first().focus();
		await expect(field(page, "Qora S SKU")).toHaveValue("KOY-015-QOR-S");
		await expect(field(page, "Qora XL SKU")).toHaveValue("MAXSUS-XL");
		await expect(field(page, "Qora XL Narx, so‘m")).toHaveValue(/^199\s000$/);
		await expect(field(page, "Qora S Narx, so‘m")).toHaveValue(/^179\s000$/);
		expect(await overflow(page)).toBe(0);
		if (width === 390)
			for (const item of await page.locator("button:visible").all()) {
				const box = await item.boundingBox();
				expect(
					box?.height,
					(await item.textContent()) ?? "",
				).toBeGreaterThanOrEqual(44);
			}
		await shot(page, `variantlar-2-xususiyat-${width}`);
		await button(page, "E’lon qilish").click();
		await expect(page.getByText("Mahsulot e’lon qilindi")).toBeVisible();

		const sent = JSON.parse(writes()[0].raw).variants;
		expect(sent).toHaveLength(10);
		expect(sent[0]).toEqual({
			sku: "KOY-015-QOR-S",
			barcode: "4780012345678",
			options: { Rang: "Qora", "O‘lcham": "S" },
		});
		const names = sent.map(({ options }: { options: object }) =>
			Object.values(options).join(" "),
		);
		expect(names).not.toContain("Oq XL");
		expect(names).not.toContain("Ko‘k S");
		expect(
			Object.fromEntries(
				products[0].variants.map((v) => [v.sku, v.price_minor]),
			),
		).toEqual({
			"KOY-015-QOR-S": "17900000",
			"KOY-015-QOR-M": "17900000",
			"KOY-015-QOR-L": "17900000",
			"MAXSUS-XL": "19900000",
			"KOY-015-OQ-S": "17900000",
			"KOY-015-OQ-M": "17900000",
			"KOY-015-OQ-L": "17900000",
			"KOY-015-KOK-M": "17900000",
			"KOY-015-KOK-L": "17900000",
			"KOY-015-KOK-XL": "17900000",
		});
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
		sku: "KOY-014-QOR-S-KAL",
		combination: ["O‘lcham", "S", "Rang", "Qora", "Yeng", "Kalta yeng"],
	});
});

test("a repeated SKU in the form stops the save", async ({ page }) => {
	const { products, writes } = await serve(page);
	await open(page, 390);
	await shirts12(page);
	await page.getByRole("button", { name: /^Qora M KOY/ }).click();
	await field(page, "Qora M SKU").fill("KOY-014-QOR-S");
	// The error shows before a save, also on the closed row.
	await expect(
		page.getByText("Bu SKU formada takrorlangan").filter({ visible: true }),
	).toHaveCount(1);
	await expect(
		page.getByRole("button", { name: /^Qora S KOY.*Xato bor/ }),
	).toBeVisible();
	await button(page, "Qoralama saqlash").click();
	await expect(field(page, "Qora S SKU")).toBeFocused();
	expect(writes()).toEqual([]);
	await shot(page, "variantlar-takror-sku-390");
	// An empty field takes the generated SKU again.
	await field(page, "Qora M SKU").fill("");
	await field(page, "Qora M SKU").blur();
	await expect(field(page, "Qora M SKU")).toHaveValue("KOY-014-QOR-M");
	await button(page, "Qoralama saqlash").click();
	await expect(page.getByText("Qoralama saqlandi")).toBeVisible();
	expect(products[0].variants).toHaveLength(10);
});

test("a SKU that the store has is shown on its variant", async ({ page }) => {
	let refuse = true;
	const { products } = await serve(page, {
		before: ({ method, path }) =>
			refuse && method === "POST" && path === "products"
				? { status: 409, code: "SKU_TAKEN", sku: "KOY-014-OQ-M" }
				: undefined,
	});
	await open(page, 390);
	await shirts12(page);
	await button(page, "Qoralama saqlash").click();
	const sku = field(page, "Oq M SKU");
	await expect(sku).toBeFocused();
	await expect(sku).toHaveAccessibleDescription(/Bu SKU do‘konda bor/);
	refuse = false;
	await sku.fill("KOY-014-OQ-M2");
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
	await expect(button(page, "Rang: qiymat qo‘shish")).toBeFocused();
	await expect(page.getByText("Kamida bitta qiymat qo‘shing")).toBeVisible();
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
	await expect(page.getByText("Kamida bitta variantni yoqing")).toBeVisible();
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
	await button(page, "Rang: qiymat qo‘shish").click();
	await page.keyboard.type("Ko‘k,");
	await page.keyboard.press("Escape");
	await save();
	expect(products[0].variants).toMatchObject([
		{ id: white.id, sku: "KOY-014-OQ", price_minor: "100000" },
		{
			sku: "KOY-014-KOK",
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
		{ sku: "KOY-014", price_minor: "100000", combination: [] },
	]);
});

const uploader = [...all, "media.write"];
const pixel = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOo2TwJAANwAcKl8EurAAAAAElFTkSuQmCC",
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
	await expect(button(page, "E’lon qilish")).toBeDisabled();
	await expect(
		page.getByText("3 ta rasm yuklanishini kuting yoki olib tashlang"),
	).toBeVisible();
	waiting[0]();
	await expect.poll(() => waiting.length).toBe(3);
	await expect(item(page, "old.jpg")).toContainText(/Tayyor, 2\sKB/);
	waiting[1]();
	await expect(
		page.getByText("yon.webp yuklanishini kuting yoki olib tashlang"),
	).toBeVisible();
	waiting[2]();
	await expect(button(page, "E’lon qilish")).toBeEnabled();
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
