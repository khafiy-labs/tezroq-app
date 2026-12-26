# Opening of a new store

The seller panel has one flow for a new store: the page `/open`. This document is
the source for its steps, its states and its redirects. The contract is in
[setup.yaml](../contracts/openapi/setup.yaml) and
[stores.yaml](../contracts/openapi/stores.yaml).

## States of a store

| State | Server fact | What the owner sees |
|---|---|---|
| New | The account owns no store | Step 1 without a store. The button creates a closed store |
| Draft | `tezroq.store_setups.launched_at` is null | The flow, at the first step that is not ready |
| Launched | `launched_at` has a time, or the store has no row in `store_setups` | The panel, in the sales states `live`, `inquiries_only` and `paused` |

- The first change of the sales state away from `draft` launches the store. The
  trigger `launch` of `tezroq.sales_states` writes `launched_at` in the same
  transaction. The API has no grant on this column.
- A launched store never returns to the flow. A pause keeps `launched_at`.
- A store without a row in `store_setups` is older than migration 077. It counts
  as launched.
- Migration 113 finds the launches of older stores. It uses the first of these
  facts: a sales state other than `draft`, settings with an open storefront, or
  an order.
- `GET /api/v1/stores` gives `launched` for each store.

An account can own one store. An employee without an own store opens one from the
menu. The job in the other store stays. Another member of a draft store does not
see the flow and stays in the panel.

## Steps

`GET /api/v1/stores/{store_id}/setup` gives `launched_at`, `step` and `steps`. The
server derives them from the data of the store. It accepts no step number from the
client. `step` is the first step that is not ready. If all steps are ready, `step`
is `telegram`, because that step has the launch. After the launch `step` is null.

| Step | Page | Ready when | Codes in `issues` |
|---|---|---|---|
| `store` | `/open/store` | The answers are complete and finished | `INDUSTRY_REQUIRED`, `PREPARATION_REQUIRED`, `PURCHASE_REQUIRED`, `FINISH_REQUIRED` |
| `product` | `/open/product` | At least one product is published; a draft store is still invisible to buyers until launch. `product_id` is the product that the step continues with | `PRODUCT_REQUIRED`, `PRODUCT_NOT_ON_SALE` |
| `sales` | `/open/sales` | The latest sales terms are active, with one way to receive an order and one payment method that works for it | `TERMS_REQUIRED`, `TERMS_NOT_ACTIVE`, `FULFILLMENT_REQUIRED`, `PAYMENT_REQUIRED`, and the codes of the sales policy |
| `telegram` | `/open/telegram` | The store has its own bot, and Telegram accepted its webhook. If the deployment has a base domain, the store also has an address | `BOT_REQUIRED`, `BOT_NOT_CONNECTED`, the error codes of the bot, and `ADDRESS_REQUIRED` |

