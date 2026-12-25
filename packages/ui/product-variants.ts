/** One property of the product, for example "Rang" with "Qora" and "Oq". */
export type Attribute = { key: string; name: string; values: string[] };
/** What the seller changed by hand. A missing field follows the shared value. */
export type VariantEdit = {
	off?: boolean;
	sku?: string;
	barcode?: string;
	price?: string;
	stock?: string;
};
export type VariantValues = {
	on: boolean;
	attributes: Attribute[];
	/** By row key, so an edit survives when its value is removed and added again. */
	edits: Record<string, VariantEdit>;
};
export type VariantRow = {
	key: string;
	values: string[];
	name: string;
	options: Record<string, string>;
	on: boolean;
	/** Empty for a new variant without a typed code. The server gives the code. */
	sku: string;
	barcode: string;
	price: string;
	stock: string;
};
export const maxAttributes = 3;

/** An attribute without values does not make variants yet. */
export function usedAttributes(attributes: Attribute[]) {
	return attributes.filter(({ values }) => values.length > 0);
}

/** Every combination, in the order of the attributes, with the shared price. */
export function variantRows(
	{ attributes, edits }: VariantValues,
	price: string,
): VariantRow[] {
	const used = usedAttributes(attributes);
	if (!used.length) return [];
	let combinations: string[][] = [[]];
	for (const { values } of used)
		combinations = combinations.flatMap((start) =>
			values.map((value) => [...start, value]),
		);
	return combinations.map((values) => {
		const key = JSON.stringify(values.map((value, i) => [used[i].key, value]));
		const edit = edits[key] ?? {};
		return {
			key,
			values,
			name: values.join(values.length > 2 ? ", " : " "),
			options: Object.fromEntries(
				values.map((value, i) => [used[i].name.trim(), value]),
			),
			on: !edit.off,
			sku: edit.sku ?? "",
			barcode: edit.barcode ?? "",
			price: edit.price ?? price,
			stock: edit.stock ?? "",
		};
	});
}

/** SKUs that more than one variant uses. */
export function repeatedSkus(rows: VariantRow[]) {
	const seen = new Set<string>();
	const repeated = new Set<string>();
	for (const row of rows) {
		const sku = row.sku.trim();
		if (seen.has(sku)) repeated.add(sku);
		seen.add(sku);
	}
	repeated.delete("");
	return repeated;
}
