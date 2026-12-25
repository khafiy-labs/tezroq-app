# Payment methods and attempts

A store takes money with three methods. They live in `tezroq.payment_methods`.
A store without a row uses the default.

| Method | Default | Can be on |
|---|---|---|
| `cash` | on | always. It also means payment on receipt |
| `transfer` | off | after a member with `finance.settings` enters and confirms the details |
| `click` | off | never yet, see Payment providers. Only test identifiers can be saved, and there is no field for a secret |

`finance.settings` belongs to the owner and finance roles. Reading needs
`finance.read`. No seller answer has the full account, also not for the member
who typed it. The audit log keeps the last four digits. A change of the details
clears the confirmation.

## Checkout

The server tells the buyer what the store offers. The client hides nothing by
the name of a provider.

- `GET /shop/{slug}` returns `fulfillment_options`: pickup, delivery or both.
- The preview returns `payment_options` for the selected way and this total. A
  method that is off or not ready is absent.
- Each option has an `option_id`, a type, a name, a price, a currency, the
  required fields and `expires_at`. `expires_at` is null when there is no limit.

The ID of an option is a UUID that the server computes from the store, the kind
of the option and the method or its connection. It is stable, and the ID of
another store never matches. These values stay separate:

| Value | Meaning | Where |
|---|---|---|
| method | how the buyer pays: `cash`, `transfer` or `click` | `orders.payment_method` |
| `provider_code` | who runs the method: `manual` or `click` | `orders.payment_snapshot` |
| `connection_id` | the provider account of the store. A manual method has none | `orders.payment_snapshot` |
| external ID | the transaction at the provider | `provider_transactions` |

The checkout needs `payment_option_id`, `fulfillment_option_id` and
`pricing_revision`. In the transaction of the order, before a reservation or a
payment, the server reads the policy and the methods again.

| Case | Answer |
|---|---|
| the payment option is off, unknown or from another store | 409 `PAYMENT_METHOD_UNAVAILABLE` |
| the same for the way to receive the order | 409 `FULFILLMENT_UNAVAILABLE` |
| the price changed | 409 `PRICE_CHANGED` |
| the policy, a method, its terms or the pickup point changed after the preview | 409 `SALES_TERMS_CHANGED` |
| the store sells by a quote | 409 `QUOTE_REQUIRED` |

A refused checkout writes no order, reservation, attempt or event. A cart and a
preview write nothing either, so they hold no stock.

### Hold and order

The confirmation of the buyer writes the lines, the sums, the terms, the hold,
the order, its history and the event `order.created.v1` in one transaction. The
first entry of `order_history` is the audit: the buyer, the time and the reason
`checkout`. When one line is short or one write fails, nothing stays.

- The hold is for the default warehouse of the store. Stock of another branch
  does not count.
- Two buyers of the last unit wait for the same row of `stock_balances`. The
  first gets the order, the second gets 409 `INSUFFICIENT_STOCK`.
- That answer has `remaining` for each short line: up to 20 other variants of the
  product that are on sale, have a price and have free stock there. The list holds
  no stock, so it can be old a moment later. The next answer is checked again.
- The same `Idempotency-Key` with the same body returns the first order, also in
  a closed store. Another body gets 409 `IDEMPOTENCY_KEY_REUSED`.
- `orders.hold_expires_at` is a copy of the deadline at the confirmation. The API
  cannot update it, and the buyer reads it in the own order. The current cash deadline is configured in the active sales-policy version (default 24 hours). Other durations are stored with the same version: transfer 15 minutes, receipt review 24 hours, quote 72 hours, individual prepayment 24 hours, pickup 48 hours. The selected checkout stores that version and all durations in its payment agreement.

After a refusal the Mini App reads the terms again. It shows the old and the new
total, prepayment, method, details and pickup point, and it sends the order only
after the buyer accepts them. One method is selected for the buyer. Of two or
more, the buyer selects one. Without a method or a way to receive the order, the
confirmation stays closed.

In the seller
panel both options are optional, because staff can sell first and record any
receipt.