`internal/commerce/setup/steps.go` has the steps. `internal/commerce/policy/ready.go`
gives the facts about the sale. It uses the same rules as the
[opening of a store](payments.md#opening-of-a-store).

The launch sends `POST /api/v1/stores/{store_id}/sales-state`. The server checks
each condition again, also the tests in Telegram. After the launch the page
`/open/done` shows the link of the store.

## Where each old question is now

Each piece of information has one place in the flow.

| Old place | Information | New step |
|---|---|---|
| Question 1 | Name and `industry` | 1. An account without a store answers these first |
| Question 2 | `preparation`, `variants`, `date` | 1 |
| Question 3 | `purchase` | 1. Step 3 does not ask for it again |
| KHA-171, address | The address of the store | 4, under the bot, only with a base domain |
| KHA-171, Telegram | A new bot or a token | 4 |
| KHA-171, **Keyinroq** | Skip of the bot | None. The owner can leave, and the flow continues from step 4 |
| Store settings | Logo | In the panel after opening |
| Home checklist, product | The first product, its category, price and stock | 2 |
| Home checklist, sales terms | Ways to receive and to pay | 3 |
| Home checklist, bot | The connection of the bot | 4 |
| Home checklist, tests | The test question and the test order | 4 |
| **Savdo holati** | The first opening | 4 |

The flow saves drafts in the background and displays only problems that need attention. Leaving with unsaved changes still requires confirmation. Back and Continue stay at the bottom of the step. On step 1 the owner can edit the name and business type together. The form fills and saves missing answers for the business type while preserving explicit choices.

The product step offers the normal catalog archive action for a published product and delete for a saved draft. These preserve the server version checks and do not open the shop; on success the flow forgets the removed product and reads readiness again. An archived product remains in history. Warehouse management stays behind the launch gate; the first product form explains this rather than linking back into onboarding. The step requires publication before continuing, not public visibility before launch. The setup uses one category selector and keeps secondary variant attribute editors folded by default.

The server creates the starter categories together with the business type. See
[starter categories](#starter-categories). Step 1 leaves them in place. The owner selects or creates a category in the product form of step 2 and can manage categories later in the panel.

The panel has no page for the delivery price. Because of this, step 3 can use only
the pickup until KHA-198.

## Starter categories

A new store gets the categories of its business type in the transaction that saves
the type. This is the creation of the store, or the first save of the answers with an
`industry` from an older client. `internal/commerce/catalog/starter` has the lists and
the rules. The panel sends its language in `locale`. Without it the server uses the
locale of the store.

A starter category is a usual row of `tezroq.categories`. Its `name` is the name of
the seller. `tezroq.starter_categories` has the other facts, one row for each key of
the store:

| Column | Fact |
|---|---|
| `key` | The permanent internal key, for example `clothing.dresses`. Do not rename or reuse a key |
| `position` | The order in the list of the business type |
| `name_uz`, `name_ru` | The two translations |
| `category_id` | The category. Null means that the seller deleted it |

- **Name for the buyer.** If the name of the category is equal to `name_uz` or
  `name_ru`, use the translation for the language of the buyer. If it is not equal, or
  if there is no row, use the name of the category.
- **Edit by hand.** The name is not equal to a translation. The stored translations
  never change, so a new text in the code does not look like an edit.
- **Deleted category.** The database clears `category_id` in each delete. The row
  stays, and the server does not create the category again.
- **No copies.** The primary key permits each key one time in a store. A repeated or
  parallel request, another language and a repeated save of the same type create
  nothing.
- **Older stores.** A launched store gets nothing. A draft that has only its own
  categories also gets nothing.
- **Plan.** The starter categories take places in the plan. If the plan has fewer
  places, the server creates only the first categories of the list. The request does
  not fail.

A new business type before the launch replaces a starter category only if all these
conditions are true. All other categories stay.

- The name is equal to a translation.
- The category has no image and is at the top level.
- It has no products, also no archived products, and no subcategories.

The server forgets the key of a category that it replaced. If the owner selects the
first type again, that category comes back. The server does not add a category if the
store has one with the same name.

Down of migration 120 removes the keys and the translations. The categories stay with
the name of the seller.

## Draft of the typed values

The flow saves what the owner types, before the step saves its real data. The draft
comes back after a refresh, the browser button Back, a new login, on another device
and after the return from Telegram.

`tezroq.opening_drafts` has one row for an account before its store, and one row for
each draft store. The creation of the store moves the row in the same transaction.
The draft has its own table for two reasons. The key of `store_setups` is a store, and
the draft is older than the store. Also, each save would add a row to the audit log.
The launch deletes the draft.

| Request | Who |
|---|---|
| `GET`, `PUT /api/v1/setup/draft` | An account that can still create a store |
| `GET`, `PUT /api/v1/stores/{store_id}/setup/draft` | The owner of the store. An employee and a platform admin with support access get 403 |

`GET` always gives the four sections `store`, `product`, `sales` and `telegram`, each
with `version` and `values`. A section that nobody saved has version 0 and `{}`. `PUT`
replaces the values of one section:

```json
{"section": "telegram", "expected_version": 3, "values": {"mode": "new", "name": "Atlas"}}
```

| Code | Meaning |
|---|---|
| 409 `STALE_DRAFT` | Another window or device saved a newer version. The server changes nothing |
| 409 `SETUP_COMPLETED` | The store is launched |
| 409 `STORE_LIMIT` | The account already has its store. Use the draft of the store |
| 413 `DRAFT_TOO_LARGE` | The section is over its limit: 4 KiB, 32 KiB, 8 KiB and 2 KiB. The limit is for the request and for the saved values |
| 422 `INVALID_FIELD` | An unknown field, a wrong value, or a text that looks like a bot token |

- A repeated `PUT` with the same values gives 200 and changes nothing.
- The values can be incomplete. The step checks them when it saves the real data.
- A token is never in the draft, in the browser storage, in an error or in a log.
- The server deletes an uploaded image that no product uses for one day. The form
  then asks for the image again.
- A new business type can delete the category of the draft. The form then asks for
  the category again.

### Use the draft in a step

`packages/ui/opening/draft.tsx` has the hook and the state. `DraftArea` in
`opening.tsx` gives the draft to each step. It also shows the state of the save, so a
step does not show its own.

```tsx
const { value, set, flush, retry, clear, status } = useDraft("sales");
```

| Part | Use |
|---|---|
| `value` | The typed values. An absent field is not touched, so show the saved value of the store |
| `set(change)` | Merges the change. It saves after 0.8 seconds, when the focus leaves a field, and before a change of the step. `undefined` removes a field |
| `flush()` | Saves now. If it gives false, do not send the real data |
| `clear()` | Call it after the step saved its real data |
| `retry()` | Saves again after a failure |
| `status` | `saved`, `saving`, `offline`, `failed`, `refused` or `conflict` |

In a conflict the older window shows a message with a button. The button loads the
newer values and mounts the step again. The older window never overwrites them.

To add a field, do these steps:

1. Add the field to its struct and its check in `internal/commerce/setup/fields.go`.
2. Add the field to `contracts/openapi/setup.yaml`.
3. Add the field to its type in `packages/ui/opening/draft.tsx`.

Do not change the meaning of a field, because old drafts have it. No migration is
necessary.

### No copies

| Data | What prevents a second one |
|---|---|
| Store | `key` of the account draft is the `Idempotency-Key` of `POST /api/v1/organizations`. It gives one store, also with another name |
| Product | `request_key` of the product section. The server gives `product_id` when the key created a product |
| First stock | The key `opening:<variant ID>` of the stock movement |
| Bot | The managed bot request and the connection of the bot have their own rules in [bots.md](bots.md) |

### Back out migration 119

Use the previous images and keep the migration. The previous API ignores the table.
Down of 119 deletes the drafts. The stores, products and answers stay.

## Old drafts

An old draft continues with its saved values.

| Old draft | The flow opens |
|---|---|
| Not all questions have an answer | Step 1, with the saved answers |
| The questions are complete | Step 2 |
| A product is on sale | Step 3 |
| The sales terms are active | Step 4 |

The owner can correct the answers until the launch. After the finish the answers
must stay complete, so an incomplete answer gets 422 `SETUP_INCOMPLETE`. A change
of `purchase` also changes the path of the sales policy. After the launch a change
gets 409 `SETUP_COMPLETED`.

## Redirects

`redirectOf` in `packages/ui/opening/state.ts` has all these rules. Each redirect
replaces the address in the browser history. The panel does not appear before a redirect.

| Page | Account without a store | Owner of the active draft | Launched store |
|---|---|---|---|
| `/` | `/open` | `/open` | Opens |
| `/products/new` | Opens | `/open/product` | Opens |
| `/terms` | Opens | `/open/sales` | Opens |
| `/bot`, `/sales` | Opens | `/open/telegram` | Opens |
| `/open` | Step 1 | The current step | `/` |
| `/open/{step}` | `/open`, but `/open/store` opens | Opens. A step after the current one goes to the current step | `/` |
| `/open/done` | `/open` | The current step | Opens. A paused store goes to `/` |

The page `/messages` stays open for a draft, because the owner answers the test
question there. Do not close it before KHA-201 removes the tests.

## Files

`packages/ui/opening/` has one file for each concern.

| File | Concern |
|---|---|
| `opening.tsx` | The query, the selection of the step, the addresses of the flow |
| `frame.tsx` | The header, the step list, and the title, content and action of a step |
| `state.ts` | Types, query keys, requests and redirects |
| `draft.tsx` | The typed values: the save, the state and the hook `useDraft` |
| `answers.tsx` | The questions of step 1. `sales-terms.tsx` also uses the choices |
| `step-store.tsx` | Step 1, and the creation of the store |
| `step-product.tsx` | Step 2. It opens the product form of the panel |
| `step-sales.tsx` | Step 3. It opens the sales terms form of the panel |
| `step-telegram.tsx` | Step 4: the bot and the launch |
| `launched.tsx` | The success screen |

## Address of a store

- The address is optional for a deployment. Without a base domain no step asks for it.
- The address is lowercase ASCII with 3–63 letters, digits and hyphens. The name of
  the store gives the suggestion, also from Uzbek and Russian letters.
- The check of a free address is only advice. The unique index and the permanent
  history decide when two stores claim one address.
- An old address never points to another store. Migration 105 also keeps the
  earlier addresses from the audit history. Addresses that are not in the audit
  history are unknown.
- After the claim the owner cannot change the address. An older client cannot take
  a reserved or a used address.
- The owner of a launched store without an address can claim one in the store
  settings.
- `POST /api/v1/stores/{store_id}/onboarding` keeps the actions `skip` and
  `finish` for older clients. The panel does not send them now. A skip does not
  make a step ready.

## Telegram bot

With Managed Bots the owner only types a username, and the bot of the platform
creates the store bot. Without them the flow uses the token form. The browser storage
never has a token. Managed Bots stay off without their own configuration. A
synchronized bot does not prove that the product links work. Test the bot and the
Main Mini App separately.

## Deployment

- Set `STORE_BASE_DOMAIN` to a hostname that the owner approved, not to a URL.
  Keep the HTTPS `LOGIN_ORIGIN`.
- Add the wildcard DNS record first. After a claim the owner cannot change the
  address, so an address without DNS stays broken.
- The proxy gets a certificate for each store at the first visit. It asks
  `/tls-check?domain=...` before that, and the API allows only the address of an
  open store with a working bot. See `infra/Caddyfile.store-addresses.example`.
- Add the names of other services on the base domain to `reserved` in
  `internal/platform/onboarding/onboarding.go`.
- Do not serve the seller application on the wildcard hosts.
- Test the admin host and the wildcard hosts on staging.

Only the root of a claimed address redirects, and only for a store with a
synchronized bot in the state `live` or `inquiries_only`. The target is the bot of
the store. Other paths give 404, also `/app` and `/api`. The redirect sends no
cookie and no query string. The buyer opens the central Mini App and signs in with
the validated `initData` of Telegram. Without `STORE_BASE_DOMAIN` the public
addresses are off.

To go back from migration 113, use the previous images and keep the migration. The
previous API ignores the column. Down of 113 removes `launched_at`, and a second Up
finds the launches again from the same facts.

An older backend does not know the policy for a change of the address. Keep the
public wildcard off and correct the problem with a new release. Down of migration
105 refuses to run after the first claimed or old address.
