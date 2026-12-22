import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	Check,
	ChevronLeft,
	CircleAlert,
	CircleCheck,
	Plus,
	Trash2,
} from "lucide-react";
import {
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from "react";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import {
	controlClass,
	FormField,
	MoneyInput,
	QuantityInput,
	Select,
} from "./components";
import { groupMoney, parseMoney, parseQuantity } from "./format";
import { ImageQueue } from "./image-queue";
import { ProductImages, readyImages, uploadNote } from "./product-images";
import {
	combinationKey,
	ProductSave,
	type ProductDraft,
	type SaveStep,
} from "./product-save";
import { ProductVariants, rowError, rowErrors } from "./product-variant-fields";
import {
	repeatedSkus,
	usedAttributes,
	variantRows,
	type VariantRow,
	type VariantValues,
} from "./product-variants";
import { ProductBadge } from "./products";
import { ApiError, request, type Store } from "./session";
import { LockedNotice } from "./states";

const uz = {
	back: "Mahsulotlar",
	title: "Yangi mahsulot",
	denied:
		"Mahsulot yaratishga ruxsatingiz yo‘q. Do‘kon egasiga murojaat qiling.",
	images: "Rasmlar",
	optional: "Ixtiyoriy",
	main: "Asosiy",
	name: "Nomi",
	nameExample: "Masalan, Paxta ko‘ylak",
	category: "Kategoriya",
	pickCategory: "Kategoriyani tanlang",
	noCategory: "Do‘konda hali kategoriya yo‘q",
	addCategory: "Kategoriya yaratish",
	loading: "Yuklanmoqda…",
	loadFailed: "Yuklab bo‘lmadi",
	retry: "Qayta urinish",
	unit: "Birlik",
	skuHint: "Do‘konda takrorlanmaydi",
	skuStart: "SKU boshlanishi",
	skuStartHint: "Har bir variantga uning qiymatlari qo‘shiladi",
	barcode: "Shtrix-kod",
	barcodeExample: "Skanerlang yoki yozing",
	prices: "Narx va qoldiq",
	pricesOnly: "Narx",
	price: "Sotuv narxi",
	sharedPrice: "Umumiy narx",
	sharedPriceHint:
		"Hamma variantga yoziladi, ro‘yxatda alohida o‘zgartirsa bo‘ladi",
	priceHint: (unit: string) => `1 ${unit} uchun`,
	som: "so‘m",
	stock: "Boshlang‘ich qoldiq",
	stockHint: (warehouse: string) => `Ixtiyoriy. Ombor: ${warehouse}`,
	stockSent: "Omborga yozilgan",
	stockUnknown: "Javob kelmadi. Shu qoldiq qayta yuboriladi",
	noWarehouse: "Qoldiq yozish uchun ombor yo‘q",
	warehouse: "Ombor",
	pickWarehouse: "Omborni tanlang",
	extras: "Qo‘shimchalar",
	extrasHint: "Xaridor pul to‘lab qo‘shadigan narsa, masalan, sovg‘a qutisi",
	addExtra: "Qo‘shimcha qo‘shish",
	extraName: "Qo‘shimcha nomi",
	extraPrice: "Qo‘shimcha narxi",
	extraKind: "Hisoblash",
	perUnit: "Har birlikka",
	perLine: "Satrga bir marta",
	removeExtra: (name: string) => `Qo‘shimchani olib tashlash: ${name}`,
	needed: "E’lon uchun kerak",
	done: "Tayyor",
	missing: "Kiritilmagan",
	readyNote:
		"Hammasi tayyor. E’lon qilingach, mahsulot vitrinada ko‘rinadi va qoralamaga qaytmaydi.",
	missingNote:
		"Qoralamani hozir ham saqlash mumkin. E’lon qilish uchun yetishmaganini kiriting.",
	saveDraft: "Qoralama saqlash",
	publish: "E’lon qilish",
	saveChanges: "O‘zgarishlarni saqlash",
	saving: "Saqlanmoqda…",
	steps: {
		product: "Sahifani yopmang: mahsulot yozilmoqda",
		price: "Sahifani yopmang: narxlar yozilmoqda",
		stock: "Sahifani yopmang: qoldiq yozilmoqda",
		publish: "Sahifani yopmang: mahsulot e’lon qilinmoqda",
	},
	unsaved: "Saqlanmagan o‘zgarishlar bor",
	draftSaved: "Qoralama saqlandi. Xaridorlarga ko‘rinmaydi",
	noChanges: "O‘zgarish yo‘q",
	published: "Mahsulot e’lon qilindi",
	openShop: "Vitrinada ochish",
	required: "Majburiy maydon",
	wrongMoney: "Narxni raqam bilan yozing, masalan, 189 000",
	wrongQuantity: "Miqdorni raqam bilan yozing, masalan, 3,5",
	wholeQuantity: "Dona butun son bo‘ladi",
	keptPrice: "Saqlangan narxni bo‘sh qoldirib bo‘lmaydi",
	sameExtra: "Bu nomli qo‘shimcha bor",
	skuTaken: "Bu SKU do‘konda bor. Boshqasini yozing",
	skuRepeated: "Bu SKU formada takrorlangan",
	variants: "Variantlar",
	needValue: "Kamida bitta qiymat qo‘shing",
	needVariant: "Kamida bitta variantni yoqing",
	sameAttribute: "Bu nomli xususiyat bor",
	variantUsed:
		"Variantda qoldiq yoki buyurtma bor, uni olib tashlab bo‘lmaydi. Qayta yoqing",
	check: "Belgilangan maydonlarni tekshiring",
	partial: "Mahsulot qoralama bo‘lib saqlandi, lekin qolgani yozilmadi.",
	limit: "Tarifdagi mahsulot limiti tugagan",
	forbidden: "Bu amalga ruxsat yo‘q",
	conflict: "Ma’lumot shu orada o‘zgargan. Qayta saqlang",
	offline: "Internet aloqasi uzildi. Qayta saqlang",
	invalid: "Server ma’lumotni qabul qilmadi. Maydonlarni tekshiring",
	failed: "Saqlanmadi. Qayta urining",
	firstCategory: "Birinchi kategoriyani yarating",
	firstCategoryText:
		"Do‘koningizda hali kategoriya yo‘q. Shu yerda yaratsangiz, formaga o‘zi qo‘yiladi.",
	categoryName: "Kategoriya nomi",
	parent: "Qaysi kategoriya ichida",
	root: "Asosiy daraja",
	cancel: "Bekor qilish",
};
const ru: typeof uz = {
	back: "Товары",
	title: "Новый товар",
	denied: "У вас нет права создавать товары. Обратитесь к владельцу магазина.",
	images: "Фото",
	optional: "Необязательно",
	main: "Основное",
	name: "Название",
	nameExample: "Например, хлопковая рубашка",
	category: "Категория",
	pickCategory: "Выберите категорию",
	noCategory: "В магазине пока нет категорий",
	addCategory: "Создать категорию",
	loading: "Загрузка…",
	loadFailed: "Не удалось загрузить",
	retry: "Повторить",
	unit: "Единица измерения",
	skuHint: "Не повторяется в магазине",
	skuStart: "Начало SKU",
	skuStartHint: "К каждому варианту добавляются его значения",
	barcode: "Штрихкод",
	barcodeExample: "Введите или отсканируйте",
	prices: "Цена и остаток",
	pricesOnly: "Цена",
	price: "Цена продажи",
	sharedPrice: "Общая цена",
	sharedPriceHint: "Для всех вариантов. В списке можно изменить каждую цену",
	priceHint: (unit) => `За 1 ${unit}`,
	som: "сум",
	stock: "Начальный остаток",
	stockHint: (warehouse) => `Необязательно. Склад: ${warehouse}`,
	stockSent: "Записано на склад",
	stockUnknown: "Ответ не получен. Этот остаток будет отправлен ещё раз",
	noWarehouse: "Нет склада, на который можно записать остаток",
	warehouse: "Склад",
	pickWarehouse: "Выберите склад",
	extras: "Дополнения",
	extrasHint: "Платное дополнение, например подарочная коробка",
	addExtra: "Добавить дополнение",
	extraName: "Название дополнения",
	extraPrice: "Цена дополнения",
	extraKind: "Расчёт",
	perUnit: "За каждую единицу",
	perLine: "Один раз за строку",
	removeExtra: (name) => `Удалить дополнение: ${name}`,
	needed: "Нужно для публикации",
	done: "Готово",
	missing: "Не заполнено",
	readyNote:
		"Всё готово. После публикации товар появится на витрине и не вернётся в черновики.",
	missingNote:
		"Черновик можно сохранить уже сейчас. Для публикации заполните недостающее.",
	saveDraft: "Сохранить черновик",
	publish: "Опубликовать",
	saveChanges: "Сохранить изменения",
	saving: "Сохранение…",
	steps: {
		product: "Не закрывайте страницу: сохраняется товар",
		price: "Не закрывайте страницу: сохраняются цены",
		stock: "Не закрывайте страницу: сохраняется остаток",
		publish: "Не закрывайте страницу: товар публикуется",
	},
	unsaved: "Есть несохранённые изменения",
	draftSaved: "Черновик сохранён. Покупатели его не видят",
	noChanges: "Нет изменений",
	published: "Товар опубликован",
	openShop: "Открыть на витрине",
	required: "Обязательное поле",
	wrongMoney: "Введите цену цифрами, например 189 000",
	wrongQuantity: "Введите количество цифрами, например 3,5",
	wholeQuantity: "Штуки указываются целым числом",
	keptPrice: "Сохранённую цену нельзя оставить пустой",
	sameExtra: "Дополнение с таким названием уже есть",
	skuTaken: "Такой SKU уже есть в магазине. Введите другой",
	skuRepeated: "Этот SKU повторяется в форме",
	variants: "Варианты",
	needValue: "Добавьте хотя бы одно значение",
	needVariant: "Включите хотя бы один вариант",
	sameAttribute: "Свойство с таким названием уже есть",
	variantUsed:
		"У варианта есть остаток или заказ, его нельзя удалить. Включите его снова",
	check: "Проверьте отмеченные поля",
	partial: "Товар сохранён как черновик, но остальное не записано.",
	limit: "Лимит товаров по тарифу исчерпан",
	forbidden: "Нет права на это действие",
	conflict: "Данные за это время изменились. Сохраните ещё раз",
	offline: "Нет связи с интернетом. Сохраните ещё раз",
	invalid: "Сервер не принял данные. Проверьте поля",
	failed: "Не удалось сохранить. Повторите",
	firstCategory: "Создайте первую категорию",
	firstCategoryText:
		"В магазине пока нет категорий. Созданная здесь категория сразу подставится в форму.",
	categoryName: "Название категории",
	parent: "Внутри какой категории",
	root: "Верхний уровень",
	cancel: "Отмена",
};
type Copy = typeof uz;

/** The API keeps the Uzbek unit. Prices and orders compare this text. */
const units: [string, string][] = [
	["dona", "штука"],
	["kg", "кг"],
	["litr", "литр"],
	["metr", "метр"],
];
function unitCode(text: string) {
	const typed = text.trim();
	return (
		units.find((names) => names.includes(typed.toLowerCase()))?.[0] ?? typed
	);
}
function unitName(text: string, russian: boolean) {
	const code = unitCode(text);
	return units.find(([name]) => name === code)?.[russian ? 1 : 0] ?? code;
}

type Category = { id: string; name: string; parent_id: string | null };
type Warehouse = { id: string; name: string; branch_name: string };
type Extra = { key: string; name: string; price: string; perLine: boolean };
type Values = {
	name: string;
	category: string;
	unit: string;
	sku: string;
	barcode: string;
	price: string;
	stock: string;
	warehouse: string;
	extras: Extra[];
	variants: VariantValues;
};
const empty: Values = {
	name: "",
	category: "",
	unit: "dona",
	sku: "",
	barcode: "",
	price: "",
	stock: "",
	warehouse: "",
	extras: [],
	variants: { on: false, attributes: [], edits: {} },
};

async function all<T>(path: string, signal: AbortSignal) {
	const items: T[] = [];
	let cursor = "";
	do {
		const page = await request<{ items: T[]; next_cursor?: string }>(
			`${path}?limit=100${cursor && "&cursor=" + encodeURIComponent(cursor)}`,
			{ signal },
		);
		items.push(...page.items);
		cursor = page.next_cursor ?? "";
	} while (cursor);
	return items;
}
/** "Erkaklar › Ko‘ylaklar" for each category, in alphabetical order. */
function categoryPaths(items: Category[]) {
	const byId = new Map(items.map((item) => [item.id, item]));
	return items
		.map(({ id }) => {
			const names: string[] = [];
			let at = byId.get(id);
			// The database rejects cycles. The bound protects the page from bad data.
			while (at && names.length < 20) {
				names.unshift(at.name);
				at = byId.get(at.parent_id ?? "");
			}
			return { id, label: names.join(" › ") };
		})
		.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Checks the form. Errors use the field name. Extras use "name:" or "price:"
 * and attributes use "attribute:" or "values:", each with the key.
 */
function check(
	values: Values,
	rows: VariantRow[],
	t: Copy,
	save: ProductSave,
	canStock: boolean,
) {
	const errors: Record<string, string> = {};
	const unit = unitCode(values.unit);
	const draft: ProductDraft = {
		name: values.name.trim(),
		category: values.category,
		unit,
		images: [],
		variants: [],
		extras: [],
	};
	for (const key of ["name", "category", "unit"] as const)
		if (!draft[key]) errors[key] = t.required;
	if (!values.sku.trim()) errors.sku = t.required;

	/** Adds one variant. `at` gives the error keys of its fields. */
	function add(
		row: Pick<VariantRow, "options" | "sku" | "barcode" | "price" | "stock">,
		at: { sku: string; price: string; stock: string },
	) {
		const { options } = row;
		const variant: ProductDraft["variants"][number] = {
			options,
			sku: row.sku.trim(),
			barcode: row.barcode.trim(),
		};
		draft.variants.push(variant);
		if (!variant.sku) errors[at.sku] = t.required;
		if (row.price.trim()) {
			variant.price = parseMoney(row.price);
			if (variant.price === undefined) errors[at.price] = t.wrongMoney;
		} else if (save.priced.has(combinationKey(options)))
			errors[at.price] = t.keptPrice;
		if (!canStock || save.stockOf(options) !== "open" || !row.stock.trim())
			return;
		const quantity = parseQuantity(row.stock);
		if (quantity === undefined) errors[at.stock] = t.wrongQuantity;
		else if (unit === "dona" && quantity.includes("."))
			errors[at.stock] = t.wholeQuantity;
		else if (quantity !== "0") {
			if (values.warehouse)
				variant.stock = { warehouse: values.warehouse, quantity };
			else errors.warehouse = t.required;
		}
	}
	if (values.variants.on) {
		const { attributes } = values.variants;
		const used = usedAttributes(attributes);
		if (!used.length && attributes.length)
			errors[`values:${attributes[0].key}`] = t.needValue;
		const attributeNames = new Set<string>();
		for (const { key, name } of used) {
			if (!name.trim()) errors[`attribute:${key}`] = t.required;
			else if (attributeNames.has(name.trim()))
				errors[`attribute:${key}`] = t.sameAttribute;
			attributeNames.add(name.trim());
		}
		const live = rows.filter(({ on }) => on);
		if (used.length && !live.length) errors.variants = t.needVariant;
		for (const row of live)
			add(row, {
				sku: rowError.sku(row.key),
				price: rowError.price(row.key),
				stock: rowError.stock(row.key),
			});
	} else
		add(
			{ ...values, options: {} },
			{ sku: "sku", price: "price", stock: "stock" },
		);
	const names = new Set<string>();
	for (const extra of values.extras) {
		const name = extra.name.trim();
		const minor = parseMoney(extra.price);
		if (!name) errors["name:" + extra.key] = t.required;
		else if (names.has(name)) errors["name:" + extra.key] = t.sameExtra;
		names.add(name);
		if (minor === undefined)
			errors["price:" + extra.key] = extra.price.trim()
				? t.wrongMoney
				: t.required;
		else draft.extras.push({ name, minor, oncePerLine: extra.perLine });
	}
	return { draft, errors };
}

function failure(error: unknown, t: Copy) {
	if (!(error instanceof ApiError)) return t.failed;
	if (error.status === 0) return t.offline;
	if (error.code === "SKU_TAKEN") return t.skuTaken;
	if (error.code === "VARIANT_USED") return t.variantUsed;
	if (error.code === "PRODUCT_LIMIT") return t.limit;
	if (error.status === 403) return t.forbidden;
	if (error.status === 409) return t.conflict;
	if (error.status === 422) return t.invalid;
	return t.failed;
}

const card =
	"grid gap-4 rounded-md border border-divider bg-panel p-4 shadow-card md:p-5";
const tap = "min-h-(--size-tap)";
const control = cn(controlClass, tap);
// The sticky panels must not cover a field that gets the keyboard focus.
const reachable =
	"[&_:is(input,select,button)]:scroll-mt-24 [&_:is(input,select,button)]:scroll-mb-44";

function Card({
	title,
	hint,
	children,
}: {
	title: string;
	hint?: string;
	children?: ReactNode;
}) {
	return (
		<section className={card}>
			<div className="grid gap-0.5">
				<h2 className="m-0 type-heading text-ink">{title}</h2>
				{hint && <span className="type-small text-muted">{hint}</span>}
			</div>
			{children}
		</section>
	);
}

function LoadFailed({ t, retry }: { t: Copy; retry: () => void }) {
	return (
		<div role="alert" className="flex flex-wrap items-center gap-2">
			<span className="type-small text-danger">{t.loadFailed}</span>
			<Button variant="ghost" className={tap} onClick={retry}>
				{t.retry}
			</Button>
		</div>
	);
}

/** Creates the first category of the store without leaving the form. */
function FirstCategory({
	t,
	path,
	onCreated,
}: {
	t: Copy;
	path: string;
	onCreated: (id: string) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	const unsure = useRef(false);
	async function create() {
		if (working.current) return;
		const wanted = name.trim();
		if (!wanted) return setError(t.required);
		working.current = true;
		setBusy(true);
		setError("");
		try {
			// After a lost answer the category can already exist.
			const found = unsure.current
				? (await all<Category>(path, new AbortController().signal)).find(
						(item) => item.name === wanted && !item.parent_id,
					)
				: undefined;
			unsure.current = true;
			const { id } =
				found ??
				(await request<{ id: string }>(path, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: wanted }),
				}));
			await onCreated(id);
			setOpen(false);
		} catch (e) {
			setError(failure(e, t));
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!working.current) setOpen(next);
			}}
		>
			<Dialog.Trigger
				render={<Button variant="secondary" className={cn(tap, "w-full")} />}
			>
				<Plus aria-hidden="true" size={18} />
				{t.addCategory}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-x-0 bottom-0 z-50 rounded-t-lg bg-panel-raised px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] text-ink shadow-pop md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-[26rem] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-md md:p-5">
					<form
						noValidate
						className="grid gap-3"
						onSubmit={(e) => {
							e.preventDefault();
							// React sends the event of a portal to the product form too.
							e.stopPropagation();
							void create();
						}}
					>
						<span
							aria-hidden="true"
							className="mx-auto h-1 w-9 rounded-full bg-divider md:hidden"
						/>
						<Dialog.Title className="m-0 type-heading text-ink">
							{t.firstCategory}
						</Dialog.Title>
						<Dialog.Description className="m-0 text-muted">
							{t.firstCategoryText}
						</Dialog.Description>
						<FormField label={t.categoryName} required error={error}>
							{(props) => (
								<input
									{...props}
									required
									className={control}
									value={name}
									onChange={(e) => setName(e.target.value)}
								/>
							)}
						</FormField>
						<FormField label={t.parent}>
							{(props) => (
								<Select {...props} className={cn(tap, "mt-1.5")}>
									<option value="">{t.root}</option>
								</Select>
							)}
						</FormField>
						<div className="mt-1 flex flex-wrap gap-2">
							<Dialog.Close
								disabled={busy}
								render={
									<Button
										variant="secondary"
										className={cn(tap, "flex-[1_1_9rem]")}
									/>
								}
							>
								{t.cancel}
							</Dialog.Close>
							<Button
								type="submit"
								disabled={busy}
								className={cn(tap, "flex-[1_1_9rem]")}
							>
								{busy ? t.saving : t.addCategory}
							</Button>
						</div>
					</form>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

