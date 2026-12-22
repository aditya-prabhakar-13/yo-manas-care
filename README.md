# 🏛️ Manas Hostel Mess Complaint Portal

[![Next.js](https://img.shields.io/badge/Next.js-15.0-black?style=flat&logo=next.js)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.0-black?style=flat&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-black?style=flat&logo=typescript)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/Neon-PostgreSQL-black?style=flat&logo=postgresql)](https://neon.tech/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle-ORM-black?style=flat)](https://orm.drizzle.team/)
[![Aesthetic](https://img.shields.io/badge/Design-1--Bit_Retro_Terminal-black?style=flat)](src/app/globals.css)
[![Infra Cost](https://img.shields.io/badge/Infra_Cost-$0.00_Zero_Recurring-black?style=flat)](#zero-cost-serverless-architecture)
[![License](https://img.shields.io/badge/License-MIT-black?style=flat)](LICENSE)

> **High-speed, zero-cost mess complaint, canteen ordering, room cleaning and pantry booking management portal engineered for Manas Hostel, Indian Institute of Technology (IIT) Guwahati.**  
> Built for instant dining-table QR code scanning by hostel boarders, active review and archival by the Services Managing Committee (SMC), and full administrative governance by Hostel Management. Since v3.0, boarders also book room cleaning slots that hostel cleaners work through in their own app, and since v4.0 they book the hostel pantry.

---

## 📑 Table of Contents

- [Overview & Problem Statement](#-overview--problem-statement)
- [Architectural Pillars](#-architectural-pillars)
- [System Architecture](#-system-architecture)
  - [High-Level Architecture Diagram](#high-level-architecture-diagram)
  - [Anti-Abuse & Rate Limiting State Machine](#anti-abuse--rate-limiting-state-machine)
  - [Query-Time Archival Rollover Lifecycle](#query-time-archival-rollover-lifecycle)
- [Complete Route Directory](#-complete-route-directory)
  - [1. Boarder Routes (Students)](#1-boarder-routes-students)
  - [2. SMC Routes (Mess Committee)](#2-smc-routes-mess-committee)
  - [3. Administration Routes (Hostel Authority)](#3-administration-routes-hostel-authority)
  - [3a. Canteen Staff Routes (v2.0)](#3a-canteen-staff-routes-v20)
  - [3b. Cleaner Routes (v3.0)](#3b-cleaner-routes-v30)
  - [4. Streaming Export API Routes](#4-streaming-export-api-routes)
- [Route-by-Route Deep Dive](#-route-by-route-deep-dive)
  - [Boarder Route Specifications](#boarder-route-specifications)
  - [SMC Route Specifications](#smc-route-specifications)
  - [Admin Route Specifications](#admin-route-specifications)
  - [Room Cleaning Route Specifications (v3.0)](#room-cleaning-route-specifications-v30)
  - [Pantry Booking Route Specifications (v4.0)](#pantry-booking-route-specifications-v40)
  - [API Export Specifications](#api-export-specifications)
- [Database Schema (23 PostgreSQL Tables)](#-database-schema-23-postgresql-tables)
  - [Entity Relationship Diagram](#entity-relationship-diagram)
  - [Schema Definitions & Snapshot Immutability](#schema-definitions--snapshot-immutability)
  - [v3.0 Room Cleaning Tables](#v30-room-cleaning-tables-6-new-20-total)
  - [v4.0 Pantry Booking Tables](#v40-pantry-booking-tables-3-new-23-total)
- [Security Architecture & Hardening](#-security-architecture--hardening)
- [Design System & Performance Budget](#-design-system--performance-budget)
- [Core Business Logic & Algorithms](#-core-business-logic--algorithms)
  - [4. Room Cleaning Rules (v3.0)](#4-room-cleaning-rules-v30)
  - [5. Pantry Booking Rules (v4.0)](#5-pantry-booking-rules-v40)
- [Repository Structure](#-repository-structure)
- [Environment Variables Reference](#-environment-variables-reference)
- [Local Setup & Development](#-local-setup--development)
- [Testing & Quality Assurance](#-testing--quality-assurance)
  - [Database Proof Harness (not part of npm test)](#database-proof-harness-not-part-of-npm-test)
- [Production Deployment Runbook](#-production-deployment-runbook)
- [Credits & License](#-credits--license)

---

## 🎯 Overview & Problem Statement

In large university residence halls like **Manas Hostel (IIT Guwahati)** housing 1,000+ residents across Blocks A, B, C, and D, mealtime catering feedback often suffers from severe operational bottlenecks:
- **Chaotic Feedback Loops**: Complaints scattered across informal WhatsApp groups or verbal arguments with mess staff leave no auditable paper trail.
- **Delayed Intervention**: Problems with uncooked food, foreign contaminants, or catering shortages are reported hours after a meal concludes, preventing timely inspection.
- **Spam & False Reporting**: Anonymized forms invite duplicate spam, while overly complex app logins deter genuine students eating at the tables.

### The Solution:
The **Manas Mess Complaint Portal** provides a frictionless table-side feedback pipeline:
1. **Boarders** scan an acrylic QR standee on their dining table, log in frictionlessly using their Block, Room, and Roll number, and submit verified complaints in under 15 seconds.
2. **SMC Representatives** inspect an active, Reddit-style complaint feed filtered by meal in real time during dining hours.
3. **Hostel Administrators** govern the system with bulk CSV/XLSX roster delta synchronization, Gala Dinner schedule overrides, moderation controls, immutable audit logging, and serverless Excel/PDF export pipelines.

### Four services, one sign-in
After signing in, a boarder picks a service on the home chooser at `/`: **Mess Feedback** (v1.0), **Canteen Ordering** (v2.0), **Room Cleaning** (v3.0) or **Pantry Booking** (v4.0).

**Room Cleaning (v3.0)**: boarders book a 20-minute cleaning slot for their room. Cleaners work through a To-Do list in their own installable app (PWA) at `/cleaner`. When a cleaner marks a job done, one occupant approves it, or the SMC resolves it if nobody does. A room can book again 14 days after its last completed cleaning. Boarders and cleaners get in-app notifications (no SMS or push).

**Pantry Booking (v4.0)**: boarders book the hostel pantry from the portal, show the active booking at the security desk to collect the keys, and end the booking after returning them. Everyone sees whether the pantry is free. Only one booking can be active at a time, and the database enforces this. The SMC and admins can close a forgotten booking and disable booking with a reason. There is no new login and no guard account.

---

## 🏛️ Architectural Pillars

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           CORE ARCHITECTURAL PILLARS                        │
├─────────────────────┬─────────────────────┬─────────────────────────────────┤
│    ZERO RECURRING   │   1-BIT MONOCHROME  │       ULTRA-LEAN PAYLOAD        │
│      INFRA COST     │      AESTHETIC      │            (< 50 KB)            │
│                     │                     │                                 │
│ Runs entirely on    │ Strict black/white  │ Zero external CDNs, crisp       │
│ free-tier serverless│ terminal palette,   │ Times New Roman font, minimal JS│
│ (Vercel + Neon).    │ 0px border-radius,  │ instant load even on 2G/3G nets.│
│ No Redis instance.  │ high-contrast text. │                                 │
└─────────────────────┴─────────────────────┴─────────────────────────────────┘
```

1. **Zero Recurring Infrastructure Cost**: Runs 100% on the free tiers of **Vercel** (Hobby) and **Neon Serverless PostgreSQL** (via HTTP pooling). Requires **no Redis**, **no external workers**, and **no paid third-party add-ons**. All rate limiting, lockouts, and counters reside directly in indexed PostgreSQL tables.
2. **Sticker Design System**: A warm off-white sheet, warm black ink, hot pink for actions and lime for marks, raised cards with a white die-cut edge on a hard offset shadow, and system faces only (no web fonts, so boarder routes stay under the 50 KB budget). The locked system is documented in [`DESIGN.md`](DESIGN.md); every token lives in `src/app/globals.css`.
3. **Extreme Client-Side Performance (< 50 KB Budget)**: Critical student route assets (HTML + CSS + Form JS + Font) transfer in under **38.2 KB**, delivering instant interaction and perfect Lighthouse performance on weak dining hall mobile connections.
4. **Data Immutability & Forensic Integrity**: Every complaint records an immutable snapshot of student details (name, course, academic year of study, block-room) at submission time. Historical records remain tamper-proof even when residents change rooms or update roster records.

---

## 🏗️ System Architecture

### High-Level Architecture Diagram

```mermaid
flowchart TD
    subgraph Client["Dining Hall Client"]
        QR["Dining Table QR Standee"] -->|Phone Camera Scan| Browser["Mobile / Desktop Browser"]
    end

    subgraph Edge["Vercel Edge & Middleware"]
        Browser -->|HTTPS Request| MW["src/middleware.ts"]
        MW -->|1. Check CSP, HSTS, X-Frame-Options| SecurityHeaders["Security Headers"]
        MW -->|2. Verify CSRF Origin on POST| CSRFCheck["CSRF Guard"]
        MW -->|3. Validate Jose JWT Cookies| AuthCheck{"Auth Guard"}
    end

    subgraph AppRouter["Next.js 15 App Router Server Layer"]
        AuthCheck -->|Boarder Cookie| BoarderApp["Boarder Routes (/ , /feedback , /login , /done , /canteen/* , /cleaning/*)"]
        AuthCheck -->|SMC Cookie| SmcApp["SMC Routes (/smc/* , /smc/cleaning)"]
        AuthCheck -->|Admin Cookie| AdminApp["Admin Routes (/admin/* , /admin/cleaning/*)"]
        AuthCheck -->|cleaner_session Cookie| CleanerApp["Cleaner PWA (/cleaner/*, manifest-cleaner.json)"]
        AuthCheck -->|Export Query| Exporters["Streaming Export APIs (/api/*)"]
    end

    subgraph LogicLayer["Server Actions & Business Logic"]
        BoarderApp --> SA_Complaint["submitComplaintAction"]
        BoarderApp --> SA_BAuth["loginBoarderAction"]
        BoarderApp --> SA_Clean["book / cancel / approve cleaning"]
        SmcApp --> SA_SMC["loginSmcAction + Cleaned / Cancel cleaning"]
        AdminApp --> SA_Roster["roster & delta engine"]
        AdminApp --> SA_Mod["moderation & lockouts"]
        CleanerApp --> SA_Cleaner["activate / done / deny / slot blocks"]
        Exporters --> DocGen["SheetJS (XLSX) + PDFKit (PDF)"]
    end

    subgraph DatabaseLayer["Neon Serverless PostgreSQL"]
        SA_Complaint --> Neon["@neondb/serverless (HTTP Pool)"]
        SA_BAuth --> Neon
        SA_Clean --> Neon
        SA_SMC --> Neon
        SA_Roster --> Neon
        SA_Mod --> Neon
        SA_Cleaner --> Neon
        DocGen --> Neon
        Neon --> Drizzle["Drizzle ORM Engine"]
        Drizzle --> Tables[(20 Relational Tables)]
    end
```

**The cleaner plane (v3.0).** Cleaners sign in at `/cleaner/login` and get their own `cleaner_session` cookie, separate from the boarder, SMC, admin and canteen cookies. The cleaner app under `/cleaner` is its own installable PWA with its own manifest, [`public/manifest-cleaner.json`](public/manifest-cleaner.json) (start URL, scope and id are all `/cleaner`), so it opens straight to the To-Do list.

**No interactive transactions.** The production driver is `drizzle-orm/neon-http`, which does not support interactive transactions (`db.transaction`). Every write is therefore a single guarded SQL statement (for example `INSERT … SELECT … WHERE` or `UPDATE … WHERE status IN (…) RETURNING`, with related audit, event and notification rows chained in the same statement by CTE), backed by unique and partial unique indexes. Where two statements must run together, such as taking a slot lock and then booking, they go in one non-interactive `db.batch`.

### Anti-Abuse & Rate Limiting State Machine

All abuse protection runs in PostgreSQL itself, using indexed tables and single guarded SQL statements, without requiring Redis or in-memory caches:

```mermaid
stateDiagram-v2
    [*] --> FormSubmitted: Boarder Submits Complaint
    FormSubmitted --> HoneypotCheck: Inspect hidden website_hp field
    HoneypotCheck --> SilentDrop: website_hp has value (Bot Trap)
    SilentDrop --> [*]: Return success without saving

    HoneypotCheck --> ActiveLockoutCheck: website_hp is empty
    ActiveLockoutCheck --> RejectLockout: IP or Roll in active lockouts table
    RejectLockout --> [*]: Return Error (Wait 15 mins)

    ActiveLockoutCheck --> DeduplicationCheck: No active lockout
    DeduplicationCheck --> RejectDuplicate: Identical text by roll within last 24h
    RejectDuplicate --> [*]: Return Error ("Duplicate complaint")

    DeduplicationCheck --> RateLimitCheck: Unique text
    RateLimitCheck --> CheckMealLimit: Count submissions for meal today
    CheckMealLimit --> RejectMealLimit: >= 3 complaints for this meal
    RejectMealLimit --> [*]: Return Error ("Max 3/meal reached")

    CheckMealLimit --> CheckDayLimit: Count submissions for student today
    CheckDayLimit --> RejectDayLimit: >= 6 complaints today
    RejectDayLimit --> [*]: Return Error ("Max 6/day reached")

    CheckDayLimit --> CheckIPLimit: Count submissions for IP today
    CheckIPLimit --> RejectIPLimit: >= 40 complaints from IP today
    RejectIPLimit --> [*]: Return Error ("IP rate limit reached")

    CheckIPLimit --> PersistSnapshot: All limits passed
    PersistSnapshot --> LogSubmission: Insert into complaints & submission_log
    LogSubmission --> [*]: Redirect to /done
```

### Query-Time Archival Rollover Lifecycle

Rather than maintaining fragile cron jobs, scheduled lambda triggers, or external workers, complaints are partitioned dynamically using an **Asia/Kolkata (IST)** monthly boundary calculation at query time (`getActiveFeedCutoffDate()`):

```mermaid
timeline
    title Dynamic Monthly Archival Lifecycle (IST Timezone)
    Month M (1st to Last Day) : Complaints submitted during Month M : Displayed live in /smc/complaints feed
    Month M+1 (1st to 7th Day) : Grace review period : Complaints from Month M remain visible in /smc/complaints
    Month M+1 (7th Day 23:59:59 IST) : Final second of active feed window : Last chance for active review
    Month M+1 (8th Day 00:00:00 IST) : Dynamic Cutoff Trigger : Complaints from Month M automatically roll into /smc/archive under Month M-Year view
```

---

## 🗺️ Complete Route Directory

The application partitions functionality into **five authenticated user planes** (Boarder, SMC, Admin, Canteen Staff since v2.0 and Cleaner since v3.0) and **two streaming export endpoints**:

```
                                  ┌─────────────────────────────┐
                                  │      Dining Table QR        │
                                  │     (Scan via Camera)       │
                                  └──────────────┬──────────────┘
                                                 │
                                                 ▼
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│                                   Next.js 15 App Router                                 │
│                                (Hosted on Vercel Hobby Tier)                            │
├───────────────────────────────┬───────────────────────────┬─────────────────────────────┤
│        Boarder Routes         │        SMC Routes         │        Admin Routes         │
│  • /login                     │  • /smc (Login)           │  • /admin/login             │
│  • / (Home Chooser)           │  • /smc/complaints (Feed) │  • /admin (Dashboard)       │
│  • /feedback (Complaint Form) │  • /smc/archive (Monthly) │  • /admin/roster (CSV/XLSX) │
│  • /done (Confirmation)       │  • /smc/forgot (Support)  │  • /admin/smc (Provision)   │
│  • /canteen (Menu & Cart)     │  • /smc/cleaning (v3.0)   │  • /admin/gala (Scheduler)  │
│  • /canteen/checkout          │  • /smc/pantry (v4.0)     │  • /admin/complaints (Mod)  │
│  • /canteen/orders (+ /[id])  │    + history              │  • /admin/logs (Lockouts)   │
│  • /cleaning (v3.0 Booking)   │                           │  • /admin/export (Backups)  │
│  • /cleaning/notifications    │                           │  • /admin/qr (Standees)     │
│  • /pantry (v4.0 Booking)     │                           │  • /admin/canteen (Canteen) │
│                               │                           │  • /admin/cleaning (v3.0)   │
│                               │                           │    + schedule, bookings,    │
│                               │                           │    bookings/[id],           │
│                               │                           │    approvals, slots, audit  │
│                               │                           │  • /admin/pantry (v4.0)     │
│                               │                           │    + history, availability, │
│                               │                           │    audit                    │
├───────────────────────────────┴───────────────────────────┴─────────────────────────────┤
│                            Canteen Staff Routes (v2.0)                                  │
│  • /canteen/login   • /canteen/desk (Live Queue)   • /canteen/history   • /canteen/menu │
├─────────────────────────────────────────────────────────────────────────────────────────┤
│                               Cleaner Routes (v3.0)                                     │
│  • /cleaner/login   • /cleaner (To-Do)   • /cleaner/slots   • /cleaner/notifications    │
├─────────────────────────────────────────────────────────────────────────────────────────┤
│                                Streaming Export API Routes                              │
│  • GET /api/export/complaints (SMC & Admin Excel / PDF stream)                          │
│  • GET /api/admin/export (Admin Full Database System Backup stream)                     │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

### 1. Boarder Routes (Students)
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/login`](src/app/login/page.tsx) | `GET` | Public (redirects to `/` if authenticated) | Boarder authentication via Block, Room, and Roll number against the active student roster. |
| [`/`](src/app/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Post-login home chooser with four tiles: **Mess Feedback**, **Canteen Ordering**, **Room Cleaning** and **Pantry Booking** (with a live status tag and an unread badge for closure notices). |
| [`/feedback`](src/app/feedback/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Core complaint form with read-only student details banner, dynamic meal radios, 2000-char counter, and honeypot. |
| [`/done`](src/app/done/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Submission confirmation receipt with quick links to file another complaint or log out. |
| [`/canteen`](src/app/canteen/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Canteen Open/Closed banner, menu with Half/Full portions and cart. The menu is browsable while Closed; ordering is not. |
| [`/canteen/checkout`](src/app/canteen/checkout/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Order review with pre-filled Block-Room, mobile number and optional delivery note; Pay on Delivery only. |
| [`/canteen/orders`](src/app/canteen/orders/page.tsx) | `GET` | Boarder Session (`boarder_session`) | The student's own canteen orders and their status. |
| [`/canteen/orders/[id]`](src/app/canteen/orders/[id]/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Single order detail; the student can cancel while the order is still Placed. |
| [`/cleaning`](src/app/cleaning/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Room Cleaning (v3.0): the room from the live roster, eligibility or the next eligible date, bookable slots for today + 2 days, the current request (cancel before the slot starts, approve once marked done) and the room's history. |
| [`/cleaning/notifications`](src/app/cleaning/notifications/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Room Cleaning notifications for the boarder's current room; opening the page marks the listed rows read. |
| [`/pantry`](src/app/pantry/page.tsx) | `GET` | Boarder Session (`boarder_session`) | Pantry Booking (v4.0): **Available**, **Occupied** (start time and duration only, never who holds it) or **Temporarily unavailable** with the reason; **Book pantry** and **End booking**, each behind a confirmation dialog; the owner's active booking confirmation card; the boarder's own booking history; closure notices. |

### 2. SMC Routes (Mess Committee)
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/smc`](src/app/smc/page.tsx) | `GET` | Public (redirects to feed if authenticated) | SMC representative sign-in page using Roll Number and password. |
| [`/smc/complaints`](src/app/smc/complaints/page.tsx) | `GET` | SMC or Admin Session | Real-time complaint feed with meal filtering (`all`, `breakfast`, `lunch`, `snacks`, `dinner`, `gala_dinner`) and 25-item pagination. |
| [`/smc/archive`](src/app/smc/archive/page.tsx) | `GET` | SMC or Admin Session | Monthly complaint archive grouped chronologically by Month-Year with pagination and export triggers. |
| [`/smc/forgot`](src/app/smc/forgot/page.tsx) | `GET` | Public | Support contact guidance page for SMC representatives who forgot their credentials. |
| [`/smc/cleaning`](src/app/smc/cleaning/page.tsx) | `GET` | SMC Session (`smc_session`), active account | Room Cleaning (v3.0): every cleaning awaiting approval, with call links for the booker, the occupants and the cleaners; mark **Cleaned** or **Cancel cleaning** (audited). |
| [`/smc/pantry`](src/app/smc/pantry/page.tsx) | `GET` | SMC Session (`smc_session`), active account | Pantry Booking (v4.0): pantry status and the full active booking; **Close booking** (optional reason; audited, boarder notified), **Disable booking** (reason required) and **Enable booking**. |
| [`/smc/pantry/history`](src/app/smc/pantry/history/page.tsx) | `GET` | SMC Session (`smc_session`), active account | Pantry Booking (v4.0): booking history with filters (date range, name or roll number, block or room, status, closed by), 25 a page. |

### 3. Administration Routes (Hostel Authority)
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/admin/login`](src/app/admin/login/page.tsx) | `GET` | Public (redirects to `/admin` if authenticated) | Secure administrator sign-in portal for Super Admin and Secondary Admins. |
| [`/admin`](src/app/admin/page.tsx) | `GET` | Admin Session (`admin_session`) | Administrative dashboard displaying high-level counts and secondary admin account creation (capped at 3). |
| [`/admin/roster`](src/app/admin/roster/page.tsx) | `GET` | Admin Session (`admin_session`) | Bulk student roster management: CSV/XLSX file upload preview, delta computation, atomic commits, and inline editing. |
| [`/admin/smc`](src/app/admin/smc/page.tsx) | `GET` | Admin Session (`admin_session`) | SMC representative provisioning: create reps with auto-generated 10-char passwords, reset credentials, toggle access. |
| [`/admin/gala`](src/app/admin/gala/page.tsx) | `GET` | Admin Session (`admin_session`) | Gala Dinner date scheduler: schedule or remove special festival dates (`YYYY-MM-DD`). |
| [`/admin/complaints`](src/app/admin/complaints/page.tsx) | `GET` | Admin Session (`admin_session`) | Comprehensive moderation desk: inspect active/archived/deleted complaints, soft-delete with justification, restore. |
| [`/admin/logs`](src/app/admin/logs/page.tsx) | `GET` | Admin Session (`admin_session`) | Security console: view login failures, rate-limit hits, and inspect or clear active IP/Roll number lockouts. |
| [`/admin/export`](src/app/admin/export/page.tsx) | `GET` | Admin Session (`admin_session`) | System data backup panel: download complete unpaginated complaints, roster, audit logs, and security logs in XLSX/PDF. |
| [`/admin/qr`](src/app/admin/qr/page.tsx) | `GET` | Admin Session (`admin_session`) | Print-ready A4 dining table standee generator featuring centered vector SVG QR code and scan instructions. |
| [`/admin/canteen`](src/app/admin/canteen/page.tsx) | `GET` | Admin Session (`admin_session`) | Canteen management: create staff accounts (generated password shown once), reset or deactivate them, edit the menu and toggle Open/Closed. |
| [`/admin/cleaning`](src/app/admin/cleaning/page.tsx) | `GET` | Admin Session (`admin_session`) | Room Cleaning (v3.0) Accounts tab: create cleaner accounts (display name required, phone optional, generated password shown once), reset or deactivate them. |
| [`/admin/cleaning/schedule`](src/app/admin/cleaning/schedule/page.tsx) | `GET` | Admin Session (`admin_session`) | Cleaning schedule: first slot, day end, working days and booking horizon. Saving writes an audit row; existing requests never change. |
| [`/admin/cleaning/bookings`](src/app/admin/cleaning/bookings/page.tsx) | `GET` | Admin Session (`admin_session`) | Read-only bookings list filtered by IST date range, room, cleaner and status (Delayed included). |
| [`/admin/cleaning/bookings/[id]`](src/app/admin/cleaning/bookings/[id]/page.tsx) | `GET` | Admin Session (`admin_session`) | One booking: details, deny reason or SMC note, and the full status event history. |
| [`/admin/cleaning/approvals`](src/app/admin/cleaning/approvals/page.tsx) | `GET` | Admin Session (`admin_session`) | Read-only view of the cleanings awaiting approval (the same queue the SMC resolves). |
| [`/admin/cleaning/slots`](src/app/admin/cleaning/slots/page.tsx) | `GET` | Admin Session (`admin_session`) | Slot overview per day: free, booked, disabled and past slots. |
| [`/admin/cleaning/audit`](src/app/admin/cleaning/audit/page.tsx) | `GET` | Admin Session (`admin_session`) | Room Cleaning audit log (cleaner accounts, schedule changes, SMC decisions), filterable by action. |
| [`/admin/pantry`](src/app/admin/pantry/page.tsx) | `GET` | Admin Session (`admin_session`), active account | Pantry Booking (v4.0): pantry status and the full active booking; **Close booking** (optional reason; audited, boarder notified), **Disable booking** (reason required) and **Enable booking**. |
| [`/admin/pantry/history`](src/app/admin/pantry/history/page.tsx) | `GET` | Admin Session (`admin_session`), active account | Pantry Booking (v4.0): booking history with filters (date range, name or roll number, block or room, status, closed by), 25 a page. |
| [`/admin/pantry/availability`](src/app/admin/pantry/availability/page.tsx) | `GET` | Admin Session (`admin_session`), active account | Pantry Booking (v4.0): availability history, every Disable and Enable with reason, who and when, 50 a page. |
| [`/admin/pantry/audit`](src/app/admin/pantry/audit/page.tsx) | `GET` | Admin Session (`admin_session`), active account | Pantry Booking (v4.0): pantry audit log (booking closed, disabled, enabled) with an action filter, 50 a page. |

### 3a. Canteen Staff Routes (v2.0)
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/canteen/login`](src/app/canteen/login/page.tsx) | `GET` | Public (redirects to the desk if authenticated) | Canteen staff sign-in with an admin-issued username and password. |
| [`/canteen/desk`](src/app/canteen/desk/page.tsx) | `GET` | Canteen Session (`canteen_session`) | Live order queue: refreshes about every 15 s while visible, highlights new orders, beeps after ENABLE SOUND; Accept / Deliver / Reject, Call customer and the Open/Closed switch. |
| [`/canteen/history`](src/app/canteen/history/page.tsx) | `GET` | Canteen Session (`canteen_session`) | Past orders, 25 per page, with status and IST date filters. |
| [`/canteen/menu`](src/app/canteen/menu/page.tsx) | `GET` | Canteen Session (`canteen_session`) | Menu editor: add or edit items, full and optional half prices, in-stock and hidden flags. |

### 3b. Cleaner Routes (v3.0)
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/cleaner/login`](src/app/cleaner/login/page.tsx) | `GET` | Public (redirects to the To-Do if authenticated) | Cleaner sign-in with an admin-issued username and password. After signing in, the cleaner installs the app from the browser menu. |
| [`/cleaner`](src/app/cleaner/page.tsx) | `GET` | Cleaner Session (`cleaner_session`), active account | To-Do: the day's requests in slot order with Delayed shown, a call button per occupant, and Active / Done / Cancel booking. Day tabs cover today + 2 days. |
| [`/cleaner/slots`](src/app/cleaner/slots/page.tsx) | `GET` | Cleaner Session (`cleaner_session`), active account | Slot list per day: disable or re-enable slots hostel-wide (a slot that a request holds cannot be disabled). |
| [`/cleaner/notifications`](src/app/cleaner/notifications/page.tsx) | `GET` | Cleaner Session (`cleaner_session`), active account | Cleaner notifications (new bookings, boarder cancellations, approvals and SMC completions); opening the page marks the listed rows read. |

### 4. Streaming Export API Routes
| Path | Methods | Middleware Guard | Description |
|---|---|---|---|
| [`/api/export/complaints`](src/app/api/export/complaints/route.ts) | `GET` | SMC or Admin Session | Streams filtered active or archived complaints as binary `.xlsx` spreadsheets or `.pdf` documents. |
| [`/api/admin/export`](src/app/api/admin/export/route.ts) | `GET` | Admin Session | Streams complete unpaginated system backups for `complaints`, `roster`, `audit`, or `logs` in `.xlsx` or `.pdf`. |

---

## 🔍 Route-by-Route Deep Dive

### Boarder Route Specifications

#### `GET /login`
- **Component**: [`src/app/login/page.tsx`](src/app/login/page.tsx) & [`src/app/login/BoarderLoginForm.tsx`](src/app/login/BoarderLoginForm.tsx)
- **Access**: Public. If `boarder_session` cookie is valid, automatically redirects to `/`.
- **Form Inputs**:
  - `block`: Select dropdown (`A`, `B`, `C`, `D`).
  - `roomNumber`: Text input (1 to 10 characters, trimmed).
  - `rollNumber`: Text input (alphanumeric, converted to uppercase).
- **Server Action Triggered**: `loginBoarderAction(formData)` in [`src/actions/boarder-auth.ts`](src/actions/boarder-auth.ts)
- **Database Operations**:
  1. Checks active lockout in `lockouts` for client IP and Roll Number.
  2. Queries `students` table where `roll_number = rollNumber` AND `is_active = true`.
  3. Validates matching `block` and `room_number` (case-insensitive).
  4. On failure: inserts failure into `login_attempts`. If 5 failures occur in 15 minutes, inserts 15-minute record into `lockouts`.
  5. On success: clears failed attempts, creates signed Jose JWT (14-day validity), sets `boarder_session` `HttpOnly` cookie, redirects to `/`.

#### `GET /feedback`
> Since v2.0, `/` is the post-login home chooser (Mess Feedback / Canteen Ordering) and the complaint form lives at `/feedback`.

- **Component**: [`src/app/feedback/page.tsx`](src/app/feedback/page.tsx) & [`src/app/feedback/ComplaintForm.tsx`](src/app/feedback/ComplaintForm.tsx)
- **Access**: Protected. Requires valid `boarder_session` cookie; otherwise redirects to `/login`.
- **Server-Side Data Fetched**:
  - Student record from database using JWT session ID.
  - Dynamically computed **Academic Year of Study** (e.g. `"2nd Year"`).
  - Active Gala Dinner status for current Asia/Kolkata date from `gala_dates`.
- **Form Inputs**:
  - `meal`: Radio option (`breakfast`, `lunch`, `snacks`, `dinner`, or `gala_dinner` if today is a registered Gala date).
  - `complaintText`: Textarea (enforces 10 to 2000 characters with live character counter).
  - `website_hp`: Hidden honeypot field.
- **Server Action Triggered**: `submitComplaintAction(formData)` in [`src/actions/submit-complaint.ts`](src/actions/submit-complaint.ts)
- **Database Operations**:
  1. Traps bot if `website_hp` is non-empty (returns simulated success without saving).
  2. Enforces client IP and roll number lockout checks.
  3. Verifies deduplication: rejects if identical text submitted by student within last 24 hours.
  4. Enforces rate limits: max 3/meal today, max 6/day total, max 40/day per client IP.
  5. Inserts new record into `complaints` with frozen student snapshots (`name_snapshot`, `block_room_snap`, `course_snapshot`, `year_of_study`).
  6. Inserts attempt record into `submission_log`.
  7. Redirects student to `/done`.

#### `GET /done`
- **Component**: [`src/app/done/page.tsx`](src/app/done/page.tsx)
- **Access**: Protected. Requires valid `boarder_session` cookie.
- **UI Presentation**: Displays a success acknowledgment card, with options to *"Submit Another Complaint"* (`/`) or *"Logout"* (triggers `logoutBoarderAction`).

---

### SMC Route Specifications

#### `GET /smc`
- **Component**: [`src/app/smc/page.tsx`](src/app/smc/page.tsx) & [`src/app/smc/SmcLoginForm.tsx`](src/app/smc/SmcLoginForm.tsx)
- **Access**: Public. If `smc_session` cookie is valid, redirects to `/smc/complaints`.
- **Form Inputs**: `rollNumber` (Hostel Roll Number) and `password`.
- **Server Action Triggered**: `loginSmcAction(formData)` in [`src/actions/smc-auth.ts`](src/actions/smc-auth.ts)
- **Database Operations**:
  1. Checks `lockouts` for client IP and Roll Number.
  2. Queries `smc_users` where `roll_number = rollNumber` AND `is_active = true`.
  3. Compares password hash via `bcrypt.compare`.
  4. On failure: logs to `login_attempts` and triggers 15-minute lockout upon 5 strikes.
  5. On success: sets 7-day `smc_session` cookie and redirects to `/smc/complaints`.

#### `GET /smc/complaints`
- **Component**: [`src/app/smc/complaints/page.tsx`](src/app/smc/complaints/page.tsx) & [`src/app/smc/complaints/SmcComplaintCard.tsx`](src/app/smc/complaints/SmcComplaintCard.tsx)
- **Access**: SMC or Admin session.
- **URL Query Parameters**:
  - `meal`: Filter by meal (`all`, `breakfast`, `lunch`, `snacks`, `dinner`, `gala_dinner`).
  - `page`: Page index (default `1`, 25 items per page).
- **Server-Side Data Fetched**:
  - Dynamically calculates active feed cutoff: complaints from Month $M$ are shown until the 7th day of Month $M+1$ at 23:59:59 IST.
  - Fetches complaints where `is_deleted = false` and `created_at >= cutoff`.
  - Computes counts across each meal category to populate filter tab badges.
- **Export Trigger**: Includes button linking to `/api/export/complaints?view=active&meal=...` for instant Excel or PDF generation.

#### `GET /smc/archive`
- **Component**: [`src/app/smc/archive/page.tsx`](src/app/smc/archive/page.tsx)
- **Access**: SMC or Admin session.
- **URL Query Parameters**:
  - `month`: Target month in `YYYY-MM` format (e.g. `2026-09`).
  - `meal`: Filter by meal type.
  - `page`: Page index (25 items per page).
- **Server-Side Data Fetched**:
  - Generates list of all past calendar months possessing complaints created before the active cutoff.
  - Queries complaints for selected month window with pagination.
- **Export Trigger**: Direct link to `/api/export/complaints?view=archive&month=YYYY-MM&format=xlsx|pdf`.

#### `GET /smc/forgot`
- **Component**: [`src/app/smc/forgot/page.tsx`](src/app/smc/forgot/page.tsx)
- **Access**: Public.
- **UI Content**: Helpful terminal-styled card instructing representatives to contact the Super Administrator (Welfare Secretary) for credential resets via the Admin console.

---

### Admin Route Specifications

#### `GET /admin/login`
- **Component**: [`src/app/admin/login/page.tsx`](src/app/admin/login/page.tsx) & [`src/app/admin/login/AdminLoginForm.tsx`](src/app/admin/login/AdminLoginForm.tsx)
- **Access**: Public. If `admin_session` cookie is valid, redirects to `/admin`.
- **Form Inputs**: `username` and `password`.
- **Server Action Triggered**: `loginAdminAction(formData)` in [`src/actions/admin-auth.ts`](src/actions/admin-auth.ts)
- **Special First-Run Logic**: Auto-bootstraps Super Admin account from environment variables (`SUPER_ADMIN_USERNAME`, `SUPER_ADMIN_PASSWORD`) if no administrator account exists in database.
- **Database Operations**:
  1. Validates against `admins` table.
  2. Compares password hash with `bcrypt`.
  3. Writes attempt to `login_attempts`.
  4. On success: writes `admin_login` entry to `audit_log`, issues 24-hour `admin_session` cookie, redirects to `/admin`.

#### `GET /admin`
- **Component**: [`src/app/admin/page.tsx`](src/app/admin/page.tsx) & [`src/app/admin/AdminManagePanel.tsx`](src/app/admin/AdminManagePanel.tsx)
- **Access**: Admin Session.
- **Dashboard Metrics**: Total students, total active complaints, active SMC representatives, active lockouts.
- **Secondary Admin Management**:
  - Lists existing administrator accounts.
  - Form to create secondary admin (strictly capped at 3 total administrators in database).
  - Server Action: `createSecondaryAdminAction` (enforces password complexity: 8+ chars, upper, lower, number, special char).
  - Server Action: `deactivateAdminAction` (super admins cannot be deactivated).

#### `GET /admin/roster`
- **Component**: [`src/app/admin/roster/page.tsx`](src/app/admin/roster/page.tsx) & [`src/app/admin/roster/RosterManager.tsx`](src/app/admin/roster/RosterManager.tsx)
- **Access**: Admin Session.
- **Capabilities**:
  1. **Bulk Upload Preview**: Accepts `.csv`, `.xlsx`, or `.xls` student rosters. Validates columns: `Roll Number`, `Name`, `Block`, `Room`, `Course`, `Year of Joining`.
  2. **Delta Engine**: Computes exact diff against database:
     - `toInsert`: New roll numbers detected.
     - `toUpdate`: Existing students with modified rooms, courses, or names.
     - `toDeactivate`: Students currently in database missing from uploaded sheet.
  3. **Atomic Commit**: Server Action `commitRosterDeltaAction` applies all insertions, updates, and deactivations inside a single database transaction and writes to `audit_log`.
  4. **Inline Editor**: Search student by roll number, edit Block and Room directly, and save via `updateStudentRecordAction`.

#### `GET /admin/smc`
- **Component**: [`src/app/admin/smc/page.tsx`](src/app/admin/smc/page.tsx) & [`src/app/admin/smc/SmcAccountManager.tsx`](src/app/admin/smc/SmcAccountManager.tsx)
- **Access**: Admin Session.
- **Capabilities**:
  1. **Provision Representative**: Server Action `createSmcAccountAction` generates a secure random 10-character alphanumeric password and displays it once to the administrator.
  2. **Password Reset**: Server Action `resetSmcPasswordAction` generates a new temporary password.
  3. **Toggle Status**: Server Action `toggleSmcStatusAction` activates or deactivates representative access immediately.
  4. All provisioning actions log to `audit_log`.

#### `GET /admin/gala`
- **Component**: [`src/app/admin/gala/page.tsx`](src/app/admin/gala/page.tsx) & [`src/app/admin/gala/GalaDateManager.tsx`](src/app/admin/gala/GalaDateManager.tsx)
- **Access**: Admin Session.
- **Capabilities**:
  - Add festival or gala dates (`YYYY-MM-DD`) with descriptions (e.g. *"Manas Freshers Gala 2026"*).
  - Delete scheduled dates.
  - Server Actions: `createGalaDateAction`, `deleteGalaDateAction`.

#### `GET /admin/complaints`
- **Component**: [`src/app/admin/complaints/page.tsx`](src/app/admin/complaints/page.tsx) & [`src/app/admin/complaints/AdminComplaintModerator.tsx`](src/app/admin/complaints/AdminComplaintModerator.tsx)
- **Access**: Admin Session.
- **Capabilities**:
  - View all complaints (active, archived, or soft-deleted).
  - **Soft-Delete**: Requires mandatory text justification (minimum 5 characters). Sets `is_deleted = true`, records `deleted_by` (admin username), and writes reason.
  - **Restore**: Restores accidentally deleted complaints back to active state.
  - Server Actions: `softDeleteComplaintAction`, `restoreComplaintAction`.

#### `GET /admin/logs`
- **Component**: [`src/app/admin/logs/page.tsx`](src/app/admin/logs/page.tsx) & [`src/app/admin/logs/SecurityLogsViewer.tsx`](src/app/admin/logs/SecurityLogsViewer.tsx)
- **Access**: Admin Session.
- **Capabilities**:
  - Inspect recent authentication logs (`login_attempts`).
  - Inspect rate limit triggers (`submission_log`).
  - Inspect active lockouts (`lockouts`).
  - **One-Click Unlock**: Server Action `clearLockoutAction` releases locked student roll numbers or IP addresses instantly with audit trail logging.

#### `GET /admin/export`
- **Component**: [`src/app/admin/export/page.tsx`](src/app/admin/export/page.tsx) & [`src/app/admin/export/AdminExportPanel.tsx`](src/app/admin/export/AdminExportPanel.tsx)
- **Access**: Admin Session.
- **Capabilities**: Download full unpaginated system backups for `complaints`, `roster`, `audit_log`, and `login_attempts` in `.xlsx` or `.pdf` format.

#### `GET /admin/qr`
- **Component**: [`src/app/admin/qr/page.tsx`](src/app/admin/qr/page.tsx) & [`src/app/admin/qr/TableQrCard.tsx`](src/app/admin/qr/TableQrCard.tsx)
- **Access**: Admin Session.
- **Capabilities**: Generates an A4 print-optimized acrylic standee card containing dining instructions and a centered, resolution-independent vector SVG QR code pointing to the portal root URL (`NEXT_PUBLIC_APP_URL`).

---

### Room Cleaning Route Specifications (v3.0)

Shared rules for every Room Cleaning page and action:
- **Lazy expiry sweep**: each cleaning page load and each cleaning action first runs `safeExpirySweep` (a conditional `UPDATE`), which expires Booked or Active requests whose day end has passed. There is no cron. The admin Accounts, Schedule and Audit pages hold no request data and skip it.
- **Mark on open**: opening a notifications page (`/cleaning/notifications` or `/cleaner/notifications`) marks the listed rows read, up to the newest listed id. Links to it are plain links that are never prefetched, and the nav bell shows the unread count.
- **No client-supplied identities**: the student, cleaner, SMC and admin ids come from the session, and the room comes from the live roster in SQL. A request id from a form is only a lookup key that the SQL re-checks against the caller's room or role.

#### Boarder: `GET /cleaning` and `GET /cleaning/notifications`
- **Components**: [`src/app/cleaning/page.tsx`](src/app/cleaning/page.tsx), [`BookingForm.tsx`](src/app/cleaning/BookingForm.tsx), [`RoomStatus.tsx`](src/app/cleaning/RoomStatus.tsx), [`src/app/cleaning/notifications/page.tsx`](src/app/cleaning/notifications/page.tsx)
- **Guard**: `getVerifiedBoarderSession` (role-checked `boarder_session`). The room is read fresh from the active roster row, never from the 14-day JWT snapshot.
- **Shown**: the room (for example `B-223`), eligibility or the next eligible date, today + 2 days of bookable slots, the current request with its status (Booked, Delayed, Active, Awaiting approval) and the cleaner's name, and the room's history.
- **Server Actions** ([`src/actions/cleaning-boarder.ts`](src/actions/cleaning-boarder.ts)):
  - `bookCleaningSlotAction`: books a slot. The phone is asked at the first booking, saved on `students.phone` and offered as a one-tap choice next time.
  - `cancelCleaningBookingAction`: either roommate cancels a Booked request before its slot starts.
  - `approveCleaningAction`: either roommate approves a cleaning that a cleaner marked done; the IP address and user agent are recorded on the status event.
- **Notifications**: only for the boarder's current room, and never for the boarder's own booking, cancel or approval.

#### Cleaner: `/cleaner/login`, `/cleaner`, `/cleaner/slots`, `/cleaner/notifications`
- **Components**: [`src/app/cleaner/page.tsx`](src/app/cleaner/page.tsx), [`TodoItem.tsx`](src/app/cleaner/TodoItem.tsx), [`src/app/cleaner/slots/page.tsx`](src/app/cleaner/slots/page.tsx), [`src/app/cleaner/notifications/page.tsx`](src/app/cleaner/notifications/page.tsx), [`src/app/cleaner/login/page.tsx`](src/app/cleaner/login/page.tsx)
- **Guard**: `getActiveCleaner` (role-checked `cleaner_session` plus a fresh `cleaner_users.is_active` check). A deactivated cleaner's unexpired session stops working at once.
- **Shown**: a shared pool, so every cleaner sees every request. The To-Do lists the day's requests in slot order with Delayed shown, the room key, the booker's and occupants' names, and a call button per occupant with a phone. **Cleaners never see roll numbers.**
- **Server Actions** ([`src/actions/cleaner-todo.ts`](src/actions/cleaner-todo.ts), login in [`src/actions/cleaner-auth.ts`](src/actions/cleaner-auth.ts)):
  - `activateCleaningAction`: marks a Booked request Active, only on its own IST day; that cleaner becomes the assigned cleaner.
  - `markCleaningDoneAction`: any active cleaner marks an Active job done (recorded as `done_by_cleaner_id`); it then awaits approval.
  - `denyCleaningAction`: Cancel booking with an optional reason (up to 200 characters, confirmed in a nested step), optionally also closing the slot in the same `db.batch`.
  - `disableCleaningSlotAction` / `enableCleaningSlotAction`: close or reopen a slot hostel-wide. A slot that a request holds cannot be disabled.

#### SMC: `GET /smc/cleaning`
- **Component**: [`src/app/smc/cleaning/page.tsx`](src/app/smc/cleaning/page.tsx) & [`PendingItem.tsx`](src/app/smc/cleaning/PendingItem.tsx)
- **Guard**: `getActiveSmcUser` (role-checked `smc_session` plus a fresh `smc_users.is_active` check); the SQL re-checks that the SMC account is active.
- **Shown**: every cleaning awaiting approval, oldest Done first, with call links for the booker, the occupants and the cleaners, so the SMC can settle disputes.
- **Server Actions** ([`src/actions/smc-cleaning.ts`](src/actions/smc-cleaning.ts)): `markCleanedAction` (completes it) and `cancelCleaningBySmcAction` (optional note, no cooldown). Each writes its `audit_log` row in the same statement as the transition.

#### Admin: `GET /admin/cleaning` and its sub-routes
- **Components**: [`src/app/admin/cleaning/`](src/app/admin/cleaning/) (Accounts, Schedule, Bookings, Booking detail, Pending approvals, Slots, Audit log), linked by [`CleaningTabs.tsx`](src/app/admin/cleaning/CleaningTabs.tsx)
- **Guard**: `getVerifiedAdminSession` (role-checked `admin_session`).
- **Shown**: cleaner accounts; the schedule form; bookings filtered by IST date, room, cleaner and status, each with its event history; the pending approvals queue; the per-day slot overview; the cleaning audit log.
- **Server Actions**: `createCleanerUserAction`, `resetCleanerPasswordAction`, `toggleCleanerStatusAction` ([`src/actions/cleaning-manage.ts`](src/actions/cleaning-manage.ts), all audited) and `updateCleaningScheduleAction` ([`src/actions/cleaning-schedule.ts`](src/actions/cleaning-schedule.ts): one statement that checks the admin is active, saves the settings row and writes an audit row with before and after values).
- **Read-only oversight**: admins cannot complete, cancel or bypass the 14-day rule for a booking.

---

### Pantry Booking Route Specifications (v4.0)

Shared rules for every pantry page and action:
- **Server rendered, one read per load**: the pages read the pantry status from the server on every load. Confirmation dialogs open from `?confirm=` links, so they work without JavaScript, and a dialog is offered only for the current state.
- **20 s refresh**: the boarder page and the SMC and admin status pages mount `CleanerLiveRefresh`, which re-reads the server about every 20 s while the tab is visible and never while a form field has focus. There are no websockets.
- **No client-supplied identities**: the student, SMC and admin ids come from the session. A booking id from a form is only a lookup key that the SQL re-checks (a boarder can end only their own active booking).

#### Boarder: `GET /pantry`
- **Components**: [`src/app/pantry/page.tsx`](src/app/pantry/page.tsx), [`PantryState.tsx`](src/app/pantry/PantryState.tsx), [`ConfirmDialog.tsx`](src/app/pantry/ConfirmDialog.tsx), [`PantryHistory.tsx`](src/app/pantry/PantryHistory.tsx), [`PantryNotices.tsx`](src/app/pantry/PantryNotices.tsx)
- **Guard**: `getVerifiedBoarderSession` (role-checked `boarder_session`) plus a fresh check that the boarder's roster row is active. An inactive boarder sees a notice and cannot book.
- **States**:
  - **Available**: the status, a **Book pantry** button and the key instructions.
  - **Occupied**, seen by other boarders: "The pantry is currently occupied. Please check again later." with the start time and the duration so far. No name, room, roll number or phone (ADR-v4-02).
  - **Own active booking**: the confirmation card ("Active pantry booking", name, roll number, block and room, the reference `P-` followed by the id, the date, start time and running duration) with **End booking**.
  - **Temporarily unavailable**: booking is disabled and nobody holds the pantry; the reason is shown. While the pantry is occupied and booking is disabled, a "Booking disabled" note with the reason is shown as well.
- **Dialogs**: Book asks for confirmation. End asks "Have you returned the pantry keys to the security desk?" with Go back and Confirm and end booking.
- **Also shown**: the boarder's own past bookings (date, start, end, duration and how it was closed; the latest 20) and up to 5 closure notices from the SMC or an admin, which opening the page marks read.
- **Server Actions** ([`src/actions/pantry-boarder.ts`](src/actions/pantry-boarder.ts)): `bookPantryAction` and `endPantryBookingAction`. Each is one guarded statement.

#### SMC: `GET /smc/pantry` and `GET /smc/pantry/history`
- **Components**: [`src/app/smc/pantry/page.tsx`](src/app/smc/pantry/page.tsx), [`src/app/smc/pantry/history/page.tsx`](src/app/smc/pantry/history/page.tsx), shared with the admin pages from [`src/components/pantry/`](src/components/pantry/)
- **Guard**: `getActiveSmcUser` (role-checked `smc_session` plus a fresh `smc_users.is_active` check). A deactivated account sees no pantry data.
- **Shown**: the pantry status and the full active booking (name, roll number, block and room, start and running duration, with an "Open over 3 h" tag that is display only); the booking history with filters (date range, name or roll number, block or room, status, closed by), 25 a page.
- **Server Actions** ([`src/actions/pantry-smc.ts`](src/actions/pantry-smc.ts)): `closePantryBookingBySmcAction` (optional reason, up to 200 characters; audited, the boarder is notified), `disablePantryBookingBySmcAction` (reason required) and `enablePantryBookingBySmcAction`.

#### Admin: `GET /admin/pantry` and its sub-routes
- **Components**: [`src/app/admin/pantry/`](src/app/admin/pantry/) (Status, Bookings history, Availability history, Audit log), linked by [`PantryAdminTabs.tsx`](src/components/pantry/PantryAdminTabs.tsx)
- **Guard**: `getVerifiedAdminSession` and then `getActiveAdmin` (a fresh `admins.is_active` check). A deactivated admin sees no pantry data.
- **Shown**: everything the SMC sees, plus `/admin/pantry/availability` (every Disable and Enable with the reason, who and when, 50 a page) and `/admin/pantry/audit` (booking closed, disabled and enabled entries with an action filter, 50 a page).
- **Server Actions** ([`src/actions/pantry-admin.ts`](src/actions/pantry-admin.ts)): `closePantryBookingByAdminAction`, `disablePantryBookingByAdminAction` and `enablePantryBookingByAdminAction`, with the same rules as the SMC actions.

---

### API Export Specifications

#### `GET /api/export/complaints`
- **Route Handler**: [`src/app/api/export/complaints/route.ts`](src/app/api/export/complaints/route.ts)
- **Authentication**: SMC or Admin session cookie. Returns `401 Unauthorized` JSON if missing.
- **Query Parameters**:
  - `view`: `active` or `archive` (default `active`).
  - `format`: `xlsx` (default) or `pdf`.
  - `meal`: `all`, `breakfast`, `lunch`, `snacks`, `dinner`, `gala_dinner`.
  - `month`: `YYYY-MM` (required if `view=archive`).
- **Response**: Binary stream with `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/pdf`, and dynamic attachment headers (e.g. `complaints_active_all_2026-10-12.xlsx`).

#### `GET /api/admin/export`
- **Route Handler**: [`src/app/api/admin/export/route.ts`](src/app/api/admin/export/route.ts)
- **Authentication**: Admin session cookie. Returns `401 Unauthorized` JSON if missing.
- **Query Parameters**:
  - `type`: `complaints`, `roster`, `audit`, or `logs`.
  - `format`: `xlsx` (default) or `pdf`.
- **Response**: Full, unpaginated dataset streamed directly as binary spreadsheet or formatted tabular PDF document.

---

## 🗄️ Database Schema (23 PostgreSQL Tables)

### Entity Relationship Diagram

```mermaid
erDiagram
    STUDENTS ||--o{ COMPLAINTS : "submits"
    STUDENTS {
        serial id PK
        varchar roll_number UK
        varchar name
        varchar block
        varchar room_number
        varchar course
        integer year_of_joining
        boolean is_active
        timestamp created_at
        timestamp updated_at
    }

    COMPLAINTS {
        serial id PK
        integer student_id FK
        varchar roll_number
        varchar name_snapshot
        varchar block_room_snap
        varchar course_snapshot
        varchar year_of_study
        varchar meal
        text complaint_text
        boolean is_deleted
        varchar deleted_by
        text deleted_reason
        timestamp created_at
    }

    SMC_USERS {
        serial id PK
        varchar roll_number UK
        varchar password_hash
        varchar name
        boolean is_active
        timestamp created_at
    }

    ADMINS {
        serial id PK
        varchar username UK
        varchar password_hash
        boolean is_super_admin
        boolean is_active
        timestamp created_at
    }

    GALA_DATES {
        serial id PK
        varchar gala_date UK
        varchar description
        timestamp created_at
    }

    LOGIN_ATTEMPTS {
        serial id PK
        varchar identifier
        varchar ip_address
        varchar user_type
        varchar outcome
        timestamp attempted_at
    }

    SUBMISSION_LOG {
        serial id PK
        varchar roll_number
        varchar ip_address
        varchar meal
        varchar outcome
        timestamp attempted_at
    }

    LOCKOUTS {
        serial id PK
        varchar key_type
        varchar key_value
        timestamp locked_until
        varchar reason
        timestamp created_at
    }

    AUDIT_LOG {
        serial id PK
        varchar actor_type
        varchar actor_id
        varchar action
        varchar target_type
        varchar target_id
        text details
        timestamp created_at
    }

    STUDENTS ||--o{ CLEANING_REQUESTS : "books"
    CLEANER_USERS ||--o{ CLEANING_REQUESTS : "works"
    CLEANER_USERS ||--o{ CLEANING_SLOT_BLOCKS : "disables"
    CLEANING_REQUESTS ||--o{ CLEANING_REQUEST_EVENTS : "history"
    CLEANING_REQUESTS ||--o{ NOTIFICATIONS : "notifies"
    STUDENTS ||--o{ NOTIFICATIONS : "receives"
    CLEANER_USERS ||--o{ NOTIFICATIONS : "receives"

    CLEANER_USERS {
        serial id PK
        varchar username UK
        varchar display_name
        varchar phone
        varchar password_hash
        boolean is_active
    }

    CLEANING_SETTINGS {
        integer id PK
        smallint first_slot_minute
        smallint day_end_minute
        smallint working_days_mask
        smallint horizon_days
        varchar updated_by
    }

    CLEANING_SLOT_BLOCKS {
        serial id PK
        timestamp slot_start
        integer disabled_by_cleaner_id FK
        timestamp disabled_at
        integer enabled_by_cleaner_id FK
        timestamp enabled_at
    }

    CLEANING_REQUESTS {
        serial id PK
        varchar room_key
        integer booked_by_student_id FK
        varchar booker_name_snapshot
        varchar phone
        timestamp slot_start
        timestamp slot_end
        timestamp expires_at
        varchar status
        integer assigned_cleaner_id FK
        integer done_by_cleaner_id FK
        timestamp done_at
        integer approved_by_student_id FK
        integer approved_by_smc_id FK
        varchar deny_reason
        varchar smc_note
    }

    CLEANING_REQUEST_EVENTS {
        serial id PK
        integer request_id FK
        varchar from_status
        varchar to_status
        varchar actor_type
        integer actor_id
        varchar reason
        varchar ip_address
        timestamp created_at
    }

    NOTIFICATIONS {
        serial id PK
        varchar recipient_type
        integer student_id FK
        integer cleaner_id FK
        integer request_id FK
        varchar kind
        timestamp read_at
        timestamp created_at
    }
```

### Schema Definitions & Snapshot Immutability

Defined in [`src/db/schema.ts`](src/db/schema.ts):

1. **`students`**: Master boarder roster. Stores `roll_number` (unique index), `name`, `block` (`A`, `B`, `C`, `D`), `room_number`, `course`, `year_of_joining`, and active status flag.
2. **`complaints`**: Immutable complaint logs. Stores frozen student snapshots:
   - `name_snapshot`: Name of the boarder when submitted.
   - `block_room_snap`: Block and room when submitted (e.g. `"A-214"`).
   - `course_snapshot`: Enrolled course (e.g. `"BTech CSE"`).
   - `year_of_study`: Dynamically calculated year at submission time (e.g. `"2nd Year"`).
   - `is_deleted`, `deleted_by`, `deleted_reason`: Soft deletion audit fields.
3. **`smc_users`**: Mess committee accounts with bcrypt-hashed passwords.
4. **`admins`**: Administrator credentials (`is_super_admin` flag, max 3 accounts).
5. **`gala_dates`**: Calendar dates (`YYYY-MM-DD`) where Dinner is replaced by Gala Dinner.
6. **`login_attempts`**: Security trail of successful and failed authentication requests.
7. **`submission_log`**: Real-time counter of complaint attempts per roll number, IP address, and meal slot for anti-abuse limit evaluation.
8. **`lockouts`**: Active IP and roll number bans with expiration timestamps.
9. **`audit_log`**: Immutable forensic log of all administrative actions.

#### v2.0 canteen tables (5 new → 14 total)
The ER diagram above shows the 9 v1.0 tables and the 6 v3.0 cleaning tables. v2.0 (migrations `0001`–`0003` in [`drizzle/`](drizzle/)) adds:

10. **`canteen_users`**: Canteen staff accounts created by an admin (unique `username`, bcrypt hash, `is_active`).
11. **`menu_items`**: Menu with `name`, `category`, full `price`, optional `half_price`, and `in_stock` / `is_hidden` flags.
12. **`canteen_settings`**: The Open/Closed switch (`is_open`, default `false`; a missing row counts as Closed).
13. **`canteen_orders`**: One row per order with frozen name and Block-Room snapshots, mobile `phone`, optional delivery note, `status` (`placed` → `accepted` → `delivered`, or `rejected` / `cancelled`), total and per-status timestamps. The order number shown is the id (`#id`).
14. **`canteen_order_items`**: Order lines with the item name and unit price snapshotted at placement, quantity and `portion` (`half` / `full`).

Plus the nullable **`students.phone`** column (the mobile number remembered from checkout).

#### v3.0 Room Cleaning Tables (6 new, 20 total)
v3.0 (migration [`drizzle/0004_cleaning_v3.sql`](drizzle/0004_cleaning_v3.sql), additive only) adds:

15. **`cleaner_users`**: Cleaner accounts created by an admin: unique lowercase `username`, required `display_name` (shown to boarders and the SMC), optional 10-digit `phone` (shown to the SMC), bcrypt hash and `is_active`.
16. **`cleaning_settings`**: The admin-configurable schedule in a single row (CHECK `id = 1`): first slot and day end in minutes after IST midnight (defaults 660 = 11:00 AM and 1050 = 5:30 PM, CHECK that at least one 20-minute slot fits), a working-days bitmask (CHECK 1 to 127) and the booking horizon (CHECK 0 to 13 days). A missing row means the code defaults apply.
17. **`cleaning_slot_blocks`**: Slots disabled hostel-wide by a cleaner. Re-enabling sets `enabled_at` and `enabled_by_cleaner_id` instead of deleting, so the history stays; the partial unique index `cleaning_slot_blocks_active_uq` allows one active block per slot.
18. **`cleaning_requests`**: One row per booking, never deleted. It stores the `room_key`, the booker and a name snapshot, the phone, the slot (CHECK `slot_end = slot_start + 20 minutes`, minute-aligned), `expires_at` (the slot day's end, frozen at booking), the `status` (CHECK one of the 8 statuses), the assigned and done-by cleaners, `done_at` (the cooldown reference), and who approved it (CHECK a completed row has exactly one approver: a student or an SMC member). Two **partial unique indexes** close the booking races:
    - `cleaning_requests_slot_held_uq` on `slot_start` where the status still holds the slot (anything except `cancelled_by_boarder` and `denied_by_cleaner`): **one held request per slot, hostel-wide**.
    - `cleaning_requests_room_open_uq` on `room_key` where the status is `booked`, `active` or `pending_approval`: **one open request per room**.
19. **`cleaning_request_events`**: Append-only status history: from and to status, the actor type (CHECK `boarder`, `cleaner`, `smc` or `system`, with no actor id only for `system`), an optional reason, and the IP address and user agent of boarder approvals. Rows are only ever inserted, in the same statement as the transition they record.
20. **`notifications`**: Per-recipient in-app notifications for boarders and cleaners (CHECK exactly one of `student_id` or `cleaner_id`, matching `recipient_type`). `read_at` is null while unread; partial indexes on the unread rows keep the bell counts cheap. The text is rendered from `kind` at read time.

**Room key normalisation.** There is no rooms table. A room is identified by `room_key = UPPER(TRIM(block))-UPPER(TRIM(room_number))`, so `b-223 ` and `B-223` are the same room, while `B-223` and `C-223` are different rooms. Occupants are derived live from the active roster. Requests, history and the 14-day cooldown belong to the room key, so they survive occupant changes.

#### v4.0 Pantry Booking Tables (3 new, 23 total)
v4.0 (migration [`drizzle/0005_pantry_v4.sql`](drizzle/0005_pantry_v4.sql), additive only) adds:

21. **`pantry_bookings`**: One row per booking, never deleted. It stores the `student_id` with `name_snapshot`, `roll_number_snapshot` and `block_room_snapshot` frozen at booking, the `status` (CHECK `active` or `ended`), `started_at` and `ended_at`, and who closed it (`closed_by_type` CHECK `boarder`, `smc` or `admin`, `closed_by_id`, optional `close_reason`). Lifecycle CHECKs: an active row has no end fields and an ended row has `ended_at` and a closer; `ended_at >= started_at`; a boarder close must be by the booking's own student and carries no reason. The partial unique index `pantry_bookings_one_active_uq` on `status` where `status = 'active'` allows **one active booking, hostel-wide**.
22. **`pantry_settings`**: A single row (CHECK `id = 1`), seeded by the migration with booking enabled. The disabled-fields CHECK requires that an enabled row has no disabled fields and a disabled row has a non-blank reason, who disabled it (`smc` or `admin`) and when.
23. **`pantry_availability_events`**: Append-only history of every Disable and Enable: `action` (CHECK `enabled` or `disabled`), the reason (required for `disabled`), the actor type (CHECK `smc` or `admin`) and id, and the time.

Plus an additive change to **`notifications`** (ADR-v4-01): `request_id` becomes nullable, a nullable `pantry_booking_id` FK is added, a CHECK requires exactly one of the two, and pantry rows go to students only. The new kind `pantry_closed` tells a boarder that the SMC or an admin closed their booking, with the reason when one was given. The cleaning notification readers inner-join `cleaning_requests`, so they never list or count pantry rows.

---

## 🔒 Security Architecture & Hardening

Security is enforced at the edge, server action layer, and database constraints:

### 1. HTTP Security Headers
Every HTTP response is guarded by strict security headers declared in [`src/middleware.ts`](src/middleware.ts):
```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()
```

### 2. Session Isolation & Token Security
- Five separate `HttpOnly`, `SameSite=Lax` cookies:
  - `boarder_session` (14 days)
  - `smc_session` (7 days)
  - `admin_session` (24 hours)
  - `canteen_session` (7 days, v2.0)
  - `cleaner_session` (7 days, v3.0)
- Signed using **Jose JWT** (`HS256`) with a 64-character secret.
- Session tokens **do not slide**, closing session fixation attack vectors.
- Production environment enforces `Secure` cookie transmission over HTTPS.

**Role-checked sessions & server-action guards (v2.0).** All four roles share one `JWT_SECRET`, so a valid signature alone does not prove the role. Every session getter in [`src/lib/auth.ts`](src/lib/auth.ts) therefore also checks the `role` claim, and a token placed in another role's cookie (for example a boarder token in `admin_session`) is rejected; existing sessions keep working without a re-login. Every exported server action re-checks its own role guard (`admin-guard`, `boarder-guard`, `canteen-guard`) before touching the database, and [`tests/server-action-guards.test.ts`](tests/server-action-guards.test.ts) audits that no action ships without one.

**Room Cleaning hardening (v3.0).**
- **Cleaner cookie and role-checked getters**: the cleaner role has its own `cleaner_session` cookie and role-checked getter (`getCleanerSession` / `getVerifiedCleanerSession` in [`src/lib/auth.ts`](src/lib/auth.ts)), so a token from any other role is rejected on `/cleaner`, and a cleaner token cannot reach boarder, SMC or admin routes.
- **Active-account guards**: cleaner and SMC cleaning actions use `getActiveCleaner` ([`src/lib/cleaner-guard.ts`](src/lib/cleaner-guard.ts)) and `getActiveSmcUser` ([`src/lib/smc-guard.ts`](src/lib/smc-guard.ts)), which re-read `is_active` from the database, so a deactivated account is refused even with an unexpired cookie. The SMC decision SQL re-checks it too.
- **CSRF / origin gate**: the middleware matcher covers `/cleaning`, `/cleaner`, `/smc/cleaning` and `/admin/cleaning` with all their sub-routes, so every new route gets the same cross-origin `403` check on mutations.
- **Zod on all mutations**: every cleaning server action parses its form input with Zod schemas before touching the database.
- **No client-supplied identities**: room, student and cleaner ids are never taken from the client. They come from the session and the live roster; a request id is only a lookup key that the SQL re-checks.
- **Audited decisions**: SMC Cleaned / Cancel cleaning, cleaner account changes and schedule changes all write `audit_log` rows, visible at `/admin/cleaning/audit`.
- **Never cached**: the service worker ([`public/sw.js`](public/sw.js)) never caches `/cleaner`, `/cleaning`, `/smc/cleaning` or `/admin/cleaning`, because they show phone numbers and approval IPs.

**Pantry Booking hardening (v4.0).**
- **Active-account guards**: the SMC and admin pantry pages and writes use `getActiveSmcUser` ([`src/lib/smc-guard.ts`](src/lib/smc-guard.ts)) and `getActiveAdmin` ([`src/lib/admin-guard.ts`](src/lib/admin-guard.ts)), which re-read `is_active` from the database, so a deactivated account's valid cookie gets no pantry data. The staff close, disable and enable SQL re-checks `is_active` inside the same statement.
- **Ids only from the session**: the student, SMC and admin ids come from the session, never from the client. A boarder can end only their own booking, and their history and notices are scoped to their own id.
- **Occupant identity hidden**: other boarders see only that the pantry is occupied, with the start time and duration; never the name, room, roll number or phone (ADR-v4-02). Staff see the full booking.
- **CSRF / origin gate**: the middleware matcher covers the boarder pantry page, `/smc/pantry` and `/admin/pantry` with all their sub-routes, so their mutations get the same cross-origin `403` check.
- **Audited decisions**: Close booking, Disable booking and Enable booking each write an `audit_log` row in the same statement, visible at `/admin/pantry/audit`.
- **Never cached**: the service worker (cache `smc-complaint-v8`) never caches the boarder pantry page, `/smc/pantry` or `/admin/pantry`, because they show who holds the pantry.

### 3. CSRF & Mutation Origin Verification
All state-modifying requests (`POST`, `PUT`, `PATCH`, `DELETE`) are verified in `src/middleware.ts` by comparing incoming `Origin` and `Host` headers. External cross-origin requests are rejected with `403 Forbidden`.

### 4. Brute-Force & Denial-of-Service Defense
- **5 Failed Login Attempts** within 15 minutes trigger an automated **15-minute ban** recorded in `lockouts`.
- Per-meal limits (3/meal) and per-day limits (6/day per student, 40/day per IP) prevent dining hall denial-of-service floods.
- Zero Redis dependency — all atomic counters are evaluated using indexed SQL queries.

---

## 🎨 Design System & Performance Budget

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       1-BIT RETRO TERMINAL DESIGN SPEC                      │
├─────────────────────┬───────────────────────────────────────────────────────┤
│ Background Color    │ #ffffff (Pure White)                                  │
│ Foreground Color    │ #000000 (Pure Black)                                  │
│ Disabled / Muted    │ #767676 (Medium Gray - WCAG AAA compliant)            │
│ Border Width        │ 2px solid #000000                                     │
│ Border Radius       │ 0px !important (Strict Sharp Pixel Corners)           │
│ Box Offset Shadow   │ 3px 3px 0px #000000                                   │
│ Primary Font        │ "Times New Roman", Times, serif (Universal System Font)│
│ Mobile Payload      │ 38.12 KB total transfer (strictly under 50 KB budget) │
└─────────────────────┴───────────────────────────────────────────────────────┘
```

The design system lives entirely in [`src/app/globals.css`](src/app/globals.css) and uses custom CSS properties:
- `--bg`: `#ffffff`
- `--fg`: `#000000`
- `--disabled`: `#767676`
- `--border-width`: `2px`
- `--shadow-offset`: `3px`

All buttons, inputs, dropdowns, and cards feature sharp 0px corners, high-contrast offset drop shadows, and visual feedback upon `:active` press (`transform: translate(2px, 2px)`).

### Room Cleaning styles and budgets (v3.0)
`globals.css` is held under **20,000 bytes**, so v3.0 adds no global styles. Cleaning styles are route-scoped instead:
- [`src/app/cleaning.css`](src/app/cleaning.css) (under 6,144 bytes) is shared cleaning styling, imported by the `/cleaning` and `/cleaner` segment layouts and never by the root layout. Every selector starts with `.cl-`.
- [`src/app/cleaner/cleaner.css`](src/app/cleaner/cleaner.css) (under 4,096 bytes) holds cleaner-only styles, so they do not count toward the boarder `/cleaning` budget.
- The admin cleaning pages use the global classes only.

Budgets enforced by [`tests/bundle-performance.test.ts`](tests/bundle-performance.test.ts) (source-byte proxies, as in v1.0 and v2.0):
- **Boarder, per route**: font + `globals.css` + `cleaning.css` + the route's own files stay under **51,200 bytes** for each `/cleaning` route. The notifications list lives on `/cleaning/notifications` so it does not count against `/cleaning`.
- **Cleaner**: each `/cleaner` route stays under **64 KB**.
- **Touch targets**: buttons, inputs, choice pills and the cleaner's nav, day tabs and slot rows are at least **48 px** tall, for use on a phone with one hand.

### Pantry styles and budgets (v4.0)
v4.0 adds no global styles either:
- [`src/app/pantry/pantry.css`](src/app/pantry/pantry.css) (under 2,048 bytes) is route-scoped. Every selector starts with `.pa-`, and only the boarder pantry segment layout ([`src/app/pantry/layout.tsx`](src/app/pantry/layout.tsx)) imports it, never the root layout.
- The SMC and admin pantry pages use the global classes only, with no stylesheet of their own.
- Budgets enforced by [`tests/bundle-performance.test.ts`](tests/bundle-performance.test.ts): font + `globals.css` + `pantry.css` + the refresh component + the route's own files stay under **51,200 bytes** for the boarder pantry route, and font + `globals.css` + the refresh component + the page and the pantry components it reaches stay under **51,200 bytes** for every SMC and admin pantry route.

---

## ⚡ Core Business Logic & Algorithms

### 1. Dynamic Academic Year of Study Calculation
The student's year of study is computed on-the-fly using an Asia/Kolkata **1 July** academic calendar cutoff:
```typescript
const currentYear = istDate.getFullYear();
const currentMonth = istDate.getMonth() + 1; // 1 to 12
const academicStartYear = currentMonth >= 7 ? currentYear : currentYear - 1;
const yearNumber = academicStartYear - yearOfJoining + 1;

// Mapped to ordinal strings: "1st Year", "2nd Year", "3rd Year", "4th Year", "5th Year"
```
If the calculated year is less than 1 or greater than 6, it flags safely as `"Check roster"`.

### 2. Gala Dinner Replacement Engine
When an administrator registers a Gala date (`YYYY-MM-DD`) in `/admin/gala`, the portal checks today's date in Asia/Kolkata time. If active:
- The standard `"Dinner"` meal option is replaced with `"Gala Dinner"` in the UI form.
- The backend validates `"gala_dinner"` submissions and deducts from the evening meal rate-limit quota.

### 3. In-Process Serverless Document Exports
Document generation runs completely in-process using standard JavaScript streaming without heavy headless browsers:
- **Excel Generation**: [SheetJS](https://sheetjs.com/) builds binary workbook buffers with formatted column widths and header styles in milliseconds.
- **PDF Generation**: [PDFKit](https://pdfkit.org/) streams clean monochrome tabular layouts directly to Node buffers and `NextResponse`.

### 4. Room Cleaning Rules (v3.0)
The pure rules live in [`src/lib/cleaning-rules.ts`](src/lib/cleaning-rules.ts) (IST, no imports); the SQL that enforces them is built in [`src/lib/cleaning-sql.ts`](src/lib/cleaning-sql.ts).

**Slots.** Slots are generated from the schedule, not stored: **20 minutes each from 11:00 AM**, and the cleaning day ends at **5:30 PM**, so there are **19 slots** a day (the last is 5:00 to 5:20 PM). Slots run **every day** and can be booked for **today + 2 days**. The first slot, day end, working days and horizon are all admin-configurable at `/admin/cleaning/schedule`. Only disabled slots and requests are stored, so a schedule change never alters an existing request. A slot is bookable only if it is in the horizon, has not started, is not disabled and is not held by another request.

**The 14-day rule (IST).** A room is eligible again from the IST calendar date of its last **Done** + 14 days. For example, a cleaning marked Done on 19 Dec makes any slot from 2 Jan bookable, and the room may pre-book that slot as soon as it enters the horizon. Only **completed** cleanings count: cancelled, denied, expired and SMC-cancelled requests start no cooldown. The cooldown belongs to the room key, so it survives occupant changes. The check runs inside the booking `INSERT`, and it cannot race because a room has at most one open request.

**State machine.** Eight statuses and exactly nine allowed transitions, each with one actor:

```mermaid
stateDiagram-v2
    [*] --> booked: boarder books a slot
    booked --> active: cleaner marks Active (own IST day only)
    booked --> cancelled_by_boarder: boarder cancels before the slot starts
    booked --> denied_by_cleaner: cleaner cancels the booking (optional reason)
    booked --> expired: system, at the day end
    active --> pending_approval: any active cleaner marks Done
    active --> expired: system, at the day end
    pending_approval --> completed: boarder approves
    pending_approval --> completed: SMC marks Cleaned
    pending_approval --> cancelled_by_smc: SMC cancels the cleaning
    completed --> [*]
    cancelled_by_boarder --> [*]
    denied_by_cleaner --> [*]
    expired --> [*]
    cancelled_by_smc --> [*]
```

- Every transition is one conditional `UPDATE … WHERE status IN (…) RETURNING` whose allowed from-states are derived from the same transition table, with its status event (and notifications or audit row) inserted in the same statement. Neither a boarder nor a cleaner can cancel an Active request.
- **Delayed is derived**, not stored: a Booked request whose slot has started without being marked Active is shown as Delayed.
- **Lazy expiry at 5:30 PM, no cron**: a Booked or Active request that is not marked Done by the day end becomes `expired` through a sweep that runs at the start of every cleaning page load and action. Expiry starts no cooldown. It is the one system exception to "Active cannot be cancelled".
- **Approval exactly once**: marking Done does not complete a cleaning. Either one occupant approves it, or the SMC marks it Cleaned or cancels it. The guarded `UPDATE` lets only the first of these win; a second attempt changes nothing. Approval leaves `done_at` untouched, so the 14 days count from the Done date.
- **Concurrency**: the five races (two rooms on one slot, roommates booking at once, cancel vs activate, double approval, disable slot vs book) are proven on a local PostgreSQL 17 harness with real concurrent connections (see [Database Proof Harness](#database-proof-harness-not-part-of-npm-test)).

### 5. Pantry Booking Rules (v4.0)
The pure rules live in [`src/lib/pantry-rules.ts`](src/lib/pantry-rules.ts); the guarded SQL is built in [`src/lib/pantry-sql.ts`](src/lib/pantry-sql.ts).

**Availability is derived from two facts**: whether booking is enabled (the `pantry_settings` row) and whether a booking is active.
- An active booking exists: **Occupied**, whether or not booking is enabled. The owner still sees the confirmation card and End booking.
- No active booking and booking disabled: **Temporarily unavailable**, with the reason.
- No active booking and booking enabled: **Available**.

**Booking.** Booking is possible 24/7, with no time slots, no future reservations and no auto-end: a booking stays active until the boarder ends it or the SMC or an admin closes it. Book is one guarded `INSERT` that checks, in the same statement, that the boarder's roster row is active, booking is enabled and no booking is active, and snapshots the name, roll number and block-room with a server timestamp.

**Lifecycle.** `active` to `ended` is the only transition, and an ended booking is never reopened. It is closed in one of three ways: `closed_by_boarder` (the owner ends it), `closed_by_smc` or `closed_by_admin` (optional reason; audited; the boarder gets a `pantry_closed` notice). Disable booking never ends an active booking.

**Concurrency.** Every state change is one guarded statement, and the five races are decided in the database:
- **Two boarders book at once**: the partial unique index lets exactly one succeed; the loser's `23505` becomes "Someone just booked the pantry."
- **Disable racing a book**: the booking `INSERT` locks the settings row `FOR SHARE`, so whichever commits first decides; if Disable wins, the book is refused with "Pantry booking was just disabled."
- **Owner end racing a staff close**: both are `UPDATE … WHERE id = $1 AND status = 'active' RETURNING`; exactly one wins and the other gets "This booking has already ended."
- **Book racing a close**: the guarded `INSERT` sees the committed state or loses on the index, so there are never two active bookings.
- **Two Disables or two Enables**: each is a conditional `UPDATE` on the settings row guarded on its current value, with the history row in the same statement; the redundant one gets "Booking is already disabled" or "Booking is already enabled".

All five are proven on a local PostgreSQL 17 harness with real concurrent connections (see [Database Proof Harness](#database-proof-harness-not-part-of-npm-test)).

---

## 📁 Repository Structure

```
manas-mess-complaints/
├── drizzle/
│   ├── 0004_cleaning_v3.sql        # v3.0 migration: the 6 Room Cleaning tables (additive)
│   └── 0005_pantry_v4.sql          # v4.0 migration: the 3 pantry tables, notifications change, settings seed (additive)
├── public/
│   ├── fonts/
│   │   └── vt323.woff2             # Self-hosted subsetted font (17.52 KB)
│   ├── manifest-cleaner.json       # v3.0 cleaner PWA manifest (scope /cleaner)
│   └── sw.js                       # Service worker (cache v8; never caches cleaning or pantry pages)
├── src/
│   ├── actions/                    # Next.js Server Actions
│   │   ├── admin-auth.ts           # Admin login, secondary admin creation
│   │   ├── admin-smc.ts            # SMC user provisioning & password reset
│   │   ├── boarder-auth.ts         # Boarder login & session termination
│   │   ├── cleaner-auth.ts         # v3.0 cleaner login & logout
│   │   ├── cleaner-todo.ts         # v3.0 cleaner Active / Done / Cancel booking, slot blocks
│   │   ├── cleaning-boarder.ts     # v3.0 boarder book / cancel / approve
│   │   ├── cleaning-manage.ts      # v3.0 admin cleaner accounts
│   │   ├── cleaning-schedule.ts    # v3.0 admin cleaning schedule
│   │   ├── gala.ts                 # Gala dinner scheduler actions
│   │   ├── moderation.ts           # Complaint soft-deletion & restoration
│   │   ├── pantry-admin.ts         # v4.0 admin Close / Disable / Enable pantry booking
│   │   ├── pantry-boarder.ts       # v4.0 boarder Book / End pantry booking
│   │   ├── pantry-smc.ts           # v4.0 SMC Close / Disable / Enable pantry booking
│   │   ├── roster.ts               # Roster parser & atomic delta engine
│   │   ├── security.ts             # Lockout clearing actions
│   │   ├── smc-auth.ts             # SMC login & logout actions
│   │   ├── smc-cleaning.ts         # v3.0 SMC Cleaned / Cancel cleaning
│   │   └── submit-complaint.ts     # Anti-abuse validation & submission
│   ├── app/                        # App Router Pages & Layouts
│   │   ├── admin/                  # Admin console pages
│   │   │   ├── cleaning/           # v3.0 admin cleaning: accounts, schedule, bookings, approvals, slots, audit
│   │   │   └── pantry/             # v4.0 admin pantry: status, history, availability, audit
│   │   ├── api/                    # Streaming export endpoints
│   │   ├── cleaner/                # v3.0 cleaner PWA: login, To-Do, slots, notifications, cleaner.css
│   │   ├── cleaning/               # v3.0 boarder Room Cleaning and notifications
│   │   ├── done/                   # Boarder submission confirmation
│   │   ├── login/                  # Boarder authentication page
│   │   ├── pantry/                 # v4.0 boarder pantry booking, pantry.css
│   │   ├── smc/                    # SMC review feed & archive pages
│   │   │   ├── cleaning/           # v3.0 SMC pending approvals
│   │   │   └── pantry/             # v4.0 SMC pantry status and history
│   │   ├── cleaning.css            # v3.0 route-scoped cleaning styles
│   │   ├── globals.css             # Sticker design tokens, base and components
│   │   ├── layout.tsx              # Root HTML wrapper with Times New Roman typography
│   │   └── page.tsx                # Boarder complaint submission form
│   ├── components/
│   │   ├── NotificationBell.tsx    # v3.0 bell with unread count
│   │   ├── cleaner/                # v3.0 cleaner live refresh (also used by the pantry pages)
│   │   └── pantry/                 # v4.0 staff pantry panel, dialog, history table, filters, pager, tabs
│   ├── db/
│   │   ├── index.ts                # Neon Serverless PostgreSQL connection
│   │   ├── schema.ts               # 23 Drizzle relational tables
│   │   └── seed.ts                 # Sample seed script for development
│   ├── lib/                        # Core utilities & domain logic
│   │   ├── admin-cleaning*.ts      # v3.0 admin filters, views and SQL
│   │   ├── auth.ts                 # Jose JWT signing & cookie helpers
│   │   ├── cleaner-accounts.ts     # v3.0 cleaner account validation
│   │   ├── cleaner-guard.ts        # v3.0 getActiveCleaner
│   │   ├── cleaner-todo*.ts        # v3.0 To-Do ordering and data
│   │   ├── cleaning-boarder.ts     # v3.0 boarder form parsing and display
│   │   ├── cleaning-db.ts          # v3.0 booking, eligibility and expiry sweep calls
│   │   ├── cleaning-notifications.ts # v3.0 notification recipients and copy
│   │   ├── cleaning-rules.ts       # v3.0 pure IST rules: slots, 14 days, transitions
│   │   ├── cleaning-sql.ts         # v3.0 guarded SQL builders
│   │   ├── date-utils.ts           # Asia/Kolkata timezone & cutoffs
│   │   ├── env-check.ts            # Pre-flight environment diagnostics
│   │   ├── export.ts               # SheetJS & PDFKit document streaming
│   │   ├── gala.ts                 # Gala date lookup helper
│   │   ├── notifications-db.ts     # v3.0 notification lists and mark-read
│   │   ├── pantry-boarder*.ts      # v4.0 boarder pantry view model and session-scoped reads
│   │   ├── pantry-db.ts            # v4.0 pantry status read and runner bindings
│   │   ├── pantry-history*.ts      # v4.0 history filters, view models and read SQL
│   │   ├── pantry-rules.ts         # v4.0 pure pantry rules: availability, durations, error copy
│   │   ├── pantry-runner.ts        # v4.0 runners: typed outcomes, refusals explained
│   │   ├── pantry-sql.ts           # v4.0 guarded SQL builders: book, end, close, disable, enable
│   │   ├── pantry-staff.ts         # v4.0 staff pantry view model, dialogs and reasons
│   │   ├── qr.ts                   # Resolution-independent vector SVG QR
│   │   ├── smc-cleaning*.ts        # v3.0 SMC queue and decisions
│   │   └── smc-guard.ts            # v3.0 getActiveSmcUser
│   └── middleware.ts               # Edge security headers & route guards
├── tests/                          # Automated test suites (run by `npm test`)
│   └── db/                         # v3.0 and v4.0 local PostgreSQL proof harnesses (not in `npm test`)
├── drizzle.config.ts               # Drizzle kit schema & migration config
├── next.config.ts                  # Next.js framework configuration
├── tsconfig.json                   # Strict TypeScript compiler options
├── DEPLOYMENT.md                   # Production deployment manual
└── package.json                    # Project dependencies & scripts
```

---

## ⚙️ Environment Variables Reference

| Variable Name | Required | Default / Format | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | `postgresql://user:pass@ep-xxx-pooler.neon.tech/neondb?sslmode=require` | Neon Serverless PostgreSQL pooled connection string. |
| `JWT_SECRET` | **Yes** | 64-character hexadecimal string | Secret key for signing Jose JWT session cookies. |
| `SUPER_ADMIN_USERNAME` | **Yes** | `admin` | Username for the primary Super Administrator account. |
| `SUPER_ADMIN_PASSWORD` | **Yes** | Complex password string | Password used to auto-bootstrap Super Admin on first run. |
| `NEXT_PUBLIC_APP_URL` | **Yes** | `https://manas-mess.vercel.app` | Canonical site URL (encoded into table QR codes). |
| `NEXT_PUBLIC_SITE_URL` | No | Matches `NEXT_PUBLIC_APP_URL` | Secondary canonical site origin fallback. |
| `NODE_ENV` | No | `production` / `development` | Node environment flag (`production` enforces HTTPS cookies). |
| `CANTEEN_SEED_PASSWORD` | No | Commented out in `.env.example` | **Dev seed only**: password of the sample canteen account created by `npm run db:seed`. Never set it in production or on Vercel. |

---

## 🛠️ Local Setup & Development

### 1. Prerequisites
- **Node.js**: v18.18+ or v20+
- **npm**: v9+
- A free **Neon Serverless PostgreSQL** database ([neon.tech](https://neon.tech))

### 2. Clone & Install
```bash
git clone https://github.com/aditya-prabhakar-13/manas-mess-complaints.git
cd manas-mess-complaints
npm install
```

### 3. Configure Local Environment
Create `.env.local`:
```bash
cp .env.example .env.local
```

Generate a secure 64-character JWT secret:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Fill in your `.env.local`:
```env
DATABASE_URL=postgresql://neondb_owner:password@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
JWT_SECRET=your_generated_64_character_hex_secret
SUPER_ADMIN_USERNAME=admin
SUPER_ADMIN_PASSWORD=replace_with_strong_administrative_password
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_SITE_URL=http://localhost:3000
NODE_ENV=development
```

### 4. Push Database Schema & Seed Data
```bash
# Apply the committed migrations (drizzle/) to your dev database
npm run db:migrate

# Seed sample students, admin, SMC rep and a sample canteen account (LOCAL DEV DATABASE ONLY)
npm run db:seed
```

- `npm run db:generate` is only needed **after you edit `src/db/schema.ts`**: it writes a new migration file to commit. It is never part of a deploy.
- `npm run db:seed` is for **local development databases only — never run it against production**. It creates sample accounts with known passwords (the canteen one uses `CANTEEN_SEED_PASSWORD` if set, otherwise a dev default).
- Upgrading an existing v1.0 production deployment to v2.0: follow [DEPLOYMENT.md §6](DEPLOYMENT.md#6-upgrading-an-existing-v10-deployment-to-v20-canteen-ordering).
- Upgrading an existing v2.0 production deployment to v3.0: follow [DEPLOYMENT.md §7](DEPLOYMENT.md#7-upgrading-an-existing-v20-deployment-to-v30-room-cleaning).

### 5. Launch Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000), log in as a boarder and pick **Mess Feedback** or **Canteen Ordering** on the home chooser.

---

## 🧪 Testing & Quality Assurance

`npm test` runs every suite listed in `package.json`'s `test` script, verifying every critical layer:

```bash
# Run all automated tests
npm test

# Run TypeScript compiler check
npm run typecheck

# Validate production build bundle
npm run build
```

### Test Suite Directory
| Test File | Verification Domain |
|---|---|
| [`tests/date-utils.test.ts`](tests/date-utils.test.ts) | Asia/Kolkata timezone math, 1 July academic year cutoff, and day bounds. |
| [`tests/auth.test.ts`](tests/auth.test.ts) | Jose JWT token generation, verification, and cookie parsing. |
| [`tests/boarder-auth.test.ts`](tests/boarder-auth.test.ts) | Boarder login validation, active student verification, and lockout handling. |
| [`tests/complaint-limits.test.ts`](tests/complaint-limits.test.ts) | Per-meal (3), per-day (6), and per-IP (40) rate limit rules. |
| [`tests/gala.test.ts`](tests/gala.test.ts) | Dynamic Gala Dinner date matching and meal substitution. |
| [`tests/complaint-submission.test.ts`](tests/complaint-submission.test.ts) | Zod schema validation, honeypot detection, and 24h content deduplication. |
| [`tests/smc-auth.test.ts`](tests/smc-auth.test.ts) | SMC authentication, bcrypt verification, and session cookies. |
| [`tests/complaints-query.test.ts`](tests/complaints-query.test.ts) | Active feed query generation, pagination, and meal filtering. |
| [`tests/archive-query.test.ts`](tests/archive-query.test.ts) | Query-time monthly archival rollover boundary logic. |
| [`tests/export.test.ts`](tests/export.test.ts) | SheetJS Excel and PDFKit document generation. |
| [`tests/admin-auth.test.ts`](tests/admin-auth.test.ts) | Super admin auto-bootstrap, secondary admin creation (cap of 3), and audit logging. |
| [`tests/roster-parser.test.ts`](tests/roster-parser.test.ts) | CSV/XLSX parsing, block validation, duplicate roll detection, and delta calculations. |
| [`tests/admin-management.test.ts`](tests/admin-management.test.ts) | SMC user provisioning with one-time passwords and Gala date scheduler. |
| [`tests/moderation-lockouts.test.ts`](tests/moderation-lockouts.test.ts) | Complaint soft-deletion with mandatory justification, restoration, and lockout clearing. |
| [`tests/qr-generator.test.ts`](tests/qr-generator.test.ts) | Pure SVG vector QR code generation. |
| [`tests/admin-export.test.ts`](tests/admin-export.test.ts) | Full system backup endpoints (complaints, roster, audit, logs) in XLSX and PDF. |
| [`tests/security-hardening.test.ts`](tests/security-hardening.test.ts) | Security headers (HSTS, strict CSP), edge route defense, CSRF origin checks, and race conditions. |
| [`tests/acceptance-criteria.test.ts`](tests/acceptance-criteria.test.ts) | End-to-end verification of all 12 SPEC Success Criteria. |
| [`tests/bundle-performance.test.ts`](tests/bundle-performance.test.ts) | Font and critical-asset size budgets, design tokens declared, every radius a token. |
| [`tests/env-validation.test.ts`](tests/env-validation.test.ts) | Production env validation, plus docs consistency: every env var in `src/` is in `.env.example` and every migration is named in `DEPLOYMENT.md`; this README lists every v3.0 and v4.0 page route and every suite, names only the live service worker cache, and its table counts match the schema. |
| [`tests/home-routing.test.ts`](tests/home-routing.test.ts) | Middleware guards for the home chooser `/`, `/feedback` and the student canteen routes, plus CSRF checks on them. |
| [`tests/canteen-auth.test.ts`](tests/canteen-auth.test.ts) | Canteen staff session, middleware guards on staff routes and cross-role cookie isolation. |
| [`tests/canteen-manage.test.ts`](tests/canteen-manage.test.ts) | Admin creation, reset and deactivation of canteen staff accounts. |
| [`tests/canteen-menu.test.ts`](tests/canteen-menu.test.ts) | Menu rules: prices, optional half price, stock/hidden flags and the Open/Closed switch. |
| [`tests/canteen-menu-guards.test.ts`](tests/canteen-menu-guards.test.ts) | Role guards on staff and admin menu actions. |
| [`tests/canteen-orders.test.ts`](tests/canteen-orders.test.ts) | Order rules, cart parsing, Half/Full pricing and the student role guard. |
| [`tests/canteen-orders-guards.test.ts`](tests/canteen-orders-guards.test.ts) | Role guards on student order actions. |
| [`tests/canteen-desk.test.ts`](tests/canteen-desk.test.ts) | Desk status transitions (accept, deliver, reject) and the staff role guard. |
| [`tests/canteen-desk-guards.test.ts`](tests/canteen-desk-guards.test.ts) | Role guards on desk actions. |
| [`tests/desk-live.test.ts`](tests/desk-live.test.ts) | Desk polling interval, new-order highlight and ENABLE SOUND beep logic. |
| [`tests/session-roles.test.ts`](tests/session-roles.test.ts) | Role-checked session getters reject cross-role tokens. |
| [`tests/server-action-guards.test.ts`](tests/server-action-guards.test.ts) | Audit that every exported server action calls its role guard. |
| [`tests/canteen-validators-zod.test.ts`](tests/canteen-validators-zod.test.ts) | Zod schemas for canteen inputs give the same results as the former hand-written parsers. |
| [`tests/acceptance-v2.test.ts`](tests/acceptance-v2.test.ts) | The v2.0 Canteen Ordering SPEC success criteria, against real source, validators and built SQL. |
| [`tests/cleaning-rules.test.ts`](tests/cleaning-rules.test.ts) | v3.0 pure IST rules: slot generation, horizon, the 14-day eligible date, Delayed, and the 9 allowed transitions out of the full status × actor grid. |
| [`tests/cleaning-schema.test.ts`](tests/cleaning-schema.test.ts) | v3.0 migration `0004_cleaning_v3` is additive only, and the status lists in its SQL predicates match `cleaning-rules.ts`. |
| [`tests/cleaner-accounts.test.ts`](tests/cleaner-accounts.test.ts) | Cleaner account helpers (username, display name, optional phone, one-time password, audit names) and the pre-DB part of the cleaner guard. |
| [`tests/cleaner-auth.test.ts`](tests/cleaner-auth.test.ts) | Cleaner session, middleware guards on `/cleaner` and isolation from the boarder, canteen, SMC and admin sessions in both directions. |
| [`tests/cleaner-pwa.test.ts`](tests/cleaner-pwa.test.ts) | Cleaner PWA manifest (id, start URL and scope `/cleaner`), its layout link, and a service worker that never caches cleaner pages. |
| [`tests/cleaner-manage.test.ts`](tests/cleaner-manage.test.ts) | Admin create, reset and deactivate of cleaner accounts, with audit rows that never log a secret. |
| [`tests/cleaning-sql.test.ts`](tests/cleaning-sql.test.ts) | Boarder booking, cancel and expiry sweep SQL builders (guards, partial-index conflicts, bound parameters). |
| [`tests/cleaning-boarder.test.ts`](tests/cleaning-boarder.test.ts) | Boarder form parsing (slot, phone choice) and the `/cleaning` display helpers. |
| [`tests/cleaning-boarder-actions.test.ts`](tests/cleaning-boarder-actions.test.ts) | Boarder cleaning data layer and actions: guard first, expiry sweep, no client-supplied ids. |
| [`tests/cleaning-boarder-pages.test.ts`](tests/cleaning-boarder-pages.test.ts) | `/cleaning`, `/cleaning/notifications` and the home tile: fresh roster room, mark on open, design rules. |
| [`tests/cleaner-sql.test.ts`](tests/cleaner-sql.test.ts) | Cleaner Active, Done, Cancel booking (with optional close) and slot disable / enable SQL builders. |
| [`tests/cleaner-todo.test.ts`](tests/cleaner-todo.test.ts) | To-Do ordering, Delayed, day tabs, deny reason (200 characters) and the cleaner date parser. |
| [`tests/cleaner-todo-actions.test.ts`](tests/cleaner-todo-actions.test.ts) | Cleaner To-Do data layer and actions: active-cleaner guard first, expiry sweep, slot lock batch. |
| [`tests/cleaner-todo-pages.test.ts`](tests/cleaner-todo-pages.test.ts) | Cleaner pages and assets: guard order, no roll numbers, call links, notifications page and bell. |
| [`tests/cleaning-notifications.test.ts`](tests/cleaning-notifications.test.ts) | Notification recipients (never the actor), and the notification text for boarders and cleaners. |
| [`tests/smc-cleaning.test.ts`](tests/smc-cleaning.test.ts) | SMC pending approvals: active-SMC guard, Cleaned / Cancel cleaning SQL with its audit row, page source. |
| [`tests/cleaning-notify-sql.test.ts`](tests/cleaning-notify-sql.test.ts) | Notification inserts chained into each transition statement, firing exactly when the transition is allowed. |
| [`tests/notification-bell.test.ts`](tests/notification-bell.test.ts) | The shared notification bell, and that no link prefetches a notifications page (it marks rows read on open). |
| [`tests/admin-cleaning.test.ts`](tests/admin-cleaning.test.ts) | Admin cleaning helpers: tabs, schedule form schema, bookings filters and audit action filter. |
| [`tests/admin-cleaning-sql.test.ts`](tests/admin-cleaning-sql.test.ts) | Admin schedule upsert (active-admin check plus before / after audit row) and the bookings and audit queries. |
| [`tests/admin-cleaning-actions.test.ts`](tests/admin-cleaning-actions.test.ts) | Admin schedule action and admin cleaning data layer: guard first, read-only views. |
| [`tests/admin-cleaning-schedule-page.test.ts`](tests/admin-cleaning-schedule-page.test.ts) | `/admin/cleaning/schedule` page and form source. |
| [`tests/admin-cleaning-bookings-page.test.ts`](tests/admin-cleaning-bookings-page.test.ts) | `/admin/cleaning/bookings` and `/admin/cleaning/bookings/[id]` page sources. |
| [`tests/admin-cleaning-views-page.test.ts`](tests/admin-cleaning-views-page.test.ts) | `/admin/cleaning/approvals`, `/admin/cleaning/slots` and `/admin/cleaning/audit`: read-only, one GET filter form. |
| [`tests/cleaning-validators-zod.test.ts`](tests/cleaning-validators-zod.test.ts) | Zod schemas for the cleaning inputs (slot, cleaner date, also close, phones) give the same results as the former hand-written parsers. |
| [`tests/cleaning-transition-sweep.test.ts`](tests/cleaning-transition-sweep.test.ts) | Every transition builder's bound `status IN (…)` guard equals the 9 SPEC transitions, plus a sequential race-pair model. |
| [`tests/acceptance-v3.test.ts`](tests/acceptance-v3.test.ts) | The 20 v3.0 Room Cleaning acceptance scenarios, V3-1 to V3-20, against real source, rules and built SQL. |
| [`tests/pantry-rules.test.ts`](tests/pantry-rules.test.ts) | v4.0 pure pantry rules: availability, duration labels, booking reference, closure labels, reason parsing, error codes and refusal explainers. |
| [`tests/pantry-schema.test.ts`](tests/pantry-schema.test.ts) | v4.0 migration `0005_pantry_v4` is additive only, seeds exactly the one settings row, and its CHECK lists match `pantry-rules.ts`. |
| [`tests/pantry-sql.test.ts`](tests/pantry-sql.test.ts) | v4.0 pantry Book (settings row share lock), owner end and staff close SQL builders (active-account check, notification and audit row), and the lost-race conflict mapping. |
| [`tests/pantry-runner.test.ts`](tests/pantry-runner.test.ts) | v4.0 pantry runners driven with a scripted executor: typed outcomes, lost race to `pantry_taken`, rethrow of other errors, and each 0-row refusal explained from fresh reads; source checks on the `pantry-db.ts` binding. |
| [`tests/pantry-boarder.test.ts`](tests/pantry-boarder.test.ts) | v4.0 boarder pantry view model (own card, occupied without identity, unavailable, disabled note), tile tag, history rows, redirects and parsers; source checks on the session-scoped reads. |
| [`tests/pantry-boarder-actions.test.ts`](tests/pantry-boarder-actions.test.ts) | v4.0 boarder pantry actions: session guard first, student id from the session only, one guarded runner call each, redirect outside try, revalidation of /pantry and home. |
| [`tests/pantry-boarder-pages.test.ts`](tests/pantry-boarder-pages.test.ts) | v4.0 boarder /pantry segment: guard first, session-scoped reads, no-JS confirm dialogs, occupied view without identity, ended card, history, error state and DESIGN.md rules. |
| [`tests/pantry-staff.test.ts`](tests/pantry-staff.test.ts) | v4.0 staff pantry view model (full active booking, who and when), dialog guards against stale state, whitelisted notices and hrefs, reason rules, and the Close / Disable / Enable flow driven through the real runners. |
| [`tests/pantry-staff-actions.test.ts`](tests/pantry-staff-actions.test.ts) | v4.0 SMC and Admin pantry actions: active-account guard first (getActiveSmcUser, getActiveAdmin), actor from the session only, one guarded statement each, revalidation of the staff pages, /pantry and home, redirect outside try. |
| [`tests/pantry-staff-pages.test.ts`](tests/pantry-staff-pages.test.ts) | v4.0 SMC and Admin pantry pages: guard then active-account check, inactive accounts see no data, one status read with an error state, dialogs only for the current state, role-isolated actions, full booking details for staff, DESIGN.md rules. |
| [`tests/pantry-history.test.ts`](tests/pantry-history.test.ts) | v4.0 pantry history filters (date range, name or roll, block or room, status, closed by), hrefs, pager, history, availability and audit view models, and the history, audit and boarder notice read conditions. |
| [`tests/pantry-history-pages.test.ts`](tests/pantry-history-pages.test.ts) | v4.0 SMC and Admin pantry history pages: guard then active-account check, filters only through the parser, one read with an error state, role isolation, empty and past-the-end states, pager and DESIGN.md rules; admin availability and audit pages and section tabs. |
| [`tests/pantry-authz.test.ts`](tests/pantry-authz.test.ts) | v4.0 pantry authorisation sweep: the active-account guards driven with a stubbed database (an inactive or missing row gives no access), plus the IDOR and deactivated-account sweeps. |
| [`tests/acceptance-v4.test.ts`](tests/acceptance-v4.test.ts) | The 20 v4.0 Pantry Booking acceptance criteria, V4-1 to V4-20, against real source, rules, runners and built SQL. |

### Database Proof Harness (not part of npm test)
[`tests/db/cleaning-booking.pgcheck.ts`](tests/db/cleaning-booking.pgcheck.ts) runs the real Room Cleaning SQL builders against a real PostgreSQL 17 database. It proves what the `npm test` suites can only check on the SQL text:
- **Races**: two rooms on one slot, roommates booking at once, cancel vs activate, double approval and disable slot vs book, run on two real concurrent connections with a forced interleaving.
- **The transition matrix**: every status crossed with every transition builder, where exactly the 9 allowed cells change state.
- **The admin filters**: the schedule upsert and the bookings and audit filters.

It is not in `npm test`. Run it against a throwaway local cluster with migrations `0000` to `0004` applied:
```bash
PGCHECK_PORT=55434 PGCHECK_DB=v3p2 npx tsx tests/db/cleaning-booking.pgcheck.ts
```

> ⚠ **The harness TRUNCATEs tables** (the cleaning tables, students, admins, SMC users, settings and the audit log). Use it only on a **throwaway local PostgreSQL 17 cluster**, never on a database named by `DATABASE_URL`. The script deletes `DATABASE_URL` from its environment and only connects to `127.0.0.1`.

The cleaning harness also passes on a database with migrations `0000` to `0005` applied, so the v4.0 change to `notifications` does not break v3.0.

[`tests/db/pantry.pgcheck.ts`](tests/db/pantry.pgcheck.ts) does the same for v4.0 Pantry Booking. It runs the real builders from `pantry-sql.ts` and `pantry-history-sql.ts` and proves:
- **Races**: the five from [Pantry Booking Rules](#5-pantry-booking-rules-v40) (two boarders booking at once, Disable vs Book in both orders, owner End vs staff Close in both orders, Book vs Close, two Disables and two Enables), on two real concurrent connections with a forced interleaving.
- **Constraints and lifecycle**: the CHECKs, `pantry_bookings_one_active_uq`, book, owner end and staff close, Disable and Enable, the derived availability, and that every refusal gives the right error code and message.
- **The read conditions**: h. the staff history filters, n. the boarder notice join (the IDOR boundary) and u. the pantry audit action filter, each with a control showing the guarded part matters.

Run it against a throwaway local cluster with migrations `0000` to `0005` applied:
```bash
PGCHECK_PORT=55451 PGCHECK_DB=v4p npx tsx tests/db/pantry.pgcheck.ts
```

> ⚠ **The pantry harness TRUNCATEs tables** too (the pantry, cleaning, notification, student, SMC, admin and audit tables) and rewrites the `pantry_settings` row. The same rule applies: a **throwaway local PostgreSQL 17 cluster** only, never a database named by `DATABASE_URL`.

The races are proven on local PostgreSQL only. The production neon-http path for a lost booking race (`23505` on the cleaning partial indexes through `db.batch`, or on `pantry_bookings_one_active_uq`) and the pantry partial unique index itself are not verified live on Neon. This is a documented residual risk: if the mapping fails, the user sees a generic failure, and the database index still prevents a double booking. See [DEPLOYMENT.md §7](DEPLOYMENT.md#7-upgrading-an-existing-v20-deployment-to-v30-room-cleaning) and [DEPLOYMENT.md §8](DEPLOYMENT.md#8-upgrading-an-existing-v30-deployment-to-v40-pantry-booking).

---

## 🚀 Production Deployment Runbook

Deploying to production requires zero paid services:

### Step 1: Create Neon Database
1. Create a free project at [neon.tech](https://neon.tech).
2. Copy the **Pooled connection string** (ends with `-pooler...` and `?sslmode=require`).
3. Run `npm run db:migrate` locally with this string to create all 23 tables. **Never run `npm run db:seed` against production.**

### Step 2: Deploy to Vercel
1. Import the repository into [Vercel](https://vercel.com).
2. Configure the 7 environment variables:
   - `DATABASE_URL`
   - `JWT_SECRET`
   - `SUPER_ADMIN_USERNAME`
   - `SUPER_ADMIN_PASSWORD`
   - `NEXT_PUBLIC_APP_URL`
   - `NEXT_PUBLIC_SITE_URL`
   - `NODE_ENV=production`
3. Click **Deploy**.

### Step 3: First-Run Production Verification
1. Navigate to `https://<your-project>.vercel.app/admin/login`.
2. Sign in with `SUPER_ADMIN_USERNAME` and `SUPER_ADMIN_PASSWORD` to trigger first-run Super Admin account initialization.
3. Upload your official hostel student roster at `/admin/roster`.
4. Provision SMC committee accounts at `/admin/smc`.
5. Print out the dining table QR standees at `/admin/qr` and place them on mess tables.
6. Create canteen staff accounts, add the menu and toggle the canteen Open at `/admin/canteen` (it stays Closed until toggled).
7. Create cleaner accounts at `/admin/cleaning` (the default schedule applies until you change it at `/admin/cleaning/schedule`).
8. Pantry booking starts enabled; manage it at `/smc/pantry` or `/admin/pantry`.

### Upgrading to v3.0 (Room Cleaning)
For an existing v2.0 deployment, run migration `0004_cleaning_v3` with `npm run db:migrate` against production **before** deploying the v3.0 code; otherwise the cleaning pages fail with Postgres error 42P01 until it runs. v3.0 adds no environment variables. The full upgrade, onboarding, cleaner PWA install, service worker and rollback steps are in [DEPLOYMENT.md §7](DEPLOYMENT.md#7-upgrading-an-existing-v20-deployment-to-v30-room-cleaning).

### Upgrading to v4.0 (Pantry Booking)
For an existing v3.0 deployment, run migration `0005_pantry_v4` with `npm run db:migrate` against production **before** deploying the v4.0 code; otherwise the pantry pages fail with Postgres error 42P01 until it runs. As of 2026-12-22 it is already applied to the production database, so running it there is a safe no-op that confirms it. v4.0 adds no environment variables. The full upgrade, smoke test, operating, service worker and rollback steps are in [DEPLOYMENT.md §8](DEPLOYMENT.md#8-upgrading-an-existing-v30-deployment-to-v40-pantry-booking).

For full disaster recovery, rolling update, and operational procedures, see [DEPLOYMENT.md](DEPLOYMENT.md).

---

## 👨‍💻 Credits & License

- **Lead Developer**: Aditya Prabhakar (Welfare Secretary, Manas Hostel, IIT Guwahati)
- **Institution**: Manas Hostel, Indian Institute of Technology Guwahati
- **License**: [MIT License](LICENSE) — free for educational and non-commercial institutional use.
