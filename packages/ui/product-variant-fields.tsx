import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import {
	controlClass,
	FormField,
	MoneyInput,
	QuantityInput,
	VariantBuilder,
} from "./components";
import { formatMoney, groupMoney, parseMoney } from "./format";
import { Switch, VariantList, VariantMatrix } from "./inputs";
import {
	maxAttributes,
	usedAttributes,
	type Attribute,
	type VariantEdit,
	type VariantRow,
	type VariantValues,
} from "./product-variants";

const uz = {
	title: "Variantlar",
	hint: "Rangi, o‘lchami yoki boshqa farqi bo‘lsa, yoqing",
	locked:
		"Qoldiq omborga yozilgan. Xususiyatlar va qoldiqli variantlar o‘zgarmaydi",
	fixed:
		"Yaratilgan variantning rangi va o‘lchami o‘zgarmaydi. Uni o‘chirib, yangisini qo‘shing",
	removed: (names: string) => `Saqlaganda sotuvdan olinadi: ${names}`,
	pricesSaved: (all: number, saved: number) =>
		`Narxlar: ${all} tadan ${saved} tasi saqlandi`,
	priceNotSaved: "Narx saqlanmadi",
	names: ["Rang", "O‘lcham"],
	attribute: "Xususiyat nomi",
	attributeExample: "Masalan, Rang",
	values: (name: string) => `${name}: qiymatlar`,
	add: "Qiymat",
	addValue: (name: string) => `${name}: qiymat qo‘shish`,
	removeValue: (value: string) => `Qiymatni olib tashlash: ${value}`,
	removeAttribute: (name: string) => `Xususiyatni olib tashlash: ${name}`,
	addAttribute: "Yana xususiyat qo‘shish",
	onSale: "Qaysilari sotuvda bor?",
	summary: (all: number, on: number) => `${all} tadan ${on} tasi yoqilgan`,
	details: "SKU, narx va qoldiq",
	detailsOnly: "SKU va narx",
	variant: "Variant",
	barcode: "Shtrix-kod",
	barcodeExample: "Skanerlang yoki yozing",
	price: "Narx, so‘m",
	stock: (unit: string) => `Qoldiq, ${unit}`,
	noPrice: "Narx yo‘q",
	hasError: "Xato bor",
};
const ru: typeof uz = {
	title: "Варианты",
	hint: "Включите, если товар отличается цветом, размером или другим свойством",
	locked:
		"Остаток записан на склад. Свойства и варианты с остатком не меняются",
	fixed:
		"Цвет и размер созданного варианта не меняются. Удалите его и добавьте новый",
	removed: (names) => `При сохранении снимутся с продажи: ${names}`,
	pricesSaved: (all, saved) => `Цены: сохранено ${saved} из ${all}`,
	priceNotSaved: "Цена не сохранена",
	names: ["Цвет", "Размер"],
	attribute: "Название свойства",
	attributeExample: "Например, цвет",
	values: (name) => `${name}: значения`,
	add: "Значение",
	addValue: (name) => `${name}: добавить значение`,
	removeValue: (value) => `Удалить значение: ${value}`,
	removeAttribute: (name) => `Удалить свойство: ${name}`,
	addAttribute: "Добавить ещё свойство",
	onSale: "Что есть в продаже?",
	summary: (all, on) => `Включено ${on} из ${all}`,
	details: "SKU, цена и остаток",
	detailsOnly: "SKU и цена",
	variant: "Вариант",
	barcode: "Штрихкод",
	barcodeExample: "Введите или отсканируйте",
	price: "Цена, сум",
	stock: (unit) => `Остаток, ${unit}`,
	noPrice: "Нет цены",
	hasError: "Есть ошибка",
};

const tap = "min-h-(--size-tap)";
const subheading = "m-0 type-body-strong text-ink";
// The rows are a table when the card is wide, and a list that opens when it is not.
const columns =
	"@2xl:grid-cols-[minmax(0,1.1fr)_minmax(0,2.3fr)_minmax(0,1.8fr)_minmax(0,1.5fr)_minmax(0,1.1fr)]";
const columnsNoStock =
	"@2xl:grid-cols-[minmax(0,1.1fr)_minmax(0,2.3fr)_minmax(0,1.8fr)_minmax(0,1.5fr)]";
const cellLabel = "@2xl:sr-only";
const cellControl = cn(tap, "@2xl:mt-0 @2xl:px-2.5");

/** Usual names of the attributes. */
export const attributeNames = (russian: boolean) => (russian ? ru : uz).names;

