import type { Page, Route } from "@playwright/test";

export const origin = "https://admin.test";
export const store = "a1000000-0000-4000-8000-000000000001";
export const api = `/api/v1/stores/${store}/`;
export const all = [
	"catalog.read",
	"catalog.write",
	"inventory.read",
	"inventory.adjust",
];
export const shirts = { id: "cat-1", name: "Ko‘ylaklar", parent_id: "cat-0" };
export const men = { id: "cat-0", name: "Erkaklar", parent_id: null };
export type Category = {
	id: string;
	name: string;
	parent_id: string | null;
	version?: string;
	media_id?: string | null;
};
export const main = {
	id: "wh-1",
	name: "Asosiy ombor",
	branch_name: "Chilonzor",
};
export const second = { id: "wh-2", name: "Zaxira", branch_name: "Yunusobod" };

export type Product = {
	id: string;
	version: number;
	name: string;
	category_id: string;
	unit: string;
	description?: string;
	characteristics?: { name: string; value: string }[];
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
		active?: boolean;
	}[];
};
type Variant = Product["variants"][number];
export const variant = (
	id: string,
	change: Partial<Variant> = {},
): Variant => ({
	id,
	version: 1,
	sku: "KOY-014",
	barcode: "4780012345678",
	price_minor: "18900000",
	combination: [],
	extras: {},
	...change,
});
export const shirt = (change: Partial<Product> = {}): Product => ({
	id: "shirt",
	version: 1,
	name: "Paxta ko‘ylak",
	category_id: "cat-1",
	unit: "dona",
	status: "published",
	images: [],
	variants: [variant("plain")],
	...change,
});
/** Qora S, M, L and XL. The server sorts the attribute names. */
export const black = (change: Partial<Variant> = {}) =>
	["S", "M", "L", "XL"].map((size) =>
		variant(size, {
			sku: `KOY-014-QOR-${size}`,
			barcode: null,
			combination: ["O‘lcham", size, "Rang", "Qora"],
			...change,
		}),
	);
export type Call = {
	method: string;
	path: string;
	raw: string;
	key?: string;
	/** The If-Match version. */
	match?: string;
};

/** The seller opens the codes on purpose. */
export const openSettings = (page: Page) =>
	page
		.getByRole("button", {
			name: /^(Qo‘shimcha sozlamalar|Дополнительные настройки)/,
		})
		.click();
/** Words and values of codes that the page shows or tells a screen reader. */
export const codesOn = (page: Page, values: string[] = []) =>
	page.evaluate((values) => {
		const texts = [document.body.innerText, document.title];
		for (const node of document.querySelectorAll("body *")) {
			if (!node.checkVisibility()) continue;
			for (const name of ["aria-label", "placeholder", "title", "alt"])
				texts.push(node.getAttribute(name) ?? "");
			if (node instanceof HTMLInputElement) texts.push(node.value);
		}
		const words =
			/\bsku\b|shtrix|штрих|barcode|prefiks|префикс|артикул|mahsulot kodi|код товара|\bT-\d+/i;
		return texts
			.flatMap((text) => text.split("\n"))
			.filter(
				(text) =>
					words.test(text) || values.some((value) => text.includes(value)),
			);
	}, values);

