/**
 * v3.0 Room Cleaning Acceptance Test Suite (Plans 6.7/6.8, NFR-10 to NFR-14).
 * Maps the 20 agreed scenarios V3-1 to V3-20 (.gsd/phases/6/RESEARCH.md §4,
 * user decision) to assertions against real src code: middleware, session
 * tokens, pure IST rules, validators, built (never run) SQL, migration SQL
 * text, and page/component sources. Plan 6.7 writes V3-1 to V3-10; Plan 6.8
 * adds V3-11 to V3-20 and registers the suite in `npm test`.
 * No database. DB-backed proofs live in tests/db/cleaning-booking.pgcheck.ts
 * (local PostgreSQL 17, run separately); this suite only asserts that the
 * named harness scenario exists and is run.
 * Run: npx tsx tests/acceptance-v3.test.ts
 */
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { PgDialect, QueryBuilder } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { middleware } from "../src/middleware";
import {
  signToken,
  COOKIE_ADMIN,
  COOKIE_BOARDER,
  COOKIE_CLEANER,
  COOKIE_SMC,
  ADMIN_SESSION_TTL,
  BOARDER_SESSION_TTL,
  CLEANER_SESSION_TTL,
  SMC_SESSION_TTL,
} from "../src/lib/auth";
import {
  CLEANING_STATUSES,
  DEFAULT_CLEANING_SCHEDULE,
  OPEN_STATUSES,
  SLOT_RELEASING_STATUSES,
  canTransition,
  displayStatus,
  eligibleDate,
  expiresAtFor,
  generateSlots,
  horizonDates,
  isBookableSlot,
  isEligibleOn,
  istInstant,
  notificationsFor,
  roomKey,
  type CleaningActor,
} from "../src/lib/cleaning-rules";
import {
  CLEANING_UNIQUE_CONSTRAINTS,
  DENY_REASON_MAX,
  SMC_AUDIT_ACTIONS,
  SMC_DECISIONS,
  bookingConflictOf,
  buildBoarderApproveSql,
  buildBoarderCancelSql,
  buildBookingInsertSql,
  buildCleanerActivateSql,
  buildCleanerDenySql,
  buildCleanerDoneSql,
  buildDisableSlotSql,
  buildEnableSlotSql,
  buildExpirySweepSql,
  buildSmcResolveSql,
} from "../src/lib/cleaning-sql";
import {
  canBoarderCancel,
  eligibilityView,
  horizonWindow,
  validateSlotChoice,
} from "../src/lib/cleaning-boarder";
import { callTargets, cleanerActionsFor, parseAlsoClose, parseDenyReason, slotRows } from "../src/lib/cleaner-todo";
import { telHref } from "../src/lib/canteen-desk";
import { parseSmcNote } from "../src/lib/smc-cleaning";
import { CLEANER_AUDIT_ACTIONS, generateOneTimePassword, parseCreateCleanerInput } from "../src/lib/cleaner-accounts";
import { EMPTY_BOOKING_FILTERS, ScheduleFormSchema, parseBookingFilters, parseScheduleForm } from "../src/lib/admin-cleaning";
import { adminBookingWhere, buildScheduleUpsertSql } from "../src/lib/admin-cleaning-sql";
import { cleaningRequests } from "../src/db/schema"; // table objects only, no DB client

let passed = 0;
let failed = 0;

function assert(condition: boolean | undefined | null, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

function section(title: string) {
  console.log(`\n── ${title} ${"─".repeat(Math.max(4, 70 - title.length))}`);
}

const ROOT = path.join(__dirname, "..");

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf-8").replace(/^﻿/, "");
}

const BASE = "http://localhost:3000";

