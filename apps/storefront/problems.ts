import type { BuyerError } from "./buyer";

const problems: Record<string, [string, string]> = {
	STORE_CLOSED: [
		"Do‘kon hozir buyurtma qabul qilmayapti.",
		"Магазин сейчас не принимает заказы.",
	],
	PRICE_CHANGED: [
		"Narx yoki do‘kon shartlari o‘zgardi. Yangi summani tekshiring.",
		"Цена или условия магазина изменились. Проверьте новую сумму.",
	],
	PRODUCT_UNAVAILABLE: [
		"Mahsulotlardan biri sotuvda yo‘q. Savatchani tekshiring.",
		"Одного из товаров нет в продаже. Проверьте корзину.",
	],
	INSUFFICIENT_STOCK: [
		"Mahsulot yetarli emas. Savatchadagi sonini kamaytiring.",
		"Товара не хватает. Уменьшите количество в корзине.",
	],
	INVALID_FIELD: [
		"Kontakt yoki yetkazish ma’lumotini tekshiring.",
		"Проверьте контакт и данные доставки.",
	],
	PAYMENT_METHOD_UNAVAILABLE: [
		"Do‘kon bu to‘lov usulini hozir qabul qilmaydi. Do‘kon bilan bog‘laning.",
		"Магазин сейчас не принимает этот способ оплаты. Свяжитесь с магазином.",
	],
	PAYMENT_METHOD_CHANGED: [
		"To‘lov ma’lumotlari o‘zgardi. Yangi ma’lumotni tekshiring.",
		"Данные для оплаты изменились. Проверьте новые данные.",
	],
	TOO_MANY_ORDERS: [
		"Tasdiqlanmagan buyurtmalaringiz ko‘p. Do‘kon javobini kuting.",
		"У вас много неподтверждённых заказов. Дождитесь ответа магазина.",
	],
	TOO_MANY_LINKS: [
		"Bot juda ko‘p ochildi. 10 daqiqadan keyin urinib ko‘ring.",
		"Слишком много попыток открыть бот. Повторите через 10 минут.",
	],
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta urining.",
		"Telegram не ответил. Повторите чуть позже.",
	],
};
/** Reason of a refused or lost request for the buyer. */
export function problemText(error: BuyerError, ru: boolean) {
	const known = problems[error.code];
	if (known) return known[ru ? 1 : 0];
	if (error.status === 401)
		return ru
			? "Сессия закончилась. Закройте Mini App и откройте ссылку снова."
			: "Sessiya tugadi. Mini App’ni yopib, havolani qayta oching.";
	if (error.status === 0)
		return ru
			? "Нет ответа. Проверьте интернет и повторите."
			: "Javob kelmadi. Internetni tekshirib, qayta urining.";
	return ru
		? "Не удалось выполнить запрос. Повторите чуть позже."
		: "So‘rov bajarilmadi. Birozdan keyin qayta urining.";
}
