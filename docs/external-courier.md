# External courier: manual first, sandbox before any live integration (KHA-168)

## What the seller can do now

Open the **Yandex Maps** or **Google Maps** route for a confirmed delivery point.
The map is navigation only: opening it does not reserve a courier, change the
order, consume inventory, initiate a payment, or mark anything as on the road.
The URL contains the numerical point only (no phone, name, order ID or address
text); the site does not contact navigation services until the user's tap. An
unconfirmed or invalid point has no external link. Existing delivery/contact
permissions still apply. The seller checks the point, opens the chosen service
separately and confirms the real booking there. The seller completes the order
only after actual delivery and payment under the existing order rules.

No live Yandex/other external delivery API, credentials, auto-dispatch, quote
lookup, cash collection or external financial posting is provided by this change.
The sandbox is an internal test entry point, not a public API, service option or
merchant settings toggle. It never calls a network and never records physical
custody. Do not seed sandbox claims into a pilot/production database. Existing
manual delivery, internal couriers, and the buyer's checkout remain available
without the sandbox.

## Mock adapter contract

- The trusted test catalog specifies organization/store, branch, frozen order
  delivery zone, provider, minor UZS amount, expiration, who pays the courier
  (seller or recipient), and whether the courier can collect COD. A missing zone
  cannot be guessed from a free-text address. Only eligible enabled options
  appear. A fake cross-zone or stale quote ID is rejected by the server.
- The ID binds the displayed price, currency, payer, collection decision,
  expiration, order version, branch and tenant. The seller has to accept the
  current quote. When a recipient's new fee differs from the buyer's frozen
  agreement, the sandbox returns both shipping fees and original/proposed totals, and refuses the claim; it does
  not alter the buyer total, charge a difference or pretend buyer consent. A new
  buyer agreement flow would be required for that later.
- COD selection needs the actual remaining cash balance, courier collection
  capability and existing finance authority. The sandbox does not collect it.
- Under the parent order lock, one durable request is inserted as **uncertain**
  before any synthetic send. Only a freshly committed insertion may be sent
  once. Same key replays give the original request, never permission to resend.
  A new key/provider, internal courier assignment, generic completion or
  cancellation is refused while the original claim is unresolved/booked.
- Simulated trusted provider observation is a separate operation, matching
  tenant/order/claim/provider/reference; a timeout or expired quote is not proof
  that a claim was never sent. Only exact confirmed absence or cancellation
  releases the fence. Late conflicting observations cannot regress confirmed or
  terminal states; a database trigger also protects the transition.
- Turning a provider off removes only new offers; the original recorded claim
  can still be inspected and resolved. Unavailable quotes and cancellation of a
  test do not touch store setup, drafts, buyer checkout, stock or the journal.
  Audit records only provider, price, payer, collection flag and state, no
  recipient information, raw remote response or credentials.

Migration 104 provides the RLS tenant boundary, immutable quote/request evidence,
one active claim per order, and a guarded Down that refuses to delete evidence.
The seller order detail may show only the active test state (and hides other courier/completion/cancellation actions); no table or route exposes a remote reference to the buyer. The core guards are
defense in depth even though the sandbox has no public endpoint.

## Sources checked 2026-12-25, and release gates

- [Yandex Delivery Uzbekistan](https://delivery.yandex.uz/) explains merchant
  contract/setup and dynamic delivery prices; regional availability and rates must
  be verified for the actual merchant, not inferred from our synthetic fixtures.
- [Official delivery API quickstart](https://yandex.com/support/delivery-profile/en/api/express/quickstart)
  describes authenticated merchant access, evaluation before approval, and
  separate order/status calls.
- [Create claim](https://yandex.com/support/delivery-profile/en/api/express/openapi/IntegrationV2ClaimsCreate)
  documents a stable request identifier for an uncertain create and status
  reconciliation, rather than blindly sending a new request.
- [FAQ](https://yandex.com/support/delivery-profile/en/api/express/faq) discusses
  quote expiry and provider-side claim evaluation. Do not hardcode a live fee or
  extrapolate the test fixtures to Uzbekistan. Merchant contract/provider test,
  actual tariff expiry, region, payer, COD, cancellation/returns, claim identity,
  authenticated status evidence and recovery after timeout are mandatory.
- [Launch Yandex Maps](https://yandex.com/dev/yandex-apps-launch/maps/) describes
  navigation links. A map navigation URL is not a delivery claim.

Before live automation: merchant/region agreement, provider-approved tests of
create **and** approve/accept separately, remote idempotency and status identity,
safe retention, authenticated callbacks/polling, sole active dispatch, confirmed
physical handoff/delivery/return and actual COD reconciliation with the core
journal. Do not grant a live provider arbitrarily or make an unavailable service
appear in the buyer's choices. Manual map opening continues independently.
