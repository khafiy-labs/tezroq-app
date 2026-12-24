# Store bots

Each store can have its own Telegram bot. The bot opens only that store in the Mini App.
The shared Tezroq bot continues to work. A store with its own bot is available in both.

| Person | Rights |
| --- | --- |
| Platform admin | Connects, replaces, syncs and disconnects the bot. |
| Owner or admin of the store (`store.settings_update`) | Changes the names, the descriptions, the `/start` text, the menu button and the photo. |
| Other employees | Read the bot data. |

No page and no API response shows the token. BotFather controls the username.

## Configure the API

`BOT_TOKEN_KEY` encrypts the tokens. Without this variable, the store bots are off and the API returns 503 `BOTS_DISABLED`.
`LOGIN_ORIGIN` must be an HTTPS origin.

1. Run `openssl rand -base64 32`.
2. Put the result in `BOT_TOKEN_KEY` in the environment of the API.
3. Keep a copy of the key in the secret store.
4. Restart the API.

Do not lose or change the key. The API cannot read the saved tokens with a different key.
After a key change, a platform admin must enter every token again.

## Connect a bot

1. Create the bot in @BotFather and copy the token.
2. Open the store in the [platform panel](platform.md).
3. Paste the token in the **Telegram bot** card and save it.
4. Copy the Mini App address from the card.
5. In @BotFather, set this address as the Main Mini App of the bot.
6. Open the bot on a phone and press the menu button.

The connection replaces the webhook of the bot. Another service that uses the same bot stops.
One bot belongs to one store. The API refuses a bot of another store with 409 `BOT_TAKEN`.
Step 5 is necessary only for product links with `startapp`. The menu button works without it.

## Delivery to Telegram

The API saves a change first and then sends it to Telegram. The column `pending` lists the items that Telegram does not have.

| `sync_error` | Action |
| --- | --- |
| `BOT_TOKEN_REVOKED` | Get a new token from @BotFather and enter it in the platform panel. |
| `BOT_RATE_LIMITED` | Wait until `retry_at` and send the items again. |
| `BOT_REJECTED` | Change the text or the photo. |
| `BOT_UNAVAILABLE` | Send the items again later. |

## Buyer chats

`BUYER_CHAT=on` lets a buyer connect to the seller through a bot. Without the variable, the bots only answer `/start`.
The messages of the buyers are not stored yet (KHA-127), and the bot says so. Keep the variable off in production until then.

1. The buyer opens an order in the Mini App and presses **Botni ochish** or **Sotuvchiga yozish**.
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

To turn the chats on, do these steps:

1. Apply migration 062 and set `BUYER_CHAT=on` in the environment of the API.
2. Press **Qayta tekshirish** for each store bot in the platform panel. The webhook then also gets buttons and blocks.
3. For the shared bot, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_ID` and `TELEGRAM_WEBHOOK_SECRET`.
   Its webhook must allow `message`, `callback_query` and `my_chat_member`.

To roll back, remove `BUYER_CHAT` and restart the API. Then the previous API can also run on the new schema.
Down of 062 deletes the links and the chats. The buyers must then open the bot again.

## Saved checkout data

A buyer has one profile per store. The key is the store and the Telegram ID that the server verified.
Two stores never share a profile, also when one company owns both. Profiles are never merged by name, username or phone.

| Data | Source | Kept |
| --- | --- | --- |
| Name and username | Signed Mini App data | The username changes with each login. The name is only a suggestion. |
| Phone | Typed, or the own contact in the bot | With an order and **Keyingi buyurtma uchun saqlash** |
| Addresses and recipients | Typed | With the same choice. The five last used of each |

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

To turn this on, apply migration 066, update the API and then publish `apps/storefront` and `apps/admin`.
Migration 066 gives each store its own customer when stores of one company shared one.
A customer with a phone from an earlier order counts as saved until the data is deleted.

To roll back, publish the previous interfaces and then the previous API. It runs on the new schema.
Down of 066 deletes the saved recipients, the contact requests and the links of the other stores. Do not run it for a normal rollback.

## Security

The holder of a bot token can sign Mini App data for any Telegram user.
The session therefore records the bot in `tezroq.sessions.bot_id`.
The API accepts such a session only in the store of that bot.
A new token or a disconnected bot ends these sessions at the next request.
The API never tries a second token for the same data.

The token is encrypted with AES-256-GCM and bound to the store and the bot. The audit log does not contain it.
The API derives the webhook secret of each bot from `BOT_TOKEN_KEY`.

If a token leaks, revoke it in @BotFather. Then enter the new token in the platform panel.

## Rollout and rollback

1. Set `BOT_TOKEN_KEY`.
2. Apply migration 059.
3. Update the API.
4. Publish `apps/storefront`, `apps/admin` and `apps/platform`.

To roll back, do these steps in this order:

1. Disconnect the store bots in the platform panel. Their webhooks and menu buttons then stop.
2. Publish the previous interfaces.
3. Roll back the API.
4. Run `DELETE FROM tezroq.sessions WHERE bot_id IS NOT NULL;` as `tezroq_migrate`.

Do not skip step 4. The previous API accepts a session of a store bot in every store.
Down of 059 deletes these sessions, the connected bots and their texts.
