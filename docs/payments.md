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

The preview returns `payment_methods`: the methods that work for this total.
The buyer sends back `payment_method` and `payment_version`. The server checks
both again. A client that sends no method means cash. A transfer without an
advance policy makes the whole total the required advance, so the order state
machine refuses to confirm the order before the money is recorded.

The order keeps `payment_method` and `payment_snapshot`. The API role cannot
update them. A later change or switch-off of the method changes no order. Only
the buyer of the order reads the full account, and only while a payment is due.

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
timeout, a retry with the same source asks for the state before it refunds again.
The hold lasts 15 minutes. After that, use a new source.

Before CLICK can be live:

1. The store has a contract with CLICK, a permission and an agreed settlement.
2. CLICK gives test credentials, and its test tool passes against the callback.
3. Someone compares the adapter with <https://docs.click.uz/>. The field tables of
   that site could not be read when this was written. Fields, signature and codes
   follow the commonly published Shop API. Check above all the answer to a
   repeated Complete, what CLICK does after `-4`, `-9` and 503, and how long it
   repeats a request.
4. A `Gateway` calls the Merchant API for the state and the refund.
5. Secrets of several stores get encrypted storage, and `Start` gets its route.
6. A migration changes `payment_method_usable`.

## Rollback

Turn a method off to stop new orders with it. The previous API works with
migrations 060 to 062 applied, so go back to its image and keep the schema.
Down removes the settings, the attempts and the terms of the orders. Take a
backup before it.

Without `CLICK_SANDBOX` the callback of CLICK does not exist, so removing the
variable turns it off. The previous API works with migration 067. Its Down
refuses to run when a provider transaction exists.
