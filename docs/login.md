# Login

Set LOGIN_ORIGIN to the public HTTPS origin without a trailing slash. Serve
/login and /api/v1/auth/* on that origin. The link fragment stays in the
browser until the user presses Kirish. Never log request bodies or cookies.

For development run the API with APP_ENV=local, LOGIN_MAIL=local and
LOGIN_DIR pointing to an existing private writable directory outside the
checkout. Read the .eml there and remove it after testing. In production
use LOGIN_MAIL=smtp with SMTP_HOST (implicit TLS port 465), SMTP_FROM,
SMTP_USER and SMTP_PASSWORD. Mount a trusted CA bundle in the scratch
image and point SSL_CERT_FILE to it. Supply TELEGRAM_BOT_TOKEN separately
for the shared Mini App. Inject secrets at runtime.

POST JSON to /api/v1/auth/email/request with {"email":"seller@example.org"}.
The link confirms a single email login within ten minutes. For buyer login
POST the raw Telegram WebApp.initData string in the initData field to
/api/v1/auth/telegram within five minutes. Both exchanges return 204 and
a one-hour secure cookie. A telegram identity is scoped to the buyer flow.
The in-process limit is 20 requests per peer per minute. A reverse proxy
shares this allowance across its clients. Plan upstream limits accordingly.

Apply migration 004 before updating the API. Roll back the API first and
retain the tables. Down discards pending links and sessions.
