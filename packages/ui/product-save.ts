import type { Money } from "./format";
import type { ProductStatus } from "./products";
import { ApiError, request } from "./session";

export type Characteristic = { name: string; value: string };
/** A simple product has one variant without options. */
export type VariantDraft = {
	options: Record<string, string>;
	/** Empty when the server gives or keeps the code. */
	sku: string;
	barcode: string;
	price?: string;
	stock?: { warehouse: string; quantity: string };
};
/** A checked form. Money is tiyin text and the quantity is an API decimal. */
export type ProductDraft = {
	name: string;
	category: string;
	unit: string;
	description: string;
	characteristics: Characteristic[];
	/** Media IDs of finished uploads. */
	images: string[];
	variants: VariantDraft[];
	extras: { name: string; minor: string; oncePerLine: boolean }[];
	/** The extras are not changed, so each saved variant keeps its own. */
	keepExtras?: boolean;
};
export type SaveStep = "product" | "price" | "stock" | "publish";
/** "sent" means that the answer was lost: the retry repeats the same receipt. */
export type StockState = "open" | "sent" | "done";

export type SavedExtras = Record<
	string,
	{ Minor: string; OncePerLine: boolean }
>;
export type SavedVariant = {
	id: string;
	version: string;
	sku: string;
	barcode: string | null;
	price_minor: string | null;
	combination: string[];
	extras: SavedExtras;
	/** Buyers do not see a variant that is not active. An older server sends none. */
	active?: boolean;
};
export type Detail = {
	id: string;
	version: string;
	name: string;
	category_id: string;
	unit: string;
	/** Text for buyers. */
	description?: string;
	characteristics?: Characteristic[];
	status: ProductStatus;
	/** Missing without product.cost_read. */
	cost?: Money | null;
	product_images: { id: string; media_id: string; version: string }[];
	/** Null when the product has no variants. */
	variants: SavedVariant[] | null;
};

/** Some prices are not saved. The rest of the product is. */
export class PriceError extends Error {
	constructor(
		/** Combination keys of the variants without the new price. */
		readonly keys: ReadonlySet<string>,
		readonly reason: unknown,
	) {
		super();
	}
}
/** The opening flow recorded another first quantity of the variant earlier. */
export const stockRecorded = "STOCK_RECORDED";
/**
 * The opening flow creates its first product with a key that the server keeps,
 * so a refresh, another window and a lost answer do not make a second product.
 */
export type KeptRequest = {
	key: () => string;
	/** ID of the product that the key created. */
	find: () => Promise<string | undefined>;
	/** Changes the key, because the product of the old one is gone. */
	renew: () => Promise<void>;
};
/** Another employee saved the same part of the product after this form read it. */
export const versionConflict = "VERSION_CONFLICT";

/** Minor comes as a JSON integer. The text keeps it out of a JavaScript number. */
export function loadProduct(store: string, id: string, signal?: AbortSignal) {
	return request<Detail>(
		`stores/${encodeURIComponent(store)}/products/${encodeURIComponent(id)}`,
		{ signal },
		async (response) =>
			// A quote inside a JSON text has a backslash, so a name cannot match.
			JSON.parse(
				(await response.text()).replace(/"Minor":\s*(\d+)/g, '"Minor":"$1"'),
			),
	);
}

/** Another employee changed the part. A taken SKU and a limit of the plan are other problems. */
function isConflict(error: unknown) {
	return (
		error instanceof ApiError &&
		error.status === 409 &&
		error.code !== "SKU_TAKEN" &&
		!error.plan
	);
}
/** Changes one part, if it still has the version that the employee saw. */
export async function changePart<T>(
	method: string,
	store: string,
	path: string,
	version: string,
	body?: string,
	headers = {},
) {
	try {
		return await request<T>(`stores/${encodeURIComponent(store)}/${path}`, {
			method,
			headers: {
				"Content-Type": "application/json",
				"If-Match": version,
				...headers,
			},
			body,
		});
	} catch (error) {
		if (isConflict(error)) throw new ApiError(409, versionConflict);
		throw error;
	}
}
/**
 * Creates a draft with new codes and gives its ID. A repeat with the same key
 * gives the first copy, for example after a lost answer.
 */
