# Store bots

Each store can have its own Telegram bot. The bot opens only that store in the Mini App.
The shared Tezroq bot continues to work. A store with its own bot is available in both.

| Person | Rights |
| --- | --- |
| Owner of the store (`store.bot_manage`) | Connects, replaces, disconnects and tests the bot. |
| Platform admin | Connects, replaces, syncs and disconnects the bot. |
| Owner or admin of the store (`store.settings_update`) | Changes the names, the descriptions, the `/start` text, the menu button and the photo. |
| Other employees | Read the bot data. |

No page and no API response shows the token. BotFather controls the username.

## Configure the API

`BOT_TOKEN_KEY` encrypts the tokens. Without this variable, the store bots are off and the API returns 503 `BOTS_DISABLED`.
`LOGIN_ORIGIN` must be an HTTPS origin.
The admin page then hides the connection, and the API sends nothing to Telegram.

1. Run `openssl rand -base64 32`.
2. Put the result in `BOT_TOKEN_KEY` in the environment of the API.
3. Keep a copy of the key in the secret store.
4. Restart the API.

Do not lose or change the key. The API cannot read the saved tokens with a different key.
After a key change, the owner or a platform admin must enter every token again.

## Connect a bot

1. Create the bot in @BotFather and copy the token.
2. As the owner, open **Telegram bot** in the admin. As a platform admin, open the store in the [platform panel](platform.md).
3. Paste the token and press **Botni tekshirish**. This step changes nothing.
4. Compare the current data of the bot with the data of the store.
5. Select what the bot takes from the store and press **Ulash**.
6. Copy the address of the store from the page.
7. In @BotFather, set this address as the Main Mini App of the bot.
8. Open the bot on a phone and press the menu button.

A bot that has a webhook, a menu button, a description or a photo is in use. Its data stays unless the person selects it.
For such a bot, the person must also accept the new webhook and menu button. Otherwise the API returns 409 `BOT_IN_USE`.
A new token of the same bot changes no text and no photo.

The connection replaces the webhook of the bot. Another service that uses the same bot stops.
One bot belongs to one store. The API refuses a bot of another store with 409 `BOT_TAKEN`.
Only a platform admin sees the name of the other store.
Step 7 is necessary only for product links with `startapp`. The menu button works without it.

## Protection of the webhook

- The preview returns `revision`, which names the state of the bot in Telegram. The connection sends it back.
  If the bot changed after the preview, the API returns 409 `BOT_IN_USE` and changes nothing.
- A new token of the connected bot also needs the confirmation when another service has the webhook.
- **Qayta yuborish** and the sync of the platform panel never replace a foreign webhook. The bot then has `foreign_webhook` and the `sync_error` `BOT_REJECTED`.
- The owner takes the webhook back with **Bot xabarlarini shu yerga qaytarish**.
- The preview shows only the host of the foreign webhook, because the full address can hold a secret.

## Disconnect and connect again

The owner presses **Botni uzish**. The store, its settings, its products and its orders stay.
The API deletes only its own webhook and menu button. It does not change the settings of another service.
A late update of the bot gets 401, and the Mini App sessions of the bot end.
After a new connection, the buyers must open the Mini App again.

## Closed test

The owner checks the store as a buyer before the buyers come.

1. Press **Sinov havolasini olish** on the page **Telegram bot**.
2. Open the link in Telegram and press the start button. The link works once and for ten minutes.
3. Open the store with the button of the bot and send an order.
4. Look for the result on the page **Telegram bot**.
5. Press **Sinovni tugatish**.

The Telegram account of step 2 is a tester for 24 hours, only in this store.
A tester can send an order in a closed store, but not in a suspended store. Other buyers still see a closed store.
Before the first opening, only the testers and the owner see the store. Another person gets 404 (docs/payments.md).
The API runs the real checkout in a transaction and rolls it back. It then saves only the total, the currency and the delivery type in `tezroq.bot_test_orders`.
The orders, the money, the stock, the deliveries, the customers and the reports never contain a test.
A tester cannot create a real order. The API returns 409 `TEST_MODE` for it.
The page shows only passed tests. A disconnection deletes the testers and the results.

## Store data as defaults

