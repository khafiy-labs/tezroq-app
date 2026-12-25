# Platform panel

The platform panel shows all stores to the owner of the platform. The default path is `/platform/`.
A platform admin sees sales, activity and limits, suspends a store, and opens its admin panel.
Every other user gets 404 from the panel API.

## Add or remove a platform admin

A platform admin has full access to every store. Turn on two-factor authentication for the email account first.

1. Log in to the admin panel one time with the email address. This step creates the user.
2. Connect to PostgreSQL as `tezroq_migrate`.
3. Run `SELECT tezroq.add_platform_admin('name@example.org');`.
4. Open the account window in the admin panel and select **Superadmin panel**.

To remove an admin, run `SELECT tezroq.remove_platform_admin('name@example.org');`.
The removal closes the open store access at the next request.
The API role cannot run these two functions.

## Open the admin panel of a store

The button **Adminkaga kirish** opens the store for one hour with the rights of an owner.
The admin acts under their own name. The staff list of the store does not change.
One admin can open one store at a time. Another store closes the previous access.
The orange bar shows the name of the store, the minutes left and the exit.
The audit log of the store records the start, the exit and each change.

## Suspend a store

The reason is mandatory, and the employees of the store see it.

| Part | Result |
| --- | --- |
| Storefront | Buyers see the catalog. New orders get 409 `STORE_CLOSED`. |
| Seller admin | Employees read all data. Changes get 403 `STORE_SUSPENDED`. |
| Telegram buttons | The bot refuses the change. |
| Platform admin with open access | Changes work. |

A suspension deletes no data. **Qayta ochish** removes it.

## Connect a Telegram bot

The **Telegram bot** card connects the bot of a store. See [store bots](bots.md).

## Limits

An empty field means no limit. The limit counts all created products.
A deleted product does not free a place.

## Store plans

[ADR-002](adr/ADR-002.md) defines the plans. They are separate from the limits above.
A new store gets the Free plan in the signup transaction. An older store needs the backfill.

1. Connect to PostgreSQL as `tezroq_migrate`.
2. Run `SELECT count(*) FROM tezroq.backfill_free_plans();`. This dry run changes nothing.
3. Compare the number with the number of older stores.
4. Run `SELECT count(*) FROM tezroq.backfill_free_plans(true);`.

A second run adds nothing. The plan limits stay off until `tezroq.plan_rollout` has a row for the metric.

### Plan usage

The transaction that takes a place checks the limit and holds a lock for the store and the metric.

- An archived product gives its place back, and its variants give theirs. A draft takes a place.
- A category takes a place, also a starter category of a new store. A full plan gives fewer starter categories and does not stop the opening.
- A simple product has one variant. An inactive variant takes no place.
- An open invitation takes a place until it expires. An unblocked member needs a place again.
- An upload takes its measured size before the file goes to the storage. A failed upload gives it back.
- A file that no product and no category uses expires after one hour. Then the media cleanup deletes it.
- A receipt of a buyer takes no place. A file from before migration 107 has no size and takes no place.
- An import counts the rows that it created. A preview, a refused file and an update of prices count nothing.

The limits `stores.product_limit` and `stores.monthly_product_limit` still work and still count each created product.

### Order limit

An accepted order counts once in its month of `Asia/Tashkent`. A cancelled order still counts.

- The check runs before the reservation and the payment. A repeated request returns the prior order and counts nothing.
- The first order above the limit starts a grace of 24 hours. Free has 5 extra orders. A paid plan has 5 percent of its limit, and 100 at most.
- A month has one grace. A change of the plan or of the time zone does not start another one.
- After the grace, a buyer gets `ORDER_UNAVAILABLE` and can send an inquiry. A seller gets `LIMIT_REACHED`.
- The limit stops only a new order. Payment, handover, cancellation, refund and export of an old order continue.
- A plan operator can take an order that an error of the platform created out of the month. The reason goes to the audit log.

In the `shadow` mode `plan_usage.shadow_refused` counts the orders that the `enforce` mode refuses.

### Plan requests

The seller panel shows the plan in "Sozlamalar" → "Tarif". Each member sees the plan and its usage.
Only the owner sees the offers and the request. A form that the plan refuses keeps its data and links to this page.

The owner of a store sends a request for contact with the routes of `contracts/openapi/plan.yaml`.

- A request changes no plan and proves no payment.
- A store has one open request at a time and can create five requests in 24 hours.
- The table `tezroq.plan_requests` is the only place for the contact and the note. The outbox and the audit log have no copy.
- A seller account has a verified email or no verified contact. The API does not know the Telegram username of a seller.

### Plan operator

A platform admin needs one more permission to read and change the plan of a store.