export async function copyProduct(
	store: string,
	{ id, version }: Detail,
	key: string,
) {
	const copy = await changePart<{ id: string }>(
		"POST",
		store,
		`products/${id}/copy`,
		version,
		"{}",
		{ "Idempotency-Key": key },
	);
	return copy.id;
}
/** The server has no way back from the archive. */
export function archiveProduct(store: string, { id, version }: Detail) {
	return changePart(
		"PATCH",
		store,
		`products/${id}`,
		version,
		JSON.stringify({ status: "archived" }),
	);
}
export async function deleteProduct(store: string, { id, version }: Detail) {
	try {
		await changePart("DELETE", store, `products/${id}`, version);
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		// An answer that was lost earlier leaves nothing to delete.
		if (error.status === 404) return;
		// The stock and the orders keep their variants.
		if (error.status === 422) throw new ApiError(422, "VARIANT_USED");
		throw error;
	}
}

/** The server refused the request, so it changed nothing. Otherwise the result is unknown. */
function refused(error: unknown) {
	return (
		error instanceof ApiError &&
		error.status >= 400 &&
		error.status < 500 &&
		error.status !== 408
	);
}

/** The API reads Minor as an integer. The text keeps it out of a JavaScript number. */
function extrasJson(extras: ProductDraft["extras"]) {
	const entries = extras.map(
		({ name, minor, oncePerLine }) =>
			`${JSON.stringify(name)}:{"Minor":${minor},"OncePerLine":${oncePerLine}}`,
	);
	return `{${entries.join(",")}}`;
}