The order keeps `payment_method` and `payment_snapshot`. The API role cannot
update them. A later change or switch-off of the method changes no order. Only
the buyer of the order reads the full account, and only while a payment is due.
`pickup_point` is the same kind of copy: the address and the hours that the buyer
confirmed. It is NULL for a delivery, for an order from before migration 080 and
for a store that had no point. The Mini App then shows the current point.

## Sales policy

`tezroq.sales_policies` holds the terms of a store: the path (`direct` or
`quote`), the consultation, the ways to receive an order and the payment rules.
A rule has a method, a timing (`receipt`, `advance` or `full`) and the ways that
it applies to. An advance is a percent from 1 to 99 or a fixed amount.

Each save adds a version, and a version never changes. The active policy is the
highest activated version. Only the latest version can be activated. An
incomplete draft is saved together with its issues. The activation of a draft
with issues gets 422 `POLICY_NOT_READY`, and the active version keeps working.

| Issue | Meaning |
|---|---|
| `PATH_REQUIRED`, `FULFILLMENT_REQUIRED` | nothing is selected |
| `CONSULTATION_REQUIRED` | a quote needs the consultation |
| `PAYMENT_REQUIRED` | a way to receive the order has no payment rule |
| `DELIVERY_RATES_REQUIRED` | delivery is on, but the store has no rates |
| `PICKUP_POINT_REQUIRED` | pickup is on, but the store has no address or hours |
| `PRICE_REQUIRED` | a direct order, but a published product has no price |
| `TIMING_NOT_SUPPORTED` | cash before the receipt, or a transfer after it |
| `INVALID_ADVANCE` | the advance has no valid value, or another timing has one |
| `DUPLICATE_RULE` | two rules for one method and one way |
| `METHOD_OFF`, `INCOMPLETE_DETAILS`, `DETAILS_NOT_CONFIRMED`, `PROVIDER_UNAVAILABLE` | the method is not ready |

A store without an active policy is version 0. It takes direct orders with every
ready method. The advance then comes from the settings, and a transfer without
an advance makes the whole total the required advance. With an active policy the
advance comes from its rule. The percent applies to the total with the delivery.

An active policy can become incomplete, for example when a method is turned off.
The option then disappears from the checkout, and the policy shows the issue.

The answer also has `choices`: the methods with their timings and issues, and
whether the store has delivery rates. The page `/terms` of the seller panel uses
them. The page saves a draft and activates it when the draft has no issues.

The seller panel uses `/sales-policy/v2`, `/sales-policy/v2/draft` and
`/sales-policy/v2/activate` for the six deadline settings. The original
`/sales-policy` routes return the older closed Terms shape without
`deadlines`. Legacy edits preserve saved deadlines; they cannot replace
them. Both versions use the same authorization, optimistic version,
immutable policy history and activation checks.

The address and the hours of the pickup are in the settings of the store, in
`pickup_address` and `pickup_hours`. A buyer who selects a pickup sees them in
the checkout and in the order. After the first save they cannot be empty.

Members with `store.read` read the policy. A change and an activation need
`store.settings_update`. The routes are in `contracts/openapi/policy.yaml`.

### Opening of a store

`tezroq.sales_states` holds what the owner decided. Each change adds a version.
Only the owner has the permission `store.sales_manage`, so an administrator
cannot open or close the store. The page is **Savdo holati** (`/sales`).

| State | New questions | New offers | New orders |
|---|---|---|---|
| `draft` | only testers of the bot | no | only tests |
| `inquiries_only` | yes | no | no |
| `live` | by the sales policy | in a quote store | in a direct store |
| `paused` | no | no | no |

- Only the owner and the testers of the bot see a `draft`. The API answers
  another person with 404, the same as for an unknown address. The rule holds
  for each route under `/api/v1/shop/{slug}`. The access of a tester ends with
  the test. An employee uses the panel. The rule is `bot.CheckDraft`.
- After the first opening the catalogue is public in each state. A store without
  a setup was never a `draft`, so nothing changes for it.
- In each state the orders that exist continue: payment, receipt, handover and
  refund. An open conversation and a question about an order continue too.