1. Connect to PostgreSQL as `tezroq_migrate`.
2. Run `SELECT tezroq.allow_plan_operator('name@example.org');`. The answer must be `t`.

To remove the permission, run `SELECT tezroq.allow_plan_operator('name@example.org',false);`.
The function `tezroq.remove_platform_admin` removes it too.

- A paid plan has an exact end, and two paid plans cannot overlap.
- A later end is an extension. An earlier end is a schedule without the 72 hours.
- An override replaces one limit for a period. It cannot exceed the security limit.
- Each change needs a reason. The audit log of the store keeps the operator, the old value and the new value.
- The reason of a rejected request stays in `tezroq.plan_requests`. The owner cannot read it.
- A grant is not revenue. The API accepts no payment data.

With this permission, the panel shows the pages "Arizalar" and "Tariflar" and the plan of each store.

To answer a request:

1. Open the request in "Arizalar". Only this page shows the contact.
2. Contact the owner yourself. The system sends no answer to the owner.
3. To give the plan, select "Tarif berish" and read the result. Then confirm.
4. To refuse the request, select "Rad etish" and enter the reason.

To change a plan:

1. In "Tariflar", create a draft. Each limit needs a value.
2. Read the differences and publish the draft. You cannot undo the publication.

A published version is permanent, and each store keeps its version.
To move a store to the new version, give it a new plan. A new store gets the last published version of Free.
The version keeps the email of the operator that saved the draft and the operator that published it.

### Plan notices

The worker examines the plans every ten minutes. It derives each notice from the clock and the tables.
After a stop of the worker, the next pass sends the present state and not each missed step.

| Event | Receiver | Time |
| --- | --- | --- |
| A new request | The plan operators | At once |
| Usage of a limit | The owners of the store | At 70, 90 and 100 percent |
| End of a paid plan | The owners of the store | 7, 3 and 1 days before, at the end, and after the 72 hours |

- A usage notice exists only for a limit in the `enforce` mode.
- One notice exists for each level of a month and a limit. A new limit starts new notices.
- An extension starts new notices. The worker drops an old notice that it did not send yet.
- An owner gets the notice at the email of the account. An owner that turned the email off does not get it.
- An owner that turned Telegram on gets the notice there too.
- The worker reads the roles at the time of delivery. A former owner gets nothing.
- The message about a request has no contact and no note. The operator reads them in "Arizalar".
- If the worker stops between a delivery and its record, the receiver can get the message twice.

A notice changes no access. The server decides the access from the clock, also when the worker is off.

The worker deletes the contact and the note of a request 180 days after its end. The status and the audit log stay.

### Plan numbers

The card "Tariflar holati" in "Tariflar" shows the numbers of the rollout.

- "Berilgan" counts the paid plans that did not end. It does not count a trial.
- The nominal amount is the sum of the monthly list prices of these plans. It is not revenue, because the platform records no payment.
- "Limitdan oshgan" counts the changes of this month that the `enforce` mode refuses.
- The support time is the time of open support access in the last 30 days.
- The number of discrepancies must be 0. If it is not 0, use the section "Plan" of `docs/incidents.md`.

`/metrics` has the same counts without a store: `tezroq_plan_discrepancies`, `tezroq_plan_shadow_refusals` and `tezroq_plan_open_requests`.

## Statistics

The worker updates the daily totals every five minutes. The amounts come from `tezroq.daily_report()`.
The panel shows the time of the last update.
Each currency has its own totals. The panel does not convert currencies.

## Configuration

| Variable | Used by | Default |
| --- | --- | --- |
| `PLATFORM_PATH` | API, for the link in the admin panel | `/platform/` |
| `VITE_ADMIN_PATH` | Build of `apps/platform`, for the link to the login page. The build of `apps/storefront` also reads it. See [the main address](login.md#main-address) | `/` |

`PLATFORM_PATH` must differ from `ADMIN_PATH`.
The build of `apps/platform` has the fixed base `/platform/`. If you change `PLATFORM_PATH`, change `base` in `apps/platform/vite.config.mts` too.
Serve `apps/platform/dist` at this path on `LOGIN_ORIGIN`. Return `index.html` for each path without a file.

## Local panel

1. Run `make up` and `make seed`.
2. Run `pnpm exec vite apps/admin`.
3. In a second terminal, run `VITE_ADMIN_PATH=/ pnpm exec vite apps/platform`.
4. Log in at `http://localhost:5173`.
5. Add the platform admin.
6. Open `http://localhost:5173/platform/`.

## Rollout and rollback

1. Apply migrations 056, 057 and 058.
2. Update the worker and the API.
3. Publish `apps/admin` and `apps/platform`.

To roll back, publish the previous interface first. Then roll back the API and the worker, and keep the tables.

Before you roll back the API, resume the suspended stores. The previous API does not enforce a suspension.