/** One text for a list of extras. The order has no meaning. */
export function extrasKey(extras: ProductDraft["extras"]) {
	return JSON.stringify(
		extras
			.map(({ name, minor, oncePerLine }) => [name, minor, oncePerLine])
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}
export function savedExtras(extras: SavedExtras): ProductDraft["extras"] {
	return Object.entries(extras).map(([name, { Minor, OncePerLine }]) => ({
		name,
		minor: Minor,
		oncePerLine: OncePerLine,
	}));
}

/** One text for a set of options. The order of the attributes has no meaning. */
export function combinationKey(options: Record<string, string>) {
	return JSON.stringify(
		Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}
export function savedOptions({
	combination,
}: Pick<SavedVariant, "combination">): Record<string, string> {
	const options: [string, string][] = [];
	for (let i = 0; i < combination.length; i += 2)
		options.push([combination[i], combination[i + 1]]);
	return Object.fromEntries(options);
}
function savedKey(variant: SavedVariant) {
	return combinationKey(savedOptions(variant));
}
type ProductPart = Pick<
	Detail,
	"name" | "category_id" | "unit" | "status" | "description" | "characteristics"
>;
type VariantPart = Pick<
	SavedVariant,
	"sku" | "barcode" | "price_minor" | "extras" | "active"
>;
/** One text for the list. The order has a meaning. */
export function characteristicsKey(list: Characteristic[] = []) {
	return JSON.stringify(list.map(({ name, value }) => [name, value]));
}
function productText(part: ProductPart) {
	return JSON.stringify([
		...[part.name, part.category_id, part.unit, part.status],
		part.description ?? "",
		characteristicsKey(part.characteristics),
	]);
}
function variantText({
	sku,
	barcode,
	price_minor,
	extras,
	active = true,
}: VariantPart) {
	return JSON.stringify([
		active,
		sku,
		barcode ?? "",
		price_minor,
		extrasKey(savedExtras(extras)),
	]);
}

/** The sent text has no code when the server gives it. */
function wasSent(text: string | undefined, variant: SavedVariant) {
	return (
		text === variantText(variant) ||
		text === variantText({ ...variant, sku: "" })
	);
}

/**
 * Saves one product in several requests. `base` is the product that the
 * employee saw, with the versions of its parts. A save sends only the parts
 * that differ from it, so a repeated save continues from the failed step, and
 * the server refuses a part that somebody else changed. Create one for each
 * open form.
 */
export class ProductSave {
	/** Empty until the server has the product. */
	id = "";
	base?: Detail;
	private readonly root: string;
	/** A request for a new product whose answer did not come. */
	private attempt?: { key: string; body: string };
	/**
	 * Parts whose new version is not known yet: "product", variant IDs and "+"
	 * with a combination for a new variant. The text is the sent content, and it
	 * is empty for a deleted variant.
	 */
	private readonly touched = new Map<string, string>();
	private readonly receipts = new Map<
		string,
		{ state: StockState; key: string; body: string }
	>();

	constructor(
		private readonly store: string,
		product?: Detail,
		private readonly kept?: KeptRequest,
	) {
		this.root = `stores/${encodeURIComponent(store)}/`;
		if (product) {
			this.id = product.id;
			this.base = structuredClone(product);
		}
	}

	get status(): ProductStatus {
		return this.base?.status ?? "draft";
	}
	/** Combinations that have a price on the server. */
	get priced(): ReadonlySet<string> {
		return new Set(
			this.variants
				.filter(({ price_minor }) => price_minor !== null)
				.map(savedKey),
		);
	}
	get variants(): SavedVariant[] {
		return this.base?.variants ?? [];
	}
	stockOf(options: Record<string, string>): StockState {
		return this.receipts.get(combinationKey(options))?.state ?? "open";
	}
	/** A variant with a receipt cannot be deleted, so its options must stay. */
	get hasStock() {
		return [...this.receipts.values()].some(({ state }) => state !== "open");
	}

	private send(method: string, path: string, body?: string, headers = {}) {
		return request<{ id: string }>(this.root + path, {
			method,
			headers: { "Content-Type": "application/json", ...headers },
			body,
		});
	}
	private change(method: string, path: string, version: string, body?: string) {
		return changePart(method, this.store, path, version, body);
	}
	private detail(id = this.id) {
		return loadProduct(this.store, id);
	}

	/** Takes the product of the server, with the changes of other employees. */
	async refresh() {
		const fresh = await this.detail();
		this.base = structuredClone(fresh);
		this.touched.clear();
		return fresh;
	}
	/**
	 * Takes the new versions of the parts that this form sent. A part with other
	 * content was changed by somebody else. It keeps its old version, so its next
	 * save is a conflict.
	 */
	private async settle() {
		const { base } = this;
		if (!base || !this.touched.size) return;
		const fresh = await this.detail();
		const product = this.touched.get("product");
		if (product === productText(fresh)) {
			const { variants, product_images, ...part } = fresh;
			Object.assign(base, part);
		}
		const now = fresh.variants ?? [];
		base.variants = this.variants.flatMap((variant) => {
			const sent = this.touched.get(variant.id);
			const found = now.find(({ id }) => id === variant.id);
			if (sent === undefined) return variant;
			if (!found) return sent ? variant : [];
			return variantText(found) === sent ? found : variant;
		});
		for (const variant of now)
			if (
				wasSent(this.touched.get("+" + savedKey(variant)), variant) &&
				!base.variants.some(({ id }) => id === variant.id)
			)
				base.variants.push(variant);
		if (this.touched.has("images"))
			base.product_images = fresh.product_images.filter(
				({ id, media_id }) =>
					base.product_images.some((image) => image.id === id) ||
					this.touched.get("images")?.includes(media_id),
			);
		this.touched.clear();
	}

	private async create(draft: ProductDraft, renewed = false): Promise<void> {
		const { name, category, unit, images } = draft;
		const { description, characteristics } = draft;
		const variants = draft.variants.map(({ sku, barcode, options }) => ({
			...(sku && { sku }),
			...(barcode && { barcode }),
			options,
		}));
		const { options, ...only } = variants[0];
		const simple = Object.keys(options).length === 0;
		const body = JSON.stringify({
			name,
			category,
			unit,
			...(description && { description }),
			...(characteristics.length && { characteristics }),
			...(images.length && { images }),
			...(simple ? only : { variants }),
		});
		const lost = this.attempt;
		// The server can have the product of the lost answer. Its key finds it.
		const attempt =
			lost?.body === body
				? lost
				: { key: this.kept?.key() ?? crypto.randomUUID(), body };
		for (const request of lost && lost !== attempt
			? [lost, attempt]
			: [attempt]) {
			this.attempt = request;
			try {
				const created = await this.send("POST", "products", request.body, {
					"Idempotency-Key": request.key,
				});
				this.id = created.id;
				return;
			} catch (error) {
				if (
					this.kept &&
					error instanceof ApiError &&
					error.code === "IDEMPOTENCY_KEY_REUSED"
				) {
					// An earlier visit sent other content. The next requests change its product.
					const id = await this.kept.find();
					this.attempt = undefined;
					if (!id && renewed) throw error;
					if (!id) return this.renew(draft);
					this.id = id;
					return;
				}
				// A repeat that is stopped before the search of its key (401, 403, 429)
				// says nothing about the first request.
				const known =
					request === lost
						? error instanceof ApiError &&
							[404, 409, 422].includes(error.status)
						: refused(error);
				if (known) this.attempt = undefined;
				if (!known || request === attempt) throw error;
			}
		}
	}

	private async renew(draft: ProductDraft) {
		this.id = "";
		await this.kept?.renew();
		await this.create(draft, true);
	}
	private async created(draft: ProductDraft) {
		try {
			return await this.detail();
		} catch (error) {
			// The key also gives the ID of a product that somebody deleted.
			if (!this.kept || !(error instanceof ApiError && error.status === 404))
				throw error;
			await this.renew(draft);
			return this.detail();
		}
	}

	private async saveProduct(base: Detail, draft: ProductDraft) {
		const { description, characteristics } = draft;
		const changes = {
			...(base.name !== draft.name && { name: draft.name }),
			...(base.category_id !== draft.category && { category: draft.category }),
			...(base.unit !== draft.unit && { unit: draft.unit }),
			...((base.description ?? "") !== description && { description }),
			...(characteristicsKey(base.characteristics) !==
				characteristicsKey(characteristics) && { characteristics }),
		};
		if (!Object.keys(changes).length) return;
		const wanted = {
			name: draft.name,
			category_id: draft.category,
			unit: draft.unit,
			description,
			characteristics,
		};
		this.touched.set("product", productText({ ...base, ...wanted }));
		await this.change(
			"PATCH",
			`products/${this.id}`,
			base.version,
			JSON.stringify(changes),
		);
		Object.assign(base, wanted);
		await this.settle();
	}

	private async saveImages(base: Detail, images: string[]) {
		const removed = base.product_images.filter(
			({ media_id }) => !images.includes(media_id),
		);
		const added = images.filter((media) =>
			base.product_images.every(({ media_id }) => media_id !== media),
		);
		if (!removed.length && !added.length) return;
		this.touched.set("images", images.join());
		for (const { id, version } of removed) {
			try {
				await this.change("DELETE", `images/${id}`, version);
			} catch (error) {
				// Somebody else removed it, or an earlier answer was lost.
				if (!(error instanceof ApiError && error.status === 404)) throw error;
			}
			base.product_images = base.product_images.filter(
				(image) => image.id !== id,
			);
		}
		for (const media_id of added)
			await this.send(
				"POST",
				"images",
				JSON.stringify({ product_id: this.id, media_id }),
			);
	}

	private async deleteVariant(variant: SavedVariant) {
		this.touched.set(variant.id, "");
		try {
			await this.change("DELETE", `variants/${variant.id}`, variant.version);
		} catch (error) {
			if (error instanceof ApiError && error.status === 422) {
				// It has stock or orders, so it stays and buyers stop seeing it.
				this.touched.set(
					variant.id,
					variantText({ ...variant, active: false }),
				);
				await this.change(
					"PATCH",
					`variants/${variant.id}`,
					variant.version,
					'{"active":false}',
				);
				variant.active = false;
				return;
			}
			// An answer that was lost earlier leaves nothing to delete.
			if (!(error instanceof ApiError && error.status === 404)) throw error;
		}
		if (this.base)
			this.base.variants = this.variants.filter(({ id }) => id !== variant.id);
	}

	/** Deletes, changes and adds variants. A failed price does not stop the other prices. */
	private async saveVariants(
		draft: ProductDraft,
		onStep: (step: SaveStep) => void,
	) {
		const wanted = new Set(
			draft.variants.map(({ options }) => combinationKey(options)),
		);
		// Deletes go first, because another variant can take the SKU.
		for (const variant of this.variants)
			if (variant.active !== false && !wanted.has(savedKey(variant)))
				await this.deleteVariant(variant);
		const byKey = new Map(
			this.variants.map((variant) => [savedKey(variant), variant]),
		);
		const extras = extrasJson(draft.extras);
		const extrasPart: SavedExtras = Object.fromEntries(
			draft.extras.map(({ name, minor, oncePerLine }) => [
				name,
				{ Minor: minor, OncePerLine: oncePerLine },
			]),
		);
		const failed = new Set<string>();
		let reason: unknown;
		for (const wish of draft.variants) {
			const key = combinationKey(wish.options);
			const variant = byKey.get(key);
			if (!variant) continue;
			const { barcode, price } = wish;
			const sku = wish.sku || variant.sku;
			const newPrice = price !== undefined && variant.price_minor !== price;
			const newExtras =
				!draft.keepExtras &&
				extrasKey(savedExtras(variant.extras)) !== extrasKey(draft.extras);
			const changes = [
				variant.sku !== sku && `"sku":${JSON.stringify(sku)}`,
				(variant.barcode ?? "") !== barcode &&
					`"barcode":${JSON.stringify(barcode)}`,
				newPrice && `"price_minor":"${price}"`,
				newExtras && `"extras":${extras}`,
				variant.active === false && '"active":true',
			].filter(Boolean);
			if (!changes.length) continue;
			// Without a connection the next requests fail too.
			if (reason instanceof ApiError && [0, 401].includes(reason.status)) {
				if (newPrice) failed.add(key);
				continue;
			}
			onStep("price");
			const part: VariantPart = {
				sku,
				barcode: barcode || null,
				price_minor: price ?? variant.price_minor,
				extras: newExtras ? extrasPart : variant.extras,
				active: true,
			};
			this.touched.set(variant.id, variantText(part));
			try {
				await this.change(
					"PATCH",
					`variants/${variant.id}`,
					variant.version,
					`{${changes.join(",")}}`,
				);
				Object.assign(variant, part);
			} catch (error) {
				if (error instanceof ApiError) {
					// Somebody else deleted the variant.
					if (error.status === 404) throw new ApiError(409, versionConflict);
					if (error.status === 409) throw error;
				}
				if (!newPrice) throw error;
				failed.add(key);
				reason = error;
			}
		}
		if (failed.size) throw new PriceError(failed, reason);
		for (const { sku, barcode, options, price } of draft.variants) {
			const key = combinationKey(options);
			if (byKey.has(key)) continue;
			onStep("price");
			const part: VariantPart = {
				sku,
				barcode: barcode || null,
				price_minor: price ?? null,
				extras: extrasPart,
			};
			this.touched.set("+" + key, variantText(part));
			const fields = JSON.stringify({
				product_id: this.id,
				...(sku && { sku }),
				...(barcode && { barcode }),
				options,
				...(price !== undefined && { price_minor: price }),
			});
			try {
				await this.send(
					"POST",
					"variants",
					`${fields.slice(0, -1)},"extras":${extras}}`,
				);
			} catch (error) {
				// Somebody else added the same combination.
				if (isConflict(error)) throw new ApiError(409, versionConflict);
				throw error;
			}
		}
	}

	private async addStock(variant: string, wish: VariantDraft) {
		const combination = combinationKey(wish.options);
		let receipt = this.receipts.get(combination);
		const repeat = receipt?.state === "sent";
		if (!receipt || !repeat) {
			if (!wish.stock || receipt?.state === "done") return;
			receipt = {
				state: "sent",
				// The flow records the first quantity of a variant one time.
				key: this.kept ? `opening:${variant}` : crypto.randomUUID(),
				body: JSON.stringify({
					warehouse_id: wish.stock.warehouse,
					variant_id: variant,
					kind: "receipt",
					quantity: wish.stock.quantity,
				}),
			};
			this.receipts.set(combination, receipt);
		}
		try {
			await this.send("POST", "inventory/movements", receipt.body, {
				"Idempotency-Key": receipt.key,
			});
			receipt.state = "done";
		} catch (error) {
			// 409 can mean that the first request is still in progress. A repeat that is
			// stopped before the stock check (401, 403, 429) says nothing about the first one.
			const { status, code } = error as ApiError;
			if (this.kept && code === "CONFLICT") {
				receipt.state = "done";
				throw new ApiError(409, stockRecorded);
			}
			if (
				repeat ? [404, 422].includes(status) : refused(error) && status !== 409
			)
				receipt.state = "open";
			throw error;
		}
	}

	async run(
		draft: ProductDraft,
		publish: boolean,
		onStep: (step: SaveStep) => void,
	): Promise<void> {
		onStep("product");
		if (!this.id) await this.create(draft);
		if (this.base) await this.settle();
		else this.base = await this.created(draft);
		const wasDraft = this.status === "draft";
		try {
			await this.write(this.base, draft, publish, onStep);
		} catch (error) {
			// The next save settles the parts again when this request fails too.
			await this.settle().catch(() => {});
			// The last step succeeded, and only its answer was lost.
			if (publish && wasDraft && this.base?.status === "published") return;
			if (error instanceof PriceError) {
				const prices = new Map(
					this.variants.map((v) => [savedKey(v), v.price_minor]),
				);
				const missing = draft.variants
					.filter(({ price }) => price !== undefined)
					.map(({ options, price }) => ({
						key: combinationKey(options),
						price,
					}))
					.filter(({ key, price }) => prices.get(key) !== price)
					.map(({ key }) => key)
					.filter((key) => error.keys.has(key));
				if (missing.length)
					throw new PriceError(new Set(missing), error.reason);
				// Every price is saved, and only the answers were lost.
				return this.run(draft, publish, onStep);
			}
			throw error;
		}
		await this.settle().catch(() => {});
	}
	private async write(
		base: Detail,
		draft: ProductDraft,
		publish: boolean,
		onStep: (step: SaveStep) => void,
	) {
		await this.saveProduct(base, draft);
		await this.saveImages(base, draft.images);
		await this.saveVariants(draft, onStep);
		const waiting = draft.variants.filter((wish) => {
			const state = this.stockOf(wish.options);
			return state === "sent" || (state === "open" && wish.stock);
		});
		if (waiting.length) {
			onStep("stock");
			// A new variant gets its ID here.
			await this.settle();
			const ids = new Map(this.variants.map((v) => [savedKey(v), v.id]));
			for (const wish of waiting) {
				const id = ids.get(combinationKey(wish.options));
				if (!id) throw new ApiError(409, versionConflict);
				await this.addStock(id, wish);
			}
		}
		if (publish && base.status === "draft") {
			onStep("publish");
			this.touched.set(
				"product",
				productText({ ...base, status: "published" }),
			);
			await this.change(
				"PATCH",
				`products/${this.id}`,
				base.version,
				JSON.stringify({ status: "published" }),
			);
			base.status = "published";
		}
	}
}