- A new question also needs a bot that works. The column shows only the decision
  of the owner. See [who takes a new question](bots.md#who-takes-a-new-question).
- An offer without an answer cannot be accepted while the store is paused. Its
  time does not get longer. The seller can still reject it.
- A refused order gets 409 `STORE_CLOSED`. A refused offer gets 409
  `OFFERS_CLOSED`. The rule is the same for buyers and employees.
- A change waits for the orders in progress, so no order appears after a pause.
- Nobody returns to `draft`. A store never opens by itself.

`GET S/sales-state` also returns the readiness. Only the status `ready` means
that a step works now. A missing step refuses the change with 422
`STORE_NOT_READY`, and `error.fields` names each step.

| Step | `inquiries_only` | `live` |
|---|---|---|
| `product`: a published product | yes | yes |
| `sales_policy`: active terms without an issue | no | yes |
| `bot`: the bot is connected and its webhook works | yes | yes |
| `question_test`: a question came, and Telegram took the answer | yes | in a quote store |
| `order_test`: a passed test order | no | in a direct store |

`unchecked` names a condition that the platform cannot check yet. The panel
shows it as **Tekshirilmagan** and never counts it as ready.

| Condition | Why | Planned work |
|---|---|---|
| `seller_terms`: the seller, the offer (oferta) and the terms for the buyers, `docs/product.md` §3 | No table or page holds these details | KHA-164 (B21.28) checks them for the pilot by §19 |

`seller_terms` does not refuse an opening. No page can complete it, so a refusal
would close every new store, also for the V1 trial with cash and pickup. The
owner reads the warning in the confirmation of the opening. No task adds the
fields for the details and the version of the offer in the order (§13) yet. When
a task adds them, move `seller_terms` from `unchecked` to a step in
`internal/commerce/policy/launch.go` that `live` needs.

A store that is older than the setup (migration 077) needs no tests. It can use
the shared bot and the default terms. An open store with a broken service keeps
its state, but `accepts` and the panel show what does not work.

Without a version, the state comes from the settings: an open store is `live`,
a store that never opened since its setup is `draft`, and another one is `paused`.

### Sections of the menu

These are three different settings:

| Setting | Effect |
|---|---|
| Hide in the menu | Only the menu changes. The page opens, and new work continues |
| Off for new work, in the sales terms | No new work. The open work stays under **Yakunlash kerak** |
| On again, in the sales terms | New work starts by the current terms, and the section returns to the menu |

`tezroq.store_panels` holds the hidden sections: `inventory`, `reservations`,
`messages` and `delivery`. The setup hides `messages` and `delivery` when the
first terms do not use them.

### Rollback of migration 079

An older API does not know the states. It reads only `storefront.open` in the
settings and sells directly in an open store. So the current API writes
`open: true` there only for a `live` direct store. A quote store always has
`open: false`, and the trigger `quote_closed` refuses another value from any API.
The migration closes the quote stores that are open and keeps them `live` in
`sales_states`.

1. Go back to the previous images and keep migration 079.
2. A paused, draft or quote store is then closed for direct orders in the older
   API too. It answers 409 `STORE_CLOSED`.
3. The older API refuses no question, no offer and no order that an employee
   enters by hand. Tell the owners of the stores that are not `live`.
4. An owner can open a direct store in the older panel. The current API then
   still uses its own state after the return.
5. The older API shows the catalogue of a `draft` store to everybody. Tell the
   owners of these stores before the rollback.

Down of 079 deletes the states and the hidden sections. The quote stores stay
closed in the settings, but the trigger is gone, so do not use Down for a
rollback of the API.

### Products without a price

In a direct store, a product without a price or with the price zero stays a
draft. The publication gets 409 `PRICE_REQUIRED`. A quote store can publish such
a product, because the seller and the buyer agree the price later. An order
cannot contain a product with the price zero. A seller who gives a product for
free uses a discount.

Buyers never see the price zero as a sum. The public catalogue sends it as null,
and the Mini App shows that the price is agreed and does not add the variant to
the cart.

### Variants off sale

A variant with stock or an order cannot be deleted. The panel then sends `active:
false`. Buyers do not see the variant and cannot order it, but its stock and its
orders stay. `active: true` returns it to the sale.

### Rollback of migration 078

Go back to the previous images and keep the migration. The previous API ignores
`active`, so it shows the variants that are off sale again. Before the rollback,
set the stock of these variants to zero. Down of 078 deletes the column.

### Rollback of migration 080

Go back to the previous images and keep the migration. The previous API ignores
`orders.pickup_point`, so its new orders have no copy, and it does not refuse an
order after a change of the pickup point. A cart that is open during a release or
a rollback gets `SALES_TERMS_CHANGED` once. Down of 080 deletes the copies.

### Cash reservation deadlines (KHA-146)

- A new cash order keeps the policy version, its six configured minutes and its original expiry. A seller with order.update in its branch may extend an active pending cash hold through PATCH /stores/{store_id}/orders/{id}/deadline with an expected revision, a later ISO timestamp, reason and idempotency key. The active deadline changes; the original does not. The same transaction appends an audit revision containing old/new UTC timestamps.
- The worker locks the order and current hold, rechecks expiry, status, actual receipts, proof attempts and provider transactions, and cancels only an unprotected pending cash order. Cancellation, history, inventory release and ledger all roll back together. The next run cannot release it twice. A confirmed or protected order keeps its inventory.
- Buyer/seller see the current cash deadline in the store time zone. Legacy standalone holds retain their behavior. Noncash order cancellation and proof reconciliation follow KHA-151–153; quote/prepayment and pickup timing follow KHA-155–158. Until those tickets are integrated, new noncash holds are conservatively protected rather than released by this cash worker.
- Migration 082 introduces a narrowly scoped worker function and API expiry column grant. Retaining 082 with an old worker does not enforce the new cancellation/protection logic: production rollback must honor a proven entry/worker maintenance gate, or forward-fix. Never use Down against live active orders.

### Physical pickup (KHA-147)

A new ready pickup order has an independent pickup fulfillment record with original configured duration and a due time (default 48 hours from ready, or a later agreed pickup time). An authorized seller may record an appointment through PATCH /stores/{store_id}/orders/{id}/pickup-time, preserving the reason and the history revision. A due worker marks one open operator task; rescheduling clears the overdue flag, and handover/cancellation stops it. Expiry alone never frees confirmed inventory.

The handed_over transition records actual physical pickup, even if payment is still outstanding. It consumes the confirmed hold and writes a single handover stock movement in the same transaction as the pickup evidence and history. Repeat key returns the original success, any second handover is refused. Cancellation after handover is refused; a return will be handled separately. The order remains ready until the actual net receipts equal the full total and the explicit completion transition succeeds. Completion does not consume stock again. Legacy orders without a pickup record keep their previous behavior. KHA-148 reconciles the journal at physical handover; KHA-149/159 add separate physical return and delivery flows. Until integrated validation, no production release.

Migration 083 creates pickup_fulfillments and narrowly scoped worker privileges (its due index is created concurrently in 085). Down refuses populated pickup evidence. Old API/worker cannot enforce the independent handover gate: use a proven maintenance gate or roll forward.

### Cash recognition and reporting (KHA-148)

- A confirmed cash receipt is immutable and attributed to the actor, order, currency and time. The original idempotency key replays the same receipt. A different key cannot reuse the same cashier reference; one receipt and one outbox event are written under the order lock.
- Physical pickup recognizes the sale immediately. Prior receipts are advances; later receipts settle receivables. Completion cannot recognize the same sale twice. Existing completed non-pickup orders retain the legacy handover source. Refund accounting uses genuine physical handover, not solely the order status. Excess amounts remain subject to later reconciliation.
- Daily/range reports distinguish actual handover sales, receipts, refunds, expenses, created order count/value, price requests, completed order count and immutable payment count. Counts and sums are tenant-local and use the store business day. The journal is reconciled against actual source rows; receipt and sale are not interchangeable.
- Migration 084 adds the recognized handover view and updates journal/reporting functions; 085 builds pickup and report-period indexes concurrently. The unreleased 083 index was moved to 085 to honor online DDL. Down refuses when physical pickup accounting exists; no rollback may reclassify a recognized handover to a later date.

### Payment and completion in one action (KHA-207)

`payment_action` in the list and in the page of an order tells the client if the money is the next step. The server calculates it together with `next_actions`.

| `payment_action` | Condition | Route |
|---|---|---|
| `record` | the money opens the next step, for example the confirmation after an advance | `POST S/orders/{id}/payments` |
| `complete` | the buyer has the order, and the full payment completes it | `POST S/orders/{id}/payments/completion` |
| null | another step comes first, nothing is due, a receipt is in review, a provider payment is open, or the member has no `finance.record` | none |

`payments/completion` needs `finance.record` and `order.update`. It works only after the handover: a pickup with `handed_at` or a courier task with `delivered_at`. Before the handover it answers 409 and records nothing. The member must send the amount and `confirmed: true`. The server never records money without this request.

The route has two transactions:

1. The first transaction locks the order and records the receipt. It uses the same rules as `payments`: no amount above the balance, one receipt for one key, one use of a reference.
2. If nothing remains to pay, the second transaction locks the order again and completes it. It uses the same rules as the button **Buyurtmani yakunlash**.

A failure of the second transaction cannot roll back the receipt. The answer is then 200 with `completed: false` and `remaining_minor: "0"`. The order stays `ready` and paid, and `next_actions` has `completed`.

| Situation | Result |
|---|---|
| Double click, or a repeat after a lost answer | The same key returns the same receipt. The order completes one time |
| Repeat after a failed completion | The same key records no money and only completes the order, also when the order has a new version |
| Two members pay the full amount at the same time | One receipt. The other request gets 409 |
| Partial payment | `completed: false` and the balance in `remaining_minor`. The order stays open |
| Return before the payment | The balance is the total without the approved returns |
| Cash that the courier took | The courier records it. The seller takes only the rest, or completes a paid order |

Two kinds of `ready` orders have no handover fact: a delivery without an own courier, and a pickup from before migration 083. Their completion is the handover, and it takes the goods from the stock. For these orders `payment_action` is `record`, so the money and the handover stay two actions. The seller first takes the full amount, and then uses **Topshirilganini belgilash**. The route `payments/completion` answers 409, because one request must not move goods that nobody confirmed.

After the full payment the panel offers no ordinary receipt. **Kelgan pulni qo‘lda yozish** stays as a separate exception with its own explanation. It needs `finance.record` and a reason, and it changes no order status.

There is no migration. The previous API does not send `payment_action` and does not have the route. If you roll back the API, roll back the panel too. The panel without `payment_action` uses the separate buttons for the payment and for the completion.

### Rollback of migration 081

Go back to the previous images and keep the migration. The previous API ignores
`orders.hold_expires_at`, so its new orders have NULL there. The holds work as
before, because they use `reservations.expires_at`. Down of 081 deletes the
copies.

## Attempts

`payment_attempts` holds the tries of a buyer. An attempt is not a receipt and
never makes an order paid. Money is recorded only in `payments`, with the
method `bank` for a transfer. The server sets the amount. An order has at most
one attempt that is `open` or `pending_review`. The upload of a receipt moves
`open` to `pending_review`. The review of the store sets the other states.

## Receipts

`POST .../payment-attempts/{attempt}/receipt` takes one raw JPEG, PNG or WebP
image, up to 10 MiB. The server decodes it, so a wrong type is refused. The image
goes to the private media bucket, and `payment_attempts` keeps its ID and hash.
Only the buyer of the order can send it or get its temporary links.

The amount is that of the attempt. When another payment changed it, the server
answers `AMOUNT_CHANGED`, and the buyer sees the new amount first. The same image
sent again finds the same attempt, so a lost answer is safe to repeat. A sent
receipt cannot be replaced. After a refusal the buyer opens a new attempt.

An upload has a lease of two minutes. A failed one expires at once, a lost one
after an hour, and then the media cleanup deletes its objects.

A receipt does not extend the stock hold of the order. If the hold ends during
the review, the recorded payment asks the store to check the stock again.

## Payment status

The status is calculated, not stored. It is independent of the order status.

| Status | Rule, first match wins |
|---|---|
| `refunded` | receipts exist, and refunds return all of them |
| `paid` | receipts without refunds cover the total, or the order is completed |
| `pending_review` | the last attempt waits for the seller |
| `rejected` | the seller refused the last attempt |
| `partial` | a part came, for example the advance |
| `unpaid` | none of these |

`due_minor` is the rest of the advance while the order is pending, then the
rest of the total. A closed order has nothing due.

## Refused actions

The server records each refused payment, receipt review, refund, expense and
reversal in `tezroq.audit_log` with the resource `payment_refusal`. The refused
transaction rolls back, so a second transaction writes the row. The row has the
member, the operation, the code of the answer and the requested ID. It never has
the text, the reference or the amount of the request. An invalid input, a request
without a session and a request from another origin make no row.

## Payment providers

A provider is an `Adapter` in `internal/commerce/payment`. It speaks one protocol
and never sees the database. `Connection` owns the rest: the order lock, the
attempt, the transaction and the money. A new provider needs an adapter, its
method in the CHECK constraints and a connection. Checkout does not change.

| Capability | Transfer to a card | CLICK |
|---|---|---|
| start | the attempt, details in the order | the attempt, `Start` gives the payment link |
| verify | the seller reviews the receipt | `Verify` checks the signature |
| settle | review, method `bank` | Complete, method `click` |
| status | the review queue | `Reconcile` asks the provider |
| refund | recorded by hand | `Return` asks the provider, then records |

Both use the same orders, attempts and `payments`. `Start`, `Reconcile` and
`Return` have no route or job yet. They become reachable with the live method.

### CLICK

Off, and it cannot be turned on: the settings answer `PROVIDER_UNAVAILABLE`, and
the constraint `payment_method_usable` refuses the row. Only the callback can
run, outside production, with `CLICK_SANDBOX`. The API does not start with this
variable in production. It is JSON, all values are for tests:

```json
{"organization_id":"…","store_id":"…","actor_id":"…","merchant_id":"12","service_id":"34","secret_key":"at least 16 characters","pay_url":"https://pay.example.test/services/pay"}
```

A JSON array of the same fixtures can represent multiple accounts (up to 32).
For each branch account supply `branch_id` (the exact branch UUID); `drain: true`
allows historic callbacks and refunds but no new Prepare. Active default store
and branch accounts may not overlap, and the same merchant/service pair may not
be assigned twice in the process. The declared service on a webhook selects
which test connection verifies the signature; it never grants access. The store
must still have a test payment method configured. Branch accounts in this
version are trusted server-side sandbox fixtures, not a new live settings UI.

`actor_id` is a member with `finance.record`. The receipts get this actor. The
address of CLICK itself is refused as `pay_url`. The secret stays in the server
configuration, and its type prints `[redacted]`.

`POST /api/v1/webhooks/payments/click/{merchant_id}` takes Prepare and Complete.
`merchant_trans_id` is the ID of the attempt.

| Case | Answer |
|---|---|
| wrong signature | `-1` |
| amount other than that of the attempt, to the tiyin | `-2` |
| unknown action | `-3` |
| the order or the transaction is paid, also a repeated Complete | `-4` |
| attempt of another store, or unknown | `-5` |
| Complete without its Prepare | `-6` |
| missing or repeated field, wrong service, changed settings | `-8` |
| CLICK gave up, order closed, amount changed, older than one hour | `-9` |
| failure of our server | HTTP 503, nothing recorded |

A repeated Prepare gets the same `merchant_prepare_id`. Several transactions can
be prepared for one attempt, but only one can be paid. A refused Complete ends
its transaction. The attempt stays open, so the buyer can try again.

The return of the buyer from the payment page is not a payment. The order shows
the state from `payments` only.

`Reconcile` is for a Complete that did not arrive. No answer or a timeout changes
nothing. When CLICK and the store disagree, it returns `ErrMismatch`, and a person
decides. `Return` refunds a whole receipt. It holds the amount first. After a
timeout, a retry with the same source checks the state without resending after dispatch.
For ordinary manual cash/bank refunds only, the hold lasts 15 minutes.
CLICK uses a different safety rule (migration 103):

* The authenticated Prepare freezes the original store, merchant/service and order
  branch. A branch-restricted sandbox connection may supply `branch_id`; a
  mismatched branch/account cannot prepare, complete, reconcile or refund. Changed
  store-wide settings or marking an old branch connection as draining stop new transactions on the old connection, but do not move old
  transactions to the replacement account. Keep the original credentials available
  for draining after a real contract is approved. Existing unbound sandbox rows
  cannot be guessed or silently migrated; investigate them manually.
* A provider status report must authenticate the exact transaction, account,
  attempt, minor amount and currency. No real remote gateway is implemented.
  A normal second-method receipt or payment start is blocked while a provider
  transaction is prepared. An independently verified actual incoming receipt can
  still be recorded using the existing explicit actual-money review, not by
  asking a customer to pay again.
* The full refund capacity is reserved before remote I/O. The provider hold does
  not expire; a claim is committed under the order lock before one dispatch.
  Its timestamp is immutable and audited without reasons, account identifiers or
  remote payloads. Another request cannot send a second refund, even with the
  same source. A paid/unknown report after dispatch or a crash is **not** permission
  to resend. Confirm only a matching cancelled status following the committed
  dispatch. A definite rejection cancels that hold; a cancelled response before
  our dispatch is a mismatch, not proof of our refund. If funds cannot be verified,
  keep the existing work item open and inspect the original provider record.
* Manual refund/confirmation/reversal endpoints cannot declare CLICK funds returned;
  partial refunds are not supported by the mock adapter. An approved partial
  return stays in the seller's existing refund work queue, with a clear review
  notice on the order; do not mark it paid/refunded or transfer cash as a substitute.
  An outstanding provider hold appears in the uncertainty queue. The buyer and
  seller receive two separate status flags (payment and refund pending), no account
  or provider transaction reference. The buyer is explicitly told not to pay again.
* Never enable a live connection from these mock results. On rollback, prefer a
  forward fix. Migration 103 refuses to remove bound transaction/hold evidence.

Before CLICK can be live:

1. The store has a contract with CLICK, a permission and an agreed settlement.
2. CLICK gives test credentials, and its test tool passes against the callback.
3. Someone compares the adapter with <https://docs.click.uz/>. The field tables of
   that site could not be read when this was written (rechecked 2026-12-25; the official [Merchant requests](https://docs.click.uz/merchant-api/requests) and [Shop requests](https://docs.click.uz/shop-api/requests) pages returned only the overview, not the field tables). Fields, signature and codes
   follow the commonly published Shop API. Check above all the answer to a
   repeated Complete, what CLICK does after `-4`, `-9` and 503, and how long it
   repeats a request.
4. A contract-tested `Gateway` must authenticate and verify remote transaction,
   account, amount and currency and prove the exact meaning of cancelled/refunded
   and definite refusal. If CLICK does not expose sufficient confirmation data,
   do not adapt a generic status into proof. Keep live refund disabled. Test
   concurrent calls, response loss, replay, partial capability and old-account
   draining with provider-approved test credentials before any live enablement.
5. Secrets of several stores get encrypted storage, and `Start` gets its route.
6. A migration changes `payment_method_usable`.

## Rollback

Turn a method off to stop new orders with it. The previous API works with
migrations 060 to 062 applied, so go back to its image and keep the schema.
Down removes the settings, the attempts and the terms of the orders. Take a
backup before it.

The API and the Mini App change their contract together (KHA-139). Go back to the
previous images of both at the same time, and keep migration 075. The previous
API ignores the table. Down of 075 deletes every policy. After the rollback a
store with a policy sells by the default. A quote store stays closed there, see
[Rollback of migration 079](#rollback-of-migration-079).

Without `CLICK_SANDBOX` the callback of CLICK does not exist, so removing the
variable turns it off. The previous API works with migration 067. Its Down
refuses to run when a provider transaction exists.
