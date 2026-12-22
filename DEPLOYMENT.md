# Manas Hostel Portal (Mess Feedback + Canteen Ordering + Room Cleaning + Pantry Booking): Production Deployment & Operations Guide

> Covers v1.0 (Mess Feedback), v2.0 (Canteen Ordering), v3.0 (Room Cleaning) and v4.0 (Pantry Booking). For a **fresh** deployment follow §3 to §4. To **upgrade an existing v1.0 deployment to v2.0**, follow §6. To **upgrade an existing v2.0 deployment to v3.0**, follow §7. To **upgrade an existing v3.0 deployment to v4.0**, follow §8.

## 1. System Architecture Overview

The **Manas Hostel Portal** (Mess Feedback + Canteen Ordering + Room Cleaning + Pantry Booking) is engineered for high performance, zero-cost serverless hosting, and resilience:
- **Frontend & Server Actions**: Next.js 15 (App Router, React 19, TypeScript) hosted on **Vercel Hobby Tier** (Zero Cost).
- **Database**: Serverless PostgreSQL hosted on **Neon Free Tier** (Zero Redis, Zero Paid Addons).
- **Design System**: Sticker (see `DESIGN.md`): tokenised palette and radii in `src/app/globals.css`, system faces only, critical payload < 50 KB.
- **Document Engine**: Pure JavaScript in-process generation using SheetJS (`xlsx`), PDFKit (`pdfkit`), and pure vector SVG (`qrcode`) with zero headless Chromium dependencies.
- **Timezone**: Strict `Asia/Kolkata` (IST) clock engine with midnight boundary calculations and query-time archival rollover.

---

## 2. Prerequisites