| Field | Default |
| --- | --- |
| Name | The name of the store, at most 64 characters |
| Short description, description | The description of the store, at most 120 and 512 characters. Without one, a standard text with the name |
| Photo | The uploaded logo. Without one, an avatar with the initials |
| `/start` text | A standard text. It names the chat only with `BUYER_CHAT=on` |
| Menu button | **Do‘konni ochish** |

- A long text ends at a full sentence.
- The store has one description. Without a Russian text, a Russian buyer sees the common one.
- A logo that is an outside address gives no default photo, because the API does not load outside addresses.
- `default_fields` lists the fields that hold a default. All other fields are custom.
- The API never changes a saved field by itself. After a change of the store data, the page shows that the default is new.
- **Standartga qaytarish** fills one field with the current default. The seller then saves it.
- The title of the Mini App is the name of the store. The name of the bot does not change it.

Bots from before migration 072 have only custom fields.

**Telegram bilan solishtirish** reads the names, the descriptions, the webhook and the menu button from Telegram.
**Telegram’da qo‘llash** sends only the items that differ. Telegram gives no way to compare the photo.
The username and the Main Mini App change only in @BotFather.

## Delivery to Telegram

The API saves a change first and then sends it to Telegram. The column `pending` lists the items that Telegram does not have.

| `sync_error` | Action |
| --- | --- |
| `BOT_TOKEN_REVOKED` | Get a new token from @BotFather and enter it on the page **Telegram bot** or in the platform panel. |
| `BOT_RATE_LIMITED` | Wait until `retry_at` and send the items again. |
| `BOT_REJECTED` with `foreign_webhook` | Another service has the webhook. The owner decides if the bot returns to this store. |
| `BOT_REJECTED` | Change the text or the photo. |
| `BOT_UNAVAILABLE` | Send the items again later. |

## Buyer chats

`BUYER_CHAT=on` lets a buyer connect to the seller through a bot. Without the variable, the bots only answer `/start`.
The API then also stores the messages of the buyers and sends the answers of the store.

1. The buyer opens an order in the Mini App and presses **Botni ochish** or **Do‘konga yozish**.
2. The API creates a link for this Telegram account, bot, store and order. It works once and for ten minutes.
3. Telegram sends the link back with `/start`. The API links the account that Telegram names in the webhook.

The buyer continues in the bot that opened the Mini App. The username of the buyer is never used.
A bot cannot write first. It can write only after the buyer opened it.

| State | Meaning |
| --- | --- |
| `no_telegram` | The order did not come from the Mini App. |
| `not_started` | The buyer did not open the bot. Ask the buyer to press **Botni ochish** on the order page. |
| `linked` | The bot can write. This does not mean that the buyer got or read a message. |
| `blocked` | The buyer blocked the bot. |

A message goes to the store and the order that the buyer selected in the last 12 hours.
Without a selection, the bot uses the destination only if there is just one. Otherwise it asks the buyer with buttons.
The buttons show the 15 newest stores and the 5 newest open orders of each. The Mini App opens any other order.

An answer to a message of a store always goes to that store, also in the shared bot.

### Messages

Each store has one conversation for each Telegram account. A message can name an order. Without one, it is a general question.

| Role | Rights |
| --- | --- |
| Owner, admin | `chat.read`, `chat.write`, `chat.delete` |
| Seller | `chat.read`, `chat.write` |

The API stores text, photos and captions. For other messages, the bot says that the seller did not get them.
The text is plain. The API sends it to Telegram without a parse mode, and a client must show it as text.