/** Error keys of one row. product-form.tsx fills them. */
export const rowError = {
	sku: (key: string) => `variant-sku:${key}`,
	price: (key: string) => `variant-price:${key}`,
	stock: (key: string) => `variant-stock:${key}`,
};
export function rowErrors(key: string) {
	return [rowError.sku(key), rowError.price(key), rowError.stock(key)];
}

/** Attributes, the switch of each combination, and the SKU, price and stock of each variant. */
export function ProductVariants({
	ru: russian,
	values,
	rows,
	error,
	locked,
	fixed,
	removed = [],
	unsaved,
	opened,
	unit,
	stock,
	onHand,
	warehouse,
	onOpen,
	onChange,
}: {
	ru: boolean;
	values: VariantValues;
	rows: VariantRow[];
	error: (key: string) => string | undefined;
	/** A variant has stock, so the attributes must stay. */
	locked: boolean;
	/** Values of the saved variants of a product. The attributes stay with them. */
	fixed?: (attribute: string, value: string) => boolean;
	/** Names of the saved variants that the next save deletes. */
	removed?: string[];
	/** Keys of the rows with a price that the server did not save. */
	unsaved?: ReadonlySet<string>;
	/** Keys of the open rows in a narrow card. */
	opened: ReadonlySet<string>;
	unit: string;
	/** Undefined when the employee cannot write stock. */
	stock?: {
		disabled: boolean;
		/** Text and lock of a stock that is already sent. */
		sent: (row: VariantRow) => string | undefined;
	};
	/** Read-only stock of each row. */
	onHand?: (row: VariantRow) => string;
	/** The selection of the warehouse, when there is one to select. */
	warehouse?: ReactNode;
	onOpen: (key: string, open: boolean) => void;
	onChange: (update: (now: VariantValues) => VariantValues) => void;
}) {
	const t = russian ? ru : uz;
	const addButton = useRef<HTMLButtonElement>(null);
	const { attributes } = values;
	const used = usedAttributes(attributes);
	const live = rows.filter(({ on }) => on);
	const summary = t.summary(rows.length, live.length);
	const byValues = new Map(rows.map((row) => [row.values.join("\n"), row]));
	const cell = (...parts: string[]) => byValues.get(parts.join("\n"));
	const still = locked || !!fixed;
	const grid = stock || onHand ? columns : columnsNoStock;
	const sent = (row?: VariantRow) => !!row && !!stock?.sent(row);

	function setAttribute(key: string, change: Partial<Attribute>) {
		onChange((now) => ({
			...now,
			attributes: now.attributes.map((item) =>
				item.key === key ? { ...item, ...change } : item,
			),
		}));
	}
	function setEdit(key: string, change: VariantEdit) {
		onChange((now) => ({
			...now,
			edits: { ...now.edits, [key]: { ...now.edits[key], ...change } },
		}));
	}
	function added(now: Attribute[]): Attribute[] {
		const name = t.names.find((text) =>
			now.every((item) => item.name !== text),
		);
		return [...now, { key: crypto.randomUUID(), name: name ?? "", values: [] }];
	}

	return (
		<section
			aria-label={t.title}
			className="@container grid min-w-0 gap-4 rounded-md border border-divider bg-panel p-4 shadow-card md:p-5"
		>
			<Switch
				className="justify-between gap-4"
				aria-label={t.title}
				checked={values.on}
				disabled={still}
				onChange={(e) => {
					const on = e.target.checked;
					onChange((now) => ({
						...now,
						on,
						attributes:
							on && !now.attributes.length ? added([]) : now.attributes,
					}));
				}}
			>
				<span className="grid gap-0.5">
					<span className="type-heading text-ink">{t.title}</span>
					<span className="type-small text-muted">
						{fixed ? t.fixed : locked ? t.locked : t.hint}
					</span>
				</span>
			</Switch>
			{values.on && (
				<>
					<div className="grid min-w-0 gap-4 border-t border-divider pt-4">
						{attributes.map((item) => {
							const name = item.name.trim() || t.attribute;
							return (
								<div key={item.key} className="grid min-w-0 gap-2">
									<div className="flex items-start gap-2">
										<div className="max-w-72 min-w-0 flex-1">
											<FormField
												label={t.attribute}
												error={error(`attribute:${item.key}`)}
											>
												{(props) => (
													<input
														{...props}
														className={cn(controlClass, tap)}
														placeholder={t.attributeExample}
														disabled={still}
														value={item.name}
														onChange={(e) =>
															setAttribute(item.key, { name: e.target.value })
														}
													/>
												)}
											</FormField>
										</div>
										{attributes.length > 1 && !still && (
											<Button
												variant="ghost"
												className="mt-6.5 size-(--size-tap) p-0"
												aria-label={t.removeAttribute(name)}
												onClick={() => {
													onChange((now) => ({
														...now,
														attributes: now.attributes.filter(
															(other) => other.key !== item.key,
														),
													}));
													requestAnimationFrame(() =>
														addButton.current?.focus(),
													);
												}}
											>
												<Trash2
													aria-hidden="true"
													size={20}
													strokeWidth={1.8}
												/>
											</Button>
										)}
									</div>
									<VariantBuilder
										label={t.values(name)}
										add={t.add}
										addLabel={t.addValue(name)}
										removeLabel={t.removeValue}
										values={item.values}
										locked={
											fixed ? (value) => fixed(item.name.trim(), value) : locked
										}
										error={error(`values:${item.key}`)}
										onChange={(next) =>
											setAttribute(item.key, { values: next })
										}
									/>
								</div>
							);
						})}
						{attributes.length < maxAttributes && !still && (
							<Button
								ref={addButton}
								variant="secondary"
								className={cn(tap, "justify-self-start")}
								onClick={() =>
									onChange((now) => ({
										...now,
										attributes: added(now.attributes),
									}))
								}
							>
								<Plus aria-hidden="true" size={18} />
								{t.addAttribute}
							</Button>
						)}
					</div>

					{rows.length > 0 && (
						<div className="grid min-w-0 gap-2">
							<h3 className={subheading}>{t.onSale}</h3>
							{used.length === 2 ? (
								<VariantMatrix
									caption={t.onSale}
									corner={used[0].name}
									rows={used[0].values}
									columns={used[1].values}
									enabled={(row, column) => !!cell(row, column)?.on}
									locked={(row, column) => sent(cell(row, column))}
									onToggle={(row, column, on) => {
										const found = cell(row, column);
										if (found) setEdit(found.key, { off: !on });
									}}
									summary={summary}
								/>
							) : (
								<VariantList
									caption={t.onSale}
									items={rows.map((row) => ({ ...row, locked: sent(row) }))}
									onToggle={(key, on) => setEdit(key, { off: !on })}
									summary={summary}
								/>
							)}
							{removed.length > 0 && (
								<output className="type-small text-warning">
									{t.removed(removed.join(", "))}
								</output>
							)}
							{error("variants") && (
								<span className="type-small text-danger">
									{error("variants")}
								</span>
							)}
						</div>
					)}

					{live.length > 0 && (
						<div className="grid min-w-0 gap-2">
							<h3 className={subheading}>
								{stock || onHand ? t.details : t.detailsOnly}
							</h3>
							{!!unsaved?.size && (
								<span className="type-small text-warning">
									{t.pricesSaved(live.length, live.length - unsaved.size)}
								</span>
							)}
							{warehouse}
							<div
								aria-hidden="true"
								className={cn(
									"hidden gap-2 rounded-sm bg-panel-sunken px-2 py-2.5 type-caption text-muted @2xl:grid",
									grid,
								)}
							>
								<span>{t.variant}</span>
								<span>SKU *</span>
								<span>{t.barcode}</span>
								<span className="text-end">{t.price}</span>
								{(stock || onHand) && (
									<span className="text-end">{t.stock(unit)}</span>
								)}
							</div>
							<ul className="m-0 grid min-w-0 list-none p-0">
								{live.map((row) => (
									<Row
										key={row.key}
										t={t}
										russian={russian}
										row={row}
										edit={values.edits[row.key]}
										open={opened.has(row.key)}
										unit={unit}
										grid={grid}
										unsaved={!!unsaved?.has(row.key)}
										onHand={onHand?.(row)}
										stock={
											stock && {
												disabled: stock.disabled || sent(row),
												hint: stock.sent(row),
											}
										}
										error={error}
										onOpen={onOpen}
										onEdit={setEdit}
									/>
								))}
							</ul>
						</div>
					)}
				</>
			)}
		</section>
	);
}

