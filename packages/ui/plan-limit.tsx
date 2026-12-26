import { buttonVariants } from "./button";
import { cn } from "./cn";
import { formatMoney } from "./format";
import { ApiError, type PlanRefusal } from "./session";

type Text = [uz: string, ru: string];
/** The limits in the order of the plan page. */
export const planMetrics: Record<string, Text> = {
	products: ["Mahsulotlar", "Товары"],
	skus: ["Variantlar", "Варианты"],
	orders: ["Buyurtmalar, oyiga", "Заказы в месяц"],
	staff: ["Xodimlar", "Сотрудники"],
	categories: ["Kategoriyalar", "Категории"],
	storage_bytes: ["Rasmlar hajmi", "Объём фото"],
	product_images: ["Bitta mahsulotda rasm", "Фото у одного товара"],
	import_rows: ["Import qatorlari, oyiga", "Строки импорта в месяц"],
	import_job_rows: ["Bitta importda qator", "Строки в одном импорте"],
};
const actions: Record<string, Text> = {
	archive_product: [
		"Keraksiz mahsulotni arxivlang",
		"Перенесите ненужный товар в архив",
	],
	deactivate_variant: ["Keraksiz variantni o‘chiring", "Отключите вариант"],
	delete_category: ["Keraksiz kategoriyani o‘chiring", "Удалите категорию"],
	delete_image: ["Keraksiz rasmni olib tashlang", "Удалите ненужное фото"],
	remove_staff: [
		"Keraksiz xodim yoki taklifni olib tashlang",
		"Удалите сотрудника или приглашение",
	],
	split_import: ["Faylni bo‘lib import qiling", "Разделите файл на части"],
};

/** A limit in the unit that a person reads. */
export function planAmount(metric: string, value: number, ru: boolean) {
	const number = (n: number) =>
		n.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
	if (metric !== "storage_bytes") return number(value);
	const megabytes = value / 1024 / 1024;
	return megabytes < 1024
		? `${number(megabytes)} ${ru ? "МБ" : "MB"}`
		: `${number(megabytes / 1024)} ${ru ? "ГБ" : "GB"}`;
}
/** The price of one month. */
export const planPrice = (minor: number, ru: boolean) =>
	minor === 0
		? ru
			? "Бесплатно"
			: "Bepul"
		: formatMoney(
				{ amount_minor: String(minor), currency: "UZS" },
				ru ? "ru" : "uz",
			) + (ru ? " / месяц" : " / oy");
/** The plan months start in Tashkent, so the time zone of the device is wrong here. */
export const planTime = (value: string, time = false) =>
	new Date(value).toLocaleString("ru", {
		timeZone: "Asia/Tashkent",
		day: "2-digit",
		month: "2-digit",
		year: "numeric",
		...(time && { hour: "2-digit", minute: "2-digit" }),
	});

/** The details of a refusal by the plan of the store. */
export const refusalOf = (error: unknown) =>
	error instanceof ApiError ? error.plan : undefined;

/** Says which limit stopped the action and what the seller can do. */
export function limitText(refusal: PlanRefusal, ru: boolean) {
	const i = ru ? 1 : 0;
	const { metric, used, limit, reset_at } = refusal;
	const name = planMetrics[metric]?.[i] ?? (ru ? "Лимит" : "Limit");
	if (limit === 0)
		return ru ? `${name}: нет в вашем тарифе.` : `${name}: tarifingizda yo‘q.`;
	const counted = `${planAmount(metric, used, ru)} / ${planAmount(metric, limit, ru)}`;
	const action = actions[refusal.allowed_action]?.[i];
	return [
		ru
			? `${name}: лимита тарифа не хватает (${counted}).`
			: `${name}: tarif limiti yetmaydi (${counted}).`,
		action && `${action}.`,
		reset_at &&
			(ru
				? `Лимит обновится ${planTime(reset_at)}.`
				: `Limit ${planTime(reset_at)} kuni yangilanadi.`),
	]
		.filter(Boolean)
		.join(" ");
}

/** Opens the plan page in a new tab, so the form of this page stays. */
export function PlanLink({ ru }: { ru: boolean }) {
	return (
		<a
			href={`${import.meta.env.BASE_URL}plan`}
			target="_blank"
			rel="noreferrer"
			className={cn(
				buttonVariants({ variant: "secondary" }),
				"min-h-(--size-tap) w-fit no-underline",
			)}
		>
			{ru ? "Посмотреть тарифы" : "Tariflarni ko‘rish"}
		</a>
	);
}
