import { formatMoney, moneyText, parseMoney } from "./format";
import type { ProductDraft } from "./opening/draft";
import {
	characteristicsKey,
	combinationKey,
	savedExtras,
	savedOptions,
	type Detail,
	type SavedVariant,
} from "./product-save";
import {
	variantRows,
	type VariantEdit,
	type VariantRow,
	type VariantValues,
} from "./product-variants";

export type Extra = {
	key: string;
	name: string;
	price: string;
	perLine: boolean;
};
export type CharacteristicRow = { key: string; name: string; value: string };
/** The product form as typed. */
export type Values = {
	name: string;
	category: string;
	unit: string;
	/** Code of a product without variants. The server gives a code when it is empty. */
	sku: string;
	barcode: string;
	/** With variants, the price of each variant without its own price. */
	price: string;
	stock: string;
	warehouse: string;
	extras: Extra[];
	/** Text for buyers. */
	description: string;
	characteristics: CharacteristicRow[];
	variants: VariantValues;
};
export const empty: Values = {
	name: "",
	category: "",
	unit: "dona",
	sku: "",
	barcode: "",
	price: "",
	stock: "",
	warehouse: "",
	extras: [],
	description: "",
	characteristics: [],
	variants: { on: false, attributes: [], edits: {} },
};
export function rowsOf(values: Values) {
	return values.variants.on ? variantRows(values.variants, values.price) : [];
}

/** The server sorts the attributes by name, but sellers say "Qora S". */
const attributeOrder = ["Rang", "Цвет", "O‘lcham", "Размер"];
const sizes = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
function rank(list: string[], value: string) {
	const at = list.indexOf(value);
	return at < 0 ? list.length : at;
}
export function attributesInOrder(names: string[]) {
	return [...names].sort(
		(a, b) => rank(attributeOrder, a) - rank(attributeOrder, b),
	);
}
/** The server gives the variants without an order. */
function inOrder(values: Iterable<string>) {
	return [...new Set(values)].sort(
		(a, b) =>
			rank(sizes, a.toUpperCase()) - rank(sizes, b.toUpperCase()) ||
			a.localeCompare(b, undefined, { numeric: true }),
	);
}
function mostCommon(values: string[]) {
	const counts = new Map<string, number>();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? "";
}
function priceText({ price_minor }: SavedVariant) {
	return price_minor === null ? "" : moneyText(price_minor);
}

/** The variants as one table, or undefined when their attributes differ. */
function variantValues(
	variants: SavedVariant[],
): Pick<Values, "price" | "variants"> | undefined {
	const options = variants.map(savedOptions);
	const names = attributesInOrder(Object.keys(options[0]));
	const attributes = names.map((name) => ({
		key: name,
		name,
		values: inOrder(options.flatMap((option) => option[name] ?? [])),
	}));
	const price = mostCommon(variants.map(priceText).filter(Boolean));
	const byKey = new Map(
		variants.map((variant, i) => [combinationKey(options[i]), variant]),
	);
	const edits: Record<string, VariantEdit> = {};
	let found = 0;
	for (const row of variantRows({ on: true, attributes, edits: {} }, price)) {
		const variant = byKey.get(combinationKey(row.options));
		if (variant) found++;
		const own = variant && priceText(variant);
		edits[row.key] = variant
			? {
					sku: variant.sku,
					barcode: variant.barcode ?? "",
					...(own !== price && { price: own }),
					...(variant.active === false && { off: true }),
				}
			: { off: true };
	}
	if (found !== variants.length) return undefined;
	return { price, variants: { on: true, attributes, edits } };
}

/** The form of a saved product. Undefined when the form cannot show its variants. */
export function toValues(product: Detail): Values | undefined {
	const all = product.variants ?? [];
	const live = all.find(({ active }) => active !== false);
	const attributes = (variant: SavedVariant) =>
		Object.keys(savedOptions(variant)).sort().join("\n");
	// A variant that is off can have the attributes of an earlier form.
	const variants = live
		? all.filter(
				(variant) =>
					variant.active !== false || attributes(variant) === attributes(live),
			)
		: all;
	const first = variants.at(0);
	const extras = new Map<string, Extra>();
	for (const variant of variants)
		for (const { name, minor, oncePerLine } of savedExtras(variant.extras))
			if (!extras.has(name))
				extras.set(name, {
					key: name,
					name,
					price: moneyText(minor),
					perLine: oncePerLine,
				});
	const values: Values = {
		...empty,
		name: product.name,
		category: product.category_id,
		unit: product.unit,
		extras: [...extras.values()],
		description: product.description ?? "",
		characteristics: (product.characteristics ?? []).map((item, i) => ({
			...item,
			key: `saved-${i}`,
		})),
	};
	if (!first) return values;
	if (variants.length === 1 && !first.combination.length)
		return {
			...values,
			sku: first.sku,
			barcode: first.barcode ?? "",
			price: priceText(first),
		};
	const table = variantValues(variants);
	return table && { ...values, ...table };
}