function Row({
	t,
	russian,
	row,
	edit,
	open,
	unit,
	grid,
	unsaved,
	stock,
	onHand,
	error,
	onOpen,
	onEdit,
}: {
	t: typeof uz;
	russian: boolean;
	row: VariantRow;
	edit?: VariantEdit;
	open: boolean;
	unit: string;
	/** Columns of a wide card. */
	grid: string;
	unsaved: boolean;
	stock?: { disabled: boolean; hint?: string };
	onHand?: string;
	error: (key: string) => string | undefined;
	onOpen: (key: string, open: boolean) => void;
	onEdit: (key: string, change: VariantEdit) => void;
}) {
	const minor = parseMoney(row.price);
	const wrong = rowErrors(row.key).some((key) => error(key));
	return (
		<li
			className={cn(
				"min-w-0 border-t border-divider @2xl:grid @2xl:items-start @2xl:gap-2 @2xl:px-2 @2xl:py-2",
				grid,
			)}
		>
			<span className="hidden min-h-(--size-tap) items-center font-semibold wrap-anywhere text-ink @2xl:flex">
				{row.name}
			</span>
			<button
				type="button"
				aria-expanded={open}
				className="flex min-h-14 w-full min-w-0 items-center gap-3 border-0 bg-transparent px-0 py-2 text-start text-ink @2xl:hidden"
				onClick={() => onOpen(row.key, !open)}
			>
				<span className="grid min-w-0 flex-1">
					<span className="font-semibold wrap-anywhere">{row.name}</span>
					<span className="truncate font-mono type-small text-muted">
						{row.sku}
					</span>
					{wrong && !open && (
						<span className="type-small text-danger">{t.hasError}</span>
					)}
				</span>
				<span
					className={cn(
						"shrink-0 tabular-nums",
						unsaved
							? "type-small font-semibold text-warning"
							: minor === undefined
								? "type-small text-muted"
								: "font-semibold",
					)}
				>
					{unsaved
						? t.priceNotSaved
						: minor === undefined
							? t.noPrice
							: formatMoney(
									{ amount_minor: minor, currency: "UZS" },
									russian ? "ru" : "uz",
								)}
				</span>
				<ChevronDown
					aria-hidden="true"
					size={18}
					className={cn("shrink-0 text-muted", open && "rotate-180")}
				/>
			</button>
			<div
				className={cn(
					"grid min-w-0 gap-3 pb-4 @2xl:contents",
					!open && "@max-2xl:hidden",
				)}
			>
				<FormField
					label="SKU"
					required
					labelClassName={cellLabel}
					error={error(rowError.sku(row.key))}
				>
					{(props) => (
						<input
							{...props}
							required
							aria-label={`${row.name} SKU`}
							autoCapitalize="off"
							autoComplete="off"
							spellCheck={false}
							className={cn(controlClass, cellControl, "font-mono")}
							value={row.sku}
							onChange={(e) => onEdit(row.key, { sku: e.target.value })}
							onBlur={() => {
								// An empty field takes the generated SKU again.
								if (edit?.sku !== undefined && !edit.sku.trim())
									onEdit(row.key, { sku: undefined });
							}}
						/>
					)}
				</FormField>
				<FormField label={t.barcode} labelClassName={cellLabel}>
					{(props) => (
						<input
							{...props}
							aria-label={`${row.name} ${t.barcode}`}
							inputMode="numeric"
							autoComplete="off"
							className={cn(
								controlClass,
								cellControl,
								"font-mono placeholder:font-sans @2xl:placeholder:text-transparent",
							)}
							placeholder={t.barcodeExample}
							value={row.barcode}
							onChange={(e) => onEdit(row.key, { barcode: e.target.value })}
							onKeyDown={(e) => {
								// A barcode scanner types Enter after the code.
								if (e.key === "Enter") e.preventDefault();
							}}
						/>
					)}
				</FormField>
				<FormField
					label={t.price}
					labelClassName={cellLabel}
					hint={unsaved ? t.priceNotSaved : undefined}
					error={error(rowError.price(row.key))}
				>
					{(props) => (
						<MoneyInput
							{...props}
							aria-label={`${row.name} ${t.price}`}
							pattern={undefined}
							placeholder="0"
							className={cellControl}
							value={row.price}
							onChange={(e) => onEdit(row.key, { price: e.target.value })}
							onBlur={() => {
								if (edit?.price === undefined) return;
								// An empty field takes the shared price again.
								const price = edit.price.trim()
									? groupMoney(edit.price)
									: undefined;
								if (price !== edit.price) onEdit(row.key, { price });
							}}
						/>
					)}
				</FormField>
				{onHand !== undefined && (
					<span className="flex min-h-(--size-tap) items-center justify-between gap-3 @2xl:justify-end">
						<span className="type-small font-semibold text-ink @2xl:sr-only">
							{t.stock(unit)}
						</span>
						<span className="text-muted tabular-nums">{onHand}</span>
					</span>
				)}
				{stock && (
					<FormField
						label={t.stock(unit)}
						labelClassName={cellLabel}
						hint={stock.hint}
						error={error(rowError.stock(row.key))}
					>
						{(props) => (
							<QuantityInput
								{...props}
								aria-label={`${row.name} ${t.stock(unit)}`}
								pattern={undefined}
								placeholder="0"
								className={cellControl}
								disabled={stock.disabled}
								value={row.stock}
								onChange={(e) => onEdit(row.key, { stock: e.target.value })}
							/>
						)}
					</FormField>
				)}
			</div>
		</li>
	);
}
