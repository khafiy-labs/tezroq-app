import type { BuyerError } from "./buyer";

const problems: Record<string, [string, string]> = {
	INVALID_MESSAGE: [
		"Savol yoki savatchani tekshiring.",
		"Проверьте вопрос или корзину.",
	],
	INQUIRY_ALREADY_ORDERED: [
		"Bu savol bo‘yicha buyurtma avval yaratilgan. Buyurtmalarim bo‘limini tekshiring.",
		"По этому запросу уже создан заказ. Проверьте раздел «Мои заказы».",
	],
	CHAT_DISABLED: [
		"Do‘kon hozir yozishmalarni qabul qilmayapti.",
		"Магазин сейчас не принимает сообщения.",
	],
	CHECKOUT_STORAGE: [
		"Buyurtmani xavfsiz yuborish uchun qurilma xotirasi kerak. Mini App’ni qayta oching.",
		"Для безопасной отправки заказа нужна память устройства. Откройте Mini App снова.",
	],

	STORE_CLOSED: [
		"Do‘kon hozir buyurtma qabul qilmayapti.",
		"Магазин сейчас не принимает заказы.",
	],
	TEST_MODE: [
		"Bu akkauntda sinov rejimi yoqilgan, shuning uchun haqiqiy buyurtma yuborilmaydi. Shartlarni qayta tekshiring.",
		"Для этого аккаунта включён тестовый режим, поэтому настоящий заказ не отправлен. Проверьте условия снова.",
	],
	TEST_ENDED: [
		"Sinov rejimi tugagan. Endi buyurtma haqiqiy bo‘ladi. Shartlarni qayta tekshiring.",
		"Тестовый режим завершён. Теперь заказ будет настоящим. Проверьте условия снова.",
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
	SALES_TERMS_CHANGED: [
		"To‘lov yoki olish shartlari o‘zgardi. Yangi ma’lumotni tekshiring.",
		"Условия оплаты или получения изменились. Проверьте новые данные.",
	],
	FULFILLMENT_UNAVAILABLE: [
		"Do‘kon buyurtmani hozir bu usulda bermaydi. Boshqa usulni tanlang.",
		"Магазин сейчас не выдаёт заказы этим способом. Выберите другой.",
	],
	ORDER_UNAVAILABLE: [
		"Do‘kon hozir yangi buyurtma qabul qila olmayapti. Savatcha saqlanib turadi. So‘rov qoldiring, do‘kon sizga javob beradi.",
		"Магазин сейчас не может принять новый заказ. Корзина сохранится. Оставьте запрос, и магазин вам ответит.",
	],
	ORDER_AND_CHAT_UNAVAILABLE: [
		"Do‘kon hozir yangi buyurtma qabul qila olmayapti. Savatcha saqlanib turibdi. Keyinroq qayta urining.",
		"Магазин сейчас не может принять новый заказ. Корзина сохранена. Повторите позже.",
	],
	QUOTE_REQUIRED: [
		"Bu do‘kon narxni avval kelishadi. Buyurtma uchun do‘kon bilan bog‘laning.",
		"Этот магазин сначала согласует цену. Для заказа свяжитесь с магазином.",
	],
	AMOUNT_CHANGED: [
		"To‘lov summasi o‘zgardi. Yangi summani tekshiring.",
		"Сумма оплаты изменилась. Проверьте новую сумму.",
	],
	ATTEMPT_CLOSED: [
		"To‘lov holati o‘zgardi. Yangi holatni tekshiring.",
		"Состояние оплаты изменилось. Проверьте его.",
	],
	NOTHING_DUE: [
		"Bu buyurtma uchun hozir to‘lov kerak emas.",
		"Этот заказ сейчас не нужно оплачивать.",
	],
	ORDER_CLOSED: ["Buyurtma yopilgan.", "Заказ уже закрыт."],
	RECEIPT_ALREADY_SENT: [
		"Bu to‘lov uchun chek avval yuborilgan. Do‘kon uni tekshiradi.",
		"Чек для этого платежа уже отправлен. Магазин его проверит.",
	],
	INVALID_IMAGE: [
		"Rasm o‘qilmadi. Boshqa rasm tanlang.",
		"Не удалось прочитать фото. Выберите другое.",
	],
	TOO_MANY_ORDERS: [
		"Tasdiqlanmagan buyurtmalaringiz ko‘p. Do‘kon javobini kuting.",
		"У вас много неподтверждённых заказов. Дождитесь ответа магазина.",
	],
	TOO_MANY_LINKS: [
		"Bot juda ko‘p ochildi. 10 daqiqadan keyin urinib ko‘ring.",
		"Слишком много попыток открыть бот. Повторите через 10 минут.",
	],
	CONTACT_UNAVAILABLE: [
		"Bu do‘konda telefonni Telegramdan olib bo‘lmaydi. Qo‘lda yozing.",
		"В этом магазине номер нельзя взять из Telegram. Введите его вручную.",
	],
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta urining.",
		"Telegram не ответил. Повторите чуть позже.",
	],
};
/** Reason of a refused or lost request for the buyer. */
export function problemText(
	error: Pick<BuyerError, "code" | "status">,
	ru: boolean,
) {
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

/** Why the question did not go to the store. Its text stays in the form. */
export function questionText(
	error: Pick<BuyerError, "code" | "status">,
	ru: boolean,
) {
	return takesNoQuestions(error)
		? ru
			? "Магазин сейчас не принимает вопросы. Ваш текст не удалён: отправьте его позже или скопируйте."
			: "Do‘kon hozir savol qabul qilmayapti. Matningiz o‘chmadi: keyinroq qayta yuboring yoki nusxalab oling."
		: problemText(error, ru);
}
export const takesNoQuestions = ({ code }: Pick<BuyerError, "code">) =>
	code === "STORE_CLOSED" || code === "CHAT_DISABLED";

const closed: Record<string, [string, string]> = {
	draft: [
		"Do‘kon hali ochilmagan, buyurtma qabul qilinmaydi.",
		"Магазин ещё не открылся и не принимает заказы.",
	],
	inquiries_only: [
		"Do‘kon hozir faqat savollarga javob beradi. Buyurtma va to‘lov yopiq.",
		"Магазин сейчас только отвечает на вопросы. Заказы и оплата закрыты.",
	],
	silent: [
		"Do‘kon hozir buyurtma va savol qabul qilmayapti. Keyinroq kirib ko‘ring.",
		"Магазин сейчас не принимает заказы и вопросы. Загляните позже.",
	],
	paused: [
		"Do‘kon vaqtincha yopiq. Avvalgi buyurtmalaringiz bajariladi.",
		"Магазин временно закрыт. Ваши прошлые заказы будут выполнены.",
	],
};
/** Why the store takes no new order. Empty for an open store. */
export function closedText(
	shop:
		| { open?: boolean; state?: string; inquiries?: boolean }
		| null
		| undefined,
	ru: boolean,
) {
	if (shop?.open !== false) return "";
	const state =
		shop.state === "inquiries_only" && shop.inquiries === false
			? "silent"
			: (shop.state ?? "");
	return (closed[state] ?? problems.STORE_CLOSED)[ru ? 1 : 0];
}
