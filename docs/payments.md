# Payment methods and attempts

A store takes money with three methods. They live in `tezroq.payment_methods`.
A store without a row uses the default.

| Method | Default | Can be on |
|---|---|---|
| `cash` | on | always. It also means payment on receipt |
| `transfer` | off | after a member with `finance.settings` enters and confirms the details |
| `click` | off | never yet. Only test identifiers can be saved, and there is no field for a secret |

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
one attempt that is `open` or `pending_review`. This release only opens and
cancels attempts. The upload of a receipt and its review set the other states.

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

## Rollback

Turn a method off to stop new orders with it. The previous API works with
migrations 060 and 061 applied, so go back to its image and keep the schema.
Down removes the settings, the attempts and the terms of the orders. Take a
backup before it.
