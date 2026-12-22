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
	sku: string;
	barcode: string;
	price: string;
	stock: string;
};
export const maxAttributes = 3;

const cyrillic: Record<string, string> = {
	а: "a",
	б: "b",
	в: "v",
	г: "g",
	д: "d",
	е: "e",
	ё: "yo",
	ж: "j",
	з: "z",
	и: "i",
	й: "y",
	к: "k",
	л: "l",
	м: "m",
	н: "n",
	о: "o",
	п: "p",
	р: "r",
	с: "s",
	т: "t",
	у: "u",
	ф: "f",
	х: "x",
	ц: "ts",
	ч: "ch",
	ш: "sh",
	щ: "sh",
	ъ: "",
	ы: "y",
	ь: "",
	э: "e",
	ю: "yu",
	я: "ya",
	қ: "q",
	ғ: "g",
	ҳ: "h",
	ў: "o",
};
function letters(value: string) {
	return value
		.toLowerCase()
		.replace(/[а-яёқғҳў]/g, (letter) => cyrillic[letter] ?? "")
		.normalize("NFD")
		.replace(/[^a-z0-9]/g, "")
		.toUpperCase();
}
/** "Qora", "Oq", "Ko‘k" → "QOR", "OQ", "KOK". Codes of one attribute never repeat. */
export function skuCodes(values: string[]) {
	const used = new Set<string>();
	return values.map((value, index) => {
		const full = letters(value) || String(index + 1);
		// A size such as 1000 loses its meaning when it is cut.
		let length = /\d/.test(full) ? full.length : 3;
		let code = full.slice(0, length);
		while (used.has(code) && length < full.length)
			code = full.slice(0, ++length);
		for (let n = 2; used.has(code); n++) code = full + n;
		used.add(code);
		return code;
	});
}

/** An attribute without values does not make variants yet. */
export function usedAttributes(attributes: Attribute[]) {
	return attributes.filter(({ values }) => values.length > 0);
}

/** Every combination, in the order of the attributes, with the shared SKU start and price. */
export function variantRows(
	{ attributes, edits }: VariantValues,
	skuStart: string,
	price: string,
): VariantRow[] {
	const used = usedAttributes(attributes);
	if (!used.length) return [];
	let combinations: { value: string; code: string }[][] = [[]];
	for (const { values } of used) {
		const codes = skuCodes(values);
		combinations = combinations.flatMap((start) =>
			values.map((value, i) => [...start, { value, code: codes[i] }]),
		);
	}
	return combinations.map((parts) => {
		const values = parts.map(({ value }) => value);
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
			sku:
				edit.sku ??
				[skuStart.trim(), ...parts.map(({ code }) => code)]
					.filter(Boolean)
					.join("-"),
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
