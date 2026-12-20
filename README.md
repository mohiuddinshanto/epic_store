# Store — single-app eCommerce (Next.js + Express + Prisma)

Storefront, admin panel and JSON API live in **one Node.js process** on **one
port**. There is no separate API URL, no CORS setup and no second hosting slot.

```
store-app/
├── server.js          single entry point: Express API + Next.js SSR
├── app/ components/ lib/   Next.js App Router storefront + admin
├── api/               Express 5 API (routes, Prisma access, mail, storage)
├── prisma/            schema + migrations
├── public/uploads/    uploaded product images (local storage provider)
├── dist/              compiled output of api/  (tsc, tsconfig.server.json)
└── .next/             Next.js build output
```

## Stack

| Layer     | Technology                                                        |
| --------- | ----------------------------------------------------------------- |
| Frontend  | Next.js 15 App Router, React 19, TypeScript, Tailwind v4, HeroUI  |
| Backend   | Express 5, Zod, bcryptjs, Multer, Nodemailer, AWS SDK (S3)         |
| Database  | Prisma 6 → MySQL                                                   |
| Auth      | Bearer session tokens stored in the database, role based            |
| Secrets   | AES-256-GCM for payment / SMTP / courier / AI credentials          |

## Customer account page

The `/account` sign-in and registration page uses a responsive customer portal
layout with clear tab states, readable form fields, visible keyboard focus, and
touch-friendly controls. Customers can toggle password visibility while signing
in or creating an account. Its styling is scoped to the sign-in experience so it
does not change the customer dashboard after login.

## Product catalog, categories and SEO

- A product can belong to multiple categories. Its primary category remains the
  default, while the additional category assignments also appear in category
  listings and storefront sections.
- Product slugs are generated from the product name and made unique. You can
  still edit a slug manually in the product form.
- Product pages get search metadata automatically: the product name and store
  name form the default title, and a cleaned excerpt of the product description
  forms the default description. Set a product's SEO title or description in the
  admin product form to override either default.
- Sale badges across the storefront show the calculated discount percentage;
  sale and original prices remain visible on the product card.

## Local development

1. Copy the env file and point `DATABASE_URL` at a MySQL server:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Install and prepare the database:

   ```powershell
   npm install
   npm run prisma:deploy   # apply migrations (use prisma:migrate in dev to create new ones)
   npm run demo:products   # optional local demo catalogue (localhost only)
   npm run demo:admin      # optional local admin account (localhost only)
   ```

3. Start everything on <http://localhost:3000>:

   ```powershell
   npm run dev
   ```

Demo products and the demo admin account are written only to the database
configured in your local `.env`; they are not files in the Git repository.
`LOCAL_DEMO_MODE=true` must be set, and both commands refuse production mode
and non-local database hosts. The demo admin credentials are printed by the
command; change the password before using the account beyond local testing.

   Editing a file under `api/` restarts the API; edits inside `app/`,
   `components/` or `lib/` hot-reload through Next.js. Only one process runs.

## Production build

```powershell
npm run build     # prisma generate + next build + tsc for the API
npm start         # node server.js, listens on $PORT (default 3000)
```

`npm start` fails fast with a clear message if `dist/server.js` is missing —
run `npm run build` first.

### Environment variables

| Variable            | Required | Purpose                                                            |
| ------------------- | -------- | ------------------------------------------------------------------ |
| `DATABASE_URL`      | yes      | MySQL connection string used by Prisma                              |
| `PORT`              | yes      | Port the single server binds to (Hostinger sets this for you)       |
| `APP_ENCRYPTION_KEY`| yes      | AES-256-GCM key (≥ 32 chars) for stored gateway credentials         |
| `SETTINGS_ENC_KEY` | yes      | Stable AES-256-GCM key (≥ 32 chars) for Meta/TikTok/GA tracking secrets |
| `FRONTEND_URL`      | no       | CORS allow-list; only needed if the API is hosted separately        |
| `INTERNAL_API_URL`  | no       | Absolute origin for server-side fetches; defaults to `127.0.0.1:$PORT` |
| `HOST`              | no       | Bind address, defaults to `0.0.0.0`                                 |