/** Creates a product, with or without variants, as a draft or published. */
export function ProductForm({
	store,
	ru: russian,
}: {
	store: Store;
	ru: boolean;
}) {
	const t = russian ? ru : uz;
	const root = `stores/${encodeURIComponent(store.store_id)}/`;
	const canWrite = !!store.permissions?.includes("catalog.write");
	const canStock = !!store.permissions?.includes("inventory.adjust");
	const canUpload = !!store.permissions?.includes("media.write");
	const client = useQueryClient();
	const categoriesKey = ["categories", store.store_id];
	const categories = useQuery({
		queryKey: categoriesKey,
		enabled: canWrite,
		queryFn: ({ signal }) => all<Category>(root + "categories", signal),
	});
	const warehouses = useQuery({
		queryKey: ["warehouses", store.store_id],
		enabled: canWrite && canStock,
		queryFn: ({ signal }) =>
			all<Warehouse>(root + "inventory/warehouses", signal),
	});
	const [typed, setTyped] = useState<Values>(empty);
	const [save] = useState(() => new ProductSave(store.store_id));
	const [queue] = useState(() => new ImageQueue(store.store_id));
	const images = useSyncExternalStore(queue.subscribe, queue.snapshot);
	const [savedImages, setSavedImages] = useState("");
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const [step, setStep] = useState<SaveStep>();
	const [saved, setSaved] = useState<Values>();
	const [showErrors, setShowErrors] = useState(false);
	const [takenSku, setTakenSku] = useState("");
	const [problem, setProblem] = useState("");
	const [failures, setFailures] = useState(0);
	const busy = useRef(false);
	const form = useRef<HTMLFormElement>(null);
	const message = useRef<HTMLDivElement>(null);
	const addButton = useRef<HTMLButtonElement>(null);
	const newExtra = useRef("");

	const only =
		warehouses.data?.length === 1 ? warehouses.data[0].id : typed.warehouse;
	const values = { ...typed, warehouse: only };
	const saving = step !== undefined;
	const withVariants = typed.variants.on;
	const rows = variantRows(typed.variants, typed.sku, typed.price);
	const { draft, errors } = check(values, rows, t, save, canStock);
	draft.images = readyImages(images);
	const uploading = uploadNote(images, russian);
	if (withVariants) {
		const live = rows.filter(({ on }) => on);
		const repeated = repeatedSkus(live);
		for (const row of live) {
			const sku = row.sku.trim();
			if (repeated.has(sku)) errors[rowError.sku(row.key)] = t.skuRepeated;
			else if (takenSku && sku === takenSku)
				errors[rowError.sku(row.key)] = t.skuTaken;
		}
	} else if (takenSku && typed.sku.trim() === takenSku) errors.sku = t.skuTaken;
	// A repeated or a taken SKU shows at once, the other errors after a save.
	const error = (key: string) =>
		showErrors || errors[key] === t.skuRepeated || errors[key] === t.skuTaken
			? errors[key]
			: undefined;
	const dirty =
		typed !== (saved ?? empty) || draft.images.join() !== savedImages;
	const isPublished = save.status === "published";
	const unit = unitName(typed.unit, russian);
	// A custom unit stays exactly as typed, so it can contain spaces.
	const unitText = units.some((names) => names.includes(typed.unit))
		? unit
		: typed.unit;
	const needed: [string, boolean][] = [
		[t.name, !!draft.name],
		[t.category, !!draft.category],
		[t.unit, !!draft.unit],
		["SKU", !!typed.sku.trim()],
		...(withVariants
			? [[t.variants, draft.variants.length > 0] as [string, boolean]]
			: []),
		[
			t.price,
			draft.variants.length > 0 &&
				draft.variants.every(({ price }) => price !== undefined),
		],
	];
	const ready = needed.every(([, ok]) => ok);

	function set(change: Partial<Values>) {
		setTyped((now) => ({ ...now, ...change }));
	}
	function setExtra(key: string, change: Partial<Extra>) {
		setTyped((now) => ({
			...now,
			extras: now.extras.map((extra) =>
				extra.key === key ? { ...extra, ...change } : extra,
			),
		}));
	}

	useEffect(() => () => queue.clear(), [queue]);
	useEffect(() => {
		if (!saving) return;
		const stay = (e: BeforeUnloadEvent) => e.preventDefault();
		window.addEventListener("beforeunload", stay);
		return () => window.removeEventListener("beforeunload", stay);
	}, [saving]);

	// The effect runs after React renders aria-invalid and enables the fields again.
	useEffect(() => {
		if (!failures) return;
		const invalid = form.current?.querySelector<HTMLElement>(
			"[aria-invalid=true], [data-invalid]",
		);
		(invalid ?? message.current)?.focus();
	}, [failures]);
	/** A closed row hides its fields on a phone, and a hidden field cannot get the focus. */
	function openRows(test: (row: VariantRow) => boolean) {
		const keys = rows
			.filter((row) => row.on && test(row))
			.map(({ key }) => key);
		if (keys.length) setOpened((now) => new Set([...now, ...keys]));
	}
	async function submit(publish: boolean) {
		// The ref also stops the second click of a double click.
		if (busy.current || uploading || (isPublished && !dirty)) return;
		setProblem("");
		if (Object.keys(errors).length) {
			setShowErrors(true);
			openRows((row) => rowErrors(row.key).some((key) => errors[key]));
			setProblem(t.check);
			setFailures((count) => count + 1);
			return;
		}
		busy.current = true;
		setShowErrors(false);
		setTakenSku("");
		try {
			await save.run(draft, publish, setStep);
			setSaved(typed);
			setSavedImages(draft.images.join());
			requestAnimationFrame(() => message.current?.focus());
		} catch (e) {
			if (e instanceof ApiError && e.code === "SKU_TAKEN") {
				const taken =
					e.fields.find(({ path }) => path === "sku")?.value ??
					draft.variants[0].sku;
				setTakenSku(taken);
				openRows((row) => row.sku.trim() === taken);
			}
			const text = failure(e, t);
			setProblem(
				save.id && save.status === "draft" ? `${t.partial} ${text}` : text,
			);
			setFailures((count) => count + 1);
		} finally {
			busy.current = false;
			setStep(undefined);
		}
	}

	const heading = (
		<header className="mb-4 grid justify-items-start gap-1">
			<Link
				to="/products"
				className={cn(
					tap,
					"inline-flex items-center gap-1 type-small font-semibold text-link no-underline",
				)}
			>
				<ChevronLeft aria-hidden="true" size={18} />
				{t.back}
			</Link>
			<div className="flex flex-wrap items-center gap-3">
				<h1 className="m-0 type-title-lg text-ink">
					{isPublished ? saved?.name : t.title}
				</h1>
				{canWrite && <ProductBadge status={save.status} ru={russian} />}
			</div>
		</header>
	);
	if (!canWrite)
		return (
			<>
				{heading}
				<LockedNotice>{t.denied}</LockedNotice>
			</>
		);

	const missing = needed.filter(([, ok]) => !ok).map(([label]) => label);
	const note = saving
		? t.steps[step]
		: uploading
			? uploading
			: dirty && (saved || ready)
				? t.unsaved
				: saved
					? isPublished
						? t.noChanges
						: t.draftSaved
					: "";
	const shopLink =
		isPublished && store.slug
			? `/?startapp=${encodeURIComponent(store.slug)}_${save.id}`
			: "";
	const stockState = save.stockOf({});
	const sent = stockState !== "open";
	const stockSent = {
		open: undefined,
		sent: t.stockUnknown,
		done: t.stockSent,
	};
	const warehouseHint = t.stockHint(
		warehouses.data?.find((item) => item.id === values.warehouse)?.name ?? "—",
	);
	const stockProblem = warehouses.isError ? (
		<LoadFailed t={t} retry={() => void warehouses.refetch()} />
	) : warehouses.data?.length === 0 ? (
		<LockedNotice>{t.noWarehouse}</LockedNotice>
	) : undefined;
	const stockTyped = withVariants
		? rows.some((row) => row.on && row.stock.trim())
		: !!typed.stock.trim();
	const warehouseField = (warehouses.data?.length ?? 0) > 1 && (
		<FormField
			label={t.warehouse}
			required={stockTyped}
			error={error("warehouse")}
		>
			{(props) => (
				<Select
					{...props}
					disabled={!withVariants && sent}
					className={cn(
						tap,
						"mt-1.5",
						props["aria-invalid"] && "border-danger",
					)}
					value={typed.warehouse}
					onChange={(e) => set({ warehouse: e.target.value })}
				>
					<option value="">{t.pickWarehouse}</option>
					{warehouses.data?.map((item) => (
						<option key={item.id} value={item.id}>
							{item.branch_name} › {item.name}
						</option>
					))}
				</Select>
			)}
		</FormField>
	);
	return (
		<>
			{heading}
			<form
				ref={form}
				noValidate
				aria-busy={saving}
				className={reachable}
				onSubmit={(e) => {
					e.preventDefault();
					void submit(false);
				}}
			>
				<div
					className={cn(
						"grid items-start gap-4",
						!isPublished && "xl:grid-cols-[minmax(0,1fr)_18rem] xl:gap-6",
					)}
				>
					<fieldset
						disabled={saving}
						className="m-0 grid min-w-0 gap-4 border-0 p-0"
					>
						{canUpload && (
							<Card title={t.images} hint={t.optional}>
								<ProductImages
									queue={queue}
									items={images}
									ru={russian}
									disabled={saving}
								/>
							</Card>
						)}
						<Card title={t.main}>
							<FormField label={t.name} required error={error("name")}>
								{(props) => (
									<input
										{...props}
										required
										className={control}
										placeholder={t.nameExample}
										value={typed.name}
										onChange={(e) => set({ name: e.target.value })}
									/>
								)}
							</FormField>
							<div className="grid items-start gap-4 md:grid-cols-2">
								<div className="grid gap-2">
									<FormField
										label={t.category}
										required
										hint={
											categories.data?.length === 0 ? t.noCategory : undefined
										}
										error={error("category")}
									>
										{(props) => (
											<Select
												{...props}
												required
												data-category
												className={cn(
													tap,
													"mt-1.5",
													props["aria-invalid"] && "border-danger",
												)}
												value={typed.category}
												onChange={(e) => set({ category: e.target.value })}
											>
												<option value="">
													{categories.isPending ? t.loading : t.pickCategory}
												</option>
												{categoryPaths(categories.data ?? []).map((item) => (
													<option key={item.id} value={item.id}>
														{item.label}
													</option>
												))}
											</Select>
										)}
									</FormField>
									{categories.isError && (
										<LoadFailed t={t} retry={() => void categories.refetch()} />
									)}
									{categories.data?.length === 0 && (
										<FirstCategory
											t={t}
											path={root + "categories"}
											onCreated={async (id) => {
												await client.refetchQueries({
													queryKey: categoriesKey,
												});
												set({ category: id });
												// The button of the dialog is gone, so the focus moves to the select.
												setTimeout(() =>
													form.current
														?.querySelector<HTMLElement>("[data-category]")
														?.focus(),
												);
											}}
										/>
									)}
								</div>
								<div className="grid gap-2">
									<FormField label={t.unit} required error={error("unit")}>
										{(props) => (
											<input
												{...props}
												required
												className={control}
												value={unitText}
												onChange={(e) => set({ unit: e.target.value })}
											/>
										)}
									</FormField>
									<div className="flex flex-wrap gap-2">
										{units.map((names) => {
											const on = unitCode(typed.unit) === names[0];
											return (
												<Button
													key={names[0]}
													variant="secondary"
													aria-pressed={on}
													className={cn(
														tap,
														"rounded-full type-small font-semibold shadow-none",
														on && "border-accent bg-accent-soft text-link",
													)}
													onClick={() => set({ unit: names[0] })}
												>
													{names[russian ? 1 : 0]}
												</Button>
											);
										})}
									</div>
								</div>
								<FormField
									label={withVariants ? t.skuStart : "SKU"}
									required
									hint={withVariants ? t.skuStartHint : t.skuHint}
									error={error("sku")}
								>
									{(props) => (
										<input
											{...props}
											required
											autoCapitalize="off"
											autoComplete="off"
											spellCheck={false}
											className={cn(control, "font-mono")}
											value={typed.sku}
											onChange={(e) => set({ sku: e.target.value })}
										/>
									)}
								</FormField>
								{!withVariants && (
									<FormField label={t.barcode}>
										{(props) => (
											<input
												{...props}
												inputMode="numeric"
												autoComplete="off"
												className={cn(
													control,
													"font-mono placeholder:font-sans",
												)}
												placeholder={t.barcodeExample}
												value={typed.barcode}
												onChange={(e) => set({ barcode: e.target.value })}
												onKeyDown={(e) => {
													// A barcode scanner types Enter after the code.
													if (e.key === "Enter") e.preventDefault();
												}}
											/>
										)}
									</FormField>
								)}
							</div>
						</Card>

						<Card title={canStock && !withVariants ? t.prices : t.pricesOnly}>
							<div className="grid items-start gap-4 md:grid-cols-2">
								<FormField
									label={withVariants ? t.sharedPrice : t.price}
									hint={
										withVariants ? t.sharedPriceHint : t.priceHint(unit || "…")
									}
									error={error("price")}
								>
									{(props) => (
										<MoneyInput
											{...props}
											affix={t.som}
											pattern={undefined}
											placeholder="0"
											className={tap}
											value={typed.price}
											onChange={(e) => set({ price: e.target.value })}
											onBlur={(e) => {
												const price = groupMoney(e.target.value);
												if (price !== typed.price) set({ price });
											}}
										/>
									)}
								</FormField>
								{canStock && !withVariants && (
									<div className="grid gap-4">
										{stockProblem ?? (
											<FormField
												label={t.stock}
												hint={stockSent[stockState] ?? warehouseHint}
												error={error("stock")}
											>
												{(props) => (
													<QuantityInput
														{...props}
														affix={unit}
														pattern={undefined}
														placeholder="0"
														className={tap}
														disabled={sent || !warehouses.data}
														value={typed.stock}
														onChange={(e) => set({ stock: e.target.value })}
													/>
												)}
											</FormField>
										)}
										{warehouseField}
									</div>
								)}
							</div>
						</Card>

						<ProductVariants
							ru={russian}
							values={typed.variants}
							rows={rows}
							error={error}
							locked={save.hasStock}
							opened={opened}
							unit={unit}
							stock={
								canStock
									? {
											disabled: !warehouses.data?.length,
											sent: ({ options }) => stockSent[save.stockOf(options)],
										}
									: undefined
							}
							warehouse={
								canStock &&
								(stockProblem ??
									(warehouseField || (
										<span className="type-small text-muted">
											{warehouseHint}
										</span>
									)))
							}
							onOpen={(key, open) =>
								setOpened((now) => {
									const next = new Set(now);
									if (open) next.add(key);
									else next.delete(key);
									return next;
								})
							}
							onChange={(update) =>
								setTyped((now) => ({ ...now, variants: update(now.variants) }))
							}
						/>

						<Card title={t.extras} hint={t.extrasHint}>
							{typed.extras.map((extra) => (
								<div
									key={extra.key}
									className="grid items-start gap-3 border-t border-divider pt-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.5fr)_auto]"
								>
									<FormField
										label={t.extraName}
										required
										error={error("name:" + extra.key)}
									>
										{(props) => (
											<input
												{...props}
												required
												className={control}
												ref={(input) => {
													if (!input || newExtra.current !== extra.key) return;
													newExtra.current = "";
													input.focus();
												}}
												value={extra.name}
												onChange={(e) =>
													setExtra(extra.key, { name: e.target.value })
												}
											/>
										)}
									</FormField>
									<FormField
										label={t.extraPrice}
										required
										error={error("price:" + extra.key)}
									>
										{(props) => (
											<MoneyInput
												{...props}
												required
												affix={t.som}
												pattern={undefined}
												placeholder="0"
												className={tap}
												value={extra.price}
												onChange={(e) =>
													setExtra(extra.key, { price: e.target.value })
												}
												onBlur={(e) => {
													const price = groupMoney(e.target.value);
													if (price !== extra.price)
														setExtra(extra.key, { price });
												}}
											/>
										)}
									</FormField>
									<FormField label={t.extraKind}>
										{(props) => (
											<Select
												{...props}
												className={cn(tap, "mt-1.5")}
												value={extra.perLine ? "line" : "unit"}
												onChange={(e) =>
													setExtra(extra.key, {
														perLine: e.target.value === "line",
													})
												}
											>
												<option value="unit">{t.perUnit}</option>
												<option value="line">{t.perLine}</option>
											</Select>
										)}
									</FormField>
									<Button
										variant="ghost"
										className="size-(--size-tap) p-0 max-md:justify-self-end md:mt-6.5"
										aria-label={t.removeExtra(extra.name.trim())}
										onClick={() => {
											set({
												extras: typed.extras.filter(
													(item) => item.key !== extra.key,
												),
											});
											addButton.current?.focus();
										}}
									>
										<Trash2 aria-hidden="true" size={20} strokeWidth={1.8} />
									</Button>
								</div>
							))}
							<button
								ref={addButton}
								type="button"
								className={buttonVariants({
									variant: "secondary",
									className: cn(tap, "justify-self-start"),
								})}
								onClick={() => {
									const key = crypto.randomUUID();
									newExtra.current = key;
									set({
										extras: [
											...typed.extras,
											{ key, name: "", price: "", perLine: false },
										],
									});
								}}
							>
								<Plus aria-hidden="true" size={18} />
								{t.addExtra}
							</button>
						</Card>
					</fieldset>

					{!isPublished && (
						<aside
							className={cn(card, "hidden gap-3 md:grid xl:sticky xl:top-24")}
						>
							<h2 className="m-0 type-heading text-ink">{t.needed}</h2>
							<ul className="m-0 grid list-none gap-2.5 p-0">
								{needed.map(([label, ok]) => (
									<li key={label} className="flex items-center gap-2.5">
										<span
											aria-hidden="true"
											className={cn(
												"grid size-6 shrink-0 place-items-center rounded-full",
												ok
													? "bg-success-soft text-success"
													: "bg-warning-soft text-warning",
											)}
										>
											{ok ? <Check size={16} /> : <CircleAlert size={16} />}
										</span>
										<span className="flex-1">{label}</span>
										<span className="type-small text-muted">
											{ok ? t.done : t.missing}
										</span>
									</li>
								))}
							</ul>
							<p className="m-0 border-t border-divider pt-3 type-small text-muted">
								{ready ? t.readyNote : t.missingNote}
							</p>
						</aside>
					)}
				</div>

				<div className="sticky bottom-0 z-10 -mx-4 mt-4 -mb-4 md:-mx-6 md:-mb-6 xl:-mx-8 xl:-mb-8">
					<div ref={message} tabIndex={-1} className="outline-none">
						{isPublished && !dirty && !saving && !problem && (
							<output className="mx-4 mb-3 flex flex-wrap items-center gap-3 rounded-md border border-divider bg-panel-raised px-4 py-2 text-ink shadow-pop md:ms-auto md:me-6 md:w-fit xl:me-8">
								<CircleCheck
									aria-hidden="true"
									size={20}
									className="shrink-0 text-success"
								/>
								<strong className="flex-1">{t.published}</strong>
								{shopLink && (
									<a
										href={shopLink}
										target="_blank"
										rel="noreferrer"
										className={buttonVariants({
											variant: "ghost",
											className: cn(tap, "px-2"),
										})}
									>
										{t.openShop}
									</a>
								)}
							</output>
						)}
						{problem && (
							<p
								role="alert"
								className="m-0 border-t border-divider bg-danger-soft px-4 py-3 text-danger md:px-6 xl:px-8"
							>
								{problem}
							</p>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-2 border-t border-divider bg-panel px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:justify-end md:gap-3 md:px-6 xl:px-8">
						<output className="type-small text-muted empty:hidden max-md:w-full md:flex-1">
							{note}
						</output>
						{!isPublished && !ready && !saving && (
							<span className="w-full type-small text-muted md:hidden">
								{t.needed}: {missing.join(", ")}
							</span>
						)}
						{saving ? (
							<Button disabled className={cn(tap, "max-md:w-full")}>
								{t.saving}
							</Button>
						) : isPublished ? (
							<Button
								type="submit"
								disabled={!dirty || !!uploading}
								className={cn(tap, "max-md:w-full")}
							>
								{t.saveChanges}
							</Button>
						) : (
							<>
								<Button
									type="submit"
									variant="secondary"
									disabled={!!uploading}
									className={cn(tap, "max-md:flex-[1_1_8.5rem]")}
								>
									{t.saveDraft}
								</Button>
								<Button
									disabled={!ready || !!uploading}
									className={cn(tap, "max-md:flex-[1_1_8.5rem]")}
									onClick={() => void submit(true)}
								>
									{t.publish}
								</Button>
							</>
						)}
					</div>
				</div>
			</form>
		</>
	);
}
