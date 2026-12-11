# SellerQI and eStore Factory

> **Branch:** this work is on branch `feature/esf-platform-integration` of the SellerQI repository. It is **not tested in production yet and must not be merged into `main`** until the eStore Factory rollout has been tested (see eStore Factory's `docs/ESTOREFACTORY_DEPLOYMENT_GUIDE.md`).


eStore Factory is the platform SellerQI belongs to. For the people it signs up, it owns:

- sign-in;
- the Amazon connection;
- the card;
- the billing of Fix it packages.

SellerQI keeps everything after the payment: the Fix it records, the acknowledgement email, the ESF-client enrolment, the Zoho task and the support email.

Every part of this is switched off until it is configured. Accounts that signed up on SellerQI itself (no `User.sfUserId`) are untouched: they keep the email/password and Google sign-in, and Fix it packages paid through SellerQI's own Stripe Checkout.

## Settings

| Where | Variable | What |
|---|---|---|
| server | `ESF_BASE_URL` | The eStore Factory API, for example `https://app.example.com`. It turns on the internal API, the common login and the key checks (`/.well-known/jwks.json`). |
| server | `ESF_CLIENT_ID`, `ESF_CLIENT_SECRET` | SellerQI's service client. Create it on eStore Factory with `pnpm service:create-client sellerqi`; the secret is shown once. These turn on Fix it billing through eStore Factory. |
| server | `ESF_SELF_SERVE_CLOSED` | `true` = everything new goes through eStore Factory. `POST /app/register` and `/app/google-register` answer 403 `SELF_SERVE_CLOSED` (with `data.url` = the eStore Factory sign-up page); so do a new plan checkout, a new Razorpay order and a Fix it checkout for an account eStore Factory does not bill (`data.url` = the eStore Factory account page). Existing direct subscribers keep renewals, cancel/resume, the card portal and the webhooks (`middlewares/Auth/selfServeClosed.js`). |
| server | `ESF_APP_URL` | Optional: the eStore Factory site, where "update card" sends people (`/account/`). The default is `ESF_BASE_URL`. |
| client | `VITE_ESF_URL` | The eStore Factory site. It turns on the common login on the sign-in page. |
| client | `VITE_ESF_API_URL` | The eStore Factory API, used for `/auth/refresh`. The default is `VITE_ESF_URL`. |

On eStore Factory, set these:

- `APP_SELLERQI_URL`;
- `APP_SELLERQI_INTERNAL_URL=https://<sellerqi api>/internal/v1`;
- `APP_SELLERQI_SHARED_LOGIN=true`.

The shared-login setting allows SellerQI's origin to call `/auth/refresh`. The common login needs SellerQI on a subdomain of eStore Factory's cookie domain (`COOKIE_DOMAIN`).

## What eStore Factory calls (server: `routes/internal.routes.js`)

Each call carries eStore Factory's RS256 service token (audience `sellerqi`, 5 minutes, scope per route). The routes are mounted before the 16 KB JSON parser and have their own 256 KB limit. Messages can arrive more than once, so every handler is idempotent.

How eStore Factory treats SellerQI's answers:

- 2xx: done.
- 4xx: parked for a person to look at.
- 5xx: retried.

| Route | Scope | Does |
|---|---|---|
| `GET /internal/v1/ping` | any | Checks the integration and the token. |
| `POST /internal/v1/accounts` | `accounts:write` | `Services/Esf/EsfProvisioning.js`. See below. |
| `GET /internal/v1/accounts/:sfUserId/analysis` | `accounts:read` | `Services/Esf/EsfAnalysis.js`. For eStore Factory's services page, which keeps "Open my dashboard" locked until this says done. Answers `{ firstAnalysisDone, marketplaces: [{ country, region, primary, status, phase, description }] }`: the same `User.FirstAnalysisDone` and marketplace fetch states as the analyse-account page. 404 `ESF_NOT_PROVISIONED` while the account push has not landed. |
| `POST /internal/v1/fixit/purchases` | `billing:write` | A paid Fix it period, or its refund. `FixItEsfBilling.applyPurchase` records it once (`stripeSessionId = esf:<id>`, `source: 'esf'`, with the card), then runs the usual after-payment work. |
| `POST /internal/v1/fixit/subscriptions` | `billing:write` | A subscription state, applied in `seq` order; a late older state is ignored. A cancellation tells support once, and the Zoho work order follows the state. |

`POST /internal/v1/accounts` does the following:

1. It finds the account by `sfUserId`. If there is none, it links an existing account with the same email. Failing that, it creates a verified PRO account with no password. If the phone is missing or already taken, it uses a placeholder and the person is asked for the real number later.
2. It stores each SP-API marketplace, and its Ads profile, exactly as onboarding does, and records the main marketplace.
3. It sets up scheduling and starts the first fetch. It answers `{ appUserRef }`.

## Fix it packages for eStore Factory accounts

The Tasks page and its endpoints are the same; `FixItController` switches on `User.sfUserId`:

- **Purchase:** goes to eStore Factory (`POST /internal/v1/billing/sellerqi/purchases`). The card saved there is charged straight away; there is no Stripe Checkout. The answer is still `{ url }` (the success page, `?esf=p:<id>` or `?esf=s:<id>`), so the Tasks page did not change.
  - **3-D Secure:** the answer also carries `action`. `stripeService` keeps it for that tab, and the success page opens Stripe.js's approval window (`utils/esfPayment.js`).
- **No card at eStore Factory:** the seller is told to add one there, with the link.
- **Availability, the subscription list, cancel and resume:** answered by eStore Factory, whose rules are the same as SellerQI's. "Update card" opens eStore Factory's account page.
- **SellerQI's own Stripe webhook:** skips any object eStore Factory billed (its metadata names `esfUserId`), so the two Stripe integrations never book the same payment.

## Common login (`POST /app/esf-session`)

The sign-in page first tries eStore Factory's session. The `esf_at` cookie on the parent domain is checked against eStore Factory's keys, and the person is found by `sfUserId`. They then get SellerQI's normal cookies, so the rest of SellerQI works as before, refresh included.

- An expired `esf_at` is renewed once at eStore Factory, which uses its own refresh cookie.
- Signing out of SellerQI sets `sqi_signed_out`. The sign-in page then waits for "Continue with eStore Factory" instead of signing the person straight back in. It is only a sign-out from SellerQI; the eStore Factory session itself stays.
- An account that is still being set up shows "being set up, try again".
