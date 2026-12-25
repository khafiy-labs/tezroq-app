import { useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import {
	Check,
	ChevronLeft,
	CircleAlert,
	CircleCheck,
	Plus,
	Trash2,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { canOpen } from "./admin";
import { Button, buttonVariants } from "./button";
import { CategoryDialog, categoryPaths, useCategories } from "./categories";
import { cn } from "./cn";
import {
	ConfirmDialog,
	controlClass,
	FormField,
	MoneyInput,
	QuantityInput,
	Select,
} from "./components";
import { groupMoney, moneyText, parseMoney, parseQuantity } from "./format";
import { ImageQueue } from "./image-queue";
import { useLeaveQuestion } from "./leave";
import { useLoading } from "./loader";
import { ProductActions, useReopen } from "./product-actions";
import { codeNames, ExtraSettings, ProductCodes } from "./product-codes";
import { ProductImages, readyImages, uploadNote } from "./product-images";
import {
	combinationKey,
	type Detail,
	extrasKey,
	PriceError,
	type ProductDraft,
	ProductSave,
	type SaveStep,
	savedOptions,
	stockRecorded,
	versionConflict,
} from "./product-save";
import { ProductShare } from "./product-share";
import { limitText, PlanLink, refusalOf } from "./plan-limit";
import { StockCard, useStock, useWarehouses } from "./product-stock";
import {
	type CharacteristicRow,
	differences,
	type Extra,
	empty,
	filledCharacteristics,
	fromDraft,
	mergeValues,
	rowsOf,
	sameValues,
	toDraft,
	toValues,
	type Values,
	withSavedCodes,
} from "./product-values";
import {
	attributeNames,
	ProductVariants,
	rowError,
	rowErrors,
} from "./product-variant-fields";
import {
	repeatedSkus,
	usedAttributes,
	type VariantRow,
} from "./product-variants";
import { ProductBadge, type ProductStatus } from "./products";
import { useSalesPolicy } from "./sales-policy";
import { ApiError, request, type Store, useOnline } from "./session";
import { suggestedAttributes } from "./opening/answers";
import { StepProduct, StepSaved, useSetup } from "./opening/state";
import { useProductLink } from "./settings";
import { LockedNotice, Notice, OfflineBanner } from "./states";
import { useClosingConfirmation } from "./telegram";

export const uz = {
	back: "Mahsulotlar",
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
	prices: "Narx va qoldiq",
	pricesOnly: "Narx",
	price: "Sotuv narxi",
	cost: "Tannarx",
	costHint: "Faqat o‘qiladi. Uni ruxsati bor xodimlar ko‘radi",
	sharedPrice: "Umumiy narx",
	sharedPriceHint:
		"Hamma variantga yoziladi, ro‘yxatda alohida o‘zgartirsa bo‘ladi",
	priceHint: (unit: string) => `1 ${unit} uchun`,
	som: "so‘m",
	stock: "Boshlang‘ich qoldiq",
	stockHint: (warehouse: string) => `Ixtiyoriy. Ombor: ${warehouse}`,
	stockSent: "Omborga yozilgan",
	stockUnknown: "Javob kelmadi. Shu qoldiq qayta yuboriladi",
	stockRecorded:
		"Qoldiq avvalroq omborga yozilgan. Uni keyin «Qoldiq» bo‘limida o‘zgartirasiz. Mahsulotni qayta saqlang",
	noWarehouse: "Qoldiq yozish uchun ombor yo‘q",
	warehouse: "Ombor",
	pickWarehouse: "Omborni tanlang",
	about: "Tavsif va xususiyatlar",
	aboutHint: "Ixtiyoriy. Mijoz mahsulot sahifasida ko‘radi",
	description: "Tavsif",
	descriptionExample: "Mahsulot haqida qisqacha yozing",
	characteristics: "Xususiyatlar",
	addCharacteristic: "Xususiyat qo‘shish",
	characteristic: "Xususiyat",
	characteristicExample: "Masalan, Material",
	characteristicValue: "Qiymati",
	characteristicValueExample: "Masalan, 100% paxta",
	removeCharacteristic: (name: string) =>
		`Xususiyat qatorini o‘chirish: ${name}`,
	extras: "Qo‘shimchalar",
	extrasHint: "Mijoz pul to‘lab qo‘shadigan narsa, masalan, sovg‘a qutisi",
	addExtra: "Qo‘shimcha qo‘shish",
	add: "Qo‘shish",
	extraName: "Qo‘shimcha nomi",
	extraPrice: "Qo‘shimcha narxi",
	extraKind: "Hisoblash",
	perUnit: "Har birlikka",
	perLine: "Satrga bir marta",
	removeExtra: (name: string) => `Qo‘shimchani olib tashlash: ${name}`,
	needed: "Sotuvga chiqarish uchun kerak",
	done: "Tayyor",
	missing: "Kiritilmagan",
	readyNote:
		"Hammasi tayyor. Sotuvga chiqarilgach, mahsulot vitrinada ko‘rinadi va qoralamaga qaytmaydi.",
	missingNote:
		"Qoralamani hozir ham saqlash mumkin. Sotuvga chiqarish uchun yetishmaganini kiriting.",
	saveDraft: "Qoralama saqlash",
	publish: "Sotuvga chiqarish",
	saveChanges: "O‘zgarishlarni saqlash",
	saving: "Saqlanmoqda…",
	steps: {
		product: "Sahifani yopmang: mahsulot yozilmoqda",
		price: "Sahifani yopmang: narxlar yozilmoqda",
		stock: "Sahifani yopmang: qoldiq yozilmoqda",
		publish: "Sahifani yopmang: mahsulot sotuvga chiqarilmoqda",
	},
	unsaved: "Saqlanmagan o‘zgarishlar bor",
	draftSaved: "Qoralama saqlandi. Mijozlarga ko‘rinmaydi",
	noChanges: "O‘zgarish yo‘q",
	liveNote: "Saqlangach, vitrinada darhol yangilanadi",
	changesSaved: "O‘zgarishlar saqlandi",
	published: "Mahsulot sotuvga chiqarildi",
	openShop: "Vitrinada ochish",
	required: "Majburiy maydon",
	wrongMoney: "Narxni raqam bilan yozing, masalan, 189 000",
	wrongQuantity: "Miqdorni raqam bilan yozing, masalan, 3,5",
	wholeQuantity: "Dona butun son bo‘ladi",
	keptPrice: "Saqlangan narxni bo‘sh qoldirib bo‘lmaydi",
	sameExtra: "Bu nomli qo‘shimcha bor",
	skuTaken: "Bu kod do‘konda ishlatilgan. Boshqasini yozing",
	skuRepeated: "Bu kod formada takrorlangan",
	variants: "Variantlar",
	needValue: "Kamida bitta variant kiriting",
	needVariant: "Qaysi rang va o‘lcham sotuvda ekanini belgilang.",
	sameAttribute: "Bu nomli xususiyat bor",
	needPrice: "Narxni kiriting. Narxi yo‘q mahsulot sotuvga chiqmaydi",
	agreedPrice: "Ixtiyoriy. Narxni mijoz bilan kelishasiz",
	noPriceYet: "Narx kelishiladigan bo‘lsa, mahsulot qoralama bo‘lib turadi.",
	openTerms: "Savdo shartlarini ochish",
	fix: (count: number) => `${count} ta maydonni tuzating`,
	partial: "Mahsulot qoralama bo‘lib saqlandi, lekin qolgani yozilmadi.",
	kept: "Yozganlaringiz shu sahifada turibdi.",
	priceTitle: (count: number) =>
		`Mahsulot saqlandi, ${count} ta narx saqlanmadi`,
	priceText: (names: string) =>
		names ? `${names} narxi yozilmay qoldi.` : "Narx yozilmay qoldi.",
	stillDraft: "Mahsulot qoralamada turibdi.",
	allPrices: "Sotuvga chiqarish uchun hamma variantda narx bo‘lsin",
	stockWaits: "Qoldiq ham narxlardan keyin yoziladi.",
	retryPrices: "Narxlarni qayta saqlash",
	limit: "Mahsulot limiti tugagan",
	limitText:
		"Bu mahsulot saqlanmadi. Yozganlaringiz shu sahifada turibdi. Tarifni kengaytirib, qayta saqlang.",
	forbidden: "Bu amalga ruxsat yo‘q",
	conflict: "Ma’lumot shu orada o‘zgargan. Qayta saqlang",
	changed: "Mahsulot siz ochgandan keyin o‘zgargan",
	changedText:
		"Boshqa xodim uni saqlab qo‘ygan. Yangilasangiz, siz yozganlar formada qoladi va farqlarni ko‘rib, qayta saqlaysiz.",
	backToForm: "Formaga qaytish",
	leaveDraft: "Qoralamani saqlab chiqasizmi?",
	leaveLive: "O‘zgarishlarni saqlab chiqasizmi?",
	leaveText: (name: string) =>
		`Saqlamasangiz, ${name && `«${name}» uchun `}yozganlaringiz yo‘qoladi.`,
	leave: "Saqlamay chiqish",
	refresh: "Yangilash",
	refreshed: "Yangi versiya olindi",
	refreshedText:
		"Siz yozganlar formada qoldi. Farqlarni ko‘rib, qayta saqlang.",
	noDifferences: "Siz yozganlardan farq topilmadi. Qayta saqlang.",
	onServer: "Saqlangani",
	inForm: "Formada",
	nothing: "yo‘q",
	gone: "Mahsulot topilmadi. U o‘chirilgan bo‘lishi mumkin",
	unusual:
		"Bu mahsulotning variantlarida xususiyatlar har xil. Uni bu formada o‘zgartirib bo‘lmaydi.",
	noInternet:
		"Internet yo‘q. Yozganlaringiz shu sahifada turibdi, ulangach qayta saqlang.",
	offline: "Javob kelmadi. Internetni tekshirib, qayta saqlang",
	invalid: "Ma’lumot saqlanmadi. Maydonlarni tekshirib, tuzating",
	failed: "Saqlanmadi. Qayta urining",
	cancel: "Yopish",
};
export const ru: typeof uz = {
	back: "Товары",
	denied: "У вас нет права создавать товары. Обратитесь к владельцу магазина.",
	images: "Фото",
	optional: "Необязательно",
	main: "Основное",
	name: "Название",
	nameExample: "Например, рубашка",
	category: "Категория",
	pickCategory: "Выберите категорию",
	noCategory: "В магазине пока нет категорий",
	addCategory: "Создать категорию",
	loading: "Загрузка…",
	loadFailed: "Не удалось загрузить",
	retry: "Повторить",
	unit: "Единица измерения",
	prices: "Цена и остаток",
	pricesOnly: "Цена",
	price: "Цена продажи",
	cost: "Себестоимость",
	costHint: "Только для чтения. Её видят сотрудники с доступом",
	sharedPrice: "Общая цена",
	sharedPriceHint: "Для всех вариантов. В списке можно изменить каждую цену",
	priceHint: (unit) => `За 1 ${unit === "штука" ? "штуку" : unit}`,
	som: "сум",
	stock: "Начальный остаток",
	stockHint: (warehouse) => `Необязательно. Склад: ${warehouse}`,
	stockSent: "Записано на склад",
	stockUnknown: "Ответ не получен. Этот остаток будет отправлен ещё раз",
	stockRecorded:
		"Остаток уже записан на склад. Изменить его можно позже в разделе «Остатки». Сохраните товар ещё раз",
	noWarehouse: "Нет склада, на который можно записать остаток",
	warehouse: "Склад",
	pickWarehouse: "Выберите склад",
	about: "Описание и характеристики",
	aboutHint: "Необязательно. Клиент видит их на странице товара",
	description: "Описание",
	descriptionExample: "Коротко расскажите о товаре",
	characteristics: "Характеристики",
	addCharacteristic: "Добавить характеристику",
	characteristic: "Характеристика",
	characteristicExample: "Например, материал",
	characteristicValue: "Значение",
	characteristicValueExample: "Например, 100% хлопок",
	removeCharacteristic: (name) => `Удалить характеристику: ${name}`,
	extras: "Дополнения",
	extrasHint: "Платное дополнение, например подарочная коробка",
	addExtra: "Добавить дополнение",
	add: "Добавить",
	extraName: "Название дополнения",
	extraPrice: "Цена дополнения",
	extraKind: "Расчёт",
	perUnit: "За каждую единицу",
	perLine: "Один раз за строку",
	removeExtra: (name) => `Удалить дополнение: ${name}`,
	needed: "Нужно, чтобы выставить на продажу",
	done: "Готово",
	missing: "Не заполнено",
	readyNote:
		"Всё готово. После выставления на продажу товар появится на витрине и не вернётся в черновики.",
	missingNote:
		"Черновик можно сохранить уже сейчас. Для выставления на продажу заполните недостающее.",
	saveDraft: "Сохранить черновик",
	publish: "Выставить на продажу",
	saveChanges: "Сохранить изменения",
	saving: "Сохранение…",
	steps: {
		product: "Не закрывайте страницу: сохраняется товар",
		price: "Не закрывайте страницу: сохраняются цены",
		stock: "Не закрывайте страницу: сохраняется остаток",
		publish: "Не закрывайте страницу: товар выставляется на продажу",
	},
	unsaved: "Есть несохранённые изменения",
	draftSaved: "Черновик сохранён. Клиенты его не видят",
	noChanges: "Нет изменений",
	liveNote: "После сохранения витрина сразу обновится",
	changesSaved: "Изменения сохранены",
	published: "Товар выставлен на продажу",
	openShop: "Открыть на витрине",
	required: "Обязательное поле",
	wrongMoney: "Введите цену цифрами, например 189 000",
	wrongQuantity: "Введите количество цифрами, например 3,5",
	wholeQuantity: "Штуки указываются целым числом",
	keptPrice: "Сохранённую цену нельзя оставить пустой",
	sameExtra: "Дополнение с таким названием уже есть",
	skuTaken: "Этот код уже использован в магазине. Введите другой",
	skuRepeated: "Этот код повторяется в форме",
	variants: "Варианты",
	needValue: "Добавьте хотя бы один вариант",
	needVariant: "Отметьте, какие цвета и размеры есть в продаже.",
	sameAttribute: "Свойство с таким названием уже есть",
	needPrice: "Укажите цену. Без цены товар не попадёт на витрину",
	agreedPrice: "Необязательно. Цену вы согласуете с клиентом",
	noPriceYet: "Если цена договорная, товар останется черновиком.",
	openTerms: "Открыть условия продажи",
	fix: (count) => `Исправьте поля: ${count}`,
	partial: "Товар сохранён как черновик, но остальное не записано.",
	kept: "Введённые данные остались на странице.",
	priceTitle: (count) => `Товар сохранён, не сохранено цен: ${count}`,
	priceText: (names) =>
		names ? `Не записана цена: ${names}.` : "Цена не записана.",
	stillDraft: "Товар остаётся в черновиках.",
	allPrices: "Для выставления на продажу нужна цена у каждого варианта",
	stockWaits: "Остаток тоже запишется после цен.",
	retryPrices: "Сохранить цены ещё раз",
	limit: "Лимит товаров исчерпан",
	limitText:
		"Этот товар не сохранён. Введённые данные остались на странице. Расширьте тариф и сохраните ещё раз.",
	forbidden: "Нет права на это действие",
	conflict: "Данные за это время изменились. Сохраните ещё раз",
	changed: "Товар изменился после того, как вы его открыли",
	changedText:
		"Его сохранил другой сотрудник. После обновления введённое вами останется в форме. Проверьте различия и сохраните ещё раз.",
	backToForm: "Вернуться к форме",
	leaveDraft: "Сохранить черновик и выйти?",
	leaveLive: "Сохранить изменения и выйти?",
	leaveText: (name) =>
		`Если не сохранить, введённые данные${name && ` для «${name}»`} пропадут.`,
	leave: "Не сохранять",
	refresh: "Обновить",
	refreshed: "Получена новая версия",
	refreshedText:
		"Введённое вами осталось в форме. Проверьте различия и сохраните ещё раз.",
	noDifferences: "Различий с вашими данными нет. Сохраните ещё раз.",
	onServer: "Сохранено",
	inForm: "В форме",
	nothing: "нет",
	gone: "Товар не найден. Возможно, его удалили",
	unusual:
		"У вариантов этого товара разные свойства. В этой форме их нельзя изменить.",
	noInternet:
		"Нет интернета. Введённые данные остались на странице, сохраните их после подключения.",
	offline: "Нет ответа. Проверьте интернет и сохраните ещё раз",
	invalid: "Данные не сохранены. Проверьте и исправьте поля",
	failed: "Не удалось сохранить. Повторите",
	cancel: "Закрыть",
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
export function unitName(text: string, russian: boolean) {
	const code = unitCode(text);
	return units.find(([name]) => name === code)?.[russian ? 1 : 0] ?? code;
}

/** The unit after a quantity. "шт." fits every number. */
export function unitAfter(text: string, russian: boolean) {
	return russian && unitCode(text) === "dona" ? "шт." : unitName(text, russian);
}

/**
 * Checks the form. Errors use the field name. Extras use "name:" or "price:",
 * characteristics use "characteristic:" or "characteristicValue:", and attributes use "attribute:" or "values:", each with the key.
 */
function check(
	values: Values,
	rows: VariantRow[],
	t: Copy,
	save: ProductSave,
	canStock: boolean,
) {
	const errors: Record<string, string> = {};
	const { priced } = save;
	const unit = unitCode(values.unit);
	const draft: ProductDraft = {
		name: values.name.trim(),
		category: values.category,
		unit,
		description: values.description.trim(),
		characteristics: [],
		images: [],
		variants: [],
		extras: [],
	};
	for (const key of ["name", "category", "unit"] as const)
		if (!draft[key]) errors[key] = t.required;

	/** Adds one variant. `at` gives the error keys of its fields. */
	function add(
		row: Pick<VariantRow, "options" | "sku" | "barcode" | "price" | "stock">,
		at: { price: string; stock: string },
	) {
		const { options } = row;
		const variant: ProductDraft["variants"][number] = {
			options,
			sku: row.sku.trim(),
			barcode: row.barcode.trim(),
		};
		draft.variants.push(variant);
		if (row.price.trim()) {
			variant.price = parseMoney(row.price);
			if (variant.price === undefined) errors[at.price] = t.wrongMoney;
		} else if (priced.has(combinationKey(options)))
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
		for (const attribute of attributes) {
			if (!attribute.values.some((value) => value.trim()))
				errors[`values:${attribute.key}`] = attribute.name.trim()
					? attribute.name.trim() + ": " + t.needValue
					: t.needValue;
		}
		if (!attributes.length) errors.variants = t.needVariant;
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
				price: rowError.price(row.key),
				stock: rowError.stock(row.key),
			});
	} else add({ ...values, options: {} }, { price: "price", stock: "stock" });
	for (const { key, name, value } of filledCharacteristics(values)) {
		if (!name) errors["characteristic:" + key] = t.required;
		if (!value) errors["characteristicValue:" + key] = t.required;
		draft.characteristics.push({ name, value });
	}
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

/** Media IDs of the saved images. */
function mediaOf({ product_images }: Detail) {
	return product_images.map(({ media_id }) => media_id);
}

export function failure(error: unknown, t: Copy) {
	if (!(error instanceof ApiError)) return t.failed;
	if (error.status === 0) return t.offline;
	if (error.plan) return limitText(error.plan, t === ru);
	if (error.code === "SKU_TAKEN") return t.skuTaken;
	if (error.code === stockRecorded) return t.stockRecorded;
	if (error.status === 404) return t.gone;
	if (error.code === "PRICE_REQUIRED") return t.needPrice;
	if (error.code === "UNUSUAL_VARIANTS") return t.unusual;
	if (error.code === "PRODUCT_LIMIT") return t.limit;
	if (error.status === 403) return t.forbidden;
	if (error.status === 409) return t.conflict;
	if (error.status === 422) return t.invalid;
	return t.failed;
}

export const card =
	"grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-md border border-divider bg-panel p-4 shadow-card md:p-5";
const tap = "min-h-(--size-tap)";
const control = cn(controlClass, tap);
// The sticky panels must not cover a field that gets the keyboard focus.
const reachable =
	"[&_:is(input,select,textarea,button)]:scroll-mt-24 [&_:is(input,select,textarea,button)]:scroll-mb-44";

export function Card({
	title,
	hint,
	aside,
	children,
}: {
	title: string;
	hint?: string;
	/** A short note or a button at the end of the heading. */
	aside?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<section className={card}>
			<div className="flex items-center justify-between gap-3">
				<div className="grid min-w-0 gap-0.5">
					<h2 className="m-0 type-heading text-ink">{title}</h2>
					{hint && <span className="type-small text-muted">{hint}</span>}
				</div>
				{aside}
			</div>
			{children}
		</section>
	);
}

export function LoadFailed({ t, retry }: { t: Copy; retry: () => void }) {
	return (
		<div role="alert" className="flex flex-wrap items-center gap-2">
			<span className="type-small text-danger">{t.loadFailed}</span>
			<Button variant="ghost" className={tap} onClick={retry}>
				{t.retry}
			</Button>
		</div>
	);
}

export function BackLink({ t }: { t: Copy }) {
	if (useContext(StepSaved)) return null;
	return (
		<Link
			to="/products"
			className={cn(
				tap,
				"inline-flex items-center gap-1 justify-self-start type-small font-semibold text-link no-underline",
			)}
		>
			<ChevronLeft aria-hidden="true" size={18} />
			{t.back}
		</Link>
	);
}
/** The link back to the list, the product name, the status and the actions. */
export function ProductHeading({
	t,
	title,
	status,
	ru: russian,
	children,
}: {
	t: Copy;
	/** Empty until the product has a saved name. The page header names the page. */
	title?: string;
	status?: ProductStatus;
	ru: boolean;
	children?: ReactNode;
}) {
	return (
		<header className="mb-4 grid justify-items-start gap-1">
			<BackLink t={t} />
			{(title || status || children) && (
				<div className="flex w-full items-start gap-3 md:flex-wrap">
					<div className="flex min-h-(--size-tap) min-w-0 flex-1 flex-wrap items-center gap-3">
						{title && (
							<h2 className="m-0 min-w-0 type-title-lg text-ink">{title}</h2>
						)}
						{status && <ProductBadge status={status} ru={russian} />}
					</div>
					{children}
				</div>
			)}
		</header>
	);
}
/** Stays below the header while the page scrolls. */
export function NoInternet({ t }: { t: Copy }) {
	const online = useOnline();
	// The opening flow has its own state of the connection.
	if (useContext(StepProduct) || online) return null;
	return (
		<div className="sticky top-(--bar) z-20 -mx-4 -mt-4 mb-4 md:-mx-6 md:-mt-6 xl:-mx-8 xl:-mt-8">
			<OfflineBanner>{t.noInternet}</OfflineBanner>
		</div>
	);
}
/** Opens the variants at once for an owner who asked for them in the first questions. */
export function NewProduct({ store, ru }: { store: Store; ru: boolean }) {
	const asked = store.setup === "done";
	const setup = useSetup(store.store_id, asked);
	useLoading(asked && setup.isPending);
	const [keys] = useState(() => [crypto.randomUUID(), crypto.randomUUID()]);
	if (asked && setup.isPending) return null;
	const on = !!setup.data?.answers.variants;
	const industry = setup.data?.answers.industry;
	const names = industry && suggestedAttributes[industry];
	const blank = {
		...empty,
		variants: {
			on,
			attributes: on
				? names
					? names.map((name, at) => ({
							key: keys[at],
							name: name[ru ? 1 : 0],
							values: [],
						}))
					: [{ key: keys[0], name: attributeNames(ru)[0], values: [] }]
				: [],
			edits: {},
		},
	};
	return <ProductForm store={store} ru={ru} blank={blank} />;
}
/**
 * Creates a product, with or without variants, as a draft or published. With
 * `product` it changes a saved product, and `initial` is that product as a form.
 */
export function ProductForm({
	store,
	ru: russian,
	product,
	initial,
	blank = empty,
}: {
	store: Store;
	ru: boolean;
	product?: Detail;
	initial?: Values;
	/** The form of a new product before the first edit. */
	blank?: Values;
}) {
	const t = russian ? ru : uz;
	const root = `stores/${encodeURIComponent(store.store_id)}/`;
	const canWrite = !!store.permissions?.includes("catalog.write");
	const flow = useContext(StepProduct);
	const openingSetup = useSetup(store.store_id, !!flow);
	const madeOnly =
		!!flow &&
		openingSetup.data?.answers.preparation === "made" &&
		openingSetup.data?.answers.purchase === "quote";
	/** What the owner typed in an earlier visit of the opening flow. */
	const [restored] = useState(() =>
		flow?.value.name === undefined ? undefined : flow.value,
	);
	const [stockWaited] = useState(
		() =>
			!!restored &&
			(!!restored.stock ||
				Object.values(restored.variants?.edits ?? {}).some(
					({ stock }) => stock,
				)),
	);
	// The warehouse page changes the stock of a saved product. A visit that ended
	// between the product and its stock continues here.
	const onHand = useStock(store, product?.id);
	const stockRepair =
		!!flow &&
		!!product &&
		!!onHand.places?.length &&
		onHand.places.every(({ quantity }) => parseQuantity(quantity) === "0");
	const canStock =
		(!product || stockWaited || stockRepair) &&
		(!madeOnly || stockWaited) &&
		!!store.permissions?.includes("inventory.adjust");
	const canUpload = !!store.permissions?.includes("media.write");
	const client = useQueryClient();
	const stepSaved = useContext(StepSaved);
	const [addCategory, setAddCategory] = useState(false);
	const categoryCreated = useRef(false);
	const categories = useCategories(store, canWrite, russian ? "ru" : "uz-Latn");
	const warehouses = useWarehouses(store, canWrite && canStock);
	const policy = useSalesPolicy(store, canWrite);
	/** The seller and the buyer agree the price later. An older server has no policy. */
	const agreed = policy.data?.active?.terms.path === "quote";
	const online = useOnline();
	const [typed, setTyped] = useState<Values>(() =>
		restored ? fromDraft(initial ?? blank, restored) : (initial ?? blank),
	);
	const [save] = useState(
		() => new ProductSave(store.store_id, product, flow?.request),
	);
	const shopLink = useProductLink(
		store,
		save.status === "published" ? (save.id ?? "") : "",
	);
	const [queue] = useState(() => {
		const images = new ImageQueue(store.store_id);
		if (restored?.images) images.load(restored.images);
		else if (product) images.load(mediaOf(product));
		return images;
	});
	const images = useSyncExternalStore(queue.subscribe, queue.snapshot);
	const [savedImages, setSavedImages] = useState(() =>
		product ? mediaOf(product) : [],
	);
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const [settings, setSettings] = useState(false);
	const [step, setStep] = useState<SaveStep>();
	const [saved, setSaved] = useState(initial);
	const [done, setDone] = useState<"saved" | "published">();
	const [showErrors, setShowErrors] = useState(false);
	const [takenSku, setTakenSku] = useState("");
	const [problem, setProblem] = useState<unknown>();
	const [conflict, setConflict] = useState<"open" | "loading">();
	/** The three forms of the last refresh, for the list of differences. */
	const [refreshed, setRefreshed] = useState<{
		before: Values;
		typed: Values;
		fresh: Values;
	}>();
	const [failures, setFailures] = useState(0);
	/** The open question about leaving, when the page does not navigate. */
	const [asked, setAsked] = useState<{
		proceed: () => void;
		reset: () => void;
	}>();
	const focusError = useRef(false);
	/** The save of the leave dialog failed, so the focus goes to the error. */
	const saveFailed = useRef(false);
	const busy = useRef(false);
	const form = useRef<HTMLFormElement>(null);
	const message = useRef<HTMLDivElement>(null);
	const notice = useRef<HTMLDivElement>(null);
	const addButton = useRef<HTMLButtonElement>(null);
	const newExtra = useRef("");
	const addCharacteristic = useRef<HTMLButtonElement>(null);
	const newCharacteristic = useRef("");

	const only =
		warehouses.data?.length === 1 ? warehouses.data[0].id : typed.warehouse;
	const values = { ...typed, warehouse: only };
	const saving = step !== undefined;
	const withVariants = typed.variants.on;
	const rows = rowsOf(typed);
	const { draft, errors } = check(values, rows, t, save, canStock);
	draft.keepExtras =
		!!saved &&
		extrasKey(draft.extras) ===
			extrasKey(check(saved, [], t, save, false).draft.extras);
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
	const names = codeNames(russian);
	const savedKeys = new Map(
		save.variants.map((variant) => [
			combinationKey(savedOptions(variant)),
			variant,
		]),
	);
	const onSale = (options: Record<string, string>) => {
		const variant = savedKeys.get(combinationKey(options));
		return variant?.active === false ? undefined : variant;
	};
	const priced = draft.variants.map(({ price }) => Number(price) > 0);
	// An old product without a price stays editable, but nothing new goes on sale without one.
	if (save.status === "published" && !agreed && !policy.isPending) {
		const live = rows.filter(({ on }) => on);
		for (const [at, { price, options }] of draft.variants.entries())
			if (!priced[at] && (price !== undefined || !onSale(options)))
				errors[withVariants ? rowError.price(live[at].key) : "price"] ??=
					t.needPrice;
	}
	// A repeated or a taken code shows at once, the other errors after a save.
	const error = (key: string) =>
		showErrors || errors[key] === t.skuRepeated || errors[key] === t.skuTaken
			? errors[key]
			: undefined;
	const dirty =
		!sameValues(typed, saved ?? blank) ||
		[...draft.images].sort().join() !== [...savedImages].sort().join();
	/** Leaving loses something. An upload is not a part of the product yet. */
	const unsaved = dirty || !!uploading;
	const guarded = (flow ? !!uploading : unsaved) || saving;
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			guarded && current.pathname !== next.pathname,
		enableBeforeUnload: guarded,
		withResolver: true,
	});
	useClosingConfirmation(guarded);
	const ask = useCallback(
		() =>
			new Promise<boolean>((resolve) => {
				const answer = (leave: boolean) => () => {
					setAsked(undefined);
					resolve(leave);
				};
				setAsked({ proceed: answer(true), reset: answer(false) });
			}),
		[],
	);
	useLeaveQuestion(guarded ? ask : undefined);
	const leaving = blocker.status === "blocked" ? blocker : asked;
	const reopen = useReopen(store.store_id);
	/** Not a draft: one button saves the changes. */
	const isLive = save.status !== "draft";
	const unit = unitName(typed.unit, russian);
	const unitShort = unitAfter(typed.unit, russian);
	// A custom unit stays exactly as typed, so it can contain spaces.
	const unitText = units.some((names) => names.includes(typed.unit))
		? unit
		: typed.unit;
	const needed: [string, boolean][] = [
		[t.name, !!draft.name],
		[t.category, !!draft.category],
		[t.unit, !!draft.unit],
		...(withVariants
			? [[t.variants, draft.variants.length > 0] as [string, boolean]]
			: []),
		...(agreed
			? []
			: [
					[t.price, priced.length > 0 && priced.every(Boolean)] as [
						string,
						boolean,
					],
				]),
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
	function setCharacteristic(key: string, change: Partial<CharacteristicRow>) {
		setTyped((now) => ({
			...now,
			characteristics: now.characteristics.map((item) =>
				item.key === key ? { ...item, ...change } : item,
			),
		}));
	}

	// biome-ignore lint/correctness/useExhaustiveDependencies: the restored images of the first render.
	useEffect(() => {
		if (canUpload)
			queue.loadPreviews(
				restored?.images?.filter((id) => !savedImages.includes(id)),
			);
		return () => queue.clear();
	}, [queue, canUpload]);
	const typedImages = draft.images.join();
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the form goes to the draft.
	useEffect(() => {
		if (!flow || saving) return;
		if (dirty) flow.keep(toDraft(typed, draft.images));
		else if (flow.value.name !== undefined) flow.clear();
	}, [typed, typedImages, dirty, saving]);
	// A change of the business type can delete the category of the draft.
	const lostCategory =
		!!flow &&
		!!typed.category &&
		typed.category === restored?.category &&
		categories.isSuccess &&
		!categories.isFetching &&
		categories.data.every(({ id }) => id !== typed.category);
	useEffect(() => {
		if (lostCategory) setTyped((now) => ({ ...now, category: "" }));
	}, [lostCategory]);
	// Nothing is unsaved after the save, so the employee can go.
	useEffect(() => {
		if (leaving && !guarded) leaving.proceed();
	}, [leaving, guarded]);

	// The effect runs after React renders aria-invalid and enables the fields again.
	useEffect(() => {
		// A dialog keeps the focus until it closes.
		if (!failures || !focusError.current || leaving) return;
		focusError.current = false;
		const invalid = form.current?.querySelector<HTMLElement>(
			"[aria-invalid=true], [data-invalid]",
		);
		(invalid ?? notice.current)?.focus();
	}, [failures, leaving]);
	/** A closed row hides its fields on a phone, and a hidden field cannot get the focus. */
	function openRows(test: (row: VariantRow) => boolean) {
		const keys = rows
			.filter((row) => row.on && test(row))
			.map(({ key }) => key);
		if (keys.length) setOpened((now) => new Set([...now, ...keys]));
	}
	function showFailure() {
		focusError.current = true;
		setFailures((count) => count + 1);
	}
	const codeKeys = withVariants
		? rows.map(({ key }) => rowError.sku(key))
		: ["sku"];
	/** True when everything is saved. */
	async function submit(publish: boolean) {
		// The ref also stops the second click of a double click.
		if (busy.current || !online || uploading || (isLive && !dirty))
			return false;
		setProblem(undefined);
		if (Object.keys(errors).length) {
			setShowErrors(true);
			openRows((row) => rowErrors(row.key).some((key) => errors[key]));
			if (codeKeys.some((key) => errors[key])) setSettings(true);
			showFailure();
			return false;
		}
		busy.current = true;
		setShowErrors(false);
		setTakenSku("");
		const wasDraft = !isLive;
		try {
			// The key of the product must be on the server before the product.
			if (flow && !(await flow.flush())) return false;
			await save.run(draft, publish, setStep);
			const complete = withSavedCodes(typed, save.variants);
			setTyped(complete);
			setSaved(complete);
			setSavedImages(draft.images);
			setRefreshed(undefined);
			setDone(publish && wasDraft ? "published" : "saved");
			requestAnimationFrame(() => message.current?.focus());
			stepSaved?.();
			return true;
		} catch (e) {
			if (e instanceof ApiError && e.code === versionConflict) {
				setConflict("open");
				return false;
			}
			const taken =
				e instanceof ApiError && e.code === "SKU_TAKEN"
					? (e.fields.find(({ path }) => path === "sku")?.value ??
						draft.variants[0].sku)
					: "";
			// The error belongs to the field with this SKU, when the form has one.
			if (taken && draft.variants.some(({ sku }) => sku === taken)) {
				setTakenSku(taken);
				setSettings(true);
			} else setProblem(e);
			if (e instanceof PriceError)
				openRows(({ options }) => e.keys.has(combinationKey(options)));
			showFailure();
			return false;
		} finally {
			busy.current = false;
			setStep(undefined);
		}
	}
	/** Takes the version of the other employee and keeps what this one typed. */
	async function refresh() {
		setConflict("loading");
		try {
			const product = await save.refresh();
			// The page of an archived product has no form.
			if (product.status === "archived") return await reopen(product.id);
			const fresh = toValues(product);
			if (!fresh) return setProblem(new ApiError(422, "UNUSUAL_VARIANTS"));
			const before = saved ?? blank;
			setRefreshed({ before, typed, fresh });
			setTyped(mergeValues(before, typed, fresh));
			setSaved(fresh);
			queue.merge(savedImages, mediaOf(product));
			if (canUpload) queue.loadPreviews();
			setSavedImages(mediaOf(product));
		} catch (e) {
			setProblem(e);
		} finally {
			setConflict(undefined);
			showFailure();
		}
	}

	const heading = (
		<>
			<NoInternet t={t} />
			<ProductHeading
				t={t}
				ru={russian}
				title={product || isLive ? saved?.name : undefined}
				status={canWrite ? save.status : undefined}
			>
				{shopLink && (
					<ProductShare href={shopLink} ru={russian} name={saved?.name ?? ""} />
				)}
				{canWrite && save.base && !stepSaved && (
					<ProductActions
						store={store}
						product={save.base}
						ru={russian}
						disabled={saving}
						unsaved={unsaved}
						explain={(error) => failure(error, t)}
						onConflict={() => setConflict("open")}
					/>
				)}
			</ProductHeading>
		</>
	);
	if (!canWrite)
		return (
			<>
				{heading}
				<LockedNotice>{t.denied}</LockedNotice>
			</>
		);

	/** The wrong fields from top to bottom. */
	const invalid = [
		["name", t.name],
		["category", t.category],
		["unit", t.unit],
		["price", t.price],
		["stock", t.stock],
		...typed.variants.attributes.flatMap(({ key, name }) => [
			[`attribute:${key}`, name.trim() || t.variants],
			[`values:${key}`, name.trim() || t.variants],
		]),
		["variants", t.variants],
		["warehouse", t.warehouse],
		...rows.flatMap(({ key, name }) => [
			[rowError.price(key), `${name} ${t.price.toLowerCase()}`],
			[rowError.stock(key), `${name} ${t.stock.toLowerCase()}`],
		]),
		...typed.characteristics.flatMap(({ key }) => [
			["characteristic:" + key, t.characteristic],
			["characteristicValue:" + key, t.characteristicValue],
		]),
		...typed.extras.flatMap(({ key }) => [
			["name:" + key, t.extraName],
			["price:" + key, t.extraPrice],
		]),
		...(withVariants
			? rows.map(({ key, name }) => [
					rowError.sku(key),
					`${name} ${names.code.toLowerCase()}`,
				])
			: [["sku", names.code]]),
	].filter(([key]) => error(key));
	const priceError = problem instanceof PriceError ? problem : undefined;
	const unsavedRows = rows.filter(
		({ on, options }) => on && priceError?.keys.has(combinationKey(options)),
	);
	function noticeOf() {
		// A repeated code alone is still being typed, so it does not move the page.
		if (
			invalid.length &&
			(showErrors || invalid.some(([key]) => errors[key] === t.skuTaken))
		) {
			const labels = [...new Set(invalid.map(([, label]) => label))];
			return (
				<Notice ref={notice} tone="danger" title={t.fix(invalid.length)}>
					<span>
						{labels.slice(0, 5).join(", ")}
						{labels.length > 5 && ` +${labels.length - 5}`}
					</span>
				</Notice>
			);
		}
		if (priceError)
			return (
				<Notice
					ref={notice}
					tone="warning"
					title={t.priceTitle(priceError.keys.size)}
					action={
						<Button
							variant="secondary"
							className={tap}
							disabled={saving || !online}
							onClick={() => void submit(false)}
						>
							{t.retryPrices}
						</Button>
					}
				>
					<span>
						{[
							t.priceText(unsavedRows.map(({ name }) => name).join(", ")),
							!isLive && t.stillDraft,
							draft.variants.some(
								({ stock, options }) =>
									stock && save.stockOf(options) !== "done",
							) && t.stockWaits,
							failure(priceError.reason, t),
						]
							.filter(Boolean)
							.join(" ")}
					</span>
				</Notice>
			);
		const refusal = refusalOf(problem);
		if (refusal)
			return (
				<Notice
					ref={notice}
					tone="warning"
					title={limitText(refusal, russian)}
					action={<PlanLink ru={russian} />}
				>
					<span>{!product && save.id && !isLive ? t.partial : t.kept}</span>
				</Notice>
			);
		if (problem instanceof ApiError && problem.code === "PRODUCT_LIMIT")
			return (
				<Notice
					ref={notice}
					tone="warning"
					title={t.limit}
					action={<PlanLink ru={russian} />}
				>
					<span>{t.limitText}</span>
				</Notice>
			);
		if (problem !== undefined) {
			const used =
				problem instanceof ApiError &&
				problem.fields.find(({ path }) => path === "variant")?.value;
			const row = rows.find(({ options }) => combinationKey(options) === used);
			return (
				<Notice
					ref={notice}
					tone="danger"
					title={(row ? `${row.name}: ` : "") + failure(problem, t)}
				>
					<span>{!product && save.id && !isLive ? t.partial : t.kept}</span>
				</Notice>
			);
		}
		if (!refreshed) return null;
		const list = differences(
			refreshed.before,
			refreshed.typed,
			refreshed.fresh,
			typed,
			{ ...t, price: withVariants ? t.pricesOnly : t.price },
			{
				category: (id) => paths.find((item) => item.id === id)?.label ?? id,
				locale: russian ? "ru" : "uz",
				codes: settings ? names : undefined,
			},
		);
		return (
			<Notice ref={notice} tone="warning" title={t.refreshed}>
				<span>{list.length ? t.refreshedText : t.noDifferences}</span>
				{list.length > 0 && (
					<ul
						aria-label={t.refreshed}
						className="m-0 mt-2 grid w-full list-none gap-2 p-0"
					>
						{list.map(({ key, label, server, form: now }) => (
							<li key={key} className="grid border-t border-divider pt-2">
								<strong>{label}</strong>
								<span>
									{t.onServer}: {server || t.nothing}
								</span>
								<span>
									{t.inForm}: {now || t.nothing}
								</span>
							</li>
						))}
					</ul>
				)}
			</Notice>
		);
	}
	const paths = categoryPaths(categories.data ?? []);
	const suggested = (categories.data ?? [])
		.filter((item) => item.display_name !== undefined)
		.slice(0, 8);
	const plain = onSale({});
	const hasTable = !!product && savedKeys.size > 0 && !plain;
	const removed = product
		? rows
				.filter(({ on, options }) => !on && onSale(options))
				.map(({ name }) => name)
		: [];
	const missing = needed.filter(([, ok]) => !ok).map(([label]) => label);
	const note = saving
		? t.steps[step]
		: uploading
			? uploading
			: priceError && !isLive
				? t.allPrices
				: dirty && (saved || ready)
					? flow
						? ""
						: isLive && product && save.status === "published"
							? t.liveNote
							: t.unsaved
					: saved
						? isLive || !done
							? t.noChanges
							: t.draftSaved
						: "";
	const stockState = save.stockOf({});
	const sent = stockState !== "open";
	const stockSent = {
		open: undefined,
		sent: t.stockUnknown,
		done: t.stockSent,
	};
	// The name of the only warehouse says nothing new.
	const warehouseHint =
		(warehouses.data?.length ?? 0) > 1
			? t.stockHint(
					warehouses.data?.find((item) => item.id === values.warehouse)?.name ??
						"—",
				)
			: t.optional;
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
	const shown = saving ? null : noticeOf();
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
				{shown && <div className="mb-4">{shown}</div>}
				<div
					className={cn(
						"grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4",
						!isLive && !flow && "xl:grid-cols-[minmax(0,1fr)_18rem] xl:gap-6",
					)}
				>
					<fieldset
						disabled={saving}
						className="m-0 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 border-0 p-0"
					>
						{(canUpload || images.length > 0) && (
							<Card
								title={t.images}
								aside={
									<span className="type-small text-muted">{t.optional}</span>
								}
							>
								<ProductImages
									queue={queue}
									items={images}
									ru={russian}
									disabled={saving}
									readOnly={!canUpload}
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
									{flow && suggested.length > 0 && (
										<fieldset
											aria-label={
												russian
													? "Рекомендуемые категории"
													: "Tavsiya kategoriyalari"
											}
											className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
										>
											{suggested.map((item) => (
												<Button
													key={item.id}
													variant="secondary"
													aria-pressed={typed.category === item.id}
													className={cn(
														tap,
														"type-small shadow-none",
														typed.category === item.id &&
															"border-accent bg-accent-soft text-link",
													)}
													onClick={() => set({ category: item.id })}
												>
													{item.display_name ?? item.name}
												</Button>
											))}
										</fieldset>
									)}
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
												{paths.map((item) => (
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
									{categories.data && (
										<Button
											variant="ghost"
											className={cn(tap, "justify-self-start")}
											onClick={() => {
												categoryCreated.current = false;
												setAddCategory(true);
											}}
										>
											<Plus aria-hidden="true" size={18} />
											{t.addCategory}
										</Button>
									)}
									{categories.data && addCategory && (
										<CategoryDialog
											store={store}
											ru={russian}
											categories={categories.data}
											onSaved={(id) => {
												categoryCreated.current = true;
												set({ category: id });
											}}
											onClose={() => setAddCategory(false)}
											finalFocus={() =>
												(categoryCreated.current &&
													form.current?.querySelector<HTMLElement>(
														"[data-category]",
													)) ||
												true
											}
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
							</div>
						</Card>

						<Card title={canStock && !withVariants ? t.prices : t.pricesOnly}>
							<div className="grid items-start gap-4 md:grid-cols-2">
								<FormField
									label={withVariants ? t.sharedPrice : t.price}
									hint={
										agreed
											? t.agreedPrice
											: withVariants
												? t.sharedPriceHint
												: t.priceHint(unit || "…")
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
								{product?.cost !== undefined && (
									<FormField label={t.cost} hint={t.costHint}>
										{(props) => (
											<MoneyInput
												{...props}
												readOnly
												affix={t.som}
												pattern={undefined}
												placeholder="—"
												className={cn(
													tap,
													"border-dashed bg-panel-sunken text-muted",
												)}
												value={
													product.cost
														? moneyText(product.cost.amount_minor)
														: ""
												}
											/>
										)}
									</FormField>
								)}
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
														affix={unitShort}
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
							{!isLive && !agreed && !priced.every(Boolean) && (
								<p className="m-0 type-small text-muted">
									{t.noPriceYet}
									{!stepSaved && canOpen("terms", store.permissions) && (
										<>
											{" "}
											<Link to="/terms" className="text-link">
												{t.openTerms}
											</Link>
										</>
									)}
								</p>
							)}
						</Card>

						{product && (
							<StockCard
								stock={onHand}
								name={product.name}
								unit={unitShort}
								ru={russian}
							/>
						)}

						<ProductVariants
							ru={russian}
							values={typed.variants}
							rows={rows}
							error={error}
							locked={save.hasStock}
							fixed={
								hasTable
									? (name, value) =>
											save.variants.some(
												(variant) => savedOptions(variant)[name] === value,
											)
									: undefined
							}
							removed={removed}
							plainRemoved={!!product && !!plain}
							unsaved={new Set(unsavedRows.map(({ key }) => key))}
							onHand={
								product && onHand.enabled
									? ({ options }) => {
											const variant = savedKeys.get(combinationKey(options));
											return variant ? (onHand.of(variant.id) ?? "…") : "—";
										}
									: undefined
							}
							opened={opened}
							unit={unitShort}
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

						<Card
							title={flow ? t.description : t.about}
							hint={flow ? t.optional : t.aboutHint}
						>
							<FormField label={t.description}>
								{(props) => (
									<textarea
										{...props}
										rows={flow ? 2 : 5}
										maxLength={5000}
										className={cn(controlClass, "resize-y")}
										placeholder={t.descriptionExample}
										// The browser shows only the line of the caret above the sticky panel.
										onFocus={(e) =>
											e.target.scrollIntoView({ block: "nearest" })
										}
										value={typed.description}
										onChange={(e) => set({ description: e.target.value })}
									/>
								)}
							</FormField>
							{(!flow || typed.characteristics.length > 0) && (
								<>
									<div className="flex flex-wrap items-center justify-between gap-3">
										<h3 className="m-0 type-small font-semibold text-ink">
											{t.characteristics}
										</h3>
										<Button
											ref={addCharacteristic}
											variant="secondary"
											className={cn(
												tap,
												"min-w-0 max-w-full whitespace-normal text-wrap",
											)}
											disabled={typed.characteristics.length >= 30}
											onClick={() => {
												const key = crypto.randomUUID();
												newCharacteristic.current = key;
												set({
													characteristics: [
														...typed.characteristics,
														{ key, name: "", value: "" },
													],
												});
											}}
										>
											<Plus aria-hidden="true" size={18} />
											{t.addCharacteristic}
										</Button>
									</div>
									{typed.characteristics.map((item) => (
										<div
											key={item.key}
											className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-t border-divider pt-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]"
										>
											<FormField
												label={t.characteristic}
												error={error("characteristic:" + item.key)}
											>
												{(props) => (
													<input
														{...props}
														maxLength={100}
														className={control}
														placeholder={t.characteristicExample}
														ref={(input) => {
															if (
																!input ||
																newCharacteristic.current !== item.key
															)
																return;
															newCharacteristic.current = "";
															input.focus();
														}}
														value={item.name}
														onChange={(e) =>
															setCharacteristic(item.key, {
																name: e.target.value,
															})
														}
													/>
												)}
											</FormField>
											<div className="max-md:col-span-2 max-md:row-start-2">
												<FormField
													label={t.characteristicValue}
													error={error("characteristicValue:" + item.key)}
												>
													{(props) => (
														<input
															{...props}
															maxLength={500}
															className={control}
															placeholder={t.characteristicValueExample}
															value={item.value}
															onChange={(e) =>
																setCharacteristic(item.key, {
																	value: e.target.value,
																})
															}
														/>
													)}
												</FormField>
											</div>
											<Button
												variant="ghost"
												className="mt-6.5 size-(--size-tap) p-0"
												aria-label={t.removeCharacteristic(item.name.trim())}
												onClick={() => {
													set({
														characteristics: typed.characteristics.filter(
															({ key }) => key !== item.key,
														),
													});
													addCharacteristic.current?.focus();
												}}
											>
												<Trash2
													aria-hidden="true"
													size={20}
													strokeWidth={1.8}
												/>
											</Button>
										</div>
									))}
								</>
							)}
						</Card>

						{(!flow || typed.extras.length > 0) && (
							<Card
								title={t.extras}
								hint={t.extrasHint}
								aside={
									<button
										ref={addButton}
										type="button"
										aria-label={t.addExtra}
										className={buttonVariants({
											variant: "secondary",
											className: cn(tap, "shrink-0"),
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
										<span className="md:hidden">{t.add}</span>
										<span className="max-md:hidden">{t.addExtra}</span>
									</button>
								}
							>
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
														if (!input || newExtra.current !== extra.key)
															return;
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
							</Card>
						)}

						{(!flow || settings || codeKeys.some((key) => error(key))) && (
							<ExtraSettings
								ru={russian}
								open={settings}
								wrong={codeKeys.some((key) => error(key))}
								onOpen={setSettings}
							>
								<ProductCodes
									ru={russian}
									rows={
										withVariants
											? rows
													.filter(({ on }) => on)
													.map((row) => ({
														...row,
														saved: savedKeys.get(combinationKey(row.options))
															?.sku,
														error: error(rowError.sku(row.key)),
													}))
											: [
													{
														key: "",
														name: "",
														sku: typed.sku,
														barcode: typed.barcode,
														saved: plain?.sku,
														error: error("sku"),
													},
												]
									}
									onChange={(key, change) =>
										setTyped((now) =>
											key
												? {
														...now,
														variants: {
															...now.variants,
															edits: {
																...now.variants.edits,
																[key]: {
																	...now.variants.edits[key],
																	...change,
																},
															},
														},
													}
												: { ...now, ...change },
										)
									}
								/>
							</ExtraSettings>
						)}
					</fieldset>

					{!isLive && !flow && (
						<aside
							className={cn(
								card,
								"hidden gap-3 md:grid xl:sticky xl:top-[calc(var(--bar)+1.5rem)]",
							)}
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

				<div
					className={cn(
						"sticky bottom-0 z-10 -mx-4 mt-4 -mb-4",
						flow ? "md:-mx-5 md:-mb-5" : "md:-mx-6 md:-mb-6 xl:-mx-8 xl:-mb-8",
					)}
				>
					<div ref={message} tabIndex={-1} className="outline-none">
						{isLive && done && !dirty && !shown && !saving && (
							<output className="mx-4 mb-3 flex flex-wrap items-center gap-3 rounded-md border border-divider bg-panel-raised px-4 py-2 text-ink shadow-pop md:ms-auto md:me-6 md:w-fit xl:me-8">
								<CircleCheck
									aria-hidden="true"
									size={20}
									className="shrink-0 text-success"
								/>
								<strong className="flex-1">
									{done === "published" ? t.published : t.changesSaved}
								</strong>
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
					</div>
					<div className="flex flex-wrap items-center gap-2 border-t border-divider bg-panel px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:justify-end md:gap-3 md:px-6 xl:px-8">
						<output className="type-small text-muted empty:hidden max-md:w-full md:flex-1">
							{note}
						</output>
						{!isLive && !ready && !saving && (
							<span className="w-full type-small text-muted md:hidden">
								{t.needed}: {missing.join(", ")}
							</span>
						)}
						{saving ? (
							<Button disabled className={cn(tap, "max-md:w-full")}>
								{t.saving}
							</Button>
						) : isLive ? (
							<Button
								type="submit"
								disabled={!dirty || !!uploading || !online}
								className={cn(tap, "max-md:w-full")}
							>
								{t.saveChanges}
							</Button>
						) : (
							<>
								<Button
									type="submit"
									variant="secondary"
									disabled={!!uploading || !online}
									className={cn(tap, "max-md:flex-[1_1_8.5rem]")}
								>
									{t.saveDraft}
								</Button>
								<Button
									disabled={!ready || !!priceError || !!uploading || !online}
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
			{leaving && (
				<ConfirmDialog
					title={isLive ? t.leaveLive : t.leaveDraft}
					text={t.leaveText(typed.name.trim())}
					error={online ? uploading : t.noInternet}
					cancel={t.backToForm}
					confirm={saving ? t.saving : isLive ? t.saveChanges : t.saveDraft}
					confirmDisabled={saving || !online || !!uploading}
					other={{ label: t.leave, onClick: leaving.proceed }}
					finalFocus={() => !saveFailed.current}
					onCancel={() => {
						saveFailed.current = false;
						leaving.reset();
					}}
					onConfirm={() =>
						void submit(false).then((done) => {
							saveFailed.current = !done;
							if (!done) leaving.reset();
						})
					}
				/>
			)}
			{conflict && (
				<ConfirmDialog
					title={t.changed}
					text={t.changedText}
					cancel={t.backToForm}
					confirm={t.refresh}
					busy={conflict === "loading"}
					onCancel={() => setConflict(undefined)}
					onConfirm={() => void refresh()}
				/>
			)}
		</>
	);
}