A new general question needs a store that takes questions ([states](payments.md#opening-of-a-store)) or a tester.
Otherwise the bot tells the buyer that the message was not sent. A question about an order and an open conversation always continue.

### Who takes a new question

`policy.LoadQuestions` decides whether a store takes a new question now. The panel, the Mini App and the bots use this one fact.

| `questions.status` | Meaning | `questions.issue` |
| --- | --- | --- |
| `open` | A new question comes in. | empty |
| `closed` | The state or the sales policy takes no questions. | empty, or `STORE_SUSPENDED` |
| `unavailable` | The owner takes questions, but the service does not work. | `CHAT_DISABLED`, `BOT_NOT_CONNECTED`, `BOT_CONNECTING` or the error of the bot |

- `GET S/sales-state` returns `questions`. **Xabarlar** and **Savdo holati** show the reason and the next step of the seller.
- `GET /api/v1/shop/{slug}` returns only `inquiries`, because a buyer does not need the reason. If it is false, the catalog and the cart show no question button.
- A refused question gets 409 `STORE_CLOSED` for `closed` and 409 `CHAT_DISABLED` for `unavailable`. The Mini App keeps the text of the buyer until it closes.
- If Telegram refuses the token of a store bot, the API records `BOT_TOKEN_REVOKED`. New questions stop until the bot has a new token.

An answer goes to the bot of the newest message from the buyer. An answer with a quote goes only to the bot of that message.
The table `tezroq.chat_messages` is the queue. The API saves the message first, and a loop in the API sends it. The worker does not.

| Status | Meaning |
| --- | --- |
| `pending` | The message is in the queue. |
| `retry` | Telegram did not take it. The API sends it again at `next_attempt_at`. |
| `sent` | The Telegram API accepted it. This does not mean that the buyer got or read it. |
| `failed` | The API does not send it again. The seller can. |
| `uncertain` | Telegram gave no answer. The buyer may have the message. |

- After 429, the bot waits as long as Telegram asks. Other failures wait from 5 seconds to 10 minutes. After 8 tries, the status is `failed`.
- The API never sends an `uncertain` message again by itself, because Telegram cannot say whether it has the message.
  The seller must accept a possible duplicate (`confirm_duplicate`).
- A process that stops during a send also leaves an `uncertain` message, after 90 seconds.
- The messages of one conversation go out in their order. A `failed` or `uncertain` message does not stop the next one.

### The page of the seller

The admin page **Xabarlar** needs `chat.read`. To write, close or repeat, an account also needs `chat.write`.
The page shows `sent` as "Telegram qabul qildi", never as read. Before it repeats an `uncertain` message, it warns about a possible duplicate.
Search takes the name of the buyer, the order number (`№1001`, `#1001` or `1001`), or at least 6 characters of the order ID.
The events of the store are only a signal. After each signal and each reconnect, the page loads the missing messages and the newest page again.
Without events, it asks every 30 seconds.

An order opens its conversation with **Mijozga yozish**. A chat never changes the status of an order.

### What the bot writes by itself

- The buyer writes normal messages. When there are more orders, the bot asks which one the message is about.
- `/menu` shows the choice again.
- A message shows the number of the order in its store, for example `№1001`. The panel and the Mini App show the same number. Links use the order ID.
- If another person receives the order, the notice names the buyer and the recipient on two lines.
- When an order becomes confirmed, ready or cancelled, the bot tells the buyer once, in Uzbek and Russian.
  It writes only to a buyer who opened the bot, and it does not give the cancel reason.
  A repeated request for the same change sends nothing, also when the chats were off during the change.
  These notices do not move a conversation up in the list. Their idempotency key starts with `order-status:`, which the API refuses from clients.
- Committed new orders, confirmed receipts (not a checkout attempt or sandbox fake), rejected transfer evidence, the current unexpired buyer offer and physical pickup/courier handover produce transactional notice facts (migration 099). The buyer must have opened that exact store's bot; the worker rechecks the recipient and current offer before queuing. A fact, recipient and Telegram channel only create one message. Unreachable or stale facts are marked skipped; a full queue waits and tries again. Messages older than 24 hours are skipped. No marketing messages use this flow. A transport failure cannot undo the order or financial record; “Telegram qabul qildi” is not a read receipt. An uncertain send is never automatically repeated.


### Photos

Photos need `MEDIA_*`. Without storage, the bot asks for text only.
The API downloads a photo of a buyer with `getFile`, checks the content and stores it in the private bucket under `chat/`.
Each file has at most 10 MB. The address of Telegram contains the token, so it never leaves the API.
A seller gets a new address for two minutes with each request. Chat photos are separate from product photos and payment receipts.

### Retention

Chat history is retained by default. Only when chats are enabled and `CHAT_RETENTION_DAYS` is explicitly set (30–3650) does the API expire history. Unlinked, expired photos are cleaned independently.
An owner or admin can delete a conversation at any time. Telegram keeps its own copy.
The audit log keeps who sent, repeated or deleted, but never the text.

### Turn the chats on and off

To turn the chats on, do these steps:

1. Apply migrations 063, 069 and 099 and set `BUYER_CHAT=on` in the environment of the API.
2. Press **Qayta tekshirish** for each store bot in the platform panel. The webhook then also gets buttons and blocks.
3. For the shared bot, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_ID` and `TELEGRAM_WEBHOOK_SECRET`.
   Its webhook must allow `message`, `callback_query` and `my_chat_member`.

To roll back, remove `BUYER_CHAT` and restart the API. Then the previous API can also run on the new schema.
The bot then also stops the order notices. The queue and automatic history expiry then stop. Only unlinked expired photos are cleaned while the API has `MEDIA_*`. The previous API does not know the messages.
Down of 099 refuses to erase notice facts, including skipped events; roll forward. Down of 069 refuses to run while messages or photos exist. Do not delete them for a rollback.
Down of 063 deletes the links and the chats. The buyers must then open the bot again.

## Saved checkout data

A buyer has one profile per store. The key is the store and the Telegram ID that the server verified.
Two stores never share a profile, also when one company owns both. Profiles are never merged by name, username or phone.

| Data | Source | Kept |
| --- | --- | --- |
| Name and username | Signed Mini App data | The username changes with each login. The name is only a suggestion. |
| Phone | Typed, or the own contact in the bot | With an order and **Keyingi buyurtma uchun saqlash** |
| Addresses and recipients | Typed | With the same choice. The five last used of each |
| Delivery point | Confirmed on the [map](maps.md) | With the address it belongs to |

Without that choice, the contact stays only in the order. A saved value is never replaced by the Telegram name.
The choice does not permit marketing messages.

**Raqamni Telegramdan olish** opens a request for ten minutes. The webhook accepts a contact only
from a private chat, only when it belongs to the sender and only when it is not forwarded.
The phone is deleted after the order or after one hour. A typed phone is never shown as verified.
This works without `BUYER_CHAT`, but the bot needs its webhook. Otherwise the buyer types the phone.

- The buyer edits the data with a new order and deletes it in the checkout.
- The owner of the store can delete the saved data of a Telegram buyer in **Mijozlar**. Nobody in the store can edit it.
- An order keeps its own copy of the contact, so a deletion does not change it.
- The audit log records that a profile was saved or deleted. It contains no values.

To turn this on, apply migration 070, update the API and then publish `apps/storefront` and `apps/admin`.
Migration 070 gives each store its own customer when stores of one company shared one.
A customer with a phone from an earlier order counts as saved until the data is deleted.

To roll back, publish the previous interfaces and then the previous API. It runs on the new schema.
Down of 070 refuses to run when buyer profiles, saved recipients or contact requests exist. Roll back only the API.

## Security

The holder of a bot token can sign Mini App data for any Telegram user.
The session therefore records the bot in `tezroq.sessions.bot_id`.
The API accepts such a session only in the store of that bot.
A new token or a disconnected bot ends these sessions at the next request.
The API never tries a second token for the same data.

The token is encrypted with AES-256-GCM and bound to the store and the bot. The audit log does not contain it.
The API derives the webhook secret of each bot from `BOT_TOKEN_KEY`.

If a token leaks, revoke it in @BotFather. Then enter the new token on the page **Telegram bot** or in the platform panel.

## Rollout and rollback

1. Set `BOT_TOKEN_KEY`.
2. Apply migration 059.
3. Update the API.
4. Publish `apps/storefront`, `apps/admin` and `apps/platform`.

For the defaults, apply migration 072, update the API and then publish `apps/platform` and `apps/admin`.
The previous `apps/platform` cannot connect a bot that is in use. The previous API runs on the new schema.
To roll back only the defaults, publish the previous interfaces and then the previous API. Keep the column.

For the connection by the owner and the closed test, apply migration 076, update the API and then publish `apps/storefront`, `apps/admin` and `apps/platform`.
To roll back only this part, publish the previous interfaces and then the previous API. The previous API runs on the new schema.
The previous API ignores the testers, so an order of a tester is then real. End the tests before the rollback.
Down of 076 deletes the testers, the test results and the permission `store.bot_manage`. The connected bots stay.

To roll back the store bots, do these steps in this order:

1. Disconnect the store bots in the platform panel. Their webhooks and menu buttons then stop.
2. Publish the previous interfaces.
3. Roll back the API.
4. Run `DELETE FROM tezroq.sessions WHERE bot_id IS NOT NULL;` as `tezroq_migrate`.

Do not skip step 4. The previous API accepts a session of a store bot in every store.
Down of 059 deletes these sessions, the connected bots and their texts.

## KHA-166 · Telegram orqali token ko‘chirmasdan bot yaratish

Bu mustaqil, **default o‘chiq** kengaytma. Mavjud tokenli ulanish
hamda P3 yopiq savdo yo‘li o‘zgarmaydi. Hozir faqat Bot API mock va
disposable PostgreSQL sinovi; haqiqiy Telegram konfiguratsiyasi, bot
yaratish, profil yuborish yoki deploy bajarilmadi.

### Rasmiy shartnoma (2026-12-25 tekshirildi)

- [Managed Bots](https://core.telegram.org/bots/features#managed-bots):
  boshqaruvchi bot imkoniyati BotFather orqali yoqilishi kerak. Bot API
  [KeyboardButtonRequestManagedBot](https://core.telegram.org/bots/api#keyboardbuttonrequestmanagedbot)
  tugmasiga request_id va tavsiya qilingan nom/username uzatiladi.
- [ManagedBotCreated](https://core.telegram.org/bots/api#managedbotcreated)
  private servis xabarida hozir faqat yangi bot obyekti dokumentatsiyada
  bor; **request_id qaytishi kafolatlanmagan**. [ManagedBotUpdated](https://core.telegram.org/bots/api#managedbotupdated)
  yaratish bilan birga token/egalik o‘zgarishi ham bo‘lishi mumkin.
  Bu generic update hech qachon ulash huquqi bermaydi.
- [Log In With Telegram](https://core.telegram.org/bots/telegram-login)
  OIDC misolida `sub` va `id` alohida. Mavjud seller identity'sidagi
  OIDC sub'ni Bot API numeric sender ID deb qabul qilmaymiz.
- [getManagedBotToken](https://core.telegram.org/bots/api#getmanagedbottoken)
  faqat manager bot orqali, serverdan, egasi aniq botni tasdiqlagandan
  keyin ishlatiladi. Token brauzerga yoki chatga chiqmaydi.

### Xavfsiz oqim

1. Faqat do‘kon egasi (store.bot_manage) va ayni store sessiyasi.
   Mavjud bot bo‘lsa yangi avtomatik ulash rad qilinadi. Bot menejeri
   `getMe` da boshqarish qobiliyatini tasdiqlashi kerak.
2. Egasi nom va standart `bot` bilan tugovchi username tanlaydi.
   Panel username bandligini `GET .../bot/managed/username` bilan
   tekshiradi: server ochiq `https://t.me/{username}` sahifasini o‘qiydi.
   `unknown` javobi to‘xtatmaydi, yakuniy qarorni Telegram beradi.
   15 daqiqalik bitta faol so‘rov va bir martalik random havola
   beriladi. DBda faqat SHA-256 hash. Havola maxfiy: uni birinchi
   ochgan akkaunt so‘rovga bog‘lanadi, shuning uchun uni ulashmaslik kerak.
3. Egasi havolani ochib, manager botda **Start** ni bosadi. Havoladagi kod ayni so‘rovga birinchi tasdiqlangan Telegram sender
   ID ni bog‘laydi; boshqa sender qayta ishlatolmaydi. Telegram tugmasi
   ayni random request_id va tavsiya qilingan username bilan qaytadi.
   Bir manager/senderda parallel faol bog‘lanish rad etiladi.
4. Telegram private `managed_bot_created` xabari manager webhook
   maxfiy kaliti bilan qabul qilinadi. Forwarded, group, bot sender,
   noto‘g‘ri sender/username/vaqt/request ID (agar berilsa) rad etiladi.
   Joriy API ID qaytarmasa, ayni sender, aniq username va so‘rov
   vaqtiga bog‘lash bilan kandidat saqlanadi; boshqa username tanlansa
   yangi so‘rov yoki manual token yo‘li. Token hali olinmaydi.
   Generic `managed_bot` nomuvofiq yaratguvchini bildirsa kutayotgan
   kandidat bekor, mavjud botga ta’siri yo‘q.
5. Panel polling orqali kandidatni ko‘radi va egasining sessiyasida
   kandidat ID hamda so‘rov IDni o‘zi yuboradi. Xato bo‘lsa **Botni
   ulash** tugmasi chiqadi. Faqat shunda server tokenni oladi, `getMe` orqali
   tokenning ayni bot ID/username ekanini tekshiradi, avvaldan ishga
   qo‘yilgan/foreign webhook yoki profilni tasdiqsiz almashtirmaydi.
   Mavjud botga parallel manual ulanish bo‘lsa recheck va unique PK
   natijasida avtomatik ulash rad. Kodlangan token mavjud
   `store_bots.token_cipher` ga tushadi. Profile va menyu mavjud
   sinxronizatsiya/navbat orqali boradi; partial holat pending bo‘lib
   ko‘rinadi, birinchi savdo sinovi o‘rnini bosmaydi.
6. Bekor qilish faqat so‘rovga ta’sir qiladi. Telegramda allaqachon
   yaratilgan bot o‘chirilmaydi, do‘kon/mahsulotlar saqlanadi. Token
   olinmagan holatni egasi manual ulashi yoki BotFather orqali
   boshqarishi mumkin. Bir xil confirm takrori tokenni qayta olmaydi.
   OIDC/revoke/rotation generic update bilan avtomatik boshqarilmaydi.

SQL migration 102: `managed_bot_requests` (platform/bot moduli;
har storega eng ko‘pi bitta so‘rov yozuvi), tenant RLS; webhook faqat
tor SECURITY DEFINER operatsiyalarini chaqiradi. Down faol yoki tarixiy
so‘rov faktlari bo‘lsa rad qilinadi, forward-fix talab qiladi.
Authenticated webhook proof matnini buyer chatga yubormaydi.

### Yoqishdan oldingi real preflight

Haqiqiy sinovdan oldin owner boshqaruvchi bot opsiyasini BotFather’da
yoqadi, Telegram login/manager botning rekvizitlari tekshiriladi.
`MANAGED_BOTS=on` faqat alohida rozilik asosida, HTTPS origin,
`BOT_TOKEN_KEY`, `TELEGRAM_BOT_TOKEN` va u bilan aynan mos shared
`TELEGRAM_BOT_ID` hamda webhook secret bilan. Default unset.
Manager Bot API `getMe.can_manage_bots` true bo‘lmasa backend
yangi so‘rov bermaydi. Shared webhook `message` servis xabarini
qabul qilishi kerak; generic `managed_bot` update ishlov berilsa
nomuvofiq pending kandidatni rad qiladi. Hozir hech qanday real
webhook yoki credential o‘zgartirilmagan. Actual Telegram client
request/servis hodisasi, cancellation va partial sync bilan
test qilinishi shart; API hujjatidagi request_id qaytmasligi sabab
muqobil tekshiruv real botda tekshirilmaguncha feature off qolsin.

### Rehearsal dalillari

- Real PostgreSQL/race (faqat uchta disposable konfiguratsiya)
  `bot_owner|managed_bot`: 22.398 s PASS; final owner audit trigger
  bilan `managed_bot` uch konfiguratsiyada qayta PASS 15.768 s.
  D22/B10/A29: flag off, vakolatsiz xodim/other store, haqiqiy maket
  secret xatosi, link forwarding, eski kod, noto‘g‘ri sender yoki username,
  generic owner mismatch, cancel va takroriy confirm, foreign webhook,
  menu partial failure, token encryption va connected botni
  cancellation o‘chirmasligi tekshirildi. Actor auditi state/expiry
  bilan cheklangan, token/hash/payload yo‘q.
- Migratsiya rollback/empty+previous PG sinovlari PASS 22.747 s
  (102 audit qo‘shilishidan oldin; exact final migratsiya actual DB
  va ops online-guard bilan qayta tekshirildi). Oldingi bot sinovlari
  va manual ulanish regressiyasi saqlanadi.
- Store-bot Chromium 33/33 PASS (1.6 min); UI qisqa ko‘rsatma,
  nusxalash ketma-ketligi va do‘kon defaultlari ogohlantirishi
  aniqlashtirilgach yakuniy affected 4/4 PASS 31.5 s (360 UZ,
  390 RU, 1440 UZ va cancel/manual); overflow 0, synthetic screenshot
  ko‘rildi. Repo lint/format/TypeScript/build PASS.
- Go generate/vet/race, owner table registry va OpenAPI route contract,
  production configuration opt-in va 20 ops test PASS.
- Natija yopiq mock rehearsal uchun. Haqiqiy manager capability,
  Telegram client servis xabari va owner ruxsati amalda
  tekshirilmaguncha flag o‘chiq. Jonli Telegram botlari o‘zgartirilmadi.
