# Login

Set `LOGIN_ORIGIN` to the public HTTPS origin without a trailing slash.
Serve `/login`, `/api/v1/*` and the admin panel on that origin.
Set `ADMIN_PATH` to the path of the admin panel. The default is `/admin/`.
Never log request bodies or cookies.

## Seller session

The seller requests an email link. The link works one time within ten minutes.
The token stays in the URL fragment until the seller presses the button on `/login`.
The session cookie ends after 12 idle hours. The absolute limit is 30 days.
The admin panel refreshes the cookie at most one time in 30 minutes, after a successful request.
A Web Lock and a timestamp in `localStorage` coordinate the refresh between tabs.
When the API answers 401, the admin panel shows the login form.

## Buyer session

The Mini App posts the raw `WebApp.initData` string in the `initData` field to
`/api/v1/auth/telegram` within five minutes. The cookie ends after one idle hour.
A Telegram identity gives no seller access.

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

Apply migration 004 before you update the API. The 12-hour session needs no new migration.
Roll back the API first and keep the tables. Down removes pending links and sessions.
