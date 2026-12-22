import type { ProductStatus } from "./products";
import { ApiError, request } from "./session";

/** A simple product has one variant without options. */
export type VariantDraft = {
	options: Record<string, string>;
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
	/** Media IDs of finished uploads. */
	images: string[];
	variants: VariantDraft[];
	extras: { name: string; minor: string; oncePerLine: boolean }[];
};
export type SaveStep = "product" | "price" | "stock" | "publish";
/** "sent" means that the answer was lost: the retry repeats the same receipt. */
export type StockState = "open" | "sent" | "done";

type SavedVariant = {
	id: string;
	version: string;
	sku: string;
	barcode: string | null;
	price_minor: string | null;
	combination: string[];
	extras: object;
};
type Detail = {
	version: string;
	name: string;
	category_id: string;
	unit: string;
	status: ProductStatus;
	product_images: { id: string; media_id: string; version: string }[];
	/** Null when the product has no variants. */
	variants: SavedVariant[] | null;
};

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

/** One text for a set of options. The order of the attributes has no meaning. */
export function combinationKey(options: Record<string, string>) {
	return JSON.stringify(
		Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}
function savedKey({ combination }: SavedVariant) {
	const options: [string, string][] = [];
	for (let i = 0; i < combination.length; i += 2)
		options.push([combination[i], combination[i + 1]]);
	return combinationKey(Object.fromEntries(options));
}

/**
 * Saves one product in several requests and remembers what is done, so a
 * repeated save continues from the failed step. Every save compares the form
 * with the product on the server. Create one for each open form.
 */
export class ProductSave {
	/** Empty until the server has the product. */
	id = "";
	status: ProductStatus = "draft";
	/** Combinations that have a price on the server. */
	priced: ReadonlySet<string> = new Set();
	private readonly root: string;
	private attempt?: ProductDraft;
	/** The extras of each variant that the server confirmed. */
	private readonly extras = new Map<string, string>();
	private readonly receipts = new Map<
		string,
		{ state: StockState; key: string; body: string }
	>();

	constructor(store: string) {
		this.root = `stores/${encodeURIComponent(store)}/`;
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
	private detail(id = this.id) {
		return request<Detail>(`${this.root}products/${encodeURIComponent(id)}`);
	}

	/** Finds the product of an earlier attempt whose answer was lost. */
	private async find(draft: ProductDraft) {
		const query = new URLSearchParams({
			status: "draft",
			q: draft.name,
			category_id: draft.category,
			limit: "100",
		});
		const page = await request<{
			items: { id: string; name: string; unit: string }[];
		}>(`${this.root}products?${query}`);
		for (const item of page.items) {
			if (item.name !== draft.name || item.unit !== draft.unit) continue;
			const saved = (await this.detail(item.id)).variants ?? [];
			// A SKU is unique in the store.
			if (
				saved.length === draft.variants.length &&
				saved.every(({ sku }) => draft.variants.some((v) => v.sku === sku))
			)
				return item.id;
		}
		return "";
	}

	private async create(draft: ProductDraft) {
		const earlier = this.attempt;
		if (earlier) this.id = await this.find(earlier);
		if (this.id) return;
		this.attempt = draft;
		try {
			const { name, category, unit, images } = draft;
			const variants = draft.variants.map(({ sku, barcode, options }) => ({
				sku,
				...(barcode && { barcode }),
				options,
			}));
			const { options, ...only } = variants[0];
			const simple = Object.keys(options).length === 0;
			const created = await this.send(
				"POST",
				"products",
				JSON.stringify({
					name,
					category,
					unit,
					...(images.length && { images }),
					...(simple ? only : { variants }),
				}),
			);
			this.id = created.id;
		} catch (error) {
			if (!refused(error)) throw error;
			this.attempt = earlier;
			// The earlier request can finish after the search above.
			if (earlier && error instanceof ApiError && error.code === "SKU_TAKEN")
				this.id = await this.find(earlier);
			if (!this.id) throw error;
		}
	}

	private async saveImages(saved: Detail, images: string[]) {
		for (const image of saved.product_images)
			if (!images.includes(image.media_id))
				await this.send("DELETE", `images/${image.id}`, undefined, {
					"If-Match": image.version,
				});
		for (const media_id of images)
			if (!saved.product_images.some((image) => image.media_id === media_id))
				await this.send(
					"POST",
					"images",
					JSON.stringify({ product_id: this.id, media_id }),
				);
	}

	/** Gives the variant ID of each combination. */
	private async saveVariants(
		saved: SavedVariant[],
		draft: ProductDraft,
		onStep: (step: SaveStep) => void,
	) {
		const ids = new Map<string, string>();
		const priced = new Set<string>();
		this.priced = priced;
		const byKey = new Map(saved.map((variant) => [savedKey(variant), variant]));
		for (const [key, { price_minor }] of byKey)
			if (price_minor !== null) priced.add(key);
		const wanted = new Set(
			draft.variants.map(({ options }) => combinationKey(options)),
		);
		// Deletes go first, because another variant can take the SKU.
		for (const [key, variant] of byKey) {
			if (wanted.has(key)) continue;
			try {
				await this.send("DELETE", `variants/${variant.id}`, undefined, {
					"If-Match": variant.version,
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 422)
					throw new ApiError(422, "VARIANT_USED");
				// An answer that was lost earlier leaves nothing to delete.
				if (!(error instanceof ApiError && error.status === 404)) throw error;
			}
			priced.delete(key);
		}
		const extras = extrasJson(draft.extras);
		const added: [string, ProductDraft["variants"][number]][] = [];
		for (const wish of draft.variants) {
			const key = combinationKey(wish.options);
			const variant = byKey.get(key);
			if (!variant) {
				added.push([key, wish]);
				continue;
			}
			ids.set(key, variant.id);
			const known =
				this.extras.get(variant.id) ??
				(Object.keys(variant.extras).length === 0 ? "{}" : undefined);
			const changes = [
				variant.sku !== wish.sku && `"sku":${JSON.stringify(wish.sku)}`,
				(variant.barcode ?? "") !== wish.barcode &&
					`"barcode":${JSON.stringify(wish.barcode)}`,
				wish.price !== undefined &&
					variant.price_minor !== wish.price &&
					`"price_minor":"${wish.price}"`,
				extras !== known && `"extras":${extras}`,
			].filter(Boolean);
			if (!changes.length) continue;
			onStep("price");
			this.extras.delete(variant.id);
			await this.send(
				"PATCH",
				`variants/${variant.id}`,
				`{${changes.join(",")}}`,
				{ "If-Match": variant.version },
			);
			this.extras.set(variant.id, extras);
			if (wish.price !== undefined) priced.add(key);
		}
		for (const [key, { sku, barcode, options, price }] of added) {
			onStep("price");
			const fields = JSON.stringify({
				product_id: this.id,
				sku,
				...(barcode && { barcode }),
				options,
				...(price !== undefined && { price_minor: price }),
			});
			const { id } = await this.send(
				"POST",
				"variants",
				`${fields.slice(0, -1)},"extras":${extras}}`,
			);
			ids.set(key, id);
			this.extras.set(id, extras);
			if (price !== undefined) priced.add(key);
		}
		return ids;
	}

	private async addStock(variant: string, wish: VariantDraft) {
		const combination = combinationKey(wish.options);
		let receipt = this.receipts.get(combination);
		const repeat = receipt?.state === "sent";
		if (!receipt || !repeat) {
			if (!wish.stock || receipt?.state === "done") return;
			receipt = {
				state: "sent",
				key: crypto.randomUUID(),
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
			const { status } = error as ApiError;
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
	) {
		onStep("product");
		if (!this.id) await this.create(draft);
		let saved = await this.detail();
		this.status = saved.status;
		if (
			saved.name !== draft.name ||
			saved.category_id !== draft.category ||
			saved.unit !== draft.unit
		) {
			await this.send(
				"PATCH",
				`products/${this.id}`,
				JSON.stringify({
					name: draft.name,
					category: draft.category,
					unit: draft.unit,
				}),
				{ "If-Match": saved.version },
			);
			saved = await this.detail();
		}
		await this.saveImages(saved, draft.images);
		const ids = await this.saveVariants(saved.variants ?? [], draft, onStep);
		for (const wish of draft.variants) {
			const state = this.stockOf(wish.options);
			if (state === "done" || (state === "open" && !wish.stock)) continue;
			onStep("stock");
			await this.addStock(
				ids.get(combinationKey(wish.options)) as string,
				wish,
			);
		}
		if (publish && saved.status !== "published") {
			onStep("publish");
			await this.send(
				"PATCH",
				`products/${this.id}`,
				JSON.stringify({ status: "published" }),
				{ "If-Match": saved.version },
			);
			this.status = "published";
		}
	}
}
