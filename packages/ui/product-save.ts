import type { ProductStatus } from "./products";
import { ApiError, request } from "./session";

/** A checked form. Money is tiyin text and the quantity is an API decimal. */
export type ProductDraft = {
	name: string;
	category: string;
	unit: string;
	sku: string;
	barcode: string;
	price?: string;
	extras: { name: string; minor: string; oncePerLine: boolean }[];
	stock?: { warehouse: string; quantity: string };
};
export type SaveStep = "product" | "price" | "stock" | "publish";

type Detail = {
	version: string;
	name: string;
	category_id: string;
	unit: string;
	status: ProductStatus;
	variants: {
		id: string;
		version: string;
		sku: string;
		barcode: string | null;
		price_minor: string | null;
	}[];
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

/**
 * Saves one simple product in several requests and remembers what is done, so a
 * repeated save continues from the failed step. Create one for each open form.
 */
export class ProductSave {
	/** Empty until the server has the product. */
	id = "";
	status: ProductStatus = "draft";
	/** "sent" means that the answer was lost: the retry repeats the same receipt. */
	stock: "open" | "sent" | "done" = "open";
	private readonly root: string;
	private attempt?: ProductDraft;
	/** The last extras that the server confirmed. Undefined while that is unknown. */
	private extras?: string = "{}";
	private receipt = { key: "", body: "" };

	constructor(store: string) {
		this.root = `stores/${encodeURIComponent(store)}/`;
	}

	private send(method: string, path: string, body: string, headers = {}) {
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
			const { variants } = await this.detail(item.id);
			// A SKU is unique in the store.
			if (variants.length === 1 && variants[0].sku === draft.sku)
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
			const { name, category, unit, sku, barcode } = draft;
			const created = await this.send(
				"POST",
				"products",
				JSON.stringify({
					name,
					category,
					unit,
					sku,
					...(barcode && { barcode }),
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

	private async addStock(variant: string, draft: ProductDraft) {
		const repeat = this.stock === "sent";
		if (!repeat) {
			if (!draft.stock) return;
			this.receipt = {
				key: crypto.randomUUID(),
				body: JSON.stringify({
					warehouse_id: draft.stock.warehouse,
					variant_id: variant,
					kind: "receipt",
					quantity: draft.stock.quantity,
				}),
			};
		}
		this.stock = "sent";
		try {
			await this.send("POST", "inventory/movements", this.receipt.body, {
				"Idempotency-Key": this.receipt.key,
			});
			this.stock = "done";
		} catch (error) {
			// 409 can mean that the first request is still in progress. A repeat that is
			// stopped before the stock check (401, 403, 429) says nothing about the first one.
			const { status } = error as ApiError;
			if (
				repeat ? [404, 422].includes(status) : refused(error) && status !== 409
			)
				this.stock = "open";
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
		const variant = saved.variants[0];
		const extras = extrasJson(draft.extras);
		const changes = [
			variant.sku !== draft.sku && `"sku":${JSON.stringify(draft.sku)}`,
			(variant.barcode ?? "") !== draft.barcode &&
				`"barcode":${JSON.stringify(draft.barcode)}`,
			draft.price !== undefined &&
				variant.price_minor !== draft.price &&
				`"price_minor":"${draft.price}"`,
			extras !== this.extras && `"extras":${extras}`,
		].filter(Boolean);
		if (changes.length) {
			onStep("price");
			if (extras !== this.extras) this.extras = undefined;
			await this.send(
				"PATCH",
				`variants/${variant.id}`,
				`{${changes.join(",")}}`,
				{ "If-Match": variant.version },
			);
			this.extras = extras;
		}
		if (this.stock === "sent" || (this.stock === "open" && draft.stock)) {
			onStep("stock");
			await this.addStock(variant.id, draft);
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
