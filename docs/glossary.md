# Glossary of the interface texts

This document gives one Uzbek term and one Russian term for each concept that a seller, a buyer or a Telegram bot user sees. Use it for each new text and for each change of an old text.

- [Tone](#tone)
- [Inventory of the texts](#inventory-of-the-texts)
- [Products and store setup](#products-and-store-setup)
- [Orders, stock and money](#orders-stock-and-money)
- [Telegram, store in Telegram and errors](#telegram-store-in-telegram-and-errors)
- [People and address](#people-and-address)
- [States and actions](#states-and-actions)
- [Internal names](#internal-names)
- [Automatic check](#automatic-check)

## Tone

- The seller reads about the buyer as **Mijoz** / **Клиент**. The Russian word is «Клиент», because the menu already has «Клиенты». The word also fits a person who asked a question and did not buy.
- The buyer reads **Siz** / **Вы**. In Russian, write «вы» with a small letter inside a sentence. Do not write «Mijoz», «Xaridor», «Клиент» or «Покупатель» to a buyer.
- A state says what is true now: «Tayyor» / «Готов». An action says what the button does: «Tayyor deb belgilash» / «Отметить готовым». Do not use one text for both.
- The name of a button says its result. Name the object when the screen has more than one: «Buyurtmani tasdiqlash», not «Tasdiqlash».
- An error has two parts: what happened, and what the person must do. It does not show a code, a key or an internal ID.
- Russian texts have no gender: «Деньги по чеку поступили», not «Я проверил».
- Use the letters `o‘` and `g‘` and the sign `’` in Uzbek texts.

## Inventory of the texts

The platform panel (`apps/platform`) is for the staff of the platform. It has the two languages, but the old phrases of this glossary are permitted there.

### Seller

The issue in this table replaces most of the texts. SKU, «E’lon qilish» and the date of an order are for KHA-210 in all files. The pending lists have the exact division.

| Area | Files | Issue |
|---|---|---|
| Sign-in, landing page, first questions, address | `packages/ui/sign-in.tsx`, `landing.tsx`, `opening/answers.tsx`, `onboarding.tsx`, `invitations.tsx` | KHA-210 |
| Categories and products | `packages/ui/categories.tsx`, `products.tsx`, `product-form.tsx`, `product-variant-fields.tsx`, `product-actions.tsx`, `product-page.tsx`, `product-images.tsx`, `product-share.tsx`, `product-stock.tsx`, `image-crop.tsx`, `image-picker.tsx`, `catalog-import.tsx` | KHA-210 |
| Store data and design | `packages/ui/store-form.tsx`, `store-design.tsx`, `settings.tsx` | KHA-210 |
| Menu, home page, reports | `packages/ui/admin.tsx`, `dashboard-trend.tsx`, `reports.tsx`, `charts.tsx`, `packages/i18n/index.ts` | KHA-211 |
| Sales terms and sales state | `packages/ui/sales-terms.tsx`, `sales-state.tsx`, `payment-methods.tsx` | KHA-211 |
| Orders, offers and delivery | `packages/ui/orders.tsx`, `order.tsx`, `order-detail.tsx`, `order-payment.tsx`, `seller-quote.tsx`, `courier.tsx`, `courier-actions.tsx`, `delivery-point.tsx` | KHA-211 |
| Stock, customers and money | `packages/ui/workspace.tsx`, `stock-dialog.tsx`, `customer.tsx`, `finance.tsx`, `receipt-review.tsx` | KHA-211 |
| Plan and limits | `packages/ui/plan.tsx`, `plan-limit.tsx` | KHA-211 |
| Bot and messages | `packages/ui/bot-connect.tsx`, `bot-owner.tsx`, `store-bot.tsx`, `chats.tsx`, `order-chat.tsx` | KHA-212 |
| Common errors and states | `packages/ui/states.tsx`, `stores.tsx`, `form-schema.ts`, `providers.tsx`, `account.tsx`, `support.tsx` | KHA-212 |
| Common parts | `packages/ui/shell.tsx`, `navigation.tsx`, `button.tsx`, `components.tsx`, `inputs.tsx`, `list.tsx`, `map.tsx`, `format.ts` | No old phrases |

### Buyer

| Area | Files | Issue |
|---|---|---|
| Catalog, product, cart and drafts | `apps/storefront/main.tsx`, `purchase.tsx`, `packages/ui/shop-shell.tsx`, `photo-viewer.tsx`, `buyer-controls.tsx` | KHA-212 |
| Contact, address, confirmation | `apps/storefront/checkout.tsx`, `point.tsx`, `confirm.tsx`, `profile.tsx`, `packages/ui/map-picker.tsx` | KHA-212 |
| Order, payment and offers | `apps/storefront/order.tsx`, `payment.tsx`, `quote-offers.tsx` | KHA-210 for the date, KHA-212 for the other texts |
| Question to the store | `apps/storefront/chat.tsx` | KHA-210 for the date, KHA-212 for the other texts |
| Errors | `apps/storefront/problems.ts` | KHA-212 |

### Telegram and email

| Area | Files | Issue |
|---|---|---|
| Greeting, descriptions and the menu button of a bot | `internal/platform/bot/defaults.go`, `bot.go`, `internal/integrations/webhook/start.go` | KHA-212 |
| Conversation of a buyer with a store | `internal/integrations/webhook/chat.go`, `internal/commerce/chat/inquiries.go` | KHA-212 |
| Notices about an order and an offer | `internal/commerce/chat/notice.go`, `event_notices.go` | KHA-212 |
| Answers to the seller buttons | `internal/integrations/webhook/telegram.go` | KHA-212 |
| New bot from the panel | `internal/integrations/webhook/managed.go`, `internal/platform/bot/managed.go` | KHA-212 |
| Notices about the plan and its limits | `internal/platform/events/notify.go`, `plan.go` | KHA-212, and KHA-210 for the SKU |
| Email and the sign-in page | `internal/integrations/mail.go`, `internal/platform/login/page.go` | KHA-212 |

## Products and store setup

A phrase in **bold** has an [automatic check](#automatic-check).

| Old phrase | Context | Old text | New Uzbek | New Russian |
|---|---|---|---|---|
| **SKU** | Seller. Code of a product or a variant in the additional settings. | SKU | Mahsulot kodi | Код товара |
| **Prefiks** | Seller. First part of the codes of a copy. | SKU prefiksi / Префикс SKU | Kod boshlanishi | Начало кода |
| **E’lon qilish** | Seller. The button that makes a product visible to buyers. | E’lon qilish / Опубликовать | Sotuvga chiqarish | Выставить на продажу |
| E’lon qilingan | Seller. The state after this action. | E’lon qilingan / Опубликован | Sotuvda | В продаже |
| E’lon uchun kerak | Seller. List of the empty fields. | E’lon uchun kerak / Нужно для публикации | Sotuvga chiqarish uchun kerak | Нужно, чтобы выставить на продажу |
| Qoralama | Seller. A product that buyers do not see. | Qoralama / Черновик | Qoralama | Черновик |
| **Qiymat qo‘shish** | Seller. Button for a new color or size. Name the characteristic. | {Rang}: qiymat qo‘shish / добавить значение | Rang qo‘shish, O‘lcham qo‘shish | Добавить цвет, Добавить размер |
| Qiymat qo‘shish, other characteristic | Seller. The seller gave the name, for example «Ta’m». | Qiymat / Значение | {Ta’m}: yangisini qo‘shish | {Вкус}: добавить ещё |
| Kamida bitta qiymat | Seller. Error when a variant has no color or size. | Kamida bitta qiymat qo‘shing | Kamida bitta rang yoki o‘lcham qo‘shing | Добавьте хотя бы один цвет или размер |
| Variantlarni qo‘shish | Seller, clothing. Answer to «Rang va o‘lcham bo‘yicha qoldiqni alohida yuritasizmi?» | Variantlarni qo‘shish / Добавить варианты | Ha, rang va o‘lcham bo‘yicha | Да, по цвету и размеру |
| Variant | Seller. One combination that has its own price and stock. | Variant / Вариант | Variant | Вариант |
| Xususiyat | Seller. A fact about the product for the buyer, for example the material. | Xususiyat / Характеристика, Свойство | Xususiyat | Характеристика |
| Import | Seller. Products from a file. | Excel importi / Импорт Excel | Excel fayldan yuklash | Загрузка из файла Excel |
| **Kerakli sana** | Buyer. Question about the day when the buyer gets the order. | Xohlagan sana / Желаемая дата | Buyurtma qaysi kunga kerak? | На какой день нужен заказ? |
| Kerakli sana, setting | Seller. The first questions about the store. | Xaridordan kerakli sanani so‘raysizmi? | Mijoz buyurtma sanasini o‘zi tanlaydimi? | Клиент сам выбирает дату заказа? |
| Kerakli sana, answer | Seller. The day from the question of the buyer. | Mijoz so‘ragan sana / Желаемая дата клиента | Mijozga kerak bo‘lgan kun | День, к которому нужен заказ |
| Siz so‘ragan sana | Buyer. The same day in the order and in the offer. | Siz so‘ragan sana / Желаемая дата | Siz tanlagan kun | Выбранный вами день |
| Kelishilgan muddat | Both. The day that the seller confirmed. It is not the wish of the buyer. | Kelishilgan muddat / Согласованный срок | Kelishilgan kun | Согласованный день |
| **Ikkalasi ham** | Seller. The third answer to «Qanday ishlaysiz?». | Ikkalasi ham / И то, и другое | Tayyorini ham sotaman, buyurtmaga ham tayyorlayman | Продаю готовое и делаю на заказ |
| Ikkala usul | Seller. The third answer to «Buyurtma usuli». | Ikkala usul / Оба способа | O‘zi buyurtma beradi yoki avval savol yozadi | Заказывает сам или сначала задаёт вопрос |
| **Domen** | Seller. Address of the store on the internet. | Domen va Telegram | Do‘kon manzili | Адрес магазина |

### The date of an order

The date is the day when the buyer gets the order: the day of the pickup or of the delivery. It is a wish until the seller confirms it. It is not the day when the seller starts the work. Write this below the question.

| Store | Question to the buyer | Text below the question |
|---|---|---|
| Cakes | Tort qaysi kunga kerak? / На какой день нужен торт? | Olib ketish yoki yetkazish kunini tanlang. Do‘kon uni tasdiqlaydi. / Выберите день получения или доставки. Магазин его подтвердит. |
| Flowers | Gullar qaysi kunga kerak? / На какой день нужны цветы? | The same text. |
| Furniture | Mebelni qaysi kunga yetkazish kerak? / К какому дню нужна мебель? | Do‘kon tayyorlash muddatini aytadi va kunni tasdiqlaydi. / Магазин назовёт срок изготовления и подтвердит день. |
| Other | Buyurtma qaysi kunga kerak? / На какой день нужен заказ? | The same text as for cakes. |

Clothing and cosmetics with ready products have no question about the date. Clothing has a question about the color and the size. Cosmetics have a question about the volume and the shade.

## Orders, stock and money

| Old phrase | Context | Old text | New Uzbek | New Russian |
|---|---|---|---|---|
| **Bron** | Seller. Quantity that waits for the buyers of open orders. | Bron / Бронь, Резерв | Band qilingan | Забронировано |
| Bron muddati, setting | Seller. How long the store keeps a product for an order without payment. | Naqd bron / Резерв при наличных | Mahsulot qancha vaqt band turadi? | Сколько времени держать товар для клиента? |
| Bron muddati, order | Buyer. | Bron muddati: / Резерв до: | Mahsulot siz uchun shu vaqtgacha band: | Товар забронирован для вас до: |
| Bron muddati o‘tgan | Seller. A task on the home page. | Bron muddati o‘tgan / Срок резерва истёк | Band qilish vaqti tugagan | Время бронирования закончилось |
| Kalendar broni yo‘q | Both. The day has no place in the calendar. | avtomatik kalendar broni yo‘q / автоматической брони нет | Kun kelishilgan, kalendarda joy band qilinmagan | День согласован, место в календаре не занято |
| Sotuvga mavjud | Seller. Stock without the reserved quantity. | Sotuvga mavjud / Доступно к продаже | Sotish mumkin | Можно продать |
| Omborda | Seller. Physical quantity, with the reserved quantity. | Omborda / В наличии | Omborda bor | Есть на складе |
| Qoldiq, stock | Seller. | Qoldiq / Остаток | Qoldiq | Остаток |
| **Muddat daqiqada** | Seller. Time limits of the sales terms. | 1440 daqiqa / 1440 минут | 1 kun | 1 день |
| Savdo shartlari | Seller. The page keeps its name. It has two parts. | Savdo shartlari / Условия продажи | Mijoz buyurtmani qanday oladi? · Mijoz qanday to‘laydi? | Как клиент получит заказ? · Как клиент платит? |
| **Bekor qilish** | Both. The button closes a form, and nothing changes. | Bekor qilish / Отмена | Yopish | Закрыть |
| Bekor qilish, question | Seller. A dialog asks a question, and its own action closes something, for example the store. | Bekor qilish / Отмена | Orqaga | Назад |
| Bekor qilish, unsaved data | Seller. The form has changes. | Bekor qilish / Отмена | Saqlamasdan yopish | Закрыть без сохранения |
| Bekor qilish, settings | Seller. The button returns the saved data. | Bekor qilish / Отменить | O‘zgarishlarni bekor qilish | Отменить изменения |
| Bekor qilish, order | Seller. The order ends, and the products become free. | Buyurtmani bekor qilish / Отменить заказ | Buyurtmani bekor qilish | Отменить заказ |
| Bekor qilish, invitation | Seller. The link of the employee stops. | Bekor qilish / Отменить | Taklifni bekor qilish | Отозвать приглашение |
| Bekor qilish, plan request | Seller. | Bekor qilish / Отменить заявку | Arizani bekor qilish | Отменить заявку |
| **Tranzaksiya** | Seller. The page with all the money that came in and went out. | Tranzaksiyalar / Транзакции | Pul harakati | Движение денег |
| Bank tranzaksiya raqami | Seller. Number from the bank. | Bank tranzaksiya raqami / Номер банковской операции | Bank o‘tkazmasi raqami | Номер банковского перевода |
| Kirim | Seller. Money that came in. | Kirim / Приход | Kirim | Поступление |
| Chiqim, Xarajat | Seller. Money of the store that went out for its needs. It is not a refund. | Chiqim, Xarajat / Расход | Xarajat | Расход |
| Savdo | Seller. Value of the orders that the buyers received. Payment is a different number. | Savdo / Продажи | Savdo | Продажи |
| Buyurtma qiymati | Seller. Value of the orders that the buyers made in the period. | Buyurtma qiymati / Стоимость заказов | Buyurtmalar summasi | Сумма заказов |
| **Tushum** | Seller. Money that the store received. Refunds are not subtracted. | Tushum / Поступления | Qabul qilingan to‘lovlar | Полученные оплаты |
| Sof tushum | Seller. Received money less the executed refunds. | Sof tushum / Чистые поступления | Qaytarilgan puldan keyin qolgani | Получено за вычетом возвратов |
| **To‘lanmagan qoldiq** | Seller. Unpaid part of the open orders. Its day of payment can be in the future, so it is not a late debt. | To‘lanmagan qoldiq / Задолженность | Hali to‘lanmagan | Ещё не оплачено |
| Mijoz qarzi | Seller. Unpaid part of an order that the buyer received. | Mijoz qarzi / Долг клиента | Mijoz qarzi | Долг клиента |
| Muddati kelmagan qoldiq | Both. Part of the price that the buyer pays later. | Qoldiq, Keyin qoladi / Остаток | Keyin to‘lanadi | К оплате позже |
| Hozir to‘lanadi | Both. The amount of the next payment. | Hozir to‘lanadi / Сейчас к оплате | Hozir to‘lanadi | К оплате сейчас |
| **Avans** | Both. Payment before the buyer gets the order. It can be a part or the full price. | Avans / Аванс | Oldindan to‘lov | Предоплата |
| Avans, account | Seller, accounting view. Money for orders that the buyers did not receive yet. | Avans / Аванс | Oldindan to‘langan pul | Предоплата клиентов |
| **Refund** | Seller. Money goes back to the buyer. | Refundlar / Возвраты | Pul qaytarish | Возврат денег |
| Mahsulot qaytarish | Seller. The product goes back to the stock. It is a different step from the money. | Qaytarish / Возврат | Mahsulotni qaytarish | Возврат товара |
| Qaytarish summasini band qilish | Seller. The amount waits until the seller gives the money. | Qaytarish summasini band qilish / Зарезервировать возврат | Qaytariladigan pulni ajratish | Отложить деньги для возврата |
| **Сторно** | Seller, accounting view. A record that cancels an earlier record. | Amalni bekor qilish / Сторно | Amalni bekor qilish | Отмена операции |
| Debet, Kredit | Seller. Only in the accounting view, because accountants use these words. | Debet, Kredit / Дебет, Кредит | Debet, Kredit | Дебет, Кредит |
| Haqiqiy kirimni qayd etish | Seller. An exception: the money came in a different way. | Haqiqiy kirimni qayd etish / Записать фактическое поступление | Kelgan pulni qo‘lda yozish | Записать полученные деньги вручную |
| Solishtirish | Seller. The payment and the stock do not agree. | To‘lov va zaxirani solishtirish / Сверка платежей и запасов | To‘lov yoki qoldiqni tekshirish kerak | Проверьте оплату или остаток |
| **Воронка продаж** | Seller. Steps from a question to a payment. | Savdo natijalari / Воронка продаж | Savdo natijalari | Итоги продаж |
| **Слот** | Seller. Place for an order on a day. | kalendarsiz / без слота | Kalendardagi joy | Место в календаре |

### Time limits

The server keeps minutes. The seller reads days, hours or minutes, and the largest unit that gives a whole number is correct.

| Minutes | Uzbek | Russian |
|---|---|---|
| 15 | 15 daqiqa | 15 минут |
| 60 | 1 soat | 1 час |
| 1440 | 1 kun | 1 день |
| 2880 | 2 kun | 2 дня |
| 4320 | 3 kun | 3 дня |

## Telegram, store in Telegram and errors

| Old phrase | Context | Old text | New Uzbek | New Russian |
|---|---|---|---|---|
| **Token** | Seller. The secret that BotFather gives. «API Token» is permitted only as the name of the button in BotFather. | Bot tokeni / Токен бота | Bot kaliti | Ключ бота |
| Token, explanation | Seller. The text below the field. | Berilgan tokenni nusxalab, shu yerga qo‘ying | BotFather bergan kalitni nusxalab, shu yerga qo‘ying. Uni boshqalarga bermang. | Скопируйте ключ от BotFather и вставьте сюда. Не передавайте его другим. |
| **Username** | Seller. The name with `@`. «(username)» is permitted after the new term, because BotFather uses it. | Username | Bot foydalanuvchi nomi | Имя пользователя бота |
| Bot nomi | Seller. The name that people see. It is different from the user name. | Bot nomi / Имя бота | Bot nomi | Название бота |
| **Webhook** | Seller. The service that gets the messages of the bot. | Webhook | Bot xabarlarini qabul qilish | Приём сообщений бота |
| Webhook, agreement | Seller. Do not hide the effect on the other service. | Webhook va menyu tugmasi almashishiga roziman | Bot xabarlari Tijoratchiga kelishiga roziman. Oldingi xizmat ularni olmay qoladi, menyu tugmasi ham almashadi. | Разрешаю получать сообщения бота в Tijoratchi. Прежний сервис перестанет их получать, кнопка меню тоже изменится. |
| Webhook’ni qaytarish | Seller. A button. | Webhook’ni qaytarish / Вернуть webhook | Bot xabarlarini shu yerga qaytarish | Вернуть сообщения бота сюда |
| Menyu tugmasi | Seller. The button near the message field that opens the store. | Menyu tugmasi / Кнопка меню | Do‘konni ochadigan tugma | Кнопка, которая открывает магазин |
| **Mini App** | Both. The store inside Telegram. A buyer reads only «do‘kon» / «магазин». | Mini App, Mini ilova / мини-приложение | Telegramdagi do‘kon | Магазин в Telegram |
| Do‘kon manzili | Seller. The internet address that opens the store in Telegram. | Havola nomi, Do‘kon havolasi / Адрес в ссылке | Do‘kon manzili | Адрес магазина |
| Mini App, button | Seller. «Configure Mini App» is permitted only as the name of the button in BotFather. | Main Mini App: yoqilmagan | Telegramdagi do‘kon: yoqilmagan | Магазин в Telegram: не включён |
| **Sinxronlash** | Seller. The data of the bot goes to Telegram. | Sinxronlash tugamagan / Синхронизация не завершена | Telegramga yuborish tugamadi | Отправка в Telegram не завершена |
| **/start** | Seller. The first message of the bot. | /start xabari / Сообщение на /start | Salomlashish xabari | Приветствие |
| **Navbatga qo‘yildi** | Seller. Telegram did not confirm the message yet. | Xabar navbatga qo‘yildi / Сообщение поставлено в очередь | Xabar yuborilmoqda | Сообщение отправляется |
| **Adminka** | Seller. | Adminkaga qaytish / Вы в админке | Boshqaruv paneli | Панель управления |

### Errors

| Old phrase | Situation | Old text | New Uzbek | New Russian |
|---|---|---|---|---|
| **Server** | There is no answer. | Server javob bermadi / Сервер не ответил | Javob kelmadi. Internetni tekshirib, qayta urining. | Нет ответа. Проверьте интернет и повторите. |
| Server ma’lumotni qabul qilmadi | A field has incorrect data. | Server ma’lumotni qabul qilmadi / Сервер не принял данные | Ma’lumot saqlanmadi. Belgilangan maydonlarni tuzating. | Данные не сохранены. Исправьте отмеченные поля. |
| **Xato yuz berdi** | A page did not load. | Yuklashda xato / Ошибка загрузки | Ma’lumot yuklanmadi. Qayta urining. | Данные не загрузились. Повторите. |
| **Sessiya** | The buyer must open the store again. | Sessiya tugadi / Сессия закончилась | Kirish vaqti tugadi. Do‘konni Telegramda qayta oching. | Время входа истекло. Откройте магазин в Telegram снова. |
| **404** | A page does not exist. | 404 · Sahifa topilmadi | Sahifa topilmadi | Страница не найдена |
| Band manzil | A different store has the address. | Bu manzil band / Этот адрес занят | Bu manzil band. Boshqasini yozing yoki taklif qilinganini tanlang. | Этот адрес занят. Введите другой или выберите из предложенных. |
| Yaroqsiz kalit | Telegram refused the key. | Telegram bu tokenni tanimadi / Telegram не принял этот токен | Kalit noto‘g‘ri yoki eskirgan. BotFather’dan yangisini nusxalab, qayta qo‘ying. | Ключ неверный или устарел. Скопируйте новый в BotFather и вставьте снова. |
| Band bot | A different store has the bot. | Bu bot band / Этот бот занят | Bu bot boshqa do‘konga ulangan. Boshqa bot yarating. | Этот бот подключён к другому магазину. Создайте другого бота. |
| Yetkazish narxi, seller | The delivery has no price. Use it on a page with a field for the price. | Yetkazish narxi hali sozlanmagan / Стоимость доставки ещё не настроена | Yetkazish narxi kiritilmagan. Narxni yozing yoki «Bepul»ni tanlang. | Стоимость доставки не указана. Введите её или выберите «Бесплатно». |
| Yetkazish narxi, buyer | The same situation in the store. | Narxi aniqlanmagan / Стоимость не определена | Bu hududga yetkazish narxi hali yo‘q. Boshqa usulni tanlang yoki do‘konga yozing. | Стоимость доставки в эту зону ещё не указана. Выберите другой способ или напишите магазину. |
| Variant, seller | A product has a price and no variant. | Kamida bitta variantni yoqing / Включите хотя бы один вариант | Qaysi rang va o‘lcham sotuvda ekanini belgilang. | Отметьте, какие цвета и размеры есть в продаже. |
| Variant, buyer | The buyer did not select a variant. The button names only the missing options. | Variantni tanlang / Выберите вариант | Tanlang: rang, o‘lcham | Выберите: цвет, размер |
| Uzilish | The device has no internet. | Internet yo‘q / Нет интернета | Internet yo‘q. Yozganlaringiz saqlanib turibdi, ulangach qayta urining. | Нет интернета. Введённые данные сохранены, повторите после подключения. |
| Yopiq yozishmalar, seller | The conversations are off. | Yozishmalar hozircha o‘chirilgan / Переписка пока отключена | Yozishmalar yopiq. Ularni savdo holatida oching. | Переписка закрыта. Откройте её в состоянии продаж. |
| Yozishmalar ishlamayapti, seller | The service for messages is off. The store cannot change it. | Yozishmalar hozircha o‘chirilgan / Переписка пока отключена | Yozishmalar hozir ishlamayapti. Tijoratchi bilan bog‘laning. | Переписка сейчас не работает. Свяжитесь с Tijoratchi. |
| Yopiq yozishmalar, buyer | The store does not take questions. | Do‘kon hozir yozishmalarni qabul qilmayapti | Do‘kon hozir savol qabul qilmayapti. Buyurtma berish mumkin. | Магазин сейчас не принимает вопросы. Заказ оформить можно. |

Write «saqlanib turibdi» / «сохранены» only when the form keeps the data. Write «Buyurtma berish mumkin» / «Заказ оформить можно» only when the store takes orders.

## People and address

| Old phrase | Context | Old text | New Uzbek | New Russian |
|---|---|---|---|---|
| **Xaridor** | Seller. The person who asks, orders or pays. | Xaridor, Mijoz / Покупатель, Клиент | Mijoz | Клиент |
| **Mijoz (xaridorga)** | Buyer. The store speaks to one person. | Mijoz, Xaridor / Клиент | Siz | Вы |
| **Sen** | All. | sen / ты | Siz | Вы |
| Sotuvchi | Buyer. Use the store as the actor. | Sotuvchi, Do‘kon / Продавец, Магазин | Do‘kon | Магазин |
| Qabul qiluvchi | Both. The person who gets the order, if it is not the buyer. | Qabul qiluvchi, Oluvchi / Получатель | Qabul qiluvchi | Получатель |
| Taklif, price | Both. An offer with a price. | Taklif / Предложение | Narx taklifi | Предложение цены |
| Taklif, employee | Seller. An invitation to work in the store. | Taklif / Приглашение | Xodim taklifi | Приглашение сотрудника |
| So‘rov | Both. A question to the store before an order. | So‘rov / Запрос | Savol | Вопрос |

## States and actions

The seller panel, the store and the messages of the bot must show the same state. The buyer and the bot have the same words.

### Order

| Internal state | Seller | Buyer and bot | Action of the seller that starts it |
|---|---|---|---|
| `pending` | Kutilmoqda / Ожидает | Do‘kon tasdig‘i kutilmoqda / Ожидает подтверждения магазина | The buyer makes the order. |
| `confirmed` | Tasdiqlangan / Подтверждён | Tasdiqlandi / Подтверждён | Buyurtmani tasdiqlash / Подтвердить заказ |
| `processing` | Jarayonda / В работе | Tayyorlanmoqda / Готовится | Tayyorlashni boshlash / Начать подготовку |
| `ready` | Tayyor / Готов | Tayyor / Готов | Tayyor deb belgilash / Отметить готовым |
| Handed over, paid | Topshirildi / Выдан | Topshirildi / Выдан | Topshirilganini belgilash / Отметить выдачу |
| Handed over, not paid | Topshirildi · To‘lov kutilmoqda / Выдан · Ожидает оплаты | Topshirildi · To‘lov kutilmoqda / Выдан · Ожидает оплаты | To‘lovni qabul qilish / Принять оплату |
| `completed` | Yakunlangan / Завершён | Yakunlandi / Завершён | Buyurtmani yakunlash / Завершить заказ |
| `cancelled` | Bekor qilingan / Отменён | Bekor qilindi / Отменён | Buyurtmani bekor qilish / Отменить заказ |

### Delivery

| Internal state | Seller and courier | Buyer and bot | Action |
|---|---|---|---|
| `assigned` | Kuryer biriktirilgan / Курьер назначен | Kuryer biriktirildi / Курьер назначен | Kuryerni biriktirish / Назначить курьера |
| `on_road` | Yo‘lda / В пути | Yo‘lda / В пути | Kuryerga berildi deb belgilash / Отметить передачу курьеру |
| `delivered` | Yetkazilgan / Доставлен | Yetkazildi / Доставлен | Yetkazilganini belgilash / Отметить доставку |
| `failed` | Yetkazilmadi / Не доставлен | Yetkazilmadi / Не доставлен | Yetkazilmaganini belgilash / Отметить, что не доставлен |
| `returning` | Do‘konga qaytmoqda / Возвращается в магазин | Do‘konga qaytmoqda / Возвращается в магазин | The courier returns the product. |
| `returned` | Do‘konga qaytdi / Возвращён в магазин | Do‘konga qaytdi / Возвращён в магазин | Mahsulotni omborga qabul qilish / Принять товар на склад |

### Payment

| Internal state | Seller and buyer | Action |
|---|---|---|
| `unpaid` | To‘lanmagan / Не оплачен | To‘lovni qabul qilish / Принять оплату |
| `pending_review` | Chek tekshirilmoqda / Чек проверяется | Chekni tekshirish / Проверить чек |
| `partial` | Qisman to‘langan / Оплачен частично | Qolgan to‘lovni qabul qilish / Принять остаток оплаты |
| `paid` | To‘langan / Оплачен | No action. |
| `rejected` | Chek qabul qilinmadi / Чек не принят | Chekni rad etish / Отклонить чек |
| `refunded` | Pul qaytarilgan / Деньги возвращены | Pulni qaytarish / Вернуть деньги |

The button that takes the money shows the amount after the action: «To‘lovni qabul qilish · 265 000 so‘m» / «Принять оплату · 265 000 сум». When the payment also completes the order, the button of the form is «To‘lovni saqlab, buyurtmani yakunlash» / «Сохранить оплату и завершить заказ». In other conditions it is «To‘lovni saqlash» / «Сохранить оплату».

A payment is not a sale. A refund is not an expense. An amount for later is not a late debt. Do not join these numbers under one name.

## Internal names

Do not translate or rename the names in the code, the database, the API, the logs and the files: `sku`, `token`, `webhook`, `username`, `refund`, `reservation`, `pending`. The columns of the import file keep their names too, for example `sku` and `group`.

The word SKU is permitted on a screen only together with its new term: «Mahsulot kodi (SKU)» / «Код товара (SKU)». Use this form only in the additional settings and on the page for the import of a file.

## Automatic check

`tests/glossary.spec.ts` reads the texts from the TypeScript and Go files. It does not open a browser. GitHub Actions runs it together with the other Playwright tests. The check fails in these conditions:

- One side of a pair is empty, has the letters of the other language or has no translation.
- A table of texts has a key in one language only.
- A file has texts in one language only, and `tests/glossary/rules.ts` has no reason for it.
- A text has an old phrase that is not in a pending list.
- A pending list has a phrase that the file does not have now.

To run the check, use this command:

```sh
pnpm exec playwright test -c tests/playwright.config.ts --project=desktop tests/glossary.spec.ts
```

### Pending lists

The file `tests/glossary/KHA-210.json` contains the old phrases that KHA-210 must replace. The list has the path of a file and the names of the phrases, without line numbers.

1. Replace all texts with the phrase in the file. The message of the check gives an example of the new term.
2. Select the text for the context from this document.
3. Remove the phrase from the list.
4. When the list is empty, delete its file.

If you move a text to a different file, move its entry too. Do not add a new entry for a new text.

The check cannot see all texts. It does not find a text that the code makes from parts, a Go text in Uzbek without special letters outside a pair, or a phrase that this document does not have in bold. Read the changed screens in the two languages.

To add a phrase, add a rule to `tests/glossary/rules.ts` and a row with the same name in bold to this document.