function get(pathname: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}${pathname}`, { headers: cookie ? { cookie } : {} });
}

/** Redirect target pathname, or null when the response is not a 307/308. */
function redirectPath(res: Response): string | null {
  if (res.status !== 307 && res.status !== 308) return null;
  const location = res.headers.get("location");
  return location ? new URL(location, BASE).pathname : null;
}

/** Body of `[export] [async] function NAME(` up to the next top-level function/export. */
function functionSource(src: string, name: string): string {
  const start = src.search(new RegExp(`(export )?(async )?function ${name}\\(`));
  if (start === -1) return "";
  const rest = src.slice(start);
  const next = rest.slice(1).search(/\n(export |function |async function |const |\/\/ ─)/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

type Built = { sql: string; params: unknown[] };
const dialect = new PgDialect();
const render = (q: SQL): Built => dialect.sqlToQuery(q);

/** Params bound by the `$n` placeholders inside the first `(...)` after `anchor`. */
function inListParams(q: Built, anchor: RegExp): string[] {
  const m = q.sql.match(new RegExp(`${anchor.source}\\s*\\(([^)]*)\\)`));
  if (!m) return [];
  return [...m[1].matchAll(/\$(\d+)/g)].map((p) => String(q.params[Number(p[1]) - 1]));
}

/** The value bound to the `$n` right after `anchor` (e.g. `r."slot_start" > `). */
function paramAfter(q: Built, anchor: string): unknown {
  const i = q.sql.indexOf(anchor);
  if (i === -1) return undefined;
  const m = q.sql.slice(i + anchor.length).match(/^\s*\$(\d+)/);
  return m ? q.params[Number(m[1]) - 1] : undefined;
}

const sorted = (xs: readonly string[]) => [...xs].map(String).sort();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── Reusable matchers (also exercised by the negative sanity checks) ─────────
const HARNESS_REL = "tests/db/cleaning-booking.pgcheck.ts";
const HARNESS_LABEL = `proven by ${HARNESS_REL} (run separately)`;

/**
 * True when the pgcheck source defines `async function scenario<LETTER>` (or
 * the combined A_B_C function for A, B, C) AND its main runs it.
 */
function harnessHas(letter: string, src: string = read(HARNESS_REL)): boolean {
  const names = [`scenario${letter}`];
  if (["A", "B", "C"].includes(letter)) names.push("scenarioA_B_C");
  return names.some(
    (n) => src.includes(`async function ${n}(): Promise<void>`) && src.includes(`await ${n}();`)
  );
}

type IndexPredicate = { unique: boolean; op: "IN" | "NOT IN"; values: string[] };

/** Parses `CREATE [UNIQUE] INDEX "name" ... WHERE ... "status" [NOT] IN ('a', 'b')` from migration SQL. */
function indexPredicate(migration: string, name: string): IndexPredicate | null {
  const line = migration.split("\n").find((l) => l.includes(`INDEX "${name}"`));
  if (!line) return null;
  const m = line.match(/WHERE\s+(?:"cleaning_requests"\.)?"status"\s+(NOT IN|IN)\s*\(([^)]*)\)/);
  if (!m) return null;
  return {
    unique: /CREATE UNIQUE INDEX/.test(line),
    op: m[1] as "IN" | "NOT IN",
    values: [...m[2].matchAll(/'([^']*)'/g)].map((v) => v[1]),
  };
}

/** V3-2: the slot index is UNIQUE on slot_start, excluding exactly the slot-releasing statuses. */
function slotIndexOk(migration: string): boolean {
  const p = indexPredicate(migration, CLEANING_UNIQUE_CONSTRAINTS.slotHeld);
  const line = migration.split("\n").find((l) => l.includes(`INDEX "${CLEANING_UNIQUE_CONSTRAINTS.slotHeld}"`)) ?? "";
  return (
    p !== null &&
    p.unique &&
    p.op === "NOT IN" &&
    /USING btree \("slot_start"\)/.test(line) &&
    same(sorted(p.values), sorted(SLOT_RELEASING_STATUSES))
  );
}

/** V3-3: the room index is UNIQUE on room_key, over exactly the open statuses. */
function roomIndexOk(migration: string): boolean {
  const p = indexPredicate(migration, CLEANING_UNIQUE_CONSTRAINTS.roomOpen);
  const line = migration.split("\n").find((l) => l.includes(`INDEX "${CLEANING_UNIQUE_CONSTRAINTS.roomOpen}"`)) ?? "";
  return (
    p !== null &&
    p.unique &&
    p.op === "IN" &&
    /USING btree \("room_key"\)/.test(line) &&
    same(sorted(p.values), sorted(OPEN_STATUSES))
  );
}

/**
 * V3-6/V3-10: cancelling takes two taps. The first step is a link (never a
 * submit button) labelled "Cancel booking"; a separate submit button
 * "Confirm cancellation" does the write.
 */
function twoStepCancelOk(src: string): boolean {
  const firstStepLink = /<a\b[^>]*\bhref=[^>]*>\s*Cancel booking\s*<\/a>/.test(src);
  const confirmSubmit = /<button\b[^>]*type="submit"[^>]*>\s*Confirm cancellation\s*<\/button>/.test(src);
  const oneClickSubmit = /<button\b[^>]*type="submit"[^>]*>\s*Cancel booking\s*<\/button>/.test(src);
  return firstStepLink && confirmSubmit && !oneClickSubmit;
}

/** V3-9: every roll-number token (rollNumber, roll_number, RollNumber, ...). */
function rollTokens(src: string): string[] {
  return src.match(/roll_?number/gi) ?? [];
}

/** V3-8: the cleaner manifest is its own app scoped to /cleaner. */
function manifestOk(m: { id?: unknown; start_url?: unknown; scope?: unknown; display?: unknown }): boolean {
  return m.id === "/cleaner" && m.start_url === "/cleaner" && m.scope === "/cleaner" && m.display === "standalone";
}

/** V3-12: every (to, actor) for actor in {boarder, cleaner} that `fn` lets leave "active". */
type TransitionFn = (from: string, to: string, actor: CleaningActor) => boolean;
function activeExitsOf(fn: TransitionFn): string[] {
  const out: string[] = [];
  for (const actor of ["boarder", "cleaner"] as const) {
    for (const to of CLEANING_STATUSES) if (fn("active", to, actor)) out.push(`${to}/${actor}`);
  }
  return out;
}

/** Role guards a cleaning page or action may await before the sweep. */
const GUARD_CALLS = [
  "getVerifiedBoarderSession",
  "getCleanerSession",
  "getActiveCleaner",
  "getSmcSession",
  "getActiveSmcUser",
  "getVerifiedAdminSession",
];

/** Names of the awaited calls in `src`, in order (`await Promise.all(` gives "Promise.all"). */
function awaitedCalls(src: string): string[] {
  return [...src.matchAll(/await\s+([A-Za-z_$][\w$.]*)\s*\(/g)].map((m) => m[1]);
}

/**
 * V3-13: the body awaits at least one role guard, then `safeExpirySweep(`
 * before any other awaited call (the first data read).
 */
function sweepFirstOk(body: string): boolean {
  const calls = awaitedCalls(body);
  const i = calls.indexOf("safeExpirySweep");
  return i >= 1 && calls.slice(0, i).every((c) => GUARD_CALLS.includes(c));
}

/** The source from `export default` to the end (a page component's body). */
function defaultExportBody(src: string): string {
  const i = src.indexOf("export default");
  return i === -1 ? "" : src.slice(i);
}

/** Exported server-action names (`export async function xAction(`). */
function exportedActions(src: string): string[] {
  return [...src.matchAll(/export async function (\w+Action)\(/g)].map((m) => m[1]);
}

/** V3-11: every `buildDisableSlotSql(` call sits in a `db.batch([` whose first statement is the slot lock. */
function disableCallsLockFirst(src: string): boolean {
  const calls = [...src.matchAll(/buildDisableSlotSql\(/g)].map((m) => m.index ?? -1);
  if (calls.length === 0) return false;
  return calls.every((at) => {
    const batch = src.lastIndexOf("db.batch([", at);
    if (batch === -1) return false;
    const inner = src.slice(batch, at);
    const firstExec = inner.indexOf("db.execute(");
    return !inner.includes("]);") && firstExec !== -1 && inner.startsWith("db.execute(buildSlotLockSql(", firstExec);
  });
}

/** The SET list of the first `UPDATE "cleaning_requests" r SET ... WHERE`. */
function setClause(sqlText: string): string {
  return sqlText.match(/UPDATE "cleaning_requests" r SET ([\s\S]*?)\n\s*WHERE /)?.[1] ?? "";
}

/** V3-14: an approval or SMC resolution never rewrites `done_at` (the cooldown anchor). */
function keepsDoneAt(sqlText: string): boolean {
  const set = setClause(sqlText);
  return set.length > 0 && !/"done_at"\s*=/.test(set);
}

/** Every `<form ...>` opening tag in `src`. */
function formTags(src: string): string[] {
  return src.match(/<form\b[^>]*>/g) ?? [];
}

/** V3-18: an oversight page is read-only: every form is method="get" and no server action is imported. */
function readOnlyPageOk(src: string): boolean {
  return formTags(src).every((f) => /\bmethod="get"/.test(f)) && !src.includes("@/actions/");
}

/** V3-20: the npm "test" script runs tests/<name>.test.ts. */
function runsSuite(name: string, script: string): boolean {
  return script.includes(`tsx tests/${name}.test.ts`);
}

/** The six tables migration 0004 creates; anything else is an existing table. */
const NEW_V3_TABLES = [
  "cleaner_users",
  "cleaning_settings",
  "cleaning_slot_blocks",
  "cleaning_requests",
  "cleaning_request_events",
  "notifications",
];

/**
 * V3-20: statements of a migration that are not additive: any DROP, TRUNCATE
 * or RENAME, any ALTER COLUMN ... TYPE / SET NOT NULL, or any ALTER TABLE on a
 * table this migration did not create. FK referential actions
 * ("ON DELETE no action") are not DML and are ignored.
 */
function nonAdditiveStatements(sqlText: string): string[] {
  return sqlText
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .filter((stmt) => {
      const scan = stmt.replace(/\bON\s+(DELETE|UPDATE)\s+(NO\s+ACTION|CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT)\b/gi, "");
      if (/\b(DROP|TRUNCATE|RENAME)\b/i.test(scan)) return true;
      if (/ALTER COLUMN[\s\S]*\b(TYPE|SET NOT NULL)\b/i.test(scan)) return true;
      const alter = /^ALTER TABLE "([^"]+)"/i.exec(stmt);
      return alter !== null && !NEW_V3_TABLES.includes(alter[1]);
    });
}

/** Every .ts/.tsx/.css file under `relDir`, recursively, as repo-relative paths. */
function listSources(relDir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, relDir))) {
    const rel = `${relDir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...listSources(rel));
    else if (/\.(tsx?|css)$/.test(name)) out.push(rel);
  }
  return out;
}

async function runTests() {
  // Fixed clock: Monday 21 Dec 2026, 9:30 AM IST. Never `new Date()` without an argument.
  const NOW = new Date("2026-12-21T04:00:00.000Z");
  const DEFAULT = DEFAULT_CLEANING_SCHEDULE;
  const TODAY = "2026-12-21";

  const boarderToken = await signToken(
    {
      role: "boarder",
      studentId: 77,
      rollNumber: "R77",
      name: "Asha",
      block: "A",
      roomNumber: "214",
      blockRoom: "A-214",
    },
    BOARDER_SESSION_TTL
  );
  const cleanerToken = await signToken({ role: "cleaner", cleanerUserId: 4, username: "clean1" }, CLEANER_SESSION_TTL);
  const smcToken = await signToken({ role: "smc", smcUserId: 3, rollNumber: "SMC001" }, SMC_SESSION_TTL);
  const adminToken = await signToken(
    { role: "admin", adminId: 1, username: "root", isSuperAdmin: true },
    ADMIN_SESSION_TTL
  );
  const boarderCookie = `${COOKIE_BOARDER}=${boarderToken}`;
  const cleanerCookie = `${COOKIE_CLEANER}=${cleanerToken}`;
  const smcCookie = `${COOKIE_SMC}=${smcToken}`;
  const adminCookie = `${COOKIE_ADMIN}=${adminToken}`;

  const migration = read("drizzle/0004_cleaning_v3.sql");
  const harnessSrc = read(HARNESS_REL);

  // A valid booking input for the built (never run) INSERT.
  const slot11 = istInstant(TODAY, 660); // 11:00 AM IST today
  const win = horizonWindow(NOW, DEFAULT);
  const bookingInput = {
    studentId: 77,
    phone: "9876543210",
    slotStart: slot11,
    expiresAt: expiresAtFor(slot11, DEFAULT),
    horizonEnd: win.to,
    now: NOW,
  };
  const insertQ = render(buildBookingInsertSql(bookingInput));

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-1 "Boarder opens Room Cleaning from home without signing in again; sees the fresh roster room, eligibility or eligible date, today + 2 bookable slots, current request and history (SC1)."'
  );
  const cleaningAsBoarder = await middleware(get("/cleaning", boarderCookie));
  assert(
    cleaningAsBoarder.status === 200 && redirectPath(cleaningAsBoarder) === null,
    `Boarder cookie (the home login) → GET /cleaning passes, no re-login (got ${cleaningAsBoarder.status})`
  );
  const homeAsBoarder = await middleware(get("/", boarderCookie));
  assert(homeAsBoarder.status === 200, `Same boarder cookie → GET / (home) passes (got ${homeAsBoarder.status})`);
  const cleaningAnon = await middleware(get("/cleaning"));
  assert(
    cleaningAnon.status === 307 && redirectPath(cleaningAnon) === "/login",
    `No cookie → GET /cleaning is 307 /login (got ${cleaningAnon.status} ${redirectPath(cleaningAnon)})`
  );
  const smuggled = await middleware(get("/cleaning", `${COOKIE_BOARDER}=${cleanerToken}`));
  assert(redirectPath(smuggled) === "/login", "A cleaner token placed in the boarder cookie → /cleaning redirects to /login (role checked)");
  const homeSrc = read("src/app/page.tsx");
  assert(/href=["']\/cleaning["']/.test(homeSrc), 'src/app/page.tsx (home) links href="/cleaning"');
  const cleaningPage = read("src/app/cleaning/page.tsx");
  assert(cleaningPage.includes("getVerifiedBoarderSession()"), "/cleaning page calls getVerifiedBoarderSession()");
  assert(
    cleaningPage.includes("getCleaningStudent(session.studentId)"),
    "/cleaning page reads the fresh roster row: getCleaningStudent(session.studentId)"
  );
  const authSrc = read("src/lib/auth.ts");
  const boarderType = authSrc.match(/export interface BoarderSession[^{]*\{([^}]*)\}/)?.[1] ?? "";
  const jwtRoomFields = ["block", "roomNumber", "blockRoom"].filter((f) => new RegExp(`\\b${f}:`).test(boarderType));
  assert(jwtRoomFields.length === 3, `BoarderSession carries the JWT room snapshot fields (${jwtRoomFields.join(", ")})`);
  // `session.<field>` never appears; the unambiguous names never appear at all.
  const leaked = jwtRoomFields.filter(
    (f) => new RegExp(`session\\.${f}\\b`).test(cleaningPage) || (f !== "block" && new RegExp(`\\b${f}\\b`).test(cleaningPage))
  );
  assert(leaked.length === 0, `/cleaning page never reads the JWT room fields (found: ${leaked.join(", ") || "none"})`);
  assert(cleaningPage.includes("student.roomKey"), "/cleaning page shows the room from the fresh row (student.roomKey)");
  const dates = horizonDates(NOW, DEFAULT);
  assert(
    same(dates, ["2026-12-21", "2026-12-22", "2026-12-23"]),
    `horizonDates(NOW, defaults) = today + next 2 days (got ${dates.join(", ")})`
  );
  const slots = generateSlots(TODAY, DEFAULT);
  assert(slots.length === 19, `generateSlots(today, defaults) gives 19 slots (got ${slots.length})`);
  assert(
    slots[0]?.start.toISOString() === "2026-12-21T05:30:00.000Z",
    "First slot starts 11:00 AM IST (05:30Z)"
  );
  assert(
    slots[slots.length - 1]?.start.toISOString() === "2026-12-21T11:30:00.000Z",
    "Last slot starts 5:00 PM IST (11:30Z)"
  );
  const evNow = eligibilityView(null, TODAY);
  const evLater = eligibilityView("2027-01-02", TODAY);
  const evOpen = eligibilityView(null, TODAY, true);
  assert(evNow.eligibleNow && evNow.text === "Eligible now", "eligibilityView(null) → eligible now");
  assert(!evLater.eligibleNow && evLater.text === "Eligible from 2 Jan", `eligibilityView(2027-01-02) → "Eligible from 2 Jan" (got "${evLater.text}")`);
  assert(!evOpen.eligibleNow && evOpen.text === "In progress", 'eligibilityView with an open request → "In progress"');
  assert(new Set([evNow.text, evLater.text, evOpen.text]).size === 3, "The three eligibility views are distinct");

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-2 "Two boarders racing for the same slot produce exactly one booking (SC2)."');
  const slotPred = indexPredicate(migration, CLEANING_UNIQUE_CONSTRAINTS.slotHeld);
  assert(slotPred !== null && slotPred.unique, `0004 creates ${CLEANING_UNIQUE_CONSTRAINTS.slotHeld} as a UNIQUE index`);
  assert(
    slotIndexOk(migration),
    `${CLEANING_UNIQUE_CONSTRAINTS.slotHeld} is on ("slot_start") WHERE status NOT IN = SLOT_RELEASING_STATUSES (got ${slotPred?.op} ${slotPred?.values.join(", ")})`
  );
  assert(
    slotPred !== null && !slotPred.values.includes("expired") && !slotPred.values.includes("active"),
    "An expired or active request still holds its slot (not in the excluded set)"
  );
  const slotErr = { code: "23505", constraint: CLEANING_UNIQUE_CONSTRAINTS.slotHeld };
  assert(bookingConflictOf(slotErr) === "slot_taken", 'bookingConflictOf(23505 on slot index) = "slot_taken"');
  assert(bookingConflictOf({ cause: slotErr }) === "slot_taken", "The drizzle-wrapped { cause } error maps too");
  assert(bookingConflictOf({ code: "23503", constraint: CLEANING_UNIQUE_CONSTRAINTS.slotHeld }) === null, "Code 23503 → null (not a booking race)");
  assert(bookingConflictOf({ code: "23505", constraint: "some_other_uq" }) === null, "23505 on an unknown constraint → null");
  const cleaningDb = read("src/lib/cleaning-db.ts");
  const bookFn = functionSource(cleaningDb, "bookCleaningSlot");
  const lockAt = bookFn.indexOf("buildSlotLockSql(");
  const insertAt = bookFn.indexOf("buildBookingInsertSql(");
  assert(bookFn.includes("db.batch(["), "bookCleaningSlot runs inside db.batch([...])");
  assert(lockAt !== -1 && insertAt !== -1 && lockAt < insertAt, "bookCleaningSlot takes the slot lock before the booking INSERT");
  assert(bookFn.includes("bookingConflictOf(err)"), "bookCleaningSlot maps a lost race through bookingConflictOf");
  assert(harnessHas("G", harnessSrc), `Concurrent same-slot booking: harness scenario G, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-3 "Two roommates booking at once produce exactly one booking (SC2)."');
  const roomPred = indexPredicate(migration, CLEANING_UNIQUE_CONSTRAINTS.roomOpen);
  assert(
    roomIndexOk(migration),
    `${CLEANING_UNIQUE_CONSTRAINTS.roomOpen} is UNIQUE on ("room_key") WHERE status IN = OPEN_STATUSES (got ${roomPred?.op} ${roomPred?.values.join(", ")})`
  );
  assert(
    bookingConflictOf({ code: "23505", constraint: CLEANING_UNIQUE_CONSTRAINTS.roomOpen }) === "room_has_booking",
    'bookingConflictOf(23505 on room index) = "room_has_booking"'
  );
  assert(roomKey("b", " 223 ") === "B-223" && roomKey("B", "223") === "B-223", 'roomKey("b", " 223 ") = roomKey("B", "223") = "B-223"');
  assert(roomKey("C", "223") !== roomKey("B", "223"), "B-223 and C-223 are different rooms");
  assert(
    !insertQ.params.some((p) => typeof p === "string" && /^[A-Z]+-\w+$/.test(p)),
    "The booking INSERT binds no room key: none of its params looks like a room"
  );
  const meCte = insertQ.sql.match(/FROM "students" s WHERE s\."id" = \$(\d+)::integer AND s\."is_active" = true/);
  assert(
    meCte !== null && insertQ.params[Number(meCte[1]) - 1] === 77,
    "The booking INSERT derives room_key from the fresh active \"students\" row by the student id"
  );
  assert(
    /upper\(trim\(s\."block"\)\) \|\| '-' \|\| upper\(trim\(s\."room_number"\)\) AS room_key/.test(insertQ.sql),
    "room_key is computed in SQL as upper(trim(block)) || '-' || upper(trim(room_number))"
  );
  assert(harnessHas("H", harnessSrc), `Concurrent roommate booking: harness scenario H, ${HARNESS_LABEL}`);
  const scenarioU = functionSource(harnessSrc, "scenarioU");
  assert(
    harnessHas("U", harnessSrc) && /check\("u6\./.test(scenarioU),
    `Roommate race through the real runner: scenarioU u6 checks, ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-4 "Disabled, past and out-of-horizon slots cannot be booked (SC3)."');
  const t11 = slot11.getTime();
  const none = new Set<number>();
  const base = { now: NOW, schedule: DEFAULT, disabled: none, held: none };
  assert(isBookableSlot({ ...base, start: slot11 }), "Today 11:00 AM IST at 9:30 AM, free → bookable");
  assert(!isBookableSlot({ ...base, start: slot11, disabled: new Set([t11]) }), "Disabled slot → not bookable");
  assert(!isBookableSlot({ ...base, start: slot11, held: new Set([t11]) }), "Held slot → not bookable");
  assert(!isBookableSlot({ ...base, start: slot11, now: slot11 }), "Slot at its start time (past) → not bookable");
  assert(!isBookableSlot({ ...base, start: istInstant("2026-12-20", 660) }), "Yesterday's slot → not bookable");
  const beyond = istInstant("2026-12-24", 660);
  assert(!isBookableSlot({ ...base, start: beyond }), "24 Dec (beyond today + 2) → not bookable");
  assert(!isBookableSlot({ ...base, start: istInstant(TODAY, 670) }), "11:10 AM (not a generated slot) → not bookable");
  assert(validateSlotChoice(slot11, NOW, DEFAULT) === null, "validateSlotChoice(valid) → null");
  assert(
    validateSlotChoice(slot11, istInstant(TODAY, 665), DEFAULT) === "slot_past",
    'validateSlotChoice(11:00 at 11:05) → "slot_past"'
  );
  assert(validateSlotChoice(beyond, NOW, DEFAULT) === "slot_invalid", 'validateSlotChoice(beyond horizon) → "slot_invalid"');
  assert(validateSlotChoice(istInstant(TODAY, 670), NOW, DEFAULT) === "slot_invalid", 'validateSlotChoice(11:10) → "slot_invalid"');
  assert(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_slot_blocks" b WHERE b\."slot_start" = \$\d+::timestamp AND b\."enabled_at" IS NULL\)/.test(insertQ.sql),
    'Built INSERT refuses a disabled slot (NOT EXISTS on "cleaning_slot_blocks" with enabled_at IS NULL)'
  );
  const slotIso = slot11.toISOString();
  const nowGuard = insertQ.sql.match(/WHERE \$(\d+)::timestamp > \$(\d+)::timestamp\s+AND \$(\d+)::timestamp < \$(\d+)::timestamp/);
  assert(
    nowGuard !== null &&
      insertQ.params[Number(nowGuard[1]) - 1] === slotIso &&
      insertQ.params[Number(nowGuard[2]) - 1] === NOW.toISOString(),
    "Built INSERT guards slot_start > now with the bound now ISO string"
  );
  assert(
    nowGuard !== null &&
      insertQ.params[Number(nowGuard[3]) - 1] === slotIso &&
      insertQ.params[Number(nowGuard[4]) - 1] === win.to.toISOString(),
    "Built INSERT guards slot_start < horizonEnd with the bound horizon ISO string"
  );
  assert(harnessHas("D", harnessSrc), `Past, horizon and disabled guards in SQL: harness scenario D, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-5 "A room inside its 14-day window cannot book before its eligible date; it can pre-book from the eligible date (Done 19 Dec gives 2 Jan) (SC3)."'
  );
  assert(eligibleDate(new Date("2026-12-19T09:30:00.000Z")) === "2027-01-02", "Done 19 Dec 3:00 PM IST → eligible 2 Jan");
  assert(eligibleDate(new Date("2026-12-19T18:29:00.000Z")) === "2027-01-02", "Done 19 Dec 11:59 PM IST → eligible 2 Jan");
  assert(eligibleDate(new Date("2026-12-19T18:30:00.000Z")) === "2027-01-03", "Done 20 Dec 12:00 AM IST → eligible 3 Jan (IST midnight)");
  assert(eligibleDate(null) === null, "Never cleaned → no eligible date");
  assert(!isEligibleOn("2027-01-01", "2027-01-02"), "1 Jan with eligible 2 Jan → not eligible");
  assert(isEligibleOn("2027-01-02", "2027-01-02"), "2 Jan with eligible 2 Jan → eligible (pre-book from the date)");
  assert(isEligibleOn("2027-01-01", null), "No eligible date → eligible");
  const cooldown = insertQ.sql.match(
    /r\."status" = \$(\d+)::varchar\s+AND \(\(r\."done_at" AT TIME ZONE 'UTC'\) AT TIME ZONE 'Asia\/Kolkata'\)::date \+ \$(\d+)::integer > \$(\d+)::date/
  );
  assert(
    cooldown !== null && insertQ.params[Number(cooldown[1]) - 1] === "completed",
    'Built INSERT cooldown guard binds status "completed" (only completed cleanings count)'
  );
  assert(
    cooldown !== null &&
      insertQ.params[Number(cooldown[2]) - 1] === 14 &&
      insertQ.params[Number(cooldown[3]) - 1] === TODAY,
    "Cooldown guard uses the IST date of done_at + 14 against the slot's IST date"
  );
  assert(harnessHas("E", harnessSrc), `Cooldown boundaries in SQL: harness scenario E, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-6 "Either roommate sees and cancels the shared booking, only before slot start (SC4)."');
  const cancelQ = render(buildBoarderCancelSql({ studentId: 77, requestId: 9, now: NOW }));
  const cancelFrom = inListParams(cancelQ, /r\."status" IN/);
  assert(same(cancelFrom, ["booked"]), `Built cancel UPDATE moves only from "booked" (got ${cancelFrom.join(", ")})`);
  assert(
    paramAfter(cancelQ, `r."slot_start" > `) === NOW.toISOString(),
    'Built cancel guards r."slot_start" > the bound now ISO string (before slot start only)'
  );
  const cancelRoom = cancelQ.sql.match(
    /r\."room_key" = \(SELECT upper\(trim\(s\."block"\)\) \|\| '-' \|\| upper\(trim\(s\."room_number"\)\) FROM "students" s WHERE s\."id" = \$(\d+)::integer AND s\."is_active" = true\)/
  );
  assert(
    cancelRoom !== null && cancelQ.params[Number(cancelRoom[1]) - 1] === 77,
    "Built cancel scopes room_key via the acting student's fresh roster row (either roommate, own room only)"
  );
  assert(
    !cancelQ.params.some((p) => typeof p === "string" && /^[A-Z]+-\w+$/.test(p)),
    "Built cancel binds no room key from the caller"
  );
  const T = slot11;
  assert(canBoarderCancel("booked", T, NOW), "canBoarderCancel(booked, before start) → true");
  assert(!canBoarderCancel("booked", T, T), "canBoarderCancel(booked, at start) → false");
  assert(!canBoarderCancel("active", T, NOW), "canBoarderCancel(active) → false");
  const roomStatusSrc = read("src/app/cleaning/RoomStatus.tsx");
  assert(twoStepCancelOk(roomStatusSrc), '/cleaning cancel is two-step: a "Cancel booking" link, then a "Confirm cancellation" submit');
  assert(
    roomStatusSrc.includes('href="/cleaning?confirm=cancel"') && /confirmCancel \?/.test(roomStatusSrc),
    "The confirm form only renders after the first tap (?confirm=cancel → confirmCancel)"
  );
  assert(
    /canBoarderCancel\(r\.status, r\.slotStart, now\)/.test(roomStatusSrc),
    "RoomStatus offers cancel only when canBoarderCancel allows it"
  );
  assert(harnessHas("J", harnessSrc), `Roommate cancel, other-room and after-start refusals: harness scenario J, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-7 "Either roommate approves; both get notifications; nobody is notified of their own action (SC4, REQ-52)."'
  );
  const approveN = notificationsFor("pending_approval", "completed", "boarder");
  assert(
    approveN !== null && approveN.student === "completed" && approveN.cleaner === "approved" && approveN.excludeActor,
    "Boarder approval notifies the room (completed) and cleaners (approved), excluding the approver"
  );
  const bookN = notificationsFor(null, "booked", "boarder");
  assert(
    bookN !== null && bookN.student === "booking_created" && bookN.excludeActor,
    "Booking notifies roommates (booking_created), excluding the booker"
  );
  const cancelN = notificationsFor("booked", "cancelled_by_boarder", "boarder");
  assert(cancelN !== null && cancelN.student === "roommate_cancelled" && cancelN.excludeActor, "Boarder cancel notifies roommates, excluding the actor");
  const doneN = notificationsFor("active", "pending_approval", "cleaner");
  assert(
    doneN !== null && doneN.student === "marked_done" && !doneN.excludeActor,
    "Cleaner Mark as done notifies every occupant (both roommates; no boarder actor to exclude)"
  );
  assert(notificationsFor("active", "completed", "boarder") === null, "No notification entry for a disallowed transition (active → completed)");
  const approveQ = render(buildBoarderApproveSql({ studentId: 77, requestId: 9, now: NOW, ip: null, userAgent: null }));
  const excl = approveQ.sql.match(/AND s\."id" <> \$(\d+)::integer/);
  assert(
    excl !== null && approveQ.params[Number(excl[1]) - 1] === 77,
    "Built approval fan-out excludes the approving student (s.\"id\" <> actor id)"
  );
  assert(
    /INSERT INTO "notifications"[\s\S]*FROM upd src JOIN "students" s ON s\."is_active" = true/.test(approveQ.sql),
    "Built approval notifies the room's current active occupants from the UPDATE's own rows"
  );
  assert(same(inListParams(approveQ, /r\."status" IN/), ["pending_approval"]), "Built approval moves only from pending_approval");
  const approveRoom = approveQ.sql.match(/r\."room_key" = \(SELECT [^)]*\)\) \|\| '-' \|\| [^)]*\)\) FROM "students" s WHERE s\."id" = \$(\d+)::integer/);
  assert(
    approveRoom !== null && approveQ.params[Number(approveRoom[1]) - 1] === 77,
    "Built approval accepts EITHER current occupant (room from the approver's fresh row, booker not required)"
  );
  assert(harnessHas("R", harnessSrc), `Approval and notifications: harness scenario R, ${HARNESS_LABEL}`);
  assert(harnessHas("S", harnessSrc), `SMC resolution notifications: harness scenario S, ${HARNESS_LABEL}`);
  assert(harnessHas("U", harnessSrc), `Concurrent approvals notify exactly once: harness scenario U, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-8 "A cleaner signs in to their own PWA; the cleaner session cannot reach boarder, SMC or admin routes, and vice versa (SC5, REQ-42)."'
  );
  const cleanerHome = await middleware(get("/cleaner", cleanerCookie));
  assert(cleanerHome.status === 200 && redirectPath(cleanerHome) === null, `Cleaner cookie → GET /cleaner passes (got ${cleanerHome.status})`);
  const cleanerMatrix: Array<[string, string]> = [
    ["/cleaning", "/login"],
    ["/smc/cleaning", "/smc"],
    ["/admin/cleaning", "/admin/login"],
  ];
  for (const [route, login] of cleanerMatrix) {
    const res = await middleware(get(route, cleanerCookie));
    assert(redirectPath(res) === login, `Cleaner cookie on ${route} → ${login} (got ${res.status} ${redirectPath(res)})`);
  }
  const otherRoles: Array<[string, string]> = [
    ["boarder", boarderCookie],
    ["smc", smcCookie],
    ["admin", adminCookie],
  ];
  for (const [role, cookie] of otherRoles) {
    const res = await middleware(get("/cleaner", cookie));
    assert(redirectPath(res) === "/cleaner/login", `${role} cookie on /cleaner → /cleaner/login (got ${res.status} ${redirectPath(res)})`);
  }
  const smuggledCleaner = await middleware(get("/cleaner", `${COOKIE_CLEANER}=${boarderToken}`));
  assert(redirectPath(smuggledCleaner) === "/cleaner/login", "A boarder token placed in the cleaner cookie → /cleaner/login (role checked)");
  const manifest = JSON.parse(read("public/manifest-cleaner.json")) as Record<string, unknown>;
  assert(manifestOk(manifest), `manifest-cleaner.json: id = start_url = scope = "/cleaner", display "standalone" (got scope ${String(manifest.scope)})`);
  const sw = read("public/sw.js");
  const noCache = [...(sw.match(/const NO_CACHE_PREFIXES = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  assert(noCache.includes("/cleaner"), `sw.js NO_CACHE_PREFIXES includes "/cleaner" (got ${noCache.join(", ")})`);
  const cacheVersion = Number(sw.match(/const CACHE_NAME = "smc-complaint-v(\d+)";/)?.[1] ?? NaN);
  assert(cacheVersion >= 7, 'sw.js CACHE_NAME is smc-complaint-v7 or later (v4.0 bumps it)');
  assert(read("src/app/cleaner/layout.tsx").includes('manifest: "/manifest-cleaner.json"'), 'Cleaner layout links manifest "/manifest-cleaner.json"');

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-9 "Today\'s To-Do in slot order with Delayed shown, per-occupant call buttons, no roll numbers (SC5, SC10)."'
  );
  const todoDb = read("src/lib/cleaner-todo-db.ts");
  const dayFn = functionSource(todoDb, "listCleanerDay");
  assert(
    /\.orderBy\(asc\(cleaningRequests\.slotStart\)/.test(dayFn),
    "listCleanerDay orders by slot_start ascending first"
  );
  assert(displayStatus("booked", T, new Date(T.getTime() + 60_000)) === "Delayed", 'displayStatus(booked, after start) = "Delayed"');
  assert(displayStatus("booked", T, NOW) === "Booked", 'displayStatus(booked, before start) = "Booked"');
  assert(displayStatus("active", T, new Date(T.getTime() + 60_000)) === "Active", "An Active job is never shown as Delayed");
  const targets = callTargets(
    [
      { id: 1, name: "Asha", phone: "9876543210" },
      { id: 2, name: "Bina", phone: null },
    ],
    { bookedByStudentId: 1, phone: "9123456789" }
  );
  assert(targets.length === 2, `callTargets gives one target per occupant (got ${targets.length})`);
  assert(
    targets[0]?.name === "Asha" && targets[0]?.tel === telHref("9123456789") && targets[0]?.tel === "tel:+919123456789",
    "The booker's call uses the booking phone (tel:+919123456789)"
  );
  assert(targets[1]?.name === "Bina" && targets[1]?.tel === null, "An occupant with no saved phone gets no tel: link");
  assert(
    targets.every((t) => same(Object.keys(t).sort(), ["label", "name", "tel"])),
    "Call targets carry only name, label and tel (no roll number field)"
  );
  const rollScan = [
    ...listSources("src/app/cleaner"),
    ...listSources("src/components/cleaner"),
    "src/lib/cleaner-todo.ts",
    "src/lib/cleaner-todo-db.ts",
  ];
  assert(rollScan.includes("src/app/cleaner/TodoItem.tsx") && rollScan.length >= 8, `Roll-number scan covers the cleaner sources (${rollScan.length} files)`);
  const rollHits = rollScan.filter((rel) => rollTokens(read(rel)).length > 0);
  assert(rollHits.length === 0, `No rollNumber/roll_number token in any cleaner page, component or To-Do module (hits: ${rollHits.join(", ") || "none"})`);
  const todoItemSrc = read("src/app/cleaner/TodoItem.tsx");
  assert(
    /callTargets\(item\.occupants/.test(todoItemSrc) && /href=\{t\.tel\}/.test(todoItemSrc),
    "TodoItem renders one call link per occupant target (href={t.tel})"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-10 "The cleaner denies with or without a reason (≤200, nested confirm), marks Active then Done (SC5)."');
  const noReason = parseDenyReason(undefined);
  assert(noReason.ok && noReason.reason === null, "parseDenyReason(undefined) → no reason (deny without one)");
  const spaced = parseDenyReason("  a   b ");
  assert(spaced.ok && spaced.reason === "a b", 'parseDenyReason("  a   b ") → "a b"');
  const blank = parseDenyReason("   ");
  assert(blank.ok && blank.reason === null, "A blank reason → null");
  const max = parseDenyReason("x".repeat(DENY_REASON_MAX));
  assert(max.ok && max.reason?.length === 200, "A 200-character reason is accepted");
  assert(!parseDenyReason("x".repeat(201)).ok, "A 201-character reason is refused");
  assert(parseAlsoClose("1") === true, 'parseAlsoClose("1") → true');
  assert(parseAlsoClose("on") === false && parseAlsoClose(undefined) === false, 'parseAlsoClose("on") and a missing box → false');
  const exp11 = expiresAtFor(T, DEFAULT);
  const bookedToday = cleanerActionsFor({ status: "booked", slotStart: T, expiresAt: exp11, now: NOW });
  assert(bookedToday.activate && bookedToday.deny && !bookedToday.done, "Booked on its own day → Active and Cancel booking offered, not Done");
  const tomorrow = istInstant("2026-12-22", 660);
  const bookedTomorrow = cleanerActionsFor({ status: "booked", slotStart: tomorrow, expiresAt: expiresAtFor(tomorrow, DEFAULT), now: NOW });
  assert(!bookedTomorrow.activate && bookedTomorrow.deny, "Booked on another day → no Active (cancel still offered)");
  const activeNow = cleanerActionsFor({ status: "active", slotStart: T, expiresAt: exp11, now: NOW });
  assert(activeNow.done && !activeNow.activate && !activeNow.deny, "Active → only Mark as done");
  const pastEnd = cleanerActionsFor({ status: "active", slotStart: T, expiresAt: exp11, now: exp11 });
  assert(!pastEnd.done && !pastEnd.activate && !pastEnd.deny, "At the day end → nothing offered");
  const cleanerIn = { cleanerId: 4, requestId: 9, now: NOW };
  const activateFrom = inListParams(render(buildCleanerActivateSql(cleanerIn)), /r\."status" IN/);
  const doneFrom = inListParams(render(buildCleanerDoneSql(cleanerIn)), /r\."status" IN/);
  const denyQ = render(buildCleanerDenySql({ ...cleanerIn, reason: "Room locked" }));
  const denyFrom = inListParams(denyQ, /r\."status" IN/);
  assert(same(activateFrom, ["booked"]), `Built Active moves only from booked (got ${activateFrom.join(", ")})`);
  assert(same(doneFrom, ["active"]), `Built Done moves only from active (got ${doneFrom.join(", ")})`);
  assert(same(denyFrom, ["booked"]), `Built deny moves only from booked (got ${denyFrom.join(", ")})`);
  assert(
    paramAfter(denyQ, `"deny_reason" = `) === "Room locked",
    "Built deny stores the given reason in deny_reason"
  );
  const denyNoReason = render(buildCleanerDenySql({ ...cleanerIn, reason: null }));
  assert(paramAfter(denyNoReason, `"deny_reason" = `) === null, "Built deny without a reason binds null");
  let tooLongThrows = false;
  try {
    buildCleanerDenySql({ ...cleanerIn, reason: "x".repeat(201) });
  } catch {
    tooLongThrows = true;
  }
  assert(tooLongThrows, "buildCleanerDenySql refuses a 201-character reason");
  assert(twoStepCancelOk(todoItemSrc), 'TodoItem cancel is two-step: a "Cancel booking" link, then "Confirm cancellation"');
  assert(
    /actions\.deny && denyOpen &&/.test(todoItemSrc) && /actions\.deny && !denyOpen &&/.test(todoItemSrc),
    "TodoItem nests the confirm form behind the first tap (denyOpen)"
  );
  assert(
    /maxLength=\{DENY_REASON_MAX\}/.test(todoItemSrc),
    "TodoItem's optional reason field is capped at DENY_REASON_MAX (200)"
  );
  assert(harnessHas("L", harnessSrc), `Mark Active in SQL: harness scenario L, ${HARNESS_LABEL}`);
  assert(harnessHas("M", harnessSrc), `Mark as done in SQL: harness scenario M, ${HARNESS_LABEL}`);
  assert(harnessHas("N", harnessSrc), `Cancel booking (deny) in SQL: harness scenario N, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-11 "A cleaner disables and re-enables slots hostel-wide; disabling a held slot is refused; disable vs book is race-safe (must-have, REQ-49)."'
  );
  const slot12 = istInstant(TODAY, 720); // 12:00 PM IST today
  const slot12Iso = slot12.toISOString();
  const disableQ = render(buildDisableSlotSql({ cleanerId: 4, slotStart: slot12, now: NOW, horizonEnd: win.to }));
  assert(
    /^INSERT INTO "cleaning_slot_blocks" \("slot_start", "disabled_by_cleaner_id", "disabled_at"\)/.test(disableQ.sql),
    "Built disable inserts a block keyed by slot_start only (hostel-wide: no room, no request)"
  );
  const heldGuard = disableQ.sql.match(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_requests" r WHERE r\."slot_start" = \$(\d+)::timestamp AND r\."status" NOT IN \(([^)]*)\)\)/
  );
  const disableReleasing = heldGuard
    ? [...heldGuard[2].matchAll(/\$(\d+)/g)].map((p) => String(disableQ.params[Number(p[1]) - 1]))
    : [];
  assert(
    heldGuard !== null && disableQ.params[Number(heldGuard[1]) - 1] === slot12Iso,
    "Built disable refuses a slot held by any request on that slot_start (NOT EXISTS on cleaning_requests)"
  );
  assert(
    same(sorted(disableReleasing), sorted(SLOT_RELEASING_STATUSES)),
    `Disable's "not held" list = SLOT_RELEASING_STATUSES (got ${disableReleasing.join(", ")})`
  );
  assert(
    slotPred !== null && same(sorted(disableReleasing), sorted(slotPred.values)),
    "Disable's releasing set = the set the 0004 slot index excludes (one definition of \"held\")"
  );
  const heldStates = CLEANING_STATUSES.filter((s) => !disableReleasing.includes(s));
  assert(
    ["booked", "active", "pending_approval", "completed"].every((s) => heldStates.includes(s as (typeof CLEANING_STATUSES)[number])),
    `A booked, active, pending or completed request blocks disabling (held: ${heldStates.join(", ")})`
  );
  const blockedGuard = disableQ.sql.match(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_slot_blocks" b WHERE b\."slot_start" = \$(\d+)::timestamp AND b\."enabled_at" IS NULL\)/
  );
  assert(
    blockedGuard !== null && disableQ.params[Number(blockedGuard[1]) - 1] === slot12Iso,
    "Built disable refuses an already-disabled slot (NOT EXISTS open block)"
  );
  assert(
    disableQ.sql.includes(`ON CONFLICT ("slot_start") WHERE "enabled_at" IS NULL DO NOTHING`),
    "Built disable also does nothing on the open-block unique conflict"
  );
  const disableCleaner = disableQ.sql.match(/WHERE c\."id" = \$(\d+)::integer AND c\."is_active" = true/);
  assert(
    disableCleaner !== null && disableQ.params[Number(disableCleaner[1]) - 1] === 4,
    "Built disable re-checks the acting cleaner is active (cleaner_users.is_active)"
  );
  const enableQ = render(buildEnableSlotSql({ cleanerId: 4, slotStart: slot12, now: NOW }));
  assert(
    paramAfter(enableQ, `SET "enabled_at" = `) === NOW.toISOString() &&
      paramAfter(enableQ, `"enabled_by_cleaner_id" = `) === 4,
    "Built enable sets enabled_at = now and enabled_by_cleaner_id (any active cleaner)"
  );
  assert(
    /WHERE b\."slot_start" = \$\d+::timestamp AND b\."enabled_at" IS NULL/.test(enableQ.sql) && !/\bDELETE\b/.test(enableQ.sql),
    "Built enable updates the open block only and never deletes (history kept)"
  );
  const disableFn = functionSource(todoDb, "disableCleaningSlot");
  const disLockAt = disableFn.indexOf("buildSlotLockSql(");
  const disAt = disableFn.indexOf("buildDisableSlotSql(");
  assert(
    disableFn.includes("db.batch([") && disLockAt !== -1 && disAt !== -1 && disLockAt < disAt,
    "disableCleaningSlot runs db.batch([lock, disable]) with buildSlotLockSql first"
  );
  assert(disableCallsLockFirst(todoDb), "Every buildDisableSlotSql( call in cleaner-todo-db.ts (disable and deny-and-close) is in a lock-first batch");
  assert(bookFn.includes("db.batch([") && lockAt < insertAt, "Booking takes the same buildSlotLockSql first, so book and disable serialise on one key");
  const disableCallers = listSources("src")
    .filter((rel) => rel !== "src/lib/cleaning-sql.ts" && read(rel).includes("buildDisableSlotSql("));
  assert(
    same(disableCallers, ["src/lib/cleaner-todo-db.ts"]),
    `buildDisableSlotSql is only run from cleaner-todo-db.ts (callers: ${disableCallers.join(", ") || "none"})`
  );
  const rows = slotRows({
    date: TODAY,
    schedule: DEFAULT,
    now: NOW,
    held: new Map([[slot11.getTime(), { requestId: 9, roomKey: "A-214", status: "booked" }]]),
    disabled: new Map([[slot12.getTime(), { byName: "Ravi" }]]),
  });
  const row11 = rows.find((r) => r.iso === slot11.toISOString());
  const row12 = rows.find((r) => r.iso === slot12Iso);
  const row1120 = rows.find((r) => r.iso === istInstant(TODAY, 680).toISOString());
  assert(row12?.state === "disabled" && row12.action === "enable" && row12.disabledBy === "Ravi", "slotRows marks the disabled 12:00 slot (by Ravi) with an Enable action");
  assert(row11?.state === "booked" && row11.action === null, "slotRows: a held slot offers no Disable action");
  assert(row1120?.state === "open" && row1120.action === "disable", "slotRows: a free future slot offers Disable");
  const laterRows = slotRows({ date: TODAY, schedule: DEFAULT, now: istInstant(TODAY, 730), held: new Map(), disabled: new Map([[slot12.getTime(), { byName: "Ravi" }]]) });
  assert(laterRows.find((r) => r.iso === slot12Iso)?.action === null, "slotRows: a started disabled slot cannot be re-enabled");
  assert(harnessHas("I", harnessSrc), `Disable vs book, both orders under the slot lock: harness scenario I, ${HARNESS_LABEL}`);
  assert(harnessHas("P", harnessSrc), `Disable/enable guards in SQL: harness scenario P, ${HARNESS_LABEL}`);
  assert(harnessHas("Q", harnessSrc), `Deny-and-close in one lock-first batch: harness scenario Q, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-12 "Neither boarders nor cleaners can cancel an Active request (SC6)."');
  const activeExits = activeExitsOf(canTransition);
  assert(
    same(activeExits, ["pending_approval/cleaner"]),
    `For actor in {boarder, cleaner} and every target status, Active can only move to pending_approval by a cleaner (got ${activeExits.join(", ")})`
  );
  assert(!canTransition("active", "cancelled_by_boarder", "boarder"), "canTransition(active → cancelled_by_boarder, boarder) = false");
  assert(!canTransition("active", "denied_by_cleaner", "cleaner"), "canTransition(active → denied_by_cleaner, cleaner) = false");
  assert(canTransition("active", "expired", "system"), "Only the system may end an Active request without Done (5:30 PM expiry)");
  assert(!cancelFrom.includes("active") && cancelFrom.length > 0, `Built boarder cancel IN list excludes "active" (${cancelFrom.join(", ")})`);
  assert(!denyFrom.includes("active") && denyFrom.length > 0, `Built cleaner deny IN list excludes "active" (${denyFrom.join(", ")})`);
  assert(!canBoarderCancel("active", T, NOW) && !activeNow.deny, "Neither the boarder page nor the cleaner To-Do offers cancel on an Active job");
  const scenarioO = functionSource(harnessSrc, "scenarioO");
  assert(
    harnessHas("O", harnessSrc) && /check\("o2\./.test(scenarioO),
    `Cancel vs activate race, both orders (o2): harness scenario O, ${HARNESS_LABEL}`
  );
  assert(harnessHas("J", harnessSrc) && harnessHas("N", harnessSrc), `Cancel and deny refused on active: harness scenarios J and N, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V3-13 "Booked or Active requests not Done by 5:30 PM become expired, with no cooldown (SC6, REQ-50)."');
  const sweepQ = render(buildExpirySweepSql(NOW));
  const sweepFrom = inListParams(sweepQ, /WHERE "status" IN/);
  assert(same(sorted(sweepFrom), ["active", "booked"]), `Built sweep selects status IN {booked, active} (got ${sweepFrom.join(", ")})`);
  assert(
    same(sorted(inListParams(sweepQ, /r\."status" IN/)), ["active", "booked"]),
    "Built sweep UPDATE re-checks status IN {booked, active}"
  );
  assert(paramAfter(sweepQ, `"expires_at" <= `) === NOW.toISOString(), 'Built sweep expires rows with "expires_at" <= the bound now');
  assert(paramAfter(sweepQ, `SET "status" = `) === "expired", 'Built sweep sets status "expired"');
  assert(sweepQ.params.includes("system") && !sweepQ.params.includes("completed"), "Built sweep records the system actor and never completes");
  assert(
    expiresAtFor(slot11, DEFAULT).toISOString() === "2026-12-21T12:00:00.000Z",
    "expiresAtFor(11:00 AM on 21 Dec) = 21 Dec 5:30 PM IST (12:00Z)"
  );
  assert(
    expiresAtFor(istInstant(TODAY, 1020), DEFAULT).toISOString() === "2026-12-21T12:00:00.000Z" &&
      expiresAtFor(istInstant("2026-12-22", 660), DEFAULT).toISOString() === "2026-12-22T12:00:00.000Z",
    "The last 5:00 PM slot shares the 5:30 PM cutoff; a 22 Dec slot expires 22 Dec 5:30 PM"
  );
  assert(
    cooldown !== null && insertQ.params[Number(cooldown[1]) - 1] === "completed" && !insertQ.params.includes("expired"),
    'The booking cooldown guard binds only "completed"; "expired" is never bound (no cooldown)'
  );
  assert((insertQ.sql.match(/r\."status" = \$/g) ?? []).length === 1, "The booking INSERT has exactly one single-status (cooldown) guard");
  assert(
    /eq\(cleaningRequests\.status, "completed"\)/.test(functionSource(cleaningDb, "getLastCompletedDoneAt")),
    "The page's eligibility read (getLastCompletedDoneAt) counts only completed requests"
  );
  const SWEEP_PAGES = [
    "src/app/cleaning/page.tsx",
    "src/app/cleaning/notifications/page.tsx",
    "src/app/cleaner/page.tsx",
    "src/app/cleaner/slots/page.tsx",
    "src/app/cleaner/notifications/page.tsx",
    "src/app/smc/cleaning/page.tsx",
    "src/app/admin/cleaning/bookings/page.tsx",
    "src/app/admin/cleaning/bookings/[id]/page.tsx",
    "src/app/admin/cleaning/approvals/page.tsx",
    "src/app/admin/cleaning/slots/page.tsx",
  ];
  const badPages = SWEEP_PAGES.filter((p) => !sweepFirstOk(defaultExportBody(read(p))));
  assert(
    badPages.length === 0,
    `All ${SWEEP_PAGES.length} "Sweep yes" pages await a guard, then safeExpirySweep( before any data read (bad: ${badPages.join(", ") || "none"})`
  );
  const SWEEP_ACTION_FILES = ["src/actions/cleaning-boarder.ts", "src/actions/cleaner-todo.ts", "src/actions/smc-cleaning.ts"];
  const sweepActions = SWEEP_ACTION_FILES.flatMap((f) => {
    const src = read(f);
    return exportedActions(src).map((name) => ({ name, body: functionSource(src, name) }));
  });
  assert(sweepActions.length === 10, `Sweep audit covers the 10 non-auth mutations (3 boarder, 5 cleaner, 2 SMC; got ${sweepActions.length})`);
  const badActions = sweepActions.filter((a) => !sweepFirstOk(a.body)).map((a) => a.name);
  assert(
    badActions.length === 0,
    `Every one of them awaits its guard, then safeExpirySweep( before its first data read (bad: ${badActions.join(", ") || "none"})`
  );
  assert(harnessHas("K", harnessSrc), `Expiry sweep in SQL (booked and active, no cooldown): harness scenario K, ${HARNESS_LABEL}`);
  assert(
    (scenarioO.match(/check\("o4\./g) ?? []).length >= 2,
    `Done vs expiry sweep race, both orders (o4): harness scenario O, ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-14 "Marking Done does not complete a cleaning; one occupant approval or SMC Cleaned completes it exactly once and starts the 14 days from the IST Done date (SC7)."'
  );
  const doneQ = render(buildCleanerDoneSql(cleanerIn));
  assert(paramAfter(doneQ, `SET "status" = `) === "pending_approval", 'Built Done sets status "pending_approval"');
  assert(!doneQ.params.includes("completed"), 'Built Done never binds "completed"');
  assert(paramAfter(doneQ, `"done_at" = `) === NOW.toISOString(), "Built Done records done_at = now (the cooldown anchor)");
  const smcCleanedQ = render(buildSmcResolveSql({ smcUserId: 3, requestId: 9, decision: "cleaned", note: null, now: NOW }));
  const smcCancelQ = render(buildSmcResolveSql({ smcUserId: 3, requestId: 9, decision: "cancel", note: "No answer", now: NOW }));
  const completers: Array<[string, Built]> = [
    ["boarder approval", approveQ],
    ["SMC Cleaned", smcCleanedQ],
  ];
  for (const [label, q] of completers) {
    assert(paramAfter(q, `SET "status" = `) === "completed", `Built ${label} sets status "completed"`);
    assert(same(inListParams(q, /r\."status" IN/), ["pending_approval"]), `Built ${label} moves only from {pending_approval} (a second one matches 0 rows)`);
    assert(keepsDoneAt(q.sql), `Built ${label} never assigns "done_at" in SET (the 14 days stay on the Done date)`);
  }
  assert(paramAfter(smcCancelQ, `SET "status" = `) === "cancelled_by_smc" && keepsDoneAt(smcCancelQ.sql), "Built SMC Cancel cleaning sets cancelled_by_smc and leaves done_at alone");
  assert(
    cooldown !== null && /r\."done_at"/.test(cooldown[0]),
    "V3-5 cross-reference: the booking cooldown reads done_at (not approved_at)"
  );
  assert(
    /doneAt: cleaningRequests\.doneAt/.test(functionSource(cleaningDb, "getLastCompletedDoneAt")) &&
      cleaningPage.includes("eligibleDate(lastDone)"),
    "/cleaning computes eligibleDate(lastDone) from the completed request's done_at"
  );
  assert(eligibleDate(new Date("2026-12-19T09:30:00.000Z")) === "2027-01-02", "Done 19 Dec (approved later) → eligible 2 Jan");
  assert(harnessHas("T", harnessSrc), `Approval timing and cooldown from done_at: harness scenario T, ${HARNESS_LABEL}`);
  const uTags = ["u1", "u2", "u3", "u4"].filter((t) => new RegExp(`"${t}\\.`).test(scenarioU));
  assert(
    uTags.length === 4,
    `Exactly-once races (double approve, approve vs SMC Cleaned/Cancel, double SMC): scenarioU ${uTags.join(", ")}, ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-15 "SMC resolves unapproved cleanings as Cleaned or Cancel cleaning; every decision is audited; SMC active re-check (SC8)."'
  );
  const smcByDecision: Record<string, Built> = { cleaned: smcCleanedQ, cancel: smcCancelQ };
  assert(same([...SMC_DECISIONS].sort(), ["cancel", "cleaned"]), "SMC has exactly two decisions: cleaned and cancel");
  for (const decision of SMC_DECISIONS) {
    const q = smcByDecision[decision];
    const other = decision === "cleaned" ? SMC_AUDIT_ACTIONS.cancel : SMC_AUDIT_ACTIONS.cleaned;
    assert(
      /INSERT INTO "audit_log"[\s\S]*FROM upd JOIN "smc_users" u/.test(q.sql),
      `${decision}: the audit_log INSERT is in the same statement, fed by the UPDATE's own rows`
    );
    assert(
      q.params.includes(SMC_AUDIT_ACTIONS[decision]) && !q.params.includes(other),
      `${decision}: binds audit action "${SMC_AUDIT_ACTIONS[decision]}" (and not "${other}")`
    );
    const smcActive = q.sql.match(/EXISTS \(SELECT 1 FROM "smc_users" u WHERE u\."id" = \$(\d+)::integer AND u\."is_active" = true\)/);
    assert(
      smcActive !== null && q.params[Number(smcActive[1]) - 1] === 3,
      `${decision}: re-checks in SQL that the SMC account is active ("smc_users" "is_active" = true)`
    );
  }
  assert(SMC_AUDIT_ACTIONS.cleaned !== SMC_AUDIT_ACTIONS.cancel, "The two decisions have distinct audit actions");
  const note200 = parseSmcNote("n".repeat(200));
  assert(note200.ok && note200.note?.length === 200, "parseSmcNote accepts a 200-character note");
  assert(!parseSmcNote("n".repeat(201)).ok, "parseSmcNote refuses a 201-character note");
  const noteBlank = parseSmcNote("   ");
  const noteMissing = parseSmcNote(undefined);
  assert(noteBlank.ok && noteBlank.note === null && noteMissing.ok && noteMissing.note === null, "A blank or missing note → null (optional)");
  const noteSpaced = parseSmcNote("  no   answer ");
  assert(noteSpaced.ok && noteSpaced.note === "no answer", 'parseSmcNote("  no   answer ") → "no answer"');
  let longNoteThrows = false;
  try {
    buildSmcResolveSql({ smcUserId: 3, requestId: 9, decision: "cancel", note: "n".repeat(201), now: NOW });
  } catch {
    longNoteThrows = true;
  }
  assert(longNoteThrows, "buildSmcResolveSql refuses a 201-character note");
  const smcActionsSrc = read("src/actions/smc-cleaning.ts");
  const smcActions = exportedActions(smcActionsSrc);
  assert(
    smcActions.length === 2 && smcActions.every((n) => awaitedCalls(functionSource(smcActionsSrc, n))[0] === "getActiveSmcUser"),
    `Both SMC actions (${smcActions.join(", ")}) await getActiveSmcUser first`
  );
  assert(!smcActionsSrc.includes("getSmcSession("), "SMC actions never fall back to the cookie-only getSmcSession");
  assert(harnessHas("S", harnessSrc), `SMC resolution and its audit row in SQL: harness scenario S, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-16 "Admins manage cleaner accounts: create, one-time password, reset, deactivate; every change audited (SC9, REQ-43)."'
  );
  const createOk = parseCreateCleanerInput({ username: " Clean1 ", displayName: "  Ravi   Kumar ", phone: "" });
  assert(
    createOk.ok && createOk.data.username === "clean1" && createOk.data.displayName === "Ravi Kumar" && createOk.data.phone === null,
    "parseCreateCleanerInput: name required and normalised, phone optional (empty → null)"
  );
  const createPhone = parseCreateCleanerInput({ username: "clean2", displayName: "Ravi", phone: "+91 98765 43210" });
  assert(createPhone.ok && createPhone.data.phone === "9876543210", "A valid Indian mobile is normalised to 10 digits");
  assert(!parseCreateCleanerInput({ username: "clean3", displayName: "", phone: "" }).ok, "Missing display name → refused");
  assert(!parseCreateCleanerInput({ username: "clean3", displayName: undefined, phone: "" }).ok, "Absent display name field → refused");
  assert(!parseCreateCleanerInput({ username: "clean3", displayName: "Ravi", phone: "12345" }).ok, 'Invalid phone "12345" → refused');
  assert(!parseCreateCleanerInput({ username: "clean3", displayName: "Ravi", phone: "5876543210" }).ok, "A non-mobile 10-digit number → refused");
  const otps = [generateOneTimePassword(), generateOneTimePassword(), generateOneTimePassword()];
  assert(otps.every((p) => /^[0-9A-F]{10}$/.test(p)), `generateOneTimePassword gives 10 uppercase hex characters (e.g. ${otps[0]})`);
  assert(new Set(otps).size === 3, "Three one-time passwords are all different (random)");
  assert(
    same(Object.keys(CLEANER_AUDIT_ACTIONS).sort(), ["activate", "create", "deactivate", "reset"]) &&
      new Set(Object.values(CLEANER_AUDIT_ACTIONS)).size === 4,
    "CLEANER_AUDIT_ACTIONS covers create, reset, activate and deactivate (4 distinct actions)"
  );
  const manageSrc = read("src/actions/cleaning-manage.ts");
  const manageActions = exportedActions(manageSrc);
  assert(
    same(manageActions, ["createCleanerUserAction", "resetCleanerPasswordAction", "toggleCleanerStatusAction"]),
    `cleaning-manage.ts exports exactly the 3 account actions (got ${manageActions.join(", ")})`
  );
  const unaudited = manageActions.filter((n) => {
    const body = functionSource(manageSrc, n);
    return !/recordAuditLog\(\{[\s\S]*?action: [^\n]*CLEANER_AUDIT_ACTIONS\.\w+/.test(body);
  });
  assert(unaudited.length === 0, `Each account action calls recordAuditLog( with a CLEANER_AUDIT_ACTIONS value (missing: ${unaudited.join(", ") || "none"})`);
  const toggleBody = functionSource(manageSrc, "toggleCleanerStatusAction");
  assert(
    toggleBody.includes("CLEANER_AUDIT_ACTIONS.activate") && toggleBody.includes("CLEANER_AUDIT_ACTIONS.deactivate"),
    "Deactivate and re-activate are audited under their own actions"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-17 "Admins set the schedule (validated); changes never alter existing requests (SC9, REQ-54)."'
  );
  const ALL_DAYS = ["0", "1", "2", "3", "4", "5", "6"];
  const defaultsForm = parseScheduleForm({ firstSlot: "11:00", dayEnd: "17:30", workingDays: ALL_DAYS, horizonDays: "2" });
  assert(defaultsForm.ok && same(defaultsForm.schedule, DEFAULT), "parseScheduleForm accepts the defaults (11:00, 17:30, all days, 2) = DEFAULT_CLEANING_SCHEDULE");
  const minDay = parseScheduleForm({ firstSlot: "11:00", dayEnd: "11:20", workingDays: ["1"], horizonDays: "0" });
  assert(minDay.ok, "A day end exactly first + 20 minutes is accepted");
  const tooShort = parseScheduleForm({ firstSlot: "11:00", dayEnd: "11:19", workingDays: ALL_DAYS, horizonDays: "2" });
  assert(!tooShort.ok && /at least 20 minutes/.test(tooShort.error), `Day end < first + 20 → refused ("${tooShort.ok ? "" : tooShort.error}")`);
  const noDays = parseScheduleForm({ firstSlot: "11:00", dayEnd: "17:30", workingDays: [], horizonDays: "2" });
  assert(!noDays.ok && /working day/.test(noDays.error), "An empty working-day mask → refused");
  const h14 = parseScheduleForm({ firstSlot: "11:00", dayEnd: "17:30", workingDays: ALL_DAYS, horizonDays: "14" });
  assert(!h14.ok && /horizon/i.test(h14.error), "A horizon of 14 days → refused (0 to 13)");
  assert(
    !ScheduleFormSchema.safeParse({ firstSlot: "25:00", dayEnd: "17:30", workingDays: ALL_DAYS, horizonDays: "2" }).success,
    "ScheduleFormSchema refuses an invalid time (25:00)"
  );
  const upsertQ = render(buildScheduleUpsertSql({ adminId: 1, schedule: DEFAULT, now: NOW }));
  assert(!upsertQ.sql.includes("cleaning_requests"), "The rendered schedule upsert never touches cleaning_requests");
  const upsertAdmin = upsertQ.sql.match(/FROM "admins" a WHERE a\."id" = \$(\d+)::integer AND a\."is_active" = true/);
  assert(upsertAdmin !== null && upsertQ.params[Number(upsertAdmin[1]) - 1] === 1, "The schedule upsert re-checks the admin is active in SQL");
  assert(/INSERT INTO "audit_log"[\s\S]*FROM up CROSS JOIN adm/.test(upsertQ.sql), "The schedule change is audited in the same statement");
  assert(
    /INSERT INTO "cleaning_requests" \([^)]*"expires_at"/.test(insertQ.sql) &&
      insertQ.params.includes(bookingInput.expiresAt.toISOString()) &&
      bookingInput.expiresAt.toISOString() === "2026-12-21T12:00:00.000Z",
    "The booking INSERT binds expires_at at booking time (frozen; a later schedule change cannot move it)"
  );
  assert(
    !/UPDATE "cleaning_requests"[^;]*"expires_at" =/.test(sweepQ.sql + cancelQ.sql + approveQ.sql + doneQ.sql + denyQ.sql),
    "No transition statement rewrites expires_at"
  );
  assert(harnessHas("W", harnessSrc), `Schedule upsert leaves requests untouched: harness scenario W, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-18 "Admins filter bookings (date, room, cleaner, status), history with reasons and events, and the audit log; read-only (SC9, REQ-55)."'
  );
  const badFilters = parseBookingFilters({ room: "B-22#", status: "deleted" });
  assert(
    same(badFilters.filters, EMPTY_BOOKING_FILTERS) && same(badFilters.ignored, ["room", "status"]),
    `?room=B-22#&status=deleted → both dropped and reported (ignored: ${badFilters.ignored.join(", ")})`
  );
  const goodFilters = parseBookingFilters({ from: "2026-12-21", to: "2026-12-22", room: "b 223", cleaner: "7", status: "delayed" });
  assert(
    same(goodFilters.filters, { from: "2026-12-21", to: "2026-12-22", room: "B-223", cleanerId: 7, status: "delayed" }) && goodFilters.ignored.length === 0,
    "Valid date, room (normalised), cleaner and status filters are all kept"
  );
  const reversed = parseBookingFilters({ from: "2026-12-22", to: "2026-12-21" });
  assert(reversed.filters.from === null && reversed.ignored.includes("date range"), "A reversed date range is dropped and reported");
  const qbAdmin = new QueryBuilder();
  const whereQ = qbAdmin.select({ id: cleaningRequests.id }).from(cleaningRequests).where(adminBookingWhere(goodFilters.filters, NOW)).toSQL();
  const filterFrags = [`"slot_start" >= $`, `"slot_start" < $`, `"room_key" = $`, `"assigned_cleaner_id" = $`, `"done_by_cleaner_id" = $`, `"status" = $`];
  const missingFrags = filterFrags.filter((f) => !whereQ.sql.includes(f));
  assert(missingFrags.length === 0, `adminBookingWhere renders all 4 filters (date range, room, cleaner, status; missing: ${missingFrags.join(", ") || "none"})`);
  assert(whereQ.params.includes("B-223") && whereQ.params.includes(7) && whereQ.params.includes("booked"), "Filter values are bound as params (room, cleaner, delayed → booked)");
  assert(adminBookingWhere(EMPTY_BOOKING_FILTERS, NOW) === undefined, "No filters → no WHERE");
  const OVERSIGHT_PAGES: Array<[string, number]> = [
    ["src/app/admin/cleaning/bookings/page.tsx", 1],
    ["src/app/admin/cleaning/bookings/[id]/page.tsx", 0],
    ["src/app/admin/cleaning/approvals/page.tsx", 0],
    ["src/app/admin/cleaning/slots/page.tsx", 0],
    ["src/app/admin/cleaning/audit/page.tsx", 1],
  ];
  for (const [rel, forms] of OVERSIGHT_PAGES) {
    const src = read(rel);
    assert(readOnlyPageOk(src), `${rel}: every <form is method="get" and nothing is imported from @/actions/`);
    assert(formTags(src).length === forms, `${rel}: exactly ${forms} GET form(s) (got ${formTags(src).length})`);
  }
  const actionFormFiles = listSources("src/app/admin/cleaning").filter((rel) => !readOnlyPageOk(read(rel)));
  assert(
    same(actionFormFiles.sort(), [
      "src/app/admin/cleaning/CleanerManageList.tsx",
      "src/app/admin/cleaning/CreateCleanerModal.tsx",
      "src/app/admin/cleaning/schedule/ScheduleForm.tsx",
    ]),
    `Server-action forms exist only in the accounts components and ScheduleForm (got ${actionFormFiles.join(", ")})`
  );
  assert(harnessHas("X", harnessSrc), `Admin booking/audit reads on real rows: harness scenario X, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-19 "Isolation: boarders cannot read or act on another room; cleaners never see roll numbers or rooms without an open request; every transition is server-validated; B-223 ≠ C-223; the cooldown survives occupant changes (SC10, SC11)."'
  );
  assert(roomKey("B", "223") !== roomKey("C", "223"), 'roomKey("B","223") !== roomKey("C","223")');
  const boarderStatements: Array<[string, Built]> = [
    ["booking", insertQ],
    ["cancel", cancelQ],
    ["approve", approveQ],
  ];
  for (const [label, q] of boarderStatements) {
    const fresh = q.sql.match(/FROM "students" s WHERE s\."id" = \$(\d+)::integer AND s\."is_active" = true/);
    assert(
      fresh !== null && q.params[Number(fresh[1]) - 1] === 77,
      `Built boarder ${label} derives the room from "students" by the session student id`
    );
    assert(
      !q.params.some((p) => typeof p === "string" && /^[A-Z]+-\w+$/.test(p)),
      `Built boarder ${label} binds no room key`
    );
  }
  assert(rollTokens(todoDb).length === 0, "cleaner-todo-db.ts selects no roll number");
  assert(
    /\.from\(cleaningRequests\)/.test(dayFn) && !/\.from\(students\)/.test(dayFn) && !/students\./.test(dayFn),
    "listCleanerDay reads cleaning_requests only (a room appears only through a request)"
  );
  assert(
    /rows\.filter\(\(r\) => r\.status === "booked"\)/.test(dayFn) && dayFn.includes("listBookedRoomOccupants(bookedKeys)"),
    "Occupants are looked up only for booked requests' rooms"
  );
  assert(/occupants: booked \?/.test(dayFn) && /bookingPhone: booked \?/.test(dayFn), "Occupants and the booking phone are empty unless the request is booked");
  const occFn = functionSource(todoDb, "listBookedRoomOccupants");
  assert(
    occFn.includes("inArray(ROOM_KEY_SQL, keys)") && occFn.includes("if (keys.length === 0) return byRoom;"),
    "listBookedRoomOccupants filters by inArray(ROOM_KEY_SQL, keys) and returns nothing for no keys (never the whole roster)"
  );
  assert(
    (todoDb.match(/\.from\(students\)/g) ?? []).length === 1 && (todoDb.match(/listBookedRoomOccupants\(/g) ?? []).length === 2,
    "The occupant lookup is the only students read in cleaner-todo-db.ts, called once"
  );
  assert(
    /r\."room_key" = me\.room_key AND r\."status" = \$\d+::varchar\s+AND \(\(r\."done_at"/.test(insertQ.sql),
    "The cooldown guard is keyed by room_key (survives occupant changes), not by student"
  );
  const testScript = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts.test ?? "";
  assert(runsSuite("cleaning-transition-sweep", testScript), "npm test runs cleaning-transition-sweep (every transition server-validated, Plan 6.5)");
  assert(harnessHas("B", harnessSrc), `Other-room isolation: harness scenario B (A_B_C), ${HARNESS_LABEL}`);
  assert(harnessHas("J", harnessSrc), `Other-room cancel refused: harness scenario J, ${HARNESS_LABEL}`);
  assert(harnessHas("E", harnessSrc), `Cooldown survives roster change: harness scenario E, ${HARNESS_LABEL}`);
  assert(harnessHas("Y", harnessSrc), `8×7 transition matrix on PostgreSQL: harness scenario Y, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section(
    'V3-20 "All v1.0 and v2.0 suites, typecheck and production build pass; the boarder budget holds; migrations are additive (SC12, NFR-14)."'
  );
  // `npm test`, `npm run typecheck` and the offline build are proven by Plan 6.9's command runs.
  const REQUIRED_SUITES = [
    "acceptance-criteria",
    "acceptance-v2",
    "bundle-performance",
    "cleaning-schema",
    "server-action-guards",
    "security-hardening",
    "cleaning-validators-zod",
    "cleaning-transition-sweep",
    "acceptance-v3",
  ];
  const missingSuites = REQUIRED_SUITES.filter((s) => !runsSuite(s, testScript));
  assert(missingSuites.length === 0, `npm test runs the regression suites (missing: ${missingSuites.join(", ") || "none"})`);
  const INTENTIONALLY_EXCLUDED: string[] = [];
  const testFiles = readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.ts"));
  const unregistered = testFiles.filter((f) => !testScript.includes(`tsx tests/${f}`) && !INTENTIONALLY_EXCLUDED.includes(f));
  assert(unregistered.length === 0, `Every tests/*.test.ts is in npm test (unregistered: ${unregistered.join(", ") || "none"}; excluded: none)`);
  const entries = testScript.match(/tsx tests\//g) ?? [];
  assert(entries.length === testFiles.length, `npm test runs ${entries.length} suites = ${testFiles.length} test files`);
  assert((testScript.match(/tsx tests\/acceptance-v3\.test\.ts/g) ?? []).length === 1, "acceptance-v3 is registered exactly once");
  assert(!testScript.includes("tests/db/"), "No tests/db/ harness is in npm test (it needs a local PostgreSQL)");
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
  assert(scripts.typecheck === "tsc --noEmit" && scripts.build === "next build", 'package.json has "typecheck" (tsc --noEmit) and "build" (next build)');
  const nonAdditive = nonAdditiveStatements(migration);
  assert(nonAdditive.length === 0, `0004_cleaning_v3.sql is additive (no DROP/TRUNCATE/RENAME/ALTER COLUMN on an existing table; flagged: ${nonAdditive.length})`);
  assert(runsSuite("bundle-performance", testScript), "The boarder /cleaning budget is enforced by bundle-performance §11 (in npm test)");
  assert(
    /\/cleaning/.test(read("tests/bundle-performance.test.ts")) && /51[_,]?200/.test(read("tests/bundle-performance.test.ts")),
    "bundle-performance names the /cleaning route and the 51,200 B boarder budget"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section("Negative sanity checks (part 1: the V3-1 to V3-10 matchers above can fail)");
  const fakeSlotIdx = migration.replace(
    "NOT IN ('cancelled_by_boarder', 'denied_by_cleaner')",
    "NOT IN ('cancelled_by_boarder', 'denied_by_cleaner', 'active')"
  );
  assert(fakeSlotIdx !== migration && !slotIndexOk(fakeSlotIdx), "Slot-index parser rejects a fake 0004 where an active request no longer holds its slot");
  const fakeRoomIdx = migration.replace("IN ('booked', 'active', 'pending_approval')", "IN ('booked', 'pending_approval')");
  assert(fakeRoomIdx !== migration && !roomIndexOk(fakeRoomIdx), "Room-index parser rejects a fake 0004 whose room index omits 'active'");
  const fakeNotUnique = migration.replace(
    `CREATE UNIQUE INDEX "${CLEANING_UNIQUE_CONSTRAINTS.slotHeld}"`,
    `CREATE INDEX "${CLEANING_UNIQUE_CONSTRAINTS.slotHeld}"`
  );
  assert(fakeNotUnique !== migration && !slotIndexOk(fakeNotUnique), "Slot-index parser rejects a fake non-UNIQUE slot index");
  assert(!harnessHas("Z", harnessSrc), 'harnessHas("Z") is false (no such scenario)');
  assert(
    !harnessHas("G", harnessSrc.replace("await scenarioG();", "")),
    "harnessHas rejects a scenario that is defined but never run"
  );
  assert(rollTokens(`<p>{o.rollNumber}</p>`).length === 1, "Roll-number scanner flags a fake source with rollNumber");
  assert(rollTokens(`select s.roll_number from students s`).length === 1, "Roll-number scanner flags roll_number");
  assert(!manifestOk({ ...manifest, scope: "/" }), 'Manifest checker rejects scope "/"');
  assert(!manifestOk({ ...manifest, start_url: "/" }), 'Manifest checker rejects start_url "/"');
  const fakeOneClick = `<form action={cancelCleaningBookingAction}><input type="hidden" name="requestId" value={r.id} /><button type="submit" className="btn btn-danger">Cancel booking</button></form>`;
  assert(!twoStepCancelOk(fakeOneClick), "Two-step matcher rejects a fake one-click cancel form");
  assert(
    !twoStepCancelOk(`${roomStatusSrc}\n${fakeOneClick}`),
    "Two-step matcher rejects the real RoomStatus plus a smuggled one-click cancel"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section("Negative sanity checks (part 2: the V3-11 to V3-20 matchers above can fail)");
  const leakyTransition: TransitionFn = (from, to, actor) =>
    (from === "active" && to === "cancelled_by_boarder" && actor === "boarder") || canTransition(from, to, actor);
  assert(
    !same(activeExitsOf(leakyTransition), ["pending_approval/cleaner"]),
    "V3-12 check fails on a leaky canTransition stub allowing (active → cancelled_by_boarder, boarder)"
  );
  const realSlotsPage = defaultExportBody(read("src/app/admin/cleaning/slots/page.tsx"));
  const noSweepPage = realSlotsPage.replace(/await safeExpirySweep\(now\);?/, "");
  assert(noSweepPage !== realSlotsPage && !sweepFirstOk(noSweepPage), "V3-13 audit flags a fake page without safeExpirySweep(");
  const sweepBeforeGuard = `export default async function P() {\n  const now = new Date(0);\n  await safeExpirySweep(now);\n  const session = await getVerifiedAdminSession();\n  const rows = await listPendingApprovals();\n}`;
  assert(!sweepFirstOk(sweepBeforeGuard), "V3-13 audit flags a fake page that sweeps before its guard");
  const readBeforeSweep = `export default async function P() {\n  const session = await getVerifiedAdminSession();\n  const rows = await listPendingApprovals();\n  await safeExpirySweep(now);\n}`;
  assert(!sweepFirstOk(readBeforeSweep), "V3-13 audit flags a fake page that reads data before the sweep");
  const fakeDrop = `${migration}\n--> statement-breakpoint\nDROP TABLE "students";`;
  assert(nonAdditiveStatements(fakeDrop).length === 1, 'V3-20 flags a fake 0004 with DROP TABLE "students" as non-additive');
  const fakeAlter = `${migration}\n--> statement-breakpoint\nALTER TABLE "students" ALTER COLUMN "phone" SET NOT NULL;`;
  assert(nonAdditiveStatements(fakeAlter).length === 1, "V3-20 flags a fake ALTER COLUMN ... SET NOT NULL on students");
  const scriptNoV2 = testScript.replace(" && tsx tests/acceptance-v2.test.ts", "");
  assert(
    scriptNoV2 !== testScript && REQUIRED_SUITES.some((s) => !runsSuite(s, scriptNoV2)),
    "V3-20 regression check fails on a fake test script missing acceptance-v2"
  );
  const fakeOversight = `${read("src/app/admin/cleaning/approvals/page.tsx")}\n<form action={approveAction}><button type="submit">Approve</button></form>`;
  assert(!readOnlyPageOk(fakeOversight), 'V3-18 flags a fake oversight page with <form action={approveAction}> (no method="get")');
  assert(!readOnlyPageOk(`import { x } from "@/actions/cleaning-schedule";`), "V3-18 flags an oversight page importing from @/actions/");
  const fakeApprove = approveQ.sql.replace(`SET "status" = `, `SET "done_at" = $1::timestamp, "status" = `);
  assert(fakeApprove !== approveQ.sql && !keepsDoneAt(fakeApprove), 'V3-14 flags a fake approve SQL that assigns "done_at" =');
  const fakeDisableBatch = `const [, res] = await db.batch([\n    db.execute(buildDisableSlotSql(x)),\n    db.execute(buildSlotLockSql(slot)),\n  ]);`;
  assert(!disableCallsLockFirst(fakeDisableBatch), "V3-11 flags a fake batch with the disable before the slot lock");
  assert(!disableCallsLockFirst(`await db.execute(buildDisableSlotSql(x));`), "V3-11 flags a disable outside any batch");

  // The file defines exactly the 20 agreed scenario sections, V3-1 to V3-20.
  const sectionNums = [...read("tests/acceptance-v3.test.ts").matchAll(/section\(\s*'V3-(\d+) "/g)].map((m) => Number(m[1]));
  assert(
    same(sectionNums, Array.from({ length: 20 }, (_, i) => i + 1)),
    `This suite defines exactly 20 sections, V3-1 to V3-20 in order (got ${sectionNums.length})`
  );

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME v3.0 ACCEPTANCE TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL v3.0 ACCEPTANCE SCENARIOS (V3-1 to V3-20) VERIFIED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
