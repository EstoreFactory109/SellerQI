# eStore Factory inside SellerQI: how it works and how to deploy it

> **Branch:** this work is on branch `feature/esf-one-backend` of the SellerQI repository. It is **not tested in production yet and must not be merged into `main`** until every check in section 7 has passed.

This guide is for the person who deploys it. Do the sections in order and tick the checklist at the end.

---

## 1. What changed, in short

- **One backend: SellerQI's.** eStore Factory no longer has its own server, and it has no separate folder or routes of its own. Its parts are in SellerQI's normal places, and it reuses what SellerQI already had:
  - **Sign-up, code check, sign-in, Google sign-in, forgot password:** SellerQI's own `/app/...` endpoints, made stricter (the code expires after 10 minutes, 5 tries, and is never sent back by "resend").
  - **Onboarding** (marketplaces, Seller Central, Ads, profile): SellerQI's own `/app/onboarding/...`.
  - **Billing:** `/app/billing/...` (`Services/Billing/`, `models/billing/`).
  - **Opening BidBison and Refunzo:** `/app/apps/...` (`Services/Platform/`, `models/platform/`).
  - **What BidBison and Refunzo call:** `/app/platform/...` (the public sign-in key, the sign-in refresh, their service login and Refunzo's internal API).
  - **Background work** (sending account and billing updates to BidBison and Refunzo, billing the Refunzo commission) runs inside the API process. Nothing extra runs.
- **The whole eStore Factory website, with the eStore Factory pages, is on `access.estorefactory.com` for now**, a static site on Netlify, because the pages are not final and sign-up and sign-in are being tested. It moves to `www.estorefactory.com` later (see that repository's guide). The pages live in the website's repository, `estorefactory.com` (folders `sign-in/`, `sign-up/`, `service-selection/`, `account/`, `admin/` and so on). The old `estorefactory-site` repository is **not deployed any more**.
- **One list of people.** SellerQI's `User` is the only place a person is stored. An existing SellerQI customer signs in on the eStore Factory pages with their current email and password.
- **One copy of the Amazon connection.** It is saved once, in SellerQI's `Seller` and `RegionGrant`, exactly as SellerQI's own onboarding saves it.
- **Two addresses for eStore Factory and SellerQI, plus the two other products, all on one domain.**

  | Address | Hosted on | What it is |
  |---|---|---|
  | `access.estorefactory.com` | Netlify | The whole website for now, with the eStore Factory pages: sign-up, sign-in, OTP, forgot password, marketplaces, Amazon connect, Ads profile, services page, admin page, billing, profile. |
  | `dashboard.estorefactory.com` | EC2 | SellerQI: its React app (the person's dashboard) **and** its backend. The pages call its `/app/...` endpoints; BidBison and Refunzo call its `/app/platform/...`. |
  | `advertising.estorefactory.com` | BidBison's servers | BidBison. |
  | `refunzo.estorefactory.com` | Refunzo's servers | Refunzo. |

  It doesn't matter where each one is hosted. They are all on `estorefactory.com`, so the browser sends the sign-in cookie to all of them: **one sign-in works everywhere**, and signing out ends it everywhere.
- **No card during sign-up.** A card is asked for only when it is needed:
  - **BidBison:** when the person picks a plan. Then the 14-day free trial starts.
  - **Refunzo:** when the person starts Refunzo, so the commission can be charged later.
  - **SellerQI:** when the person buys a Fix it task package. They type the card on Stripe's own payment page (SellerQI's existing Fix it checkout).
- **All billing data is in SellerQI's MongoDB:**
  - BidBison plans, Refunzo commission, each person's one Stripe customer and saved card: `models/billing/` (collections `billingaccounts`, `productsubscriptions`, `customerinvoices`, `refunzousages`, `commissioninvoices`, `stripeevents`).
  - Fix it packages: SellerQI's own `fixitpurchases` and `fixitsubscriptions`, as before. They are not copied anywhere.
  - The billing page on `access.estorefactory.com` shows all three products, the card and every invoice in one list.
- **Every payment says eStore Factory:** the Stripe customer, the plan and package names, the invoice descriptions, and the printable invoice. See 5.6 for the Stripe account's own name and logo.


## 2. How one person moves through it

1. They open `access.estorefactory.com`, sign up, and type the 6-digit code from their email.
2. They pick their marketplaces, connect Seller Central, connect Ads and choose their Ads profile. SellerQI starts the first analysis straight away.
3. They land on the **services page**. It shows the analysis progress. **"Open my dashboard" stays locked until SellerQI has finished the first analysis.** The page checks again by itself (every minute while things are being prepared, every 15 minutes after that).
4. When it unlocks, they click it and land in the SellerQI dashboard, already signed in.
5. From the services page they can also start BidBison or Refunzo. That is where a card is asked for.
6. From then on, signing in on `access.estorefactory.com` takes them straight to the dashboard. If their setup is not finished, it takes them back to the step they stopped at.

### Who signs in where: one sign-in page for everyone

Everyone signs in on **`access.estorefactory.com/sign-in/`**. The server sees whose credentials they are and opens the right place:

| Who | What they get | Where they land |
|---|---|---|
| A seller | their seller session | the step to finish, the services page while the first analysis runs, or their dashboard |
| An agency owner | their agency session | the dashboard |
| **The admin** (SellerQI super admin, who is also the eStore Factory owner: one credential) | the admin session (`SuperAdminToken`) | the **admin page**, `access.estorefactory.com/admin/`, with two buttons: **Admin dashboard** (SellerQI's Manage accounts, `/manage-accounts`) and **Our clients** (the eStore Factory portal, `/esf/clients`). Both open with the same sign-in, and each has a link to the other. In the portal the admin is the owner: every client, team members and their assigned accounts. |
| **eStore Factory staff** (team admins and account managers) | the portal session (`ESFToken`) | straight to the portal's clients list (`/esf/clients`). An account manager sees only the clients assigned to them. |

- **Staff without a password** (they joined by invitation) choose **"Email me a sign-in link"** on the sign-in page. The link opens the portal.
- **The dashboard's old login screens**, `/admin-login` and `/esf-login`, now send people to the sign-in page on `access.estorefactory.com`. Staff invitations (`/esf-invite/…`) and emailed sign-in links (`/esf-login/verify/…`) work as before.
- **One sign-out:** signing out anywhere (eStore Factory pages, dashboard, Manage accounts, the portal) ends the session and returns to the sign-in page. Signing in replaces whatever session the browser held.

## 3. Which branch to deploy

| Repository | Branch | Notes |
|---|---|---|
| SellerQI | `feature/esf-one-backend` | The backend (eStore Factory included) and the React dashboard. On EC2. |
| estorefactory.com | `feature/esf-one-backend` | The website and the eStore Factory pages. The pages are served on `access.estorefactory.com` for testing. On Netlify. Its own guide: `docs/ESTOREFACTORY_DEPLOYMENT_GUIDE.md`. |
| BidBison | `feature/esf-platform-integration` | No new code for this step. Only its settings change (section 5.3). |
| Refunzo | `feature/esf-platform-integration` | No new code for this step. Only its settings change (section 5.4). |

None of these is merged into `main`. Deploy them from these branches to a test environment first.

## 4. Things to have ready before you start

1. **A backup of the SellerQI database.** Nothing is deleted, but take one anyway.
2. **The `estorefactory.com` DNS.** You need four names (section 6, step 1).
3. **HTTPS for all four names.** The login cookie is only sent over HTTPS. Netlify makes its own certificate for `access.`; EC2 needs one for `dashboard.`.
4. **The website's Netlify site** (the `estorefactory.com` repository).
5. **Redis.** The same Redis SellerQI's queues already use.
6. **Access to:**
   - the Amazon Seller Central developer app (SP-API) and the Login with Amazon security profile (Ads);
   - the Google Cloud console (Google sign-in);
   - the Stripe dashboard.

## 5. Settings

**Never commit real values.** Put them in the server's environment or your host's secret settings.

### 5.1 The signing keys (once)

These sign every login and every message between the products. Only this backend may hold the private key.

1. In the SellerQI folder, run:
   ```
   npm run platform:keys
   ```
2. It prints `JWT_SIGNING_KID` and `JWT_SIGNING_KEY`. Put both in the SellerQI server environment.
3. Keep one copy of the key in a password manager. **Never put it in BidBison, Refunzo, Netlify, git, chat or email.** The other products only need the public key, which they download from `https://dashboard.estorefactory.com/app/platform/.well-known/jwks.json` by themselves.

If you already made keys for the old eStore Factory server, **reuse the same two values**. Then BidBison and Refunzo keep trusting them.

### 5.2 SellerQI server (the one backend)

**Turn it on:**

| Setting | What to put | Why |
|---|---|---|
| `ESF_PAGES_ORIGIN` | `https://access.estorefactory.com` | **The main switch.** The Netlify pages. While it is empty, SellerQI runs exactly as before: no shared sign-in cookie, no background work for BidBison and Refunzo. Every time the backend sends a person to a page (sign-in, password reset, the next onboarding step, the card page), it goes here, and this address may call the backend with the cookies (CORS). |
| `ESF_DASHBOARD_URL` | `https://dashboard.estorefactory.com` | Where "Open my dashboard" and every finished sign-in go. |
| `COOKIE_DOMAIN` | `.estorefactory.com` | Lets one sign-in work on all four addresses. **Set it at the same time as you move the dashboard to `dashboard.estorefactory.com`.** If it is set while people still use `members.sellerqi.com`, their browser refuses the cookie and they cannot sign in there. |

**Secrets:**

| Setting | What to put |
|---|---|
| `JWT_SIGNING_KID`, `JWT_SIGNING_KEY` | From 5.1. Without them, the shared sign-in cookie for BidBison and Refunzo is not set (SellerQI's own sign-in still works). |

There is no separate refresh secret: sign-in uses SellerQI's own session (`JWT_REFRESH_SECRET` as today).

**Amazon.** The backend builds every Amazon consent link (eStore Factory pages and the dashboard alike), and Amazon always sends the seller back to SellerQI's `/auth/callback`, **the address already registered with Amazon**. The backend answers it itself: it checks the person is the one who started, saves the refresh token, then redirects to the next screen. The codes are swapped with SellerQI's existing Amazon app credentials, which you already have.

| Setting | What to put |
|---|---|
| `AMAZON_SP_API_APPLICATION_ID` | The SP-API app id (the one SellerQI's React app had as `VITE_APP_ID`). **Required:** without it no one can connect Seller Central, on any screen. |
| `AMAZON_SP_API_BETA` | `true` only while the SP-API app is still in draft/beta. |
| `SPAPI_NEW_CLIENT_ID`, `SPAPI_NEW_CLIENT_SECRET` | **The new SP-API credentials.** Keep the old `SPAPI_CLIENT_ID` / `SPAPI_CLIENT_SECRET` too. See "Two sets of SP-API credentials" below. |
| `SPAPI_NEW_APPLICATION_ID` | Only if the new credentials belong to a different application id. Unset: the new set uses `AMAZON_SP_API_APPLICATION_ID`. |
| `SPAPI_NEW_BETA` | `true` only if the new set's app is in draft/beta (unset: same as `AMAZON_SP_API_BETA`). |
| `AMAZON_ADS_CLIENT_ID` | The Login with Amazon client id (SellerQI already uses it for the Ads API). |
| `SPAPI_REDIRECT_URI`, `AMAZON_REDIRECT_URI` | Both `https://dashboard.estorefactory.com/auth/callback` once the dashboard has moved (unset means the old `https://members.sellerqi.com/auth/callback`). Each must be exactly an address registered with Amazon (section 5.7), because it is sent in the link and again when the code is swapped. Register the new address at Amazon **before** setting these. |

**Two sets of SP-API credentials (old and new):**
- **Every Seller Central connection made so far** uses the old set (`SPAPI_CLIENT_ID` / `SPAPI_CLIENT_SECRET`). Its refresh token only works with those, so it keeps them.
- **Every new connection, and every reconnect,** uses the new set once `SPAPI_NEW_CLIENT_ID` and `SPAPI_NEW_CLIENT_SECRET` are set. Until then, new connections keep using the old set.
- Each marketplace remembers which set made its token (`spApiCredentials`: `old` or `new`; missing means old). Every refresh uses that set, so one seller can have an old region and a reconnected new one.
- **Mark existing connections once:** `node server/scripts/migrations/markSpApiCredentialsOld.js` (a dry run that only counts), then again with `--apply`. It only adds `old` where there is no marker, so it is safe to run at any time and more than once. Nothing breaks without it, because no marker already means old.
- **Register the callback in the new set's Amazon app** too: `https://dashboard.estorefactory.com/auth/callback`.
- **The new set is Refunzo's SP-API client** (its client id, secret and application id).
- SellerQI sends each token's set to BidBison and Refunzo. Both renew a token with the client that made it, so both need **SellerQI's old set** as `SELLERQI_OLD_LWA_CLIENT_ID` / `SELLERQI_OLD_LWA_CLIENT_SECRET` (sections 5.4 and 5.5). Without it they refuse a push holding an old token (503), and nothing is saved.
- Notifications (the SQS destinations) keep using the old set. If the new set is a different Amazon app, its destinations must be created separately.

**Google sign-in:**

The pages use SellerQI's own Google sign-in (`/app/google-login`, `/app/google-register`) with SellerQI's Google client, `GOOGLE_CLIENT_ID`. Nothing new to set on the server. Google sign-in is **switched off on the pages for now** (`googleSignIn: false` in the website's `assets/js/config.js`). To turn it on, set `googleSignIn: true` and put the **same client id** in `googleClientId` there.

**Password reset:** sellers get a link to `https://access.estorefactory.com/reset-password/…` by itself once `ESF_PAGES_ORIGIN` is set. Staff, agency and managed accounts keep the dashboard's reset page, set by `RESET_LINK_BASE_URI`; it also sets the address of team and staff invite links. Set it to `https://dashboard.estorefactory.com/reset-password` when the dashboard moves, so those links don't go through the old address.

**Email** uses SellerQI's mail settings (`SES_SMTP_HOST`, `ADMIN_USERNAME`, `APP_PASSWORD`). Every mail is sent as eStore Factory: From `eStore Factory <support@estorefactory.com>`, the eStore Factory logo (attached inline), the red and white theme, and no SellerQI name (`server/Services/Email/esfBrand.js`).

| Setting | What to put |
|---|---|
| `ESF_FROM_EMAIL` | Optional. The sender address of every mail; unset means `support@estorefactory.com`. It must be a verified sender (or on a verified domain) in Amazon SES, region us-west-2, or SES refuses the mail. `SELF_MAIL_ID` is no longer used for the From address; `ADMIN_EMAIL_ID` is still the team's recipient list. |

SellerQI no longer sends a seller's sign-up / sign-in code or password reset link while the eStore Factory pages are on (`ESF_PAGES_ORIGIN`): eStore Factory sends those (`esfSignsInUser` and `ESF_HANDLES_SIGN_IN_MAILS` in `esfBrand.js`; the code is kept). Still sent from here, branded as eStore Factory: the codes and reset links of agency owners (they sign up at `/agency-sign-up` and sign in at `/agency-login` on the dashboard), agency and eStore Factory clients, staff and admins; everyone's while the eStore Factory pages are off; and the code that verifies an address added in account settings.

**Billing:**

| Setting | What to put |
|---|---|
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | SellerQI's existing ones. eStore Factory bills from the same Stripe account and uses the same webhook. |
| `STRIPE_PUBLISHABLE_KEY` | **New on the server.** The publishable key of the same Stripe account (`pk_live_...`). The card page and the plans page need it for Stripe's card form and the bank's 3-D Secure check. Without it, saving a card is switched off. |
| `BIDBISON_STRIPE_<TIER>_PRICE_ID`, `BIDBISON_STRIPE_<TIER>_YEARLY_PRICE_ID` | The Stripe price ids of the BidBison plans. `<TIER>` is `STARTER`, `GROWTH`, `SCALE` and `UNLIMITED`. |
| `REFUNZO_COMMISSION_RATE` | `0.15` (15%). |
| `REFUNZO_COMMISSION_NOTICE_DAYS` | `5` (days between the commission invoice and the charge). |

**The other two products** (`<APP>` is `BIDBISON` or `REFUNZO`):

| Setting | What to put |
|---|---|
| `APP_<APP>_URL` | Leave empty for the defaults: `https://advertising.estorefactory.com` and `https://refunzo.estorefactory.com/app`. |
| `APP_<APP>_INTERNAL_URL` | The app's internal API, for example `https://advertising.estorefactory.com/internal/v1`. **Without it, nothing is sent to that app, and BidBison's "already paying BidBison directly" check is skipped.** |
| `APP_<APP>_SHARED_LOGIN` | `true`. **Without it, "Open app" refuses to open that app.** |

**Optional:**

| Setting | What it does |
|---|---|
| `ESF_LEGACY_DASHBOARD_HOSTS` | Old addresses, for example `members.sellerqi.com`. A page visit there is sent to `dashboard.estorefactory.com`, same path. API calls and webhooks on the old address are **never** redirected, so Amazon, Stripe and Razorpay callbacks keep working. |
| `ESF_RUN_WORKER` | The background worker (sends account and billing updates to BidBison and Refunzo, bills the Refunzo commission) runs **inside the API process** and uses the queue Redis. Set `false` to turn it off, for example on all but one copy if you run several API copies. |
| `ESF_CORS_ORIGINS` | Extra addresses allowed to call the backend with cookies, comma-separated. Usually not needed. |
| `ESF_DASHBOARD_ADMIN_URL` | Where a super admin lands. The default is the dashboard's `/manage-accounts`. |
| `ESF_SELF_SERVE_CLOSED` | Leave **off** until section 9. |

**Old settings you can remove** from SellerQI's server, if an earlier test set them: `ESF_BASE_URL`, `ESF_CLIENT_ID`, `ESF_CLIENT_SECRET`, `ESF_API_URL`, `ESF_JWT_REFRESH_SECRET`, `ESF_PORTAL_HOST`, `ESF_PORTAL_ORIGIN`, `ESF_STRIPE_*`, `ESF_GOOGLE_*`, `ESF_FROM_EMAIL`, `ESF_REPLY_TO`. Nothing reads them any more.

### 5.3 SellerQI React (the dashboard build)

| Setting | What to put |
|---|---|
| `VITE_BASE_URI` | `https://dashboard.estorefactory.com`, the API address the dashboard calls, as today but on the new address. |
| `VITE_ESF_URL` | `https://access.estorefactory.com`. Sign-in and sign-up in the dashboard send people here. |

Remove `VITE_ESF_API_URL`, `VITE_APP_ID` and `VITE_ADS_CLIENT_ID` from the dashboard build if they are set; nothing reads them any more (the server builds the Amazon links).

**The dashboard is built by GitHub Actions** (`.github/workflows/deploy.yml`, on every push to `main`), from the repository's **GitHub secrets**, not from `client/.env` on EC2. So set `VITE_BASE_URI` and add the new secret `VITE_ESF_URL` there (repo → Settings → Secrets and variables → Actions). The secrets `VITE_APP_ID` and `VITE_APP_BETA` are no longer used and can be deleted.

**`/auth/callback` must reach the SellerQI server.** It is no longer a React page: the Express server answers it before serving the React build. If the React build is ever put on a static host (the repository still has a `client/vercel.json`), that host must send `/auth/callback` to the server, or every Amazon connection ends on a "page not found".

### 5.4 BidBison

| Setting | What to put |
|---|---|
| `ESF_BASE_URL` | `https://dashboard.estorefactory.com/app/platform` (SellerQI's backend; not the pages) |
| `ESF_SIGNUP_URL` | `https://access.estorefactory.com/sign-up/` |
| `ESF_BILLING_URL` | `https://access.estorefactory.com/account/` |
| `ESF_SELF_SERVE_CLOSED` | Leave **off** until section 9. |
| `LWA_NEW_CLIENT_ID`, `LWA_NEW_CLIENT_SECRET` | The new SP-API credentials (the same as SellerQI's `SPAPI_NEW_*`). Set them in BidBison's `.env` (not in its `app_configuration` table). Keep the old `LWA_CLIENT_ID` / `LWA_CLIENT_SECRET`: existing connections keep them. |
| `LWA_NEW_APPLICATION_ID` | **Refunzo's application id**: the new credentials belong to Refunzo's app. |
| `SELLERQI_OLD_LWA_CLIENT_ID`, `SELLERQI_OLD_LWA_CLIENT_SECRET` | SellerQI's **old** set: the same values as SellerQI's `SPAPI_CLIENT_ID` / `SPAPI_CLIENT_SECRET`. Used only for tokens SellerQI sends marked old. These are not BidBison's own old `LWA_CLIENT_ID` / `LWA_CLIENT_SECRET`: that is a different client, and BidBison's own connections keep it. |

Its website build: `VITE_ESF_URL=https://access.estorefactory.com` and `VITE_ESF_API_URL=https://dashboard.estorefactory.com/app/platform` (it renews the sign-in at `…/auth/refresh` there). BidBison's own address must be `advertising.estorefactory.com`, and its CORS settings must allow it.

### 5.5 Refunzo

1. Make Refunzo's client id and secret. In the SellerQI folder, run:
   ```
   npm run platform:create-client -- refunzo
   ```
   It prints a client id and a secret. **The secret is shown only once.** Copy it straight away. (If you made one for the old eStore Factory server, make a new one: the old one was saved in the old server's database.)
2. Set these in Refunzo:

   | Setting | What to put |
   |---|---|
   | `ESF_BASE_URL` | `https://dashboard.estorefactory.com/app/platform` (SellerQI's backend; not the pages). **Everything eStore Factory-related in Refunzo is off while this is empty.** |
   | `ESF_APP_URL` | `https://access.estorefactory.com`, where Refunzo sends people to sign up or manage billing. |
   | `ESF_CLIENT_ID`, `ESF_CLIENT_SECRET` | From step 1. Needed to send the recovered-refund amounts the commission is billed on. |
   | `ESF_SHARED_LOGIN` | `true` |
   | `ESF_SELF_SERVE_CLOSED` | Leave **off** until section 9. |
   | `SELLERQI_OLD_LWA_CLIENT_ID`, `SELLERQI_OLD_LWA_CLIENT_SECRET` | SellerQI's **old** set: the same values as SellerQI's `SPAPI_CLIENT_ID` / `SPAPI_CLIENT_SECRET`. Used only for tokens SellerQI sends marked old. Refunzo's own `LWA_CLIENT_ID` / `LWA_CLIENT_SECRET` stay as they are: they are the new set. |
   | `ESF_ADMIN_PERSON_ID` | Optional. The Refunzo back-office admin that eStore Factory's admin opens. Empty = the active Refunzo admin with the same email. |
3. Before deploying, run the database changes once: `server/sql/migrations/009_token_credential_set.sql` and `010_sf_linked_at.sql` (each file says how). 009 records which client made each token (every existing token is marked as Refunzo's own); 010 records when a person was linked to eStore Factory, so commission is only sent for reports made after it.
4. In SellerQI's `.env`, `APP_REFUNZO_ADMIN_URL` can stay empty: "Open Refunzo admin" opens `https://refunzo.estorefactory.com/admin/?esf=1`, which signs eStore Factory's admin in on its own.

"Open tool" for Refunzo stays locked (409 `DATA_NOT_READY`) until Refunzo's first data fetch for the person has finished; the services page shows the progress and checks again. Refunzo asks for a saved card on every open.

Refunzo's own address must be `refunzo.estorefactory.com`.

BidBison does not need a client id. eStore Factory calls BidBison, not the other way round.

### 5.6 Stripe

1. **One webhook: SellerQI's existing one** (`https://<backend>/app/stripe/webhook`, secret `STRIPE_WEBHOOK_SECRET`). There is no second webhook. Objects eStore Factory billing makes carry `metadata.platform = estorefactory`; the webhook sends those to the eStore Factory billing code and everything else to SellerQI as before, so nothing is booked twice.
2. Make sure that webhook receives these events. Add any that are missing:
   - `setup_intent.succeeded`
   - `checkout.session.completed`, `checkout.session.expired`
   - `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`
   - `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `invoice.payment_action_required`
   - `charge.refunded`
3. If you set up a separate eStore Factory webhook (`/esf-api/billing/webhook` or on the old eStore Factory server) for an earlier test, delete it. That address no longer exists.
4. **BidBison plans:** create one Stripe product per tier, each with a monthly price (and a yearly one if you sell yearly). Name them `eStore Factory · BidBison Starter` and so on, so the customer's receipt says eStore Factory. Put the price ids in the `BIDBISON_STRIPE_*` settings (5.2).
5. **Fix it prices:** check they exist, with these lookup keys and amounts. If one differs, the purchase is refused rather than charging a wrong amount.
   - `sqi_fixit_trial`: $25, one-time
   - `sqi_fixit_standard_monthly`: $299 a month
   - `sqi_fixit_accelerated_monthly`: $499 a month
6. **Rename the Fix it products** to eStore Factory names: run `node server/scripts/createFixItStripePrices.js --dry-run` to see what it would change, then `node server/scripts/createFixItStripePrices.js` to do it. It renames existing products and creates nothing twice.
7. **The name and logo on receipts, invoices and the card statement are Stripe account settings**, not code. In the Stripe dashboard:
   - *Settings → Business → Public details:* public business name `eStore Factory`, support email `support@estorefactory.com`, website `https://estorefactory.com`.
   - *Settings → Business → Branding:* the eStore Factory logo, icon and colours.
   - *Settings → Payments → Statement descriptor:* `ESTOREFACTORY` (what appears on the bank statement).
   - These apply to every payment on the account, including existing SellerQI subscribers. If SellerQI's own subscribers must keep seeing "SellerQI", tell the team before changing them.

### 5.7 Amazon and Google consoles

Add these addresses. Keep the old ones until the move is finished.

| Where | Add |
|---|---|
| SP-API app (Seller Central developer console), OAuth redirect URIs | Add `https://dashboard.estorefactory.com/auth/callback`. Keep `https://members.sellerqi.com/auth/callback` next to it until the switch is tested. |
| Refunzo's SP-API app (the new set), OAuth redirect URIs | `https://dashboard.estorefactory.com/auth/callback` (SellerQI's new connections), and BidBison's own Seller Central return address (BidBison's new connections and reconnects use this app too). |
| Login with Amazon security profile (Ads), allowed return URLs | Add `https://dashboard.estorefactory.com/auth/callback`. Keep the old address next to it until the switch is tested. |
| Google Cloud console, authorised JavaScript origins | `https://access.estorefactory.com` and `https://dashboard.estorefactory.com` |


### 5.8 Netlify (the website, with the eStore Factory pages)

The pages are in the `estorefactory.com` repository, branch `feature/esf-one-backend`. Full steps: that repository's `docs/ESTOREFACTORY_DEPLOYMENT_GUIDE.md`. In short:
1. Test on a Netlify branch deploy of `feature/esf-one-backend` first (the pages show, but the backend only accepts calls from `ESF_PAGES_ORIGIN`, so sign-in works only on `access` or locally).
2. Leave the build settings empty: `netlify.toml` publishes the repository root with no build step.
3. The Netlify site already on `access.estorefactory.com` deploys the `estorefactory.com` repository. Point it at the branch `feature/esf-one-backend` (or merge that branch into the one it deploys), keep HTTPS on, and set the environment variable `ESF_NOINDEX=true` while the site is not final, so search engines list nothing.
4. The pages call SellerQI's backend at `https://dashboard.estorefactory.com`. That address is in the website's `assets/js/config.js` (`apiBase`) and in the `connect-src` of each app folder's policy in `_headers`. Change both if it ever moves.
5. Nothing secret goes in Netlify.

What the Netlify files set up:
- `_headers`: a security policy **only on the app folders** (`/sign-in/*`, `/account/*` and so on): SellerQI's backend, Stripe's card form, Google Fonts and Google sign-in. The website's own pages keep their headers (they load Tag Manager and YouTube). The app's files are not cached for a year, so a release shows at once.
- `_redirects`: `/reset-password/<code>` is served by the reset page; `/docs/` and `/tests/` answer "not found".
- `netlify.toml`: deploy previews and branch deploys get a `robots.txt` that asks search engines to list nothing.

## 6. Deploy, step by step

1. **DNS.**
   - `access.estorefactory.com` → the Netlify site (already set up).
   - `dashboard.estorefactory.com` at the SellerQI server on EC2.
   - `advertising.estorefactory.com` and `refunzo.estorefactory.com` at BidBison and Refunzo.
   - Keep `members.sellerqi.com` pointing at the SellerQI server too.
2. **HTTPS certificates** for all four names.
3. **Amazon, Google and Stripe** from 5.6 and 5.7.
4. **Deploy BidBison and Refunzo** from their branches with the settings from 5.4 and 5.5.
5. **Deploy SellerQI** from `feature/esf-one-backend` with the settings from 5.2 and 5.3:
   - build the React app with the new `VITE_` settings;
   - Nothing new for nginx: everything eStore Factory uses is under `/app`, which already reaches the Node backend.
   - mark the existing Seller Central connections as old: `node server/scripts/migrations/markSpApiCredentialsOld.js --apply` (run it without `--apply` first to see the counts);
   - restart the backend. Its log should say `[Platform] worker started`. The new collections' indexes are made by themselves on startup, like every other SellerQI collection.
   - Open `https://dashboard.estorefactory.com/app/platform/.well-known/jwks.json`. It should list one key (`"kid"` is your `JWT_SIGNING_KID`). An empty list means the signing keys are missing.
6. **Deploy the pages on Netlify** (5.8).
7. **Open `https://access.estorefactory.com/sign-in/`.** The sign-in page shows. Open the browser's developer tools on the Console tab: there should be no red "blocked by Content Security Policy" or CORS messages.
8. **Turn on the old-address redirect** last: set `ESF_LEGACY_DASHBOARD_HOSTS=members.sellerqi.com` and restart.

## 7. Check that it works

Use a test account, and Stripe test cards if you are on test keys.

1. **New person:** sign up on `access.estorefactory.com`, type the code, pick marketplaces, connect Seller Central and Ads, choose the profile. After each Amazon approval you come back to the eStore Factory pages (connect accounts after Seller Central, the profile page after Ads). **No card is asked for.**
2. **Services page:** shows the analysis, with "Open my dashboard" locked. When the first analysis finishes (or you set `FirstAnalysisDone: true` on the test user), it unlocks within 15 minutes, or at once if you come back to the tab.
3. **Dashboard:** click "Open my dashboard". You land in SellerQI, already signed in.
4. **Sign out** in the dashboard. You land on the eStore Factory sign-in page, and BidBison and Refunzo are signed out too.
5. **Existing SellerQI customer:** sign in on `access.estorefactory.com` with their old password. They land in their dashboard with their data.
5a. **Admin:** sign in on the same page with the super admin's credentials. You land on `access.estorefactory.com/admin/`. "Admin dashboard" opens Manage accounts; "Our clients" opens the portal with every client and the Team members page. Each has a link to the other. Sign out: you are back on the sign-in page.
5b. **Account manager:** sign in on the same page with a staff account that has assigned clients. You land in the portal and see only those clients. A staff account without a password: "Email me a sign-in link", then open the link.
6. **BidBison:** pick a plan. A card is asked for, then the 14-day trial starts, and "Open BidBison" opens it signed in.
7. **Refunzo:** click "Start with Refunzo". A card is asked for, then Refunzo opens signed in.
8. **Fix it:** in the dashboard's Tasks page, buy a package with a Stripe test card. Stripe's payment page says eStore Factory, and the purchase appears on the `access.estorefactory.com` billing page, with a downloadable eStore Factory invoice.
9. **Billing page:** after steps 6 to 8, `access.estorefactory.com/account/` lists the BidBison trial, Refunzo, the Fix it package, the saved card and the invoices.
10. **Search engines:** `https://access.estorefactory.com/robots.txt` says `Disallow: /` (the test site is not listed). View the source of a private page (for example the services page): it has `noindex`. 
11. **Reconnect inside the dashboard:** on the dashboard's connect screen (and once as an agency owner, for a client), connect Seller Central and Ads again. You come back to the same screen, then the profile page. Refreshing after that does not show an error.
12. **Old address:** `https://members.sellerqi.com/seller-central-checker/tasks` goes to the same page on `dashboard.estorefactory.com`.
13. **Logs:** no repeating `[Platform]` errors (the queues are `esf-app-sync`, `esf-outbox-dispatch` and `esf-refunzo-commission`).

## 8. Move BidBison's customers to the one sign-in (once, before closing the door)

BidBison's sign-in sends everyone to `access.estorefactory.com`, which only knows SellerQI accounts. This one-time script gives every BidBison customer (sellers and the agency; not the agency's clients) a SellerQI account with the **same password**, linked to their BidBison account. Nobody is emailed. People who pay BidBison directly keep paying it there; the services page shows their plan as "Billed by BidBison" and Open tool works.

Needs the BidBison code with `/internal/v1/accounts/export`, `/accounts/link` and `/accounts/connections` deployed first.

Add to SellerQI's `.env` before anyone turns the dashboard on (BidBison's own SP-API app, the same values as BidBison's `LWA_CLIENT_ID` / `LWA_CLIENT_SECRET` / `LWA_APPLICATION_ID`):

```
BIDBISON_SPAPI_CLIENT_ID=
BIDBISON_SPAPI_CLIENT_SECRET=
BIDBISON_SPAPI_APPLICATION_ID=
```

1. Preview on the SellerQI server (writes nothing, lists emails only):
   `cd ~/SellerQI && node server/scripts/migrations/linkBidBisonAccounts.js`
2. Check the lists: new accounts, linked to an existing SellerQI account, staff skipped, clashes, still paying BidBison.
3. Apply: `node server/scripts/migrations/linkBidBisonAccounts.js --apply`. Safe to run again. With `--apply` it also copies each moved person's Amazon connections (Seller Central and Ads) from BidBison and lists: copied, nothing to copy, already connected in SellerQI, not copied (run it again for those).

After it, a moved customer signs in on `access.estorefactory.com` with their BidBison password and lands on the services page. **SellerQI fetches nothing for them on its own.** The page asks "Want your eStore Factory dashboard too?":
- **Yes** (`POST /app/apps/dashboard-access/accept`): their BidBison connection is used here (no reconnecting), the first audit starts, and "Open my dashboard" unlocks when it lands.
- No answer: nothing happens; their tools keep working.
- People with nothing to copy (or a connection that could not be used) are asked to connect Amazon instead.

Copied Seller Central tokens are marked `bidbison` (made with BidBison's own app), so SellerQI refreshes them with `BIDBISON_SPAPI_*`. They are not sent to Refunzo, which does not hold that app: Refunzo asks those people to connect Seller Central itself.

### 8b. Move Refunzo's customers to the one sign-in (once, before closing the door)

The same for Refunzo: every active Refunzo customer gets a SellerQI account with the **same password**, linked to their Refunzo account. Nobody is emailed.

Needs the Refunzo code with `/internal/v1/accounts/export`, `/accounts/link` and `/accounts/connections` deployed first, its migration `010_sf_linked_at.sql` run, and `APP_REFUNZO_INTERNAL_URL` set in SellerQI.

No password step is needed in Refunzo: for anyone who still has only Refunzo's old encrypted password, the export makes a new-style hash in memory. Refunzo's own rows are not changed.

1. Preview on the SellerQI server (writes nothing, lists emails only):
   `cd ~/SellerQI && node server/scripts/migrations/linkRefunzoAccounts.js`
2. Check the lists: new accounts, linked to an existing SellerQI account, staff skipped, clashes, password not readable.
3. Apply: `node server/scripts/migrations/linkRefunzoAccounts.js --apply`. Safe to run again. It also copies each person's Seller Central connections for the dashboard offer, unless they already have one (moved from BidBison, with Ads too: that one is kept).

After it:
- A moved customer signs in on `access.estorefactory.com` with their Refunzo password (it is saved in SellerQI's own format at the first sign-in) and Open tool works at once.
- **Billing moves to eStore Factory.** Refunzo sends commission only for reports made after the move; eStore Factory charges it to the card saved on eStore Factory. Until they save one, the month's invoice waits (status `awaiting_card`): it is not a failure and Refunzo is not paused. The account page asks for a card, and Refunzo asks once on the next open. Saving the card makes the waiting invoices due at once.
- The services page asks "Want your eStore Factory dashboard too?", the same as for BidBison. Refunzo has no Ads, so the dashboard asks them to connect Ads.

## 9. Close the door (only after sections 7 and 8 are all good)

When you set `ESF_SELF_SERVE_CLOSED=true` in SellerQI, BidBison and Refunzo, new sign-ups and new purchases inside those apps are refused and people are sent to `access.estorefactory.com`. People who already pay an app directly keep their renewals, cancellations and card updates.

To open it again, set it back to `false` and restart. No code change is needed.

## 10. If something goes wrong

| What you see | Likely cause | Fix |
|---|---|---|
| The pages say they cannot reach the server, and the browser console shows a CORS error | `ESF_PAGES_ORIGIN` is not exactly `https://access.estorefactory.com` | Fix it and restart the backend. |
| The browser console says "blocked by Content Security Policy" | An address the pages need is missing in the policy in the website's `_headers` | Add it to the right part of every app folder's policy and redeploy on Netlify. |

| Sign-in works but the dashboard asks to sign in again | `COOKIE_DOMAIN` is not `.estorefactory.com`, the dashboard is not on `dashboard.estorefactory.com`, or the React build has no `VITE_ESF_URL` | Fix the setting or the address. |
| Signing in works for the dashboard, but BidBison and Refunzo say you are signed out | The signing keys are missing (the JWKS address in section 6 shows no key) | Set them (5.1) and restart. |
| Amazon says the redirect address is not allowed | `SPAPI_REDIRECT_URI` or `AMAZON_REDIRECT_URI` was changed and no longer matches the address registered with Amazon | Register `https://dashboard.estorefactory.com/auth/callback` at Amazon (section 5.7), or set both back to the address that is registered, and restart. |
| After approving on Amazon, the seller lands on "page not found" | `/auth/callback` is not reaching the SellerQI server (5.3) | Point that address at the server. |
| After approving on Amazon, the page says to "sign in with the account that started the Amazon connection" | The seller is signed out on `dashboard.estorefactory.com` (`COOKIE_DOMAIN`), or `members.sellerqi.com` is not in `ESF_LEGACY_DASHBOARD_HOSTS`, so the callback ran on the old address without the cookies | Fix the setting; the seller connects again. |
| "Open BidBison" or "Open Refunzo" is refused | `APP_<APP>_SHARED_LOGIN` is not `true` | Set it and restart. |
| "Open app" keeps saying "setting up your account" | Updates to that app are not getting through | Check `APP_<APP>_INTERNAL_URL`, the app's `ESF_BASE_URL`, and the `[Platform]` lines in the log. If the app refused the account, the next "Open" asks again, up to 5 times; after that the page says to contact support. |
| New BidBison plans are refused: "could not check your BidBison account" | BidBison is not deployed from its branch, or `APP_BIDBISON_INTERNAL_URL` is wrong | Deploy it, fix the address. |
| A BidBison plan or saved card never shows up on the billing page | SellerQI's Stripe webhook is missing an event from 5.6 (often `setup_intent.succeeded` or `customer.subscription.*`) | Add the events to the webhook. The pages also re-read Stripe when they load, so a refresh usually shows it. |
| "Saving a card is not available right now" | `STRIPE_PUBLISHABLE_KEY` is not set on the server | Set it to the same Stripe account's publishable key and restart. |
| Refunzo commission is never billed | Refunzo's `ESF_CLIENT_ID`/`ESF_CLIENT_SECRET` are missing or from the old server | Make new ones (5.5). |

## 11. Checklist

- [ ] SellerQI database backup taken
- [ ] DNS for `access.` (Netlify), `dashboard.` (EC2), `bidbison.`, `refunzo.estorefactory.com`, with HTTPS
- [ ] Signing keys made (or the old ones reused), private key stored safely
- [ ] SellerQI server settings from 5.2
- [ ] SellerQI React build settings from 5.3
- [ ] BidBison settings from 5.4
- [ ] Refunzo client made and settings from 5.5
- [ ] Stripe: SellerQI's webhook has every event from 5.6, `STRIPE_PUBLISHABLE_KEY` set, BidBison prices made, Fix it products renamed, account name and logo set
- [ ] Google addresses added; `https://dashboard.estorefactory.com/auth/callback` added at Amazon (SP-API and Ads) and set in `SPAPI_REDIRECT_URI` and `AMAZON_REDIRECT_URI`; `members.sellerqi.com` still points at the server and is in `ESF_LEGACY_DASHBOARD_HOSTS`
- [ ] BidBison and Refunzo deployed from `feature/esf-platform-integration`
- [ ] SellerQI deployed from `feature/esf-one-backend`, log says "[Platform] worker started", the JWKS address lists the key
- [ ] Website deployed on Netlify from estorefactory.com `feature/esf-one-backend`, no CSP or CORS errors in the console
- [ ] All checks in section 7 pass
- [ ] Old-address redirect turned on
- [ ] BidBison customers moved (section 8) and Refunzo customers moved (section 8b)
- [ ] (Later) `ESF_SELF_SERVE_CLOSED=true` in all three apps
- [ ] (After everything is proven) branches reviewed and merged into `main`
