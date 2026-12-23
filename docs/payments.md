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

## Rollback

Turn a method off to stop new orders with it. The previous API works with
migrations 060 to 062 applied, so go back to its image and keep the schema.
Down removes the settings, the attempts and the terms of the orders. Take a
backup before it.
