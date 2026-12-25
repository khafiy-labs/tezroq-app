export type Rule = {
	/** The old phrase. docs/glossary.md and the pending lists use the same name. */
	old: string;
	find: RegExp;
	/** The new term. docs/glossary.md has each context. */
	uz: string;
	ru: string;
	/** Permitted uses. The search ignores them. */
	except?: RegExp;
	/** The part of the product that has the rule. Without it the rule is for all parts. */
	in?: RegExp;
};

// \b does not know Cyrillic letters, so the words start with (?<!\p{L}).
export const rules: Rule[] = [
	{
		old: "SKU",
		find: /(?<!\w)SKU(?!\w)/,
		except: /(Mahsulot kodi|Код товара) \(SKU\)/g,
		uz: "Mahsulot kodi",
		ru: "Код товара",
	},
	{
		old: "Prefiks",
		find: /(?<!\p{L})(prefiks|префикс)/iu,
		uz: "Kod boshlanishi",
		ru: "Начало кода",
	},
	{
		old: "E’lon qilish",
		find: /(?<!\p{L})(e’lon|(о|не)?публи[кц])/iu,
		uz: "Sotuvga chiqarish",
		ru: "Выставить на продажу",
	},
	{
		old: "Qiymat qo‘shish",
		find: /qiymat qo‘sh|^qiymat$|: qiymatlar$|добав\p{L}+ (хотя бы одно )?значени|: значения$/iu,
		uz: "Rang qo‘shish",
		ru: "Добавить цвет",
	},
	{
		old: "Kerakli sana",
		find: /(kerakli|xohlagan) sana|(нужн|желаем)\p{L}+ дат/iu,
		uz: "Buyurtma qaysi kunga kerak?",
		ru: "На какой день нужен заказ?",
	},
	{
		old: "Ikkalasi ham",
		find: /^(ikkalasi ham|ikkala usul|и то, и другое|оба способа)$/iu,
		uz: "Tayyorini ham sotaman, buyurtmaga ham tayyorlayman",
		ru: "Продаю готовое и делаю на заказ",
	},
	{
		old: "Domen",
		find: /(?<!\p{L})(domen|домен)/iu,
		uz: "Do‘kon manzili",
		ru: "Адрес магазина",
	},
	{
		old: "Bron",
		find: /(?<!\p{L})(bron|резерв|зарезерв|брон(ь|и|ей|ью|ям|ями|ях)(?!\p{L}))/iu,
		uz: "Band qilingan",
		ru: "Забронировано",
	},
	{
		old: "Muddat daqiqada",
		find: /525600|(?<!\d)(1440|2880|4320)(?!\d)|birlik: daqiqa|единица: минут/iu,
		uz: "1 kun",
		ru: "1 день",
	},
	{
		old: "Bekor qilish",
		find: /^(bekor qilish|отмена|отменить)$/iu,
		uz: "Yopish",
		ru: "Закрыть",
	},
	{
		old: "Refund",
		find: /(?<!\p{L})(refund|рефанд)/iu,
		uz: "Pul qaytarish",
		ru: "Возврат денег",
	},
	{
		old: "Tranzaksiya",
		find: /(?<!\p{L})(tranzaksiya|транзакци|журнал\p{L}* операций)/iu,
		uz: "Pul harakati",
		ru: "Движение денег",
	},
	{
		old: "Tushum",
		find: /^((sof )?tushum|(чистые )?поступления)$/iu,
		uz: "Qabul qilingan to‘lovlar",
		ru: "Полученные оплаты",
	},
	{
		old: "To‘lanmagan qoldiq",
		find: /to‘lanmagan qoldiq|задолженност/iu,
		uz: "Hali to‘lanmagan",
		ru: "Ещё не оплачено",
	},
	{
		old: "Avans",
		find: /(?<!\p{L})(avans|аванс)/iu,
		uz: "Oldindan to‘lov",
		ru: "Предоплата",
	},
	{
		old: "Сторно",
		find: /(?<!\p{L})(storno|сторно)/iu,
		uz: "Amalni bekor qilish",
		ru: "Отмена операции",
	},
	{
		old: "Воронка продаж",
		find: /(?<!\p{L})воронк/iu,
		uz: "Savdo natijalari",
		ru: "Итоги продаж",
	},
	{
		old: "Слот",
		find: /(?<!\p{L})(slot|слот)/iu,
		uz: "Kalendardagi joy",
		ru: "Место в календаре",
	},
	{
		old: "Token",
		find: /(?<!\p{L})(token|токен)/iu,
		// The button in BotFather has this name.
		except: /API Token/g,
		uz: "Bot kaliti",
		ru: "Ключ бота",
	},
	{
		old: "Webhook",
		find: /webhook|вебхук/iu,
		uz: "Bot xabarlarini qabul qilish",
		ru: "Приём сообщений бота",
	},
	{
		old: "Username",
		find: /(?<!\p{L})(username|юзернейм)/iu,
		// BotFather asks for a username in English.
		except: /\(username\)/g,
		uz: "Bot foydalanuvchi nomi",
		ru: "Имя пользователя бота",
	},
	{
		old: "Mini App",
		find: /mini.?(app|ilova)|мини.?(апп|приложени)/iu,
		uz: "Telegramdagi do‘kon",
		ru: "Магазин в Telegram",
	},
	{
		old: "Sinxronlash",
		find: /(?<!\p{L})(sinxron|синхрон)/iu,
		uz: "Telegramga yuborish",
		ru: "Отправка в Telegram",
	},
	{
		old: "Server",
		find: /(?<!\p{L})(server|сервер)/iu,
		uz: "Javob kelmadi",
		ru: "Нет ответа",
	},
	{
		old: "/start",
		find: /\/start(?!\p{L})/iu,
		uz: "Salomlashish xabari",
		ru: "Приветствие",
	},
	{
		old: "Navbatga qo‘yildi",
		find: /navbatga qo‘yil|поставлен\p{L}* в очередь/iu,
		uz: "Xabar yuborilmoqda",
		ru: "Сообщение отправляется",
	},
	{
		old: "Sessiya",
		find: /(?<!\p{L})(sessiya|сесси)/iu,
		uz: "Kirish vaqti tugadi",
		ru: "Время входа истекло",
	},
	{
		old: "Adminka",
		find: /(?<!\p{L})(adminka|админк)/iu,
		uz: "Boshqaruv paneli",
		ru: "Панель управления",
	},
	{
		old: "Xato yuz berdi",
		find: /^(xato yuz berdi|произошла ошибка|yuklashda xato|ошибка загрузки)\.?$/iu,
		uz: "Ma’lumot yuklanmadi",
		ru: "Данные не загрузились",
	},
	{
		old: "404",
		find: /(?<!\d)404(?!\d)/,
		uz: "Sahifa topilmadi",
		ru: "Страница не найдена",
	},
	{
		old: "Xaridor",
		find: /(?<!\p{L})(xaridor|покупател)/iu,
		uz: "Mijoz",
		ru: "Клиент",
	},
	{
		old: "Mijoz (xaridorga)",
		find: /(?<!\p{L})(mijoz|клиент)/iu,
		in: /^apps\/storefront\//,
		uz: "Siz",
		ru: "Вы",
	},
	{
		old: "Sen",
		find: /(?<!\p{L})(sen|seni|senga|sening|ты|тебя|тебе|твой|твоя|твои)(?!\p{L})/iu,
		uz: "Siz",
		ru: "Вы",
	},
];

/** The name of the entry for a file whose texts have one language only. */
export const oneLanguage = "Bitta til";

/** Files with a good reason for texts in one language. */
export const oneLanguageFiles: Record<string, string> = {
	"internal/commerce/cart/options.go":
		"The apps translate the type. The name is for old clients.",
	"internal/commerce/payment/methods.go": "A pattern, not a text.",
	"internal/industries/templates.go": "A fixture name for tests.",
	"internal/platform/bot/bot.go":
		"Telegram keeps one menu button for all languages.",
	"internal/platform/bot/managed.go": "One button has both languages.",
	"internal/platform/events/notify.go":
		"The Uzbek text has no special letters, so the reader does not see it.",
	"internal/platform/login/page.go": "One page has both languages.",
};