/** A small copy of the API rules: unique SKU, If-Match versions, idempotent receipts and uploads. */
export async function serve(
	page: Page,
	options: {
		permissions?: string[];
		categories?: Category[];
		warehouses?: { id: string; name: string; branch_name: string }[];
		/** Products that the store already has. */
		products?: Product[];
		/** Stock of a variant by warehouse. */
		stock?: Record<string, Record<string, string>>;
		/** The answer has it for every employee, so the page must hide it. */
		cost?: { amount_minor: string; currency: string } | null;
		/** Mini App link in the store settings. */
		link?: string;
		/** How the store sells. A store without it sells directly. */
		path?: "direct" | "quote";
		/** The owner asked for variants in the first questions. */
		variants?: boolean;
		/** Answers of the requests with a key. Two pages of one store share them. */
		requests?: Map<string, { raw: string; id: string }>;
		receipts?: Map<string, string>;
		/** The Telegram bot of the store. A status refuses the request. */
		bot?: { username: string; has_main_app: boolean } | number | null;
		/** Runs after the change. "lost" drops the answer. */
		after?: (call: Call) => "lost" | undefined | Promise<undefined>;
		/** Runs before the change. A status refuses the request, and 0 drops the connection. */
		before?: (
			call: Call,
		) =>
			| { status: number; code: string; sku?: string; plan?: object }
			| undefined;
	} = {},
) {
	const { permissions = all, warehouses = [main] } = options;
	const products = options.products ?? [];
	const categories = (options.categories ?? [men, shirts]).map((item) => ({
		media_id: null as string | null,
		version: "1",
		...item,
	}));
	const receipts = options.receipts ?? new Map<string, string>();
	/** Reserved media, and true after the upload. */
	const media = new Map<string, boolean>();
	/** Products of the requests with an Idempotency-Key. */
	const requests =
		options.requests ?? new Map<string, { raw: string; id: string }>();
	let next = 0;
	let codes = 0;
	const created = (
		body: { sku?: string; barcode?: string; options?: Record<string, string> },
		more = {},
	) => ({
		id: `variant-${++next}`,
		version: 1,
		sku: body.sku || `T-${++codes}`,
		barcode: body.barcode ?? null,
		price_minor: null,
		combination: Object.entries(body.options ?? {})
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.flat(),
		extras: {},
		...more,
	});
	const taken = (sku?: string) =>
		!!sku && products.some((p) => p.variants.some((v) => v.sku === sku));
	const calls: Call[] = [];
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	const fail = (
		route: Route,
		status: number,
		code: string,
		sku = "",
		plan?: object,
	) =>
		route.fulfill({
			status,
			json: {
				error: { code, fields: sku ? [{ path: "sku", value: sku }] : [] },
				plan,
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
							...(options.variants !== undefined && { setup: "done" }),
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
			match: request.headers()["if-match"],
		};
		calls.push(call);
		const refusal = options.before?.(call);
		if (refusal?.status === 0) return route.abort();
		if (refusal)
			return fail(
				route,
				refusal.status,
				refusal.code,
				refusal.sku,
				refusal.plan,
			);
		const [kind, id] = path.split("/");
		if (kind === "media") {
			if (path === "media/uploads") {
				const reserved = `media-${media.size + 1}`;
				media.set(reserved, false);
				if ((await options.after?.(call)) === "lost") return route.abort();
				return route.fulfill({ status: 201, json: { id: reserved } });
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
			if (path === "settings")
				json = {
					version: 1,
					layers: {
						storefront: {
							product_link:
								options.link ?? "https://t.me/demo_bot/shop?startapp=atlas",
						},
					},
				};
			else if (path === "sales-policy/v2")
				json = {
					version: 1,
					active: { terms: { path: options.path ?? "direct" } },
					draft: null,
				};
			else if (path === "setup")
				json = { version: 1, answers: { variants: options.variants } };
			else if (path === "bot") {
				if (typeof options.bot === "number")
					return fail(route, options.bot, "NOT_FOUND");
				json = { bot: options.bot ?? null };
			} else if (path === "categories")
				json = {
					items: categories.map((item) => ({
						...item,
						image_url: item.media_id ? `${origin}/${item.media_id}.png` : "",
					})),
					next_cursor: "",
				};
			else if (path === "inventory/warehouses")
				json = { items: warehouses, next_cursor: "" };
			else if (path === "inventory") {
				const warehouse = url.searchParams.get("warehouse_id") ?? "";
				const product = url.searchParams.get("product_id");
				json = {
					items: Object.entries(options.stock ?? {}).flatMap(([id, places]) =>
						places[warehouse] &&
						products.some(
							(p) => p.id === product && p.variants.some((v) => v.id === id),
						)
							? [{ variant_id: id, on_hand: places[warehouse] }]
							: [],
					),
					next_cursor: "",
				};
			} else if (path === "products")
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
					...(options.cost !== undefined && { cost: options.cost }),
					product_images: images,
					variants: variants.length
						? variants.map((v) => ({ ...v, version: String(v.version) }))
						: null,
				};
			}
			return route.fulfill({ json });
		}
		const first = method === "POST" && requests.get(call.key ?? "");
		if (first && first.raw !== path + raw)
			return fail(route, 409, "IDEMPOTENCY_KEY_REUSED");
		if (first) json = { id: first.id };
		else if (path === "categories") {
			categories.push({
				id: "cat-new",
				name: body.name,
				parent_id: body.parent_id ?? null,
				media_id: body.media_id ?? null,
				version: "1",
			});
			json = { id: "cat-new" };
		} else if (kind === "categories") {
			const found = categories.find((item) => item.id === id);
			if (!found) return fail(route, 404, "NOT_FOUND");
			if (call.match !== found.version) return fail(route, 409, "CONFLICT");
			if (method === "DELETE") {
				// Products and other categories keep their category.
				if (
					products.some((p) => p.category_id === id) ||
					categories.some((item) => item.parent_id === id)
				)
					return fail(route, 422, "INVALID_INPUT");
				categories.splice(categories.indexOf(found), 1);
			} else {
				found.version += "+";
				if (body.name) found.name = body.name;
				for (const key of ["parent_id", "media_id"] as const)
					if (body[key] !== undefined) found[key] = body[key] || null;
			}
			json = { id };
		} else if (path === "products") {
			const wanted: { sku?: string }[] = body.variants ?? [body];
			for (const { sku } of wanted)
				if (taken(sku)) return fail(route, 409, "SKU_TAKEN", sku);
			const number = products.length + 1;
			products.push({
				id: `product-${number}`,
				version: 1,
				name: body.name,
				category_id: body.category,
				unit: body.unit,
				description: body.description ?? "",
				characteristics: body.characteristics ?? [],
				status: "draft",
				images: (body.images ?? []).map((media_id: string) => ({
					id: `link-${media_id}`,
					media_id,
					version: "1",
				})),
				variants: wanted.map((item) => created(item)),
			});
			json = { id: `product-${number}` };
			if (call.key)
				requests.set(call.key, { raw: path + raw, id: `product-${number}` });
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
				product.variants.push(created(body, { price_minor, extras }));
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
			if (method === "POST") {
				// The server copies the variants without prices, barcodes and extras.
				const copy = `product-${++next}`;
				products.push({
					...product,
					id: copy,
					version: 1,
					status: "draft",
					variants: product.variants.map(({ combination }) => ({
						...created({}),
						combination,
					})),
				});
				if (call.key) requests.set(call.key, { raw: path + raw, id: copy });
				if ((await options.after?.(call)) === "lost") return route.abort();
				return route.fulfill({ status: 201, json: { id: copy } });
			}
			if (method === "DELETE") {
				if (found)
					product.variants = product.variants.filter((v) => v !== found);
				else products.splice(products.indexOf(product), 1);
				if ((await options.after?.(call)) === "lost") return route.abort();
				return route.fulfill({ json: { id } });
			}
			if (body.sku && body.sku !== found?.sku && taken(body.sku))
				return fail(route, 409, "SKU_TAKEN", body.sku);
			target.version++;
			if (body.category) product.category_id = body.category;
			for (const key of ["name", "unit", "status"] as const)
				if (body[key]) product[key] = body[key];
			for (const key of ["description", "characteristics"] as const)
				if (body[key] !== undefined) product[key] = body[key];
			for (const key of [
				"sku",
				"barcode",
				"price_minor",
				"extras",
				"active",
			] as const)
				if (found && body[key] !== undefined)
					Object.assign(found, { [key]: body[key] });
			json = { id };
		}
		if ((await options.after?.(call)) === "lost") return route.abort();
		return route.fulfill({ status: method === "POST" ? 201 : 200, json });
	});
	const writes = () => calls.filter(({ method }) => method !== "GET");
	return { products, categories, receipts, media, calls, writes, errors };
}

export const field = (page: Page, name: string) =>
	page.getByLabel(name, { exact: true });
export const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
export const overflow = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

const shots = process.env.SCREENSHOTS;
/** Screenshots go to Linear, so a normal run does not make them. */
export async function shot(page: Page, name: string) {
	if (!shots) return;
	// The sticky panel must not cover the middle of a full page.
	const height = await page.evaluate(() => document.body.scrollHeight);
	const size = page.viewportSize();
	await page.setViewportSize({ width: size?.width ?? 1440, height });
	await page.screenshot({ path: `${shots}/${name}.png` });
	if (size) await page.setViewportSize(size);
}