1. **GitHub Account**: Repository hosting the project codebase.
2. **Neon Account**: Free serverless Postgres account at [neon.tech](https://neon.tech).
3. **Vercel Account**: Free Hobby tier account at [vercel.com](https://vercel.com).
4. **Node.js**: v20 or higher installed locally.

---

## 3. Step-by-Step Setup Guide

### Step 1: Provision Neon Serverless Postgres

1. Sign in to [neon.tech](https://neon.tech) and create a new project:
   - **Project Name**: `manas-mess-complaints`
   - **Region**: `AWS / ap-southeast-1 (Singapore)` or closest to India.
   - **Database Name**: `neondb`
2. In the Neon Dashboard, copy the **Pooled connection string**.
   It looks like:
   ```text
   postgresql://[user]:[password]@ep-[id]-pooler.[region].aws.neon.tech/neondb?sslmode=require
   ```
3. Set this URL locally in `.env.local` to execute database migrations.

### Step 2: Run Drizzle Migrations

Apply the committed migrations to create all 23 tables:
- v1.0 (9): `students`, `complaints`, `smc_users`, `admins`, `gala_dates`, `login_attempts`, `submission_log`, `lockouts`, `audit_log`
- v2.0 canteen (5): `canteen_users`, `menu_items`, `canteen_settings`, `canteen_orders`, `canteen_order_items` (plus the `students.phone` column)
- v3.0 cleaning (6): `cleaner_users`, `cleaning_settings`, `cleaning_slot_blocks`, `cleaning_requests`, `cleaning_request_events`, `notifications`
- v4.0 pantry (3): `pantry_bookings`, `pantry_settings`, `pantry_availability_events` (plus the nullable `notifications.pantry_booking_id` column)

With `DATABASE_URL` in `.env.local` pointing at the production database, run from your own machine:

```bash
npm run db:migrate
```

`npm run db:migrate` (`drizzle-kit migrate`) applies every pending migration in `drizzle/` in journal order (`drizzle/meta/_journal.json`) and records it, so re-running it is safe:

| Migration | Adds |
|---|---|
| `0000_lazy_blob` | v1.0 base schema (9 tables) |
| `0001_petite_nightshade` | Canteen tables + `students.phone` |
| `0002_pretty_pride` | `menu_items.half_price` (optional half-portion price) |
| `0003_faulty_makkari` | `canteen_order_items.portion` (`half` / `full`, default `full`) |
| `0004_cleaning_v3` | Room cleaning tables (cleaner accounts, settings, disabled slots, requests, status events, notifications), including the partial unique indexes that allow one room per slot and one open request per room |
| `0005_pantry_v4` | Pantry booking tables (bookings, the settings row, availability history), the partial unique index that allows one active booking, and the additive notifications change (nullable `request_id`, new `pantry_booking_id`); seeds the settings row as enabled |

Migrations are run manually by an operator; the Vercel build does **not** run them.

> `npm run db:generate` is a **developer** command: it writes a new migration SQL file after someone edits `src/db/schema.ts`, and that file is reviewed and committed. It is **never** part of a deploy.

> ⚠ **Never run `npm run db:seed` against production.** The seed (`src/db/seed.ts`) inserts sample students, an SMC account with a known hard-coded password, and a sample canteen staff account whose password is a known development default (or `CANTEEN_SEED_PASSWORD` if set). It is for local development databases only. Production accounts are created through the admin panel (§4).

### Step 3: Configure Environment Variables

Generate a strong 256-bit cryptographic secret for JWT session signing:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Prepare the following production environment variables:

| Variable | Description | Example / Format |
|---|---|---|
| `DATABASE_URL` | Neon Postgres pooled connection string | `postgresql://user:pass@ep-xxx-pooler...neon.tech/neondb?sslmode=require` |
| `JWT_SECRET` | 64-char hex string for Jose JWT signing | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `SUPER_ADMIN_USERNAME` | Super Admin initial login username | `admin` |
| `SUPER_ADMIN_PASSWORD` | Super Admin initial login password (min 8 chars) | `SuperSecretPassword2026!` |
| `NEXT_PUBLIC_APP_URL` | Canonical production URL (for QR code encoding) | `https://manas-mess.vercel.app` |
| `NEXT_PUBLIC_SITE_URL` | Canonical production URL | `https://manas-mess.vercel.app` |
| `NODE_ENV` | Environment mode | `production` |

These are the **7** production variables. v2.0 adds no new production variable. `CANTEEN_SEED_PASSWORD` (listed in `.env.example`) is **dev-only**: it is read only by `npm run db:seed` and is **not** a Vercel variable — never set it in production.

### Step 4: Deploy to Vercel

1. In the [Vercel Dashboard](https://vercel.com), click **Add New** → **Project**.
2. Select your GitHub repository (`Manas/SMC_Complaint`).
3. In **Build and Output Settings**:
   - **Framework Preset**: Next.js
   - **Build Command**: `npm run build`
   - **Install Command**: `npm install`
4. In **Environment Variables**, add the 7 keys listed above.
5. Click **Deploy**.
   Vercel will compile the application, trace dependencies, and deploy to their global Edge network.

---

## 4. Post-Deployment Administration & Onboarding

### 1. Super Admin Bootstrap
- Navigate to `https://your-domain.vercel.app/admin/login`.
- Enter the `SUPER_ADMIN_USERNAME` and `SUPER_ADMIN_PASSWORD` configured in your environment variables.
- On first login, the application automatically bootstraps the super admin record in Postgres, hashes the password via bcrypt, logs the action to `audit_log`, and issues a signed session cookie.

### 2. Bulk Upload Student Resident Roster
- Go to `/admin/roster`.
- Upload the hostel resident list as `.csv` or `.xlsx` (Columns: `Roll Number`, `Name`, `Block` [A-D], `Room Number`, `Course`, `Year of Joining`).
- Review the preview table and delta calculation (`toInsert`, `toUpdate`, `toDeactivate`).
- Click **COMMIT ROSTER CHANGES** to atomize upserts into Postgres.

### 3. Provision SMC Accounts
- Go to `/admin/smc`.
- Click **+ NEW SMC ACCOUNT**.
- Enter the student's Roll Number.
- The system generates a secure 10-character plaintext password displayed in a one-time copy modal.
- Store or deliver the password to the SMC representative.

### 4. Schedule Gala Dinners
- Go to `/admin/gala`.
- Add dates for upcoming hostel festivals or feasts (`YYYY-MM-DD`).
- On these dates, the portal automatically activates the special Gala Dinner meal slot, substituting it for Dinner in the UI and server validation.

### 5. Generate Printable Table Standees
- Go to `/admin/qr`.
- (Optional) Enter a table number (e.g. `12`) or leave blank for a generic standee.
- Click **PRINT QR STANDEE**.
- The page renders a high-contrast A4 card with centered SVG vector QR code. Print and place on dining tables.

### 6. Canteen Ordering (v2.0)
- Create canteen staff accounts, add the menu and toggle the canteen Open at `/admin/canteen`. The full steps are in §6.5 below.

### 7. Room Cleaning (v3.0)
- Check the cleaning schedule, create cleaner accounts at `/admin/cleaning` and have each cleaner install the cleaner app. The full steps are in §7.5–§7.7 below.

### 8. Pantry Booking (v4.0)
- Nothing to set up. Booking starts enabled, because the migration seeds the settings row. The SMC and admins manage the pantry at `/smc/pantry` and `/admin/pantry`. The full steps are in §8 below.

---

## 5. Operations & Maintenance

### Complaint Archival Rollover
- **Zero Cron Overhead**: Archival is evaluated dynamically at query time (`getActiveFeedCutoffDate`).
- Complaints from month $M$ stay in the active feed (`/smc/complaints`) until the end of the 7th day of month $M+1$ (23:59:59 IST).
- On the 8th day at 00:00 IST, complaints automatically transfer into `/smc/archive` under their corresponding Month-Year category.

### Backups and Regulatory Compliance
- At any time, administrators can navigate to `/admin/export` and download complete, unpaginated system backups in `.xlsx` and `.pdf` formats:
  - Complete Complaints Archive
  - Hostel Student Roster
  - Administrative Audit Trail
  - Security & Authentication Logs

### Moderation & Lockouts
- Abusive or invalid complaints can be soft-deleted with mandatory justification at `/admin/complaints`.
- Students or IPs locked out due to failed attempts can be inspected and cleared instantly at `/admin/logs`.

### Room Cleaning Expiry
- There is no scheduled job for room cleaning: unfinished bookings are expired by a lazy sweep the next time any cleaning page or action runs (§7.9).

### Pantry bookings never end on their own
- There is no cron and no auto-end for pantry bookings. A forgotten booking stays active until the SMC or an admin closes it (§8.5).

---

## 6. Upgrading an existing v1.0 deployment to v2.0 (Canteen Ordering)

v2.0 adds canteen ordering next to the existing mess feedback module. Every v2.0 schema change is **additive** (new tables, plus new columns that are nullable or have a default); no v1.0 data is changed.

### 6.1 Back up first
- Create a **Neon branch** of the production database (Neon Dashboard → Branches → Create branch) as a point-in-time copy, and/or
- Download full backups from `/admin/export` (complaints, roster, audit trail, security logs).

### 6.2 Apply the migrations
1. On your own machine, set `DATABASE_URL` in `.env.local` to the **production** pooled connection string (never commit it).
2. Run:
   ```bash
   npm run db:migrate
   ```
   It applies the pending migrations in journal order and records each one:
   - `0001_petite_nightshade` — creates `canteen_users`, `menu_items`, `canteen_settings`, `canteen_orders` and `canteen_order_items` (with their indexes and foreign keys) and adds the nullable `students.phone`.
   - `0002_pretty_pride` — adds the nullable `menu_items.half_price`.
   - `0003_faulty_makkari` — adds `canteen_order_items.portion` (default `full`).

   All are additive. Migrations that are already recorded (including `0000_lazy_blob`) are skipped, so re-running `npm run db:migrate` is safe.

   A v1.0 deployment upgrading straight to v3.0 follows this section and then §7. A single `npm run db:migrate` applies both the v2.0 and the v3.0 migrations; deploy the v3.0 build only after it has run.
3. Do **not** run `npm run db:generate` (developer-only), and **never run `npm run db:seed` against production**.
4. Point `.env.local` back at your development database.

### 6.3 Deploy
- Deploy the v2.0 build on Vercel (push to the production branch or redeploy). No new environment variable is required, and `CANTEEN_SEED_PASSWORD` must **not** be added to Vercel.

### 6.4 Verify v1.0 still works (smoke test)
1. Boarder login with a roster roll number → the home **chooser** at `/` (Mess Feedback / Canteen Ordering).
2. Choose Mess Feedback → submit a complaint at `/feedback`.
3. SMC login → the complaint appears in the `/smc/complaints` feed.
4. Admin login → the `/admin` dashboard loads.

### 6.5 Onboard the canteen
1. **Staff accounts**: an admin creates each account at `/admin/canteen` (a username plus a generated password that is shown **once**; copy it and hand it over). Passwords can be reset and accounts deactivated there. There is no self-registration.
2. **Menu**: add items at `/admin/canteen` (admins) or `/canteen/menu` (staff): name, category, full price and an optional half price (it must be less than the full price). Items can be marked out of stock or hidden.
3. **Open the canteen**: the canteen stays **Closed until** someone toggles it Open (on `/canteen/desk` or `/admin/canteen`). A missing `canteen_settings` row counts as Closed. While Closed, students can browse the menu at `/canteen` but cannot order.

### 6.6 Using the desk
- Staff log in at `/canteen/login` and work from `/canteen/desk`; past orders are at `/canteen/history` and the menu at `/canteen/menu`.
- The desk refreshes about every **15 seconds** while the tab is visible and highlights new orders.
- Click **ENABLE SOUND** to hear the new-order beep. Browsers block audio until a click, so click it **again after every full page reload**.
- Orders are **Pay on Delivery** only. There is no SMS or notification; staff verify an order by tapping **Call customer** before accepting it.
- The queue shows the oldest **200** open orders; if more are waiting, the desk shows a notice. Work through the queue to see the rest.
- Order flow: Placed → Accepted → Delivered. Staff can Reject with a reason; students can Cancel only while the order is Placed.

### 6.7 Security, concurrency and known limits
- **Role-checked sessions**: every session getter now verifies the role inside the signed token. Existing sessions keep working and **no one needs to log in again**; a cookie carrying another role's token (for example a boarder token placed in the admin cookie) is rejected.
- **Order placement race**: open/closed, in-stock and not-hidden are re-checked inside the same insert statement that creates the order, so an order cannot slip in after the canteen closes or an item goes out of stock or is hidden. A price edit at the same instant is accepted; the confirmed price is snapshotted on the order.
- **Known limits**:
  - A deactivated **admin**'s unexpired 24 h session keeps working until it expires (unchanged since v1.0).
  - Order numbers are the database id (`#id`); there is no separate order-number sequence.
  - There are no automatic anti-abuse limits on orders (by design); the canteen's verification call is the control.

### 6.8 Rollback
- The migrations are additive, so rolling back means redeploying the previous (v1.0) build on Vercel. The v1.0 code leaves the new tables and columns unused.
- **Do not drop** the canteen tables or columns; leave them in place for the next upgrade. If data itself must be restored, use the Neon branch from §6.1.

---

## 7. Upgrading an existing v2.0 deployment to v3.0 (Room Cleaning)

v3.0 adds room cleaning: boarders book a cleaning slot, cleaners work from their own app, and boarders or the SMC confirm the cleaning. The schema change is **additive** (six new tables, migration `0004_cleaning_v3`); no v1.0 or v2.0 data is changed. Upgrading from v1.0? Run §6 first (§6.2 explains that one migrate run covers both).

### 7.1 Back up first
- Create a **Neon branch** of the production database (Neon Dashboard → Branches → Create branch) as a point-in-time copy, and/or
- Download full backups from `/admin/export` (complaints, roster, audit trail, security logs).

### 7.2 Apply migration 0004 before deploying
1. On your own machine, set `DATABASE_URL` in `.env.local` to the **production** pooled connection string (never commit it).
2. Run:
   ```bash
   npm run db:migrate
   ```
   It applies `0004_cleaning_v3`, which creates `cleaner_users`, `cleaning_settings`, `cleaning_slot_blocks`, `cleaning_requests`, `cleaning_request_events` and `notifications` (with their indexes, CHECK constraints, foreign keys and the partial unique indexes for one room per slot and one open request per room). It is additive: no existing table is changed. Migrations that are already recorded are skipped, so re-running it is safe.
3. Do **not** run `npm run db:generate` (developer-only), and **never run `npm run db:seed` against production**.
4. Point `.env.local` back at your development database.

> ⚠ **Run the migration before deploying the v3.0 code.** If the v3.0 build goes live first, `/admin/cleaning` and `/cleaning` fail with Postgres error **42P01** (relation does not exist) until the migration has run.

### 7.3 Deploy
- Deploy the v3.0 build on Vercel (push to the production branch or redeploy). v3.0 adds **no new environment variables**; the 7 production variables from §3 Step 3 are unchanged.

### 7.4 Verify (smoke test)
1. v1.0 and v2.0 still work: boarder login → the home **chooser** at `/`; submit a complaint at `/feedback`; the canteen desk at `/canteen/desk` loads for canteen staff.
2. v3.0: the home chooser shows the **Room cleaning** tile, and it opens `/cleaning`. `/admin/cleaning` loads for an admin.

### 7.5 Schedule
- With no saved settings row, the defaults apply: **20-minute slots from 11:00 AM**, the cleaning day ends at **5:30 PM** (19 slots a day), **every day**, bookable for **today + 2 days**.
- An admin only needs to save the schedule to change it, at `/admin/cleaning/schedule`. Schedule changes never alter existing bookings.

### 7.6 Onboard cleaners and the SMC
1. **Cleaner accounts**: an admin creates each account at `/admin/cleaning` (a username, a **display name** (required), an optional phone, and a generated password that is shown **once**; copy it and hand it over). Passwords can be reset and accounts deactivated there. There is no self-registration, and `npm run db:seed` creates **no** cleaner account.
2. **SMC**: existing SMC accounts use `/smc/cleaning` to resolve cleanings that a boarder has not approved (mark Cleaned or Cancel). No new SMC setup is needed.

### 7.7 Install the cleaner app (PWA)
- The cleaner signs in at `/cleaner/login` on their phone, then installs the app from the browser menu (**Add to Home screen** or **Install app**).
- The cleaner app has its own manifest, `/manifest-cleaner.json` (scope and start URL `/cleaner`), separate from the boarder app, so it opens straight to the cleaner to-do list.

### 7.8 Service worker
- v3.0 moved the service worker cache to `smc-complaint-v7`. v4.0 moves it again, to `smc-complaint-v8` (§8.6). The pages `/cleaner`, `/cleaning`, `/smc/cleaning` and `/admin/cleaning` are **never cached**, because they show phone numbers and approval IPs.
- After deploying, reload the site twice (or unregister the old worker in DevTools → Application → Service workers) so the browser drops the v6 cache.

### 7.9 How expiry works
- There is **no cron** and no scheduled job. A Booked or Active request that is not marked Done by the day end (5:30 PM by default) is expired by a lazy sweep the next time any cleaning page or action runs.
- An expired request starts **no cooldown**; the 14-day cooldown counts only from a cleaning marked Done.

### 7.10 Security, concurrency and known limits
- **Guarded SQL**: every booking and status rule is enforced inside a single guarded SQL statement, backed by partial unique indexes (one room per slot, one open request per room).
- **Races**: the five races (two rooms on one slot, roommates booking at once, cancel vs activate, double approval, disable slot vs book) are proven on a local PostgreSQL 17 harness with real concurrent connections.
- **Known limits**:
  - (a) The neon-http driver path for a lost booking race (unique violation `23505` mapped to "slot taken" or "room already has a booking", through `db.batch`) is proven only on local PostgreSQL, not live on Neon. If the mapping ever fails, the boarder sees a generic failure message, but the database index still prevents the double booking.
  - (b) Opening a notifications page marks its rows read, so a cross-site link to that page could mark them read (the session cookie is SameSite=Lax). Low impact.
  - (c) If **Also close this slot** loses a race to a boarder cancel, the slot may still close while the cleaner sees a refusal. Re-open it at `/cleaner/slots`.
  - (d) A boarder's notifications cover only their current room.
  - (e) A deactivated **admin**'s unexpired 24 h session can still view the `/admin/cleaning` pages (phones, approval IPs) until it expires. The schedule write re-checks the admin account and refuses.
  - (f) Notifications are in-app only: no SMS, push or email.

### 7.11 Rollback
- The migration is additive, so rolling back means redeploying the previous (v2.0) build on Vercel. The v2.0 code leaves the cleaning tables unused.
- **Do not drop** the cleaning tables; leave them in place for the next upgrade. If data itself must be restored, use the Neon branch from §7.1.

---

## 8. Upgrading an existing v3.0 deployment to v4.0 (Pantry Booking)

v4.0 adds pantry booking: a boarder books the hostel pantry, ends the booking when done, and the SMC or an admin can close a forgotten booking or disable booking for a while. The schema change is **additive** (migration `0005_pantry_v4`): three new tables and an additive change to `notifications`. No v1.0, v2.0 or v3.0 data is changed. Upgrading from an older version? Run §6 and §7 first. One migrate run covers all of them.

### 8.1 Back up first
- Create a **Neon branch** of the production database (Neon Dashboard → Branches → Create branch) as a point-in-time copy, and/or
- Download full backups from `/admin/export` (complaints, roster, audit trail, security logs).

### 8.2 Apply migration 0005 before deploying
1. On your own machine, set `DATABASE_URL` in `.env.local` to the **production** pooled connection string (never commit it).
2. Run:
   ```bash
   npm run db:migrate
   ```
   It applies `0005_pantry_v4`, which creates `pantry_bookings` (with the partial unique index `pantry_bookings_one_active_uq`, which allows one active booking), `pantry_settings` (seeded with one row, booking enabled) and `pantry_availability_events`. It also makes `notifications.request_id` nullable, adds `notifications.pantry_booking_id`, and adds a CHECK that each notification links to exactly one of the two. It is additive. Migrations that are already recorded are skipped, so re-running it is safe.

   As of 2026-12-22, `0005_pantry_v4` is already applied to the production Neon database, so `npm run db:migrate` reports nothing to apply there. Running it again before deploying is safe and confirms it.
3. Do **not** run `npm run db:generate` (developer-only), and **never run `npm run db:seed` against production**.
4. Point `.env.local` back at your development database.

> ⚠ **Run the migration before deploying the v4.0 code.** If the v4.0 build goes live first, `/pantry`, `/smc/pantry` and `/admin/pantry` fail with Postgres error **42P01** (relation does not exist) until the migration has run.

### 8.3 Deploy
- Deploy the v4.0 build on Vercel (push to the production branch or redeploy). v4.0 adds **no new environment variables**. The 7 production variables from §3 Step 3 are unchanged.

### 8.4 Verify (smoke test)
1. v1.0 still works: boarder login opens the home **chooser** at `/`, and a complaint can be submitted at `/feedback`.
2. v2.0 still works: the canteen desk at `/canteen/desk` loads for canteen staff.
3. v3.0 still works: the **Room cleaning** tile opens `/cleaning`, and `/admin/cleaning` loads for an admin.
4. v4.0: the home chooser shows the **Pantry booking** tile, and `/pantry` shows **Available**. `/smc/pantry` loads for the SMC and `/admin/pantry` loads for an admin.

### 8.5 Operating the pantry
- **Close booking**: the SMC or an admin ends a boarder's active booking. The reason is optional, up to 200 characters. The close is audited, and the boarder gets an in-app notice on `/pantry`.
- **Disable booking**: stops new bookings. A reason is required. Disabling never ends an active booking: close it separately if needed.
- **Enable booking**: allows bookings again.
- **History**: bookings at `/smc/pantry/history` and `/admin/pantry/history`. Admins also see the availability history at `/admin/pantry/availability` and the pantry audit at `/admin/pantry/audit`.
- There is **no cron** and **no auto-end**. A booking stays active until the boarder ends it or the SMC or an admin closes it. The "Open over 3 h" tag on the staff pages is display only: it never ends a booking.

### 8.6 Service worker
- The service worker cache is `smc-complaint-v8`. The pages `/pantry`, `/smc/pantry` and `/admin/pantry` are **never cached**, because they show who holds the pantry. The v3.0 pages that were never cached stay that way.
- After deploying, reload the site twice (or unregister the old worker in DevTools → Application → Service workers) so the browser drops the v7 cache.

### 8.7 Security, concurrency and known limits
- **Guarded SQL**: every booking and availability change is one guarded SQL statement. The partial unique index `pantry_bookings_one_active_uq` allows only one active booking. Staff writes re-check, inside the same statement, that the SMC or admin account is still active.
- **Races**: the five races (two boarders booking at once, Disable vs Book, owner End vs staff Close, Book vs Close, two Disables or two Enables) are proven on a local PostgreSQL 17 harness with real concurrent connections (`tests/db/pantry.pgcheck.ts`).
- **Known limits**:
  - (a) Accepted residual risk: the neon-http driver path for a lost booking race (unique violation `23505` on `pantry_bookings_one_active_uq`, mapped to "Someone just booked the pantry.") and the partial unique index itself are proven only on local PostgreSQL, not live on Neon. If the mapping ever fails, the boarder sees a generic failure message, but the database index still prevents two active bookings.
  - (b) Older admin areas outside the pantry still do not re-check `admins.isActive`, so a deactivated admin's unexpired 24 h session keeps working there until it expires. The pantry pages and writes do re-check it.
  - (c) Opening `/pantry` marks the closure notices it shows as read (on a GET), and it shows at most 5 of them.
  - (d) Notifications are in-app only: no SMS, push or email, and no hostel-wide broadcast.
  - (e) The physical key register is not digitised, and there is no guard account.

### 8.8 Rollback
- The migration is additive, so rolling back means redeploying the previous (v3.0) build on Vercel. The v3.0 code leaves the pantry tables unused.
- The v3.0 notification readers inner-join `cleaning_requests`, so pantry notification rows are never listed or counted there. One side effect: opening `/cleaning/notifications` on v3.0 marks the boarder's unread notifications up to the newest one shown as read, and that can include older pantry notices.
- **Do not drop** the pantry tables or the new `notifications.pantry_booking_id` column, and leave `notifications.request_id` nullable. Keep them in place for the next upgrade. If data itself must be restored, use the Neon branch from §8.1.
