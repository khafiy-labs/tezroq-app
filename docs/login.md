# Login

Set `LOGIN_ORIGIN` to the public HTTPS origin without a trailing slash.
Serve `/login`, `/api/v1/*` and the admin panel on that origin.
Set `ADMIN_PATH` to the path of the admin panel. The default is `/`.
Set `PLATFORM_PATH` to the path of the [platform panel](platform.md). The default is `/platform/`.
Never log request bodies or cookies.

## Seller session

The admin panel has a separate login page at `ADMIN_PATH` + `sign-in`.
Without a session, `ADMIN_PATH` shows a public page. See [the main address](#main-address).
The seller logs in with an email link, Google or Telegram. All three methods open the same type of session.
The seller requests an email link. The link works one time within ten minutes.
The token stays in the URL fragment until the seller presses the button on `/login`.
The session cookie ends after 12 idle hours. The absolute limit is 30 days.
The admin panel refreshes the cookie at most one time in 30 minutes, after a successful request.
A Web Lock and a timestamp in `localStorage` coordinate the refresh between tabs.
When the API answers 401, the admin panel opens the login page. After the login, it returns to the previous page.

## Main address

A person who opens the origin in a browser sees the public page of the panel. The page has two ways:

- **Do‘kon ochish** opens `/open`. Without a session the login comes first, and then the flow continues.
- **Kirish** opens the login page, and then the home page of the panel. The home page of a draft store is the flow.

The first login creates the account, and the page says so. A person with a session does not see the public page.
The server finds the step of the flow, so a login in another tab or on another device opens the same step. See
[the opening of a new store](store-onboarding.md#redirects).

A deployment can have one of two layouts. Both use the same public page.

| Path | Panel at the root (default) | Mini App at the root |
|---|---|---|
| `ADMIN_PATH` | `/` | `/admin/` |
| `STOREFRONT_PATH` | `/app/` | `/` |
| Build of `apps/admin` | No option | `--base=/admin/` |
| Build of `apps/storefront` | `--base=/app/ --outDir=dist-app` | No option |
| `/` in a browser | The panel shows the public page | The Mini App sends the browser to `/admin/` |
| `/` with a buyer link | The panel sends it to `/app/` | The Mini App opens it |

A buyer link has `bot`, `startapp`, `tgWebAppStartParam` or the launch data of Telegram. Outside Telegram a buyer
link shows that the store works only in Telegram, and it requests no data of the store.

The proxy must obey these rules:

- Send `/api/*`, `/login` and `/health/*` to the API.
- Serve `index.html` of each application for the paths below its base that have no file. `/open`, `/sign-in` and
  `/invite` need this rule.
- Do not answer `/` with a redirect or a 404 of the proxy. The application must read the launch data of Telegram,
  and a proxy does not get the fragment of the address.

If the Mini App is at the root and the panel is not at `/admin/`, set `VITE_ADMIN_PATH` to `ADMIN_PATH` for the
build of `apps/storefront`.

### Return address

The panel keeps the address of the page in `sessionStorage` during a login. The API and the login page read no
return address from a request. After the login the panel opens the address only if it is a page below `ADMIN_PATH`
on the same origin. An address with a different origin, a double slash, a backslash or a control character, also in
an encoded form, opens the home page. The public page deletes an older address.

The link in the email can open in another tab. That tab has no return address, so it opens the home page of the
panel. The first tab returns to its page when it gets the focus.

## One store for each account

An account can own one store. The column `tezroq.users.max_owned_stores` holds the limit, and the default is 1.
The function `organization.CheckLimit` is the only check. It locks the account, so parallel requests run one after the other.
Three operations use it: a new store, an accepted owner invitation, and a change of a role to owner.

These stores count:

- A store that the account opened. The table `tezroq.store_creations` keeps the row when the owner leaves the store.
- A store where the account has the owner role. A blocked owner and a suspended store also count.

A store where the account is an employee does not count. An employee can open an own store.
`POST /api/v1/organizations` over the limit creates nothing. It answers 200 with the store that the account owns.
It answers 409 `STORE_LIMIT` if the account left that store or is blocked in it.
A retry with the same `Idempotency-Key` and name returns the first store with 201.
An owner invitation or a role change over the limit also answers 409 `STORE_LIMIT`. The invitation stays open.
An account that had more stores before this limit keeps them and can switch between them in the header.


## Store setup

The page `/open` of the seller panel opens a new store in four steps. See
[the opening of a new store](store-onboarding.md) for the steps, the states and the
redirects. This section has the rules of the answers in `tezroq.store_setups`:
`industry`, `preparation`, `purchase`, and the optional `variants` and `date`.

- An answer is present only after the owner selects it. The panel shows a
  recommendation for the industry, but it selects nothing.
- A new industry changes no other answer. Before the launch it can change the
  [starter categories](store-onboarding.md#starter-categories).
- Each save sends the version of the last answer. A repeated request changes
  nothing. An old version gets 409 `STALE_SETUP`.
- `POST /api/v1/stores/{store_id}/setup/finish` saves the first sales policy. The
  answer `self` is a direct order, and `both` is a direct order with questions.
  `quote` is a price agreement, and this policy is active at once. An existing
  policy does not change.
- The owner can correct complete answers until the launch. A new `purchase` also
  changes the path of the sales policy.
- With `variants`, a new product starts with the variants on. The owner can turn
  them off.
- `GET /api/v1/stores` returns `setup` with `pending` or `done`, and `launched`. A
  store that is older than migration 077 has no `setup`, and `launched` is true.

To go back, use the previous images and keep migration 077. The previous API
ignores the table. Down of 077 deletes the answers, but the stores and their
sales policies stay.

## Buyer session

The Mini App posts the raw `WebApp.initData` string in the `initData` field to
`/api/v1/auth/telegram` within five minutes. The cookie ends after one idle hour.
The Mini App of a store bot also sends the bot ID in the `bot` field. Its session works only in that store.
See [store bots](bots.md).
A Mini App identity gives no seller access. The seller login with Telegram is a separate flow.

Telegram accounts on one phone share the cookies of the Mini App. Each buyer request therefore sends the
Telegram user ID in the `X-Telegram-User` header. The API refuses a session of a different account with 401.
The header never identifies the buyer. The session does that.
The table `tezroq.buyers` gives each buyer a separate user and customer profile in each organization.
See [the buyer API](../contracts/openapi/buyer.yaml).

## Google and Telegram

The API uses OpenID Connect with the authorization code flow and PKCE. The libraries are `go-oidc` and `golang.org/x/oauth2`.
The login page shows a provider only if both of its variables are set.

| Provider | Variables | Redirect URL |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `LOGIN_ORIGIN` + `/api/v1/auth/google/callback` |
| Telegram | `TELEGRAM_CLIENT_ID`, `TELEGRAM_CLIENT_SECRET` | `LOGIN_ORIGIN` + `/api/v1/auth/telegram/callback` |

### Set up Google

1. Open **Google Auth Platform** in a Google Cloud project for Tezroq.
2. Create an OAuth client of the type **Web application**.
3. Add the redirect URL.
4. Put the client ID and the client secret in the environment of the API.
5. Restart the API.

### Set up Telegram

1. Open the @BotFather mini app and select the bot.
2. Open **Login Widget**.
3. Add the redirect URL to the allowed URLs.
4. Put the client ID and the client secret in the environment of the API.
5. Restart the API.

If `LOGIN_ORIGIN` changes, add the new redirect URL at both providers before you restart the API.

### Accounts

The table `tezroq.identities` connects a provider account to one user.

- Google opens the user that has the same email. This applies only to Gmail and Google Workspace addresses, because Google is not authoritative for other addresses.
- A seller with another address logs in with the email link and then links Google in the account window.
- Telegram confirms no email. A first login with an unknown Telegram account creates a new user.
- A seller links Google and Telegram in the account window. If a Telegram account belongs to a user without an email and stores, the link moves it.
- An invitation needs its email. A Telegram user first logs in with that email and then links Telegram.

## Invitations

The API commits the invitation and then sends the email.
The link opens `ADMIN_PATH` + `invite#<token>`. It works for seven days and only for the invited email.
If the email fails, the reply contains `"email_sent": false` and the admin panel shows the link.
One store can create 50 invitations in 24 hours.

## Email delivery

For production, set these variables at runtime:

- `LOGIN_MAIL=smtp`
- `SMTP_HOST` (implicit TLS, port 465)
- `SMTP_FROM`
- `SMTP_USER`
- `SMTP_PASSWORD`

Mount a trusted CA bundle in the scratch image and point `SSL_CERT_FILE` to it.
Configure SPF, DKIM and DMARC for the domain of `SMTP_FROM`.
Supply `TELEGRAM_BOT_TOKEN` separately for the shared Mini App.

## Request limits

Each API process counts the requests in memory. The limit is 20 requests per IP address per minute.
The API reads `X-Forwarded-For` only from a loopback proxy or from a network in `TRUSTED_PROXIES`.
`TRUSTED_PROXIES` is a list of CIDR prefixes with spaces between them, for example `172.18.0.0/16`.
If the API runs in a container behind a proxy, set `TRUSTED_PROXIES`.
Without it, all users share one limit.
Do not include a network that clients can use directly. Such a client can forge its address.

## Local login

1. Run `make up` and `make seed`.
2. Run `pnpm exec vite apps/admin`.
3. Open `http://localhost:5173` in Chrome or Firefox.
4. Request a link for `multi@example.org`.
5. Open the newest file in `.local-mail` and follow the link.
6. Remove the file after the test.

`APP_ENV=local` permits an `http://localhost` origin. Other environments require HTTPS.

## Migration and rollback

Apply migrations 004 and 050 before you update the API.
Roll back the API first and keep the tables. The previous API refuses the sessions of users without an email.
Down of 050 removes the provider links and gives each user without an email the address `<user ID>@telegram.invalid`.
Apply migration 051 before you update the API to a version with buyer orders.
Down of 051 removes the links between buyers and Telegram and the recipient names. The orders stay.
Down of 004 removes pending links and sessions.
Apply migration 073 before you update the API. The previous API cannot create a store after 073, because it needs the old primary key.
If you roll back the API to a version before 073, run Down of 073 too.
Down of 073 changes nothing and fails if an account opened more than one store.

## Domain root cutover

The seller panel now defaults to `ADMIN_PATH=/`, the buyer Mini App to
`STOREFRONT_PATH=/app/`, and platform to `PLATFORM_PATH=/platform/`. Build
and publish the three bundles together: `make build` creates
`apps/admin/dist`, `apps/storefront/dist-app` (buyer build for `/app/`), and
`apps/platform/dist`. The regular `apps/storefront/dist` remains available
for legacy deployments and local test fixtures.

Use the existing HTTPS site and API proxy configuration. The routing example
`infra/Caddyfile.root-routes` illustrates the required path segregation with
explicit environment variables for the actual published directories and API
upstream. Set TEZROQ_PUBLIC_ORIGIN to the fixed HTTPS origin (e.g. https://savdo.osonroq.uz), without a trailing slash. Do not overwrite host TLS or unrelated site configuration.
Old seller URLs under `/admin/` redirect to the corresponding root path,
preserving queries and URL fragments. Legacy buyer root links with Telegram
start parameters or bot IDs forward to `/app/`, including the original
fragment. New store-bot links from the API use `/app/?bot=...`; the shared
bot's Main Mini App address in BotFather can be updated to `/app/` after the
new site is verified. Until then legacy entry URLs continue to work.

Deploy the API, admin, buyer, platform, and proxy routing as a coordinated
release, not one by one. Preserve auth callback URLs and the session cookie's
origin. On an existing pre-cutover host keep `ADMIN_PATH=/admin/`,
`STOREFRONT_PATH=/`, and build the admin with `--base=/admin/` and platform
and storefront with `VITE_ADMIN_PATH=/admin/` until all components are ready. Rollback restores
the old bundles, path configuration and proxy rules together.
