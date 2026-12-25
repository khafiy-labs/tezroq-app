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
| `store` | `/open/store` | The answers are complete and finished. If the deployment has a base domain, the store has an address | `INDUSTRY_REQUIRED`, `PREPARATION_REQUIRED`, `PURCHASE_REQUIRED`, `FINISH_REQUIRED`, `ADDRESS_REQUIRED` |
| `product` | `/open/product` | A buyer can see one product. `product_id` is the product that the step continues with | `PRODUCT_REQUIRED`, `PRODUCT_NOT_ON_SALE` |
| `sales` | `/open/sales` | The latest sales terms are active, with one way to receive an order and one payment method that works for it | `TERMS_REQUIRED`, `TERMS_NOT_ACTIVE`, `FULFILLMENT_REQUIRED`, `PAYMENT_REQUIRED`, and the codes of the sales policy |
| `telegram` | `/open/telegram` | The store has its own bot, and Telegram accepted its webhook | `BOT_REQUIRED`, `BOT_NOT_CONNECTED`, and the error codes of the bot |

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
| KHA-171, address | The address of the store | 1, only with a base domain |
| KHA-171, Telegram | A new bot or a token | 4 |
| KHA-171, **Keyinroq** | Skip of the bot | None. The owner can leave, and the flow continues from step 4 |
| Store settings | Logo | 1, optional |
| Home checklist, product | The first product, its category, price and stock | 2 |
| Home checklist, sales terms | Ways to receive and to pay | 3 |
| Home checklist, bot | The connection of the bot | 4 |
| Home checklist, tests | The test question and the test order | 4 |
| **Savdo holati** | The first opening | 4 |

Step 1 does not have the categories yet. The owner selects or creates a category
in the product form of step 2. KHA-195 moves the categories to step 1.

The panel has no page for the delivery price. Because of this, step 3 can use only
the pickup until KHA-198.

## Old drafts

An old draft continues with its saved values.

| Old draft | The flow opens |
|---|---|
| Not all questions have an answer | Step 1, with the saved answers |
| The questions are complete, but the store has no address | Step 1, at the address |
| The questions and the address are complete | Step 2 |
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

The flow uses the token form and Managed Bots of the panel. The browser storage
never has a token. Managed Bots stay off without their own configuration. A
synchronized bot does not prove that the product links work. Test the bot and the
Main Mini App separately.

## Deployment

- Set `STORE_BASE_DOMAIN` to a hostname that the owner approved, not to a URL.
  Keep the HTTPS `LOGIN_ORIGIN`.
- Issue one wildcard certificate and configure the wildcard DNS outside this
  repository. See `infra/Caddyfile.store-addresses.example`.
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