Generate an encryption key with `openssl rand -hex 32` (or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).

### সহজে সেটআপ: সার্ভার, Facebook/Meta Pixel ও TikTok Pixel

নিচের ধাপগুলো একবার production server-এ সম্পন্ন করুন। Hostinger-এ app-এর
**Node.js → Environment variables** অংশে মানগুলো যোগ করে app restart দিন।

#### ১. প্রয়োজনীয় environment variables যোগ করুন

```dotenv
DATABASE_URL=mysql://USER:PASSWORD@localhost:3306/DATABASE_NAME
FRONTEND_URL=https://yourstore.com
APP_ENCRYPTION_KEY=<নিজস্ব-গোপন-কমপক্ষে-৩২-অক্ষরের-key>
SETTINGS_ENC_KEY=<নিজস্ব-গোপন-কমপক্ষে-৩২-অক্ষরের-key>
```

`DATABASE_URL` হবে Hostinger-এর MySQL connection string এবং `FRONTEND_URL` হবে
আপনার live store-এর ঠিকানা। Hostinger সাধারণত `PORT` নিজে সেট করে; না করলে
`PORT=3000` দিন। `APP_ENCRYPTION_KEY` ও `SETTINGS_ENC_KEY`-এর জন্য আলাদা,
random key তৈরি করুন:

```bash
openssl rand -hex 32
```

প্রতিটি কমান্ড একবার চালিয়ে পাওয়া দুইটি আলাদা মান সংশ্লিষ্ট key-তে বসান।
Key-গুলো `.env`/Hostinger environment variables-এ রাখুন; GitHub-এ commit,
README-তে প্রকাশ বা কারও সঙ্গে শেয়ার করবেন না। `SETTINGS_ENC_KEY` সেট করে
tracking token সংরক্ষণের পর এটি বদলাবেন না—এই key দিয়ে Meta, TikTok ও GA4-এর
সংরক্ষিত secret খোলা হয়।

#### ২. Pixel-টি Admin থেকে কনফিগার করুন

Server restart-এর পর Admin-এ লগইন করে **Pixels & Chat → Tracking Pixels &
Integrations** খুলুন। Facebook/Meta ও TikTok-এর tab আলাদা; প্রতিটি platform-এর
নিজস্ব Pixel ID, API access token এবং browser/server event চালু করার switch আছে।

এক সময়ে শুধু একটি platform চালাতে চাইলে:

1. যে platform ব্যবহার করবেন তার tab-এ গিয়ে **Status** চালু করুন।
2. সেই platform-এর Pixel ID দিন। Browser Pixel event চাইলে **Fire Browser
   Events** চালু করুন; server Conversion API/Events API event চাইলে **Send
   Events Through Our Server** চালু করে API token দিন।
3. Save করুন। অন্য platform-এর tab-এ গিয়ে **Status** বন্ধ রেখে Save করুন।
4. Access token server-এ `SETTINGS_ENC_KEY` দিয়ে encrypted অবস্থায় database-এ
   থাকে; token environment variable-এ বসানোর দরকার নেই।

Meta-র জন্য Pixel ID ও Meta Conversion API access token, আর TikTok-এর জন্য
TikTok Pixel ID ও Events API access token সংশ্লিষ্ট platform-এর Events Manager
থেকে নিতে হবে। Token না দিলে server-side event পাঠানো যাবে না; কেবল browser
event চালু রাখলে browser Pixel ব্যবহার হবে। Test event যাচাই করতে platform-এর
Test Event Code দিয়ে Save করে ওই tab-এর **Send ... Test Event** বোতাম চাপুন,
তারপর সংশ্লিষ্ট Events Manager-এর test/debug events দেখুন। পরীক্ষা শেষে
Test Event Code মুছে Save করুন।

Meta এবং TikTok—দুটির Status একসঙ্গে চালু রাখলে দুটিতেই event পাঠানো হবে।
যদি পর্যায়ক্রমে একটি করে ব্যবহার করতে চান, আগেরটির Status বন্ধ করে Save করার
পর পরেরটির Status চালু করুন।