/** The form as fields of the opening draft. */
export function toDraft(values: Values, images: string[]): ProductDraft {
	const { extras, characteristics, variants, ...texts } = values;
	return {
		...texts,
		images,
		characteristics: characteristics.map(({ name, value }) => ({
			name,
			value,
		})),
		extras: extras.map(({ name, price, perLine }) => ({
			name,
			price,
			per_line: perLine,
		})),
		variants,
	};
}
/** The form with the fields of the opening draft over it. */
export function fromDraft(form: Values, draft: ProductDraft): Values {
	const { extras, characteristics } = draft;
	const texts = Object.fromEntries(
		textFields.map((key) => [key, draft[key] ?? form[key]]),
	) as Pick<Values, (typeof textFields)[number]>;
	return {
		...texts,
		variants: draft.variants ?? form.variants,
		characteristics:
			characteristics?.map((item, i) => ({ ...item, key: `typed-${i}` })) ??
			form.characteristics,
		extras:
			extras?.map(({ name, price, per_line }, i) => ({
				key: `typed-${i}`,
				name,
				price,
				perLine: per_line,
			})) ?? form.extras,
	};
}
const textFields = [
	"name",
	"category",
	"unit",
	"sku",
	"barcode",
	"price",
	"stock",
	"warehouse",
	"description",
] as const;

/** The form with the codes that the server gave to the empty fields. */
export function withSavedCodes(values: Values, saved: SavedVariant[]): Values {
	const codes = new Map(
		saved.map((variant) => [
			combinationKey(savedOptions(variant)),
			variant.sku,
		]),
	);
	if (!values.variants.on)
		return values.sku.trim()
			? values
			: { ...values, sku: codes.get(combinationKey({})) ?? "" };
	const edits = { ...values.variants.edits };
	for (const { key, on, sku, options } of rowsOf(values)) {
		const code = codes.get(combinationKey(options));
		if (on && !sku.trim() && code) edits[key] = { ...edits[key], sku: code };
	}
	return { ...values, variants: { ...values.variants, edits } };
}