## Deploying to Hostinger

### 1. Create the Node.js application

hPanel → **Websites → Node.js → Create** and pick the domain you want to sell
on. Hostinger provisions a folder such as `~/node_app` with a `server.js`
startup file — that is exactly our entry point, so nothing else is needed.

Requirements: Node.js **22** (20 works), and the **Node.js** Web Application
feature (Business/Cloud plans).

### 2. Upload the code

Upload the whole `store-app/` directory (Git, SFTP or the hPanel file manager)
and **exclude** `node_modules`, `.next`, `dist`, `.env` and `*.log` — those are
produced on the server.

### 3. Create the database

hPanel → **Databases → MySQL Databases**, create a database and a user with
full privileges. Hostinger usually restricts connections to `localhost`, so
keep the host as `localhost` in the connection string.

### 4. Configure environment variables

Either add a `.env` file inside the app folder:

```dotenv
DATABASE_URL="mysql://USER:PASSWORD@localhost:3306/DATABASE_NAME"
PORT=3000
APP_ENCRYPTION_KEY=<64 hex characters>
SETTINGS_ENC_KEY=<64 hex characters>
FRONTEND_URL=https://yourstore.com
INTERNAL_API_URL=https://yourstore.com
```

or set them in hPanel → **Node.js app → Environment variables**. Set
`INTERNAL_API_URL` to the full public origin of this same store (no trailing
slash), for example `https://yourstore.com`. The server-rendered storefront uses
this URL to load public tracking settings. If it is missing on Hostinger, the
API can work when opened directly while the storefront page omits the Pixel
scripts. Restart the Node.js app after adding or changing environment variables.

### 5. Build and migrate

hPanel runs the **Build command** (`npm run build`) for you, so nothing else is
needed there. It performs, in order:

```bash
prisma generate && npm run migrate:deploy && next build && npm run build:api && npm run seed:store:prod:empty
```

| Step | Purpose |
| --- | --- |
| `prisma generate` | Regenerates the Prisma client |
| `npm run migrate:deploy` | Applies `prisma/migrations/*` and records them in `_prisma_migrations` |
| `next build` | Builds the storefront |
| `npm run build:api` | Compiles `api/**` into `dist/` (required by `server.js`) |
| `npm run seed:store:prod:empty` | Imports the storefront catalog, but only while the catalog is empty |

Running the build again is safe: migrations are skipped when already applied, and
the catalog import is skipped as soon as any product exists, so later admin edits
are never overwritten.

> **Why a custom migration runner?** Some shared hosts execute native binaries
> inside a `noexec` sandbox, which makes Prisma's own `prisma migrate deploy` fail
> with `EACCES` on the bundled `schema-engine`. `scripts/migrate-deploy.js` applies
> the exact same SQL through `mysql2`, which is pure JavaScript, and writes the
> same `_prisma_migrations` bookkeeping (SHA-256 checksums) so `prisma migrate
> status` still reports the database as up to date.

> **Writing migrations:** MySQL table names are case sensitive on Linux hosts, so
> always write them exactly as the `CREATE TABLE` statement spelled them
> (`` `Product` ``, `` `StoreConfig` ``, `` `Order` ``). Never `product` or
> `storeconfig`. The runner checks every table reference against the schema before
> it applies anything, so a mismatch fails the build with a clear message instead
> of a mid-migration error. Column, index and constraint names are not affected.

To rebuild by hand over SSH:

```bash
npm install
npm run deploy
```

### 6. Start the app

hPanel → **Node.js app → Restart**, and confirm the startup file is `server.js`.
Logs appear under the same screen.

The storefront, `/api/*`, `/uploads/*`, `/admin` and `/onboarding` are all
served from the same domain.

### If the host runs `next start` instead of `server.js`

Some hosts lock the startup file and always launch their own Next.js runner.
In that case no Express process exists and `/api/*` returns 404, which makes the
storefront render with empty categories.

`app/api/[...path]/route.ts` handles this: it imports the Express app from
`api/server.ts`, binds it to an ephemeral loopback port on first use, and
proxies each incoming request to it. Everything still lives in one process, so
`next start` alone is enough — no host configuration required.

The bridge is inert when `server.js` is the entry point, because Express claims
`/api/*` before Next.js sees the request. Both paths were verified to return
identical responses for JSON reads, authenticated requests and multipart
uploads.

## Local file storage vs S3

New installs have no storage provider configured. Open `/admin` →
**Storage** after onboarding and pick one:

- **Local** — files are written to `public/uploads/products` inside the app
  folder. Works if the app directory is writable; included in your uploads.
- **Hostinger Object Storage / S3** — files go to a bucket and are served from
  its public URL. Recommended once the store is live, and it survives app
  re-deploys.

SMTP, payment gateways (bKash, Nagad, SSLCommerz), courier (Steadfast) and AI
credentials are stored encrypted in the database from `/admin` → **Settings**;
they never belong in a frontend env file.

## Adding a new API route

Add it to `api/server.ts` under `/api/...`. Because the API app is mounted at
the root of `server.js`, the path is already the public path — the browser calls
`/api/your-route` on the same origin.
# Order alerts and Meta tracking setup

The admin order alert is a web push subscription per admin device. Set the same
VAPID keys on every production instance, deploy the new Prisma migration, then
open `/admin` on each phone and sign in. In the admin header, choose **Enable
order alerts** and allow notifications. For a home screen app, use the browser's
**Add to Home Screen / Install app** action first; iOS requires an installed web
app for push notifications (iOS/iPadOS 16.4 or later). The notification sound
and vibration follow the phone's notification settings. **Dashboard sound** is
an optional short tone when the admin page is open.

Generate VAPID keys once with `npx web-push generate-vapid-keys` and configure:

```env
VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:store@example.com
```

The installable app is named **YesFashion Admin** and opens `/admin`. In Chrome
or Edge, use the admin header's **Install app** button (or the browser install
icon). On iPhone/iPad, use Share → **Add to Home Screen**. The service worker is
scoped to `/admin`, handles push events only, and intentionally has no fetch or
Cache Storage handler; API, authentication, and admin pages are always fetched
from the network. The dashboard shows an offline banner and does not queue order
or payment updates. Pending-over-two-days and low-stock alerts are checked every
15 minutes; each alert is delivered once per admin user and order/product.

Push subscribe, unsubscribe, status, and test endpoints require an authenticated
admin/staff session. Subscriptions are stored with their owning user, and expired
push endpoints are deleted automatically. Push delivery requires HTTPS and a
browser/device that supports Web Push; local `localhost` is suitable for UI
checks, but a real subscription and delivery test must use a permitted browser
and a valid VAPID key pair.

Configure tracking IDs, scripts, access tokens, API secrets, and test event
codes from **Admin → Pixels & Chat → Tracking Pixels & Integrations**. Secret
values are encrypted in the database using `SETTINGS_ENC_KEY`; set a stable,
private key of at least 32 characters in the server environment. Browser and
server events share event IDs for provider deduplication. Use the provider test
event buttons in the admin settings to confirm delivery.

## Database backups

Set `BACKUP_DIR` to a persistent directory outside the deploy checkout (and outside publicly served folders). If `mysqldump` is not on `PATH`, set `MYSQLDUMP_PATH` to its executable. Run `npm run db:backup` manually or schedule it with the host's cron/task scheduler. The script uses `--single-transaction` and writes a timestamped SQL dump; it does not delete or alter database records. Restrict directory access and copy encrypted/offsite backups according to your retention policy. Periodically validate a backup by restoring it into an isolated staging database, never over production as a test.

The application does not schedule backups automatically. Configure the schedule and retention in your hosting environment.

Admin login attempts are limited to 10 per network and 5 per account in 15 minutes per Node process. A multi-instance deployment needs a shared rate-limit store such as Redis for cross-instance enforcement. Staff accounts require 12+ characters with upper/lowercase letters, a number, and a symbol. Two-factor authentication is not available in the current session schema; enabling it needs a second-factor enrollment/verification flow and recovery process before login sessions are issued.