function sameText(a: string, b: string) {
	return a.trim() === b.trim();
}
function samePrice(a: string, b: string) {
	return (parseMoney(a) ?? a.trim()) === (parseMoney(b) ?? b.trim());
}
function variantsText(values: Values) {
	return JSON.stringify([
		values.variants.on,
		values.variants.attributes.map(({ name }) => name.trim()).sort(),
		rowsOf(values)
			.filter(({ on }) => on)
			.map((row) => [
				combinationKey(row.options),
				row.sku.trim(),
				row.barcode.trim(),
				parseMoney(row.price) ?? row.price,
			])
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	]);
}
function extrasText({ extras }: Values) {
	return JSON.stringify(
		extras
			.map(({ name, price, perLine }) => [
				name.trim(),
				parseMoney(price) ?? price,
				perLine,
			])
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}
/** The rows with text. An empty row says nothing. */
export function filledCharacteristics({ characteristics }: Values) {
	return characteristics
		.map(({ key, name, value }) => ({
			key,
			name: name.trim(),
			value: value.trim(),
		}))
		.filter(({ name, value }) => name || value);
}
function characteristicsText(values: Values) {
	return characteristicsKey(filledCharacteristics(values));
}
/** True when the employee sees the same content, also after an undone change. */
export function sameValues(a: Values, b: Values) {
	const text = (values: Values) =>
		JSON.stringify([
			...[values.name, values.category, values.unit, values.sku],
			...[values.barcode, values.stock, values.warehouse].map((s) => s.trim()),
			values.description.trim(),
			characteristicsText(values),
			parseMoney(values.price) ?? values.price,
			extrasText(values),
			// The attributes of a switch that is off are not visible.
			values.variants.on && [
				variantsText(values),
				values.variants.attributes.map((item) => item.values),
				rowsOf(values).map(({ on, stock }) => on && stock.trim()),
			],
		]);
	return a === b || text(a) === text(b);
}
const cells = ["sku", "barcode", "price"] as const;

/** Merges the table cell by cell. A cell that the employee changed stays. */
function mergeVariants(
	before: Values,
	typed: Values,
	fresh: Values,
	price: string,
): VariantValues {
	if (variantsText(typed) === variantsText(before)) return fresh.variants;
	const names = ({ variants }: Values) =>
		JSON.stringify(variants.attributes.map(({ name }) => name.trim()).sort());
	if (!fresh.variants.on || !typed.variants.on || names(fresh) !== names(typed))
		return typed.variants;
	const attributes = typed.variants.attributes.map((attribute) => {
		const other = fresh.variants.attributes.find(
			({ name }) => name === attribute.name.trim(),
		);
		return {
			...attribute,
			values: [...new Set([...attribute.values, ...(other?.values ?? [])])],
		};
	});
	const index = (values: Values) =>
		new Map(rowsOf(values).map((row) => [combinationKey(row.options), row]));
	const [old, mine, theirs] = [before, typed, fresh].map(index);
	const edits: Record<string, VariantEdit> = {};
	const table = { on: true, attributes, edits: typed.variants.edits };
	for (const row of variantRows(table, price)) {
		const key = combinationKey(row.options);
		const was = old.get(key);
		const now = mine.get(key);
		const server = theirs.get(key);
		const isOn = (cell?: VariantRow) => !!cell?.on;
		const on = isOn(now) === isOn(was) ? isOn(server) : isOn(now);
		const edit: VariantEdit = { off: !on, stock: now?.stock || undefined };
		for (const cell of cells) {
			const same = cell === "price" ? samePrice : sameText;
			const typedText = now?.[cell] ?? "";
			const changed = now?.on && !same(typedText, was?.on ? was[cell] : "");
			const text = !changed && server?.on ? server[cell] : typedText;
			if (cell !== "price" || !samePrice(text, price)) edit[cell] = text;
		}
		edits[row.key] = edit;
	}
	return { on: true, attributes, edits };
}

/**
 * Three-way merge after a conflict. `before` is the form before the employee
 * typed. A changed field keeps the typed text, and the other fields take the
 * new version of the server.
 */
export function mergeValues(
	before: Values,
	typed: Values,
	fresh: Values,
): Values {
	const pick = (
		key: "name" | "category" | "unit" | "sku" | "barcode" | "description",
	) => (sameText(typed[key], before[key]) ? fresh[key] : typed[key]);
	const price = samePrice(typed.price, before.price)
		? fresh.price
		: typed.price;
	return {
		...typed,
		name: pick("name"),
		category: pick("category"),
		unit: pick("unit"),
		sku: pick("sku"),
		barcode: pick("barcode"),
		price,
		extras:
			extrasText(typed) === extrasText(before) ? fresh.extras : typed.extras,
		description: pick("description"),
		characteristics:
			characteristicsText(typed) === characteristicsText(before)
				? fresh.characteristics
				: typed.characteristics,
		variants: mergeVariants(before, typed, fresh, price),
	};
}

export type FieldNames = Record<
	| "name"
	| "category"
	| "unit"
	| "price"
	| "extras"
	| "description"
	| "characteristics",
	string
>;
export type Difference = {
	key: string;
	label: string;
	/** Undefined when the side does not have this field. */
	server?: string;
	form?: string;
};
/**
 * What another employee changed, next to what the form has now. `typed` is the
 * form at the time of the conflict. Its saved changes are on the server too, so
 * they are not differences.
 */
export function differences(
	before: Values,
	typed: Values,
	fresh: Values,
	now: Values,
	t: FieldNames,
	show: {
		category: (id: string) => string;
		locale: "uz" | "ru";
		/** Names of the codes, when the seller sees them. */
		codes?: { code: string; barcode: string };
	},
): Difference[] {
	function money(text: string) {
		const minor = parseMoney(text);
		return minor === undefined
			? text
			: formatMoney({ amount_minor: minor, currency: "UZS" }, show.locale);
	}
	/** Text of each field. A key names the same field in the three forms. */
	function describe(values: Values) {
		const fields = new Map<string, { label: string; text: string }>();
		const add = (label: string, text: string, key = label) =>
			fields.set(key, { label, text: text.trim() });
		const addCells = (
			row: Pick<VariantRow, "sku" | "barcode" | "price">,
			start = "",
			key = "",
		) => {
			if (show.codes) {
				add(start + show.codes.code, row.sku, `${key}sku`);
				add(start + show.codes.barcode, row.barcode, `${key}barcode`);
			}
			add(start + t.price, money(row.price), `${key}price`);
		};
		add(t.name, values.name);
		add(t.category, show.category(values.category));
		add(t.unit, values.unit);
		const extras = values.extras.map(
			({ name, price }) => `${name.trim()}: ${money(price)}`,
		);
		add(t.extras, extras.sort().join(", "));
		add(t.description, values.description);
		add(
			t.characteristics,
			filledCharacteristics(values)
				.map(({ name, value }) => `${name}: ${value}`)
				.join(", "),
		);
		if (!values.variants.on) addCells(values);
		for (const row of rowsOf(values))
			if (row.on) addCells(row, `${row.name}: `, combinationKey(row.options));
		return fields;
	}
	const [old, own, server, form] = [before, typed, fresh, now].map(describe);
	return [...new Map([...old, ...server])]
		.filter(([key]) => {
			const text = server.get(key)?.text;
			return old.get(key)?.text !== text && own.get(key)?.text !== text;
		})
		.map(([key, { label }]) => ({
			key,
			label,
			server: server.get(key)?.text,
			form: form.get(key)?.text,
		}));
}
