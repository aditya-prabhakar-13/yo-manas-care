/**
 * v4.0 Pantry Booking Acceptance Test Suite (Phase 5, Plans 5.6/5.8).
 * Maps SPEC v4.0 acceptance criteria 1 to 20 (.gsd/SPEC.md § "v4.0 Acceptance
 * Criteria", quoted verbatim in each section title) to assertions against real
 * src code: pure rules and view models, the real runners from
 * makePantryRunners driven by a scripted executor and scripted reads, built
 * (never run) SQL from the real builders rendered with PgDialect (clauses and
 * bound params), runStaffPantryWrite driven with those real runners,
 * middleware with signed tokens, migration SQL text, and page/action sources.
 * Both plans are done: Plan 5.6 wrote V4-1 to V4-10 and the part-1 negatives,
 * Plan 5.8 added V4-11 to V4-20 and the part-2 negatives. The suite is
 * registered in npm test (package.json) and the README Test Suite Directory.
 * No database connection and no static `@/db` or `*-db` import (V4-18 loads
 * pantry-history-sql, which imports only the src/db/schema table objects). The one
 * exception is V4-17, which dynamically imports the two staff guards (they
 * import `@/db`) with DATABASE_URL removed and `db.select`/`db.execute`
 * shadowed by throwing counters, to prove a wrong-role token returns null
 * before any lookup.
 * DB-backed proofs live in tests/db/pantry.pgcheck.ts (local PostgreSQL 17,
 * run separately); this suite only asserts that the named harness scenario
 * exists and is run.
 * Run: npx tsx tests/acceptance-v4.test.ts
 */
import { existsSync, readFileSync, readdirSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { middleware } from "../src/middleware";
import {
  signToken,
  COOKIE_ADMIN,
  COOKIE_BOARDER,
  COOKIE_CANTEEN,
  COOKIE_CLEANER,
  COOKIE_SMC,
  ADMIN_SESSION_TTL,
  BOARDER_SESSION_TTL,
  CANTEEN_SESSION_TTL,
  CLEANER_SESSION_TTL,
  SMC_SESSION_TTL,
} from "../src/lib/auth";
import {
  PANTRY_AUDIT_ACTIONS,
  PANTRY_ERROR_MESSAGES,
  PANTRY_NOTIFICATION_KIND,
  PANTRY_ONE_ACTIVE_INDEX,
  PANTRY_STATUSES,
  closureLabel,
  deriveAvailability,
  disabledWhileOccupied,
  explainBookRefusal,
  pantryDurationBetween,
  pantryErrorMessage,
  pantryRef,
  parsePantryRef,
} from "../src/lib/pantry-rules";
import {
  buildMarkPantryNotificationsReadSql,
  buildPantryBookSql,
  buildPantryDisableSql,
  buildPantryEnableSql,
  buildPantryOwnerEndSql,
  buildPantryStaffCloseSql,
  pantryConflictOf,
  type PantryStaffActorRef,
} from "../src/lib/pantry-sql";
import { buildMarkNotificationsReadSql } from "../src/lib/cleaning-sql";
import { parsePantryHistoryFilters, pantryEventRows, pantryStaffHistoryRows } from "../src/lib/pantry-history";
import { pantryHistoryWhere } from "../src/lib/pantry-history-sql";
import {
  makePantryRunners,
  type PantryActiveBooking,
  type PantryBookingFacts,
  type PantryDeps,
  type PantrySettingsView,
} from "../src/lib/pantry-runner";
import {
  PANTRY_COPY,
  buildPantryBoarderView,
  endedBookingView,
  pantryNoticeRows,
  pantryTileTag,
  writeResultRedirect,
} from "../src/lib/pantry-boarder";
import { buildPantryStaffView, runStaffPantryWrite, staffDialogOf } from "../src/lib/pantry-staff";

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

type Built = { sql: string; params: unknown[] };
const dialect = new PgDialect();
const render = (q: SQL): Built => dialect.sqlToQuery(q);

/** The value bound to the `$n` right after `fragment` (e.g. `b."student_id" = `). */
function paramAt(q: Built, fragment: string): unknown {
  const i = q.sql.indexOf(fragment);
  if (i === -1) return undefined;
  const m = q.sql.slice(i + fragment.length).match(/^\s*\$(\d+)/);
  return m ? q.params[Number(m[1]) - 1] : undefined;
}

/** The values bound to the capture groups of `re` (each group captures a `$n` number). */
function paramsOf(q: Built, re: RegExp): unknown[] {
  const m = q.sql.match(re);
  if (!m) return [];
  return m.slice(1).map((n) => q.params[Number(n) - 1]);
}

/** Text between `start` and the first `end` after it, or "" if either is missing. */
function between(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  if (i === -1) return "";
  const j = src.indexOf(end, i + start.length);
  return j === -1 ? "" : src.slice(i, j);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── Reusable matchers (also exercised by the negative sanity checks) ─────────
const HARNESS_REL = "tests/db/pantry.pgcheck.ts";
const HARNESS_LABEL = `proven by ${HARNESS_REL} (run separately)`;

/** True when the pgcheck source defines `async function NAME(): Promise<void>` AND main() runs it. */
function harnessHas(fnName: string, src: string = read(HARNESS_REL)): boolean {
  const mainAt = src.indexOf("async function main(): Promise<void>");
  if (mainAt === -1) return false;
  return src.includes(`async function ${fnName}(): Promise<void>`) && src.slice(mainAt).includes(`await ${fnName}();`);
}

/** V4-3: the one-active index is UNIQUE and partial on status = 'active'. */
function oneActiveIndexOk(migration: string): boolean {
  const line = migration.split("\n").find((l) => l.includes(`INDEX "${PANTRY_ONE_ACTIVE_INDEX}"`)) ?? "";
  return (
    /^CREATE UNIQUE INDEX "pantry_bookings_one_active_uq" ON "pantry_bookings"/.test(line) &&
    /WHERE "pantry_bookings"\."status" = 'active'/.test(line)
  );
}

/**
 * V4-9: the close statement also inserts the boarder's notification (linked by
 * pantry_booking_id, kind pantry_closed, detail = the reason) and the audit row.
 */
function closeRecordsAndNotifies(q: Built, reason: string | null): boolean {
  const [kind, detail] = paramsOf(q, /upd\."student_id", upd\."id", \$(\d+)::varchar, \$(\d+)::varchar/);
  const [action] = paramsOf(q, /INSERT INTO "audit_log"[^]*?actor\."label", \$(\d+)::varchar/);
  return (
    q.sql.includes(`INSERT INTO "notifications" ("recipient_type", "student_id", "pantry_booking_id", "kind", "detail", "created_at")`) &&
    kind === PANTRY_NOTIFICATION_KIND &&
    detail === reason &&
    q.sql.includes(`INSERT INTO "audit_log"`) &&
    action === PANTRY_AUDIT_ACTIONS.close
  );
}

/** ADR-v4-02: true when the serialised view contains any of the occupant's identity strings. */
function leaksIdentity(json: string, identity: readonly string[]): boolean {
  return identity.some((s) => json.includes(s)) || /"studentId"|"name"|"rollNumber"|"blockRoom"/.test(json);
}

/** V4-11/V4-16/V4-20: the statement re-checks the staff account fresh in its `actor` CTE. */
function staffActorOk(q: Built, actor: PantryStaffActorRef): boolean {
  const frag = actor.type === "admin" ? { id: `a."id" = `, active: `a."is_active" = true` } : { id: `u."id" = `, active: `u."is_active" = true` };
  return q.sql.startsWith("WITH actor AS (") && q.sql.includes(frag.active) && paramAt(q, frag.id) === actor.id;
}

/** V4-12: Book inserts only through the settings row taken while booking is enabled. */
function bookNeedsEnabled(q: Built): boolean {
  return q.sql.includes(`ps."booking_enabled" = true FOR SHARE`) && q.sql.includes("FROM me CROSS JOIN cfg");
}

/** V4-13: the boarder view shows exactly this reason in the unavailable state. */
function showsReason(view: { state: { kind: string; reason?: string } }, reason: string): boolean {
  return view.state.kind === "unavailable" && view.state.reason === reason;
}

/** V4-14/V4-15: whether a statement names the table at all. */
function touchesTable(sqlText: string, table: string): boolean {
  return sqlText.includes(`"${table}"`);
}

/** V4-16: Enable is guarded on the flag being off, turns it on and clears every disabled_* field. */
function enableGuardOk(q: Built): boolean {
  return (
    q.sql.includes(`AND ps."booking_enabled" = false`) &&
    q.sql.includes(`SET "booking_enabled" = true, "disabled_reason" = NULL, "disabled_by_type" = NULL, "disabled_by_id" = NULL, "disabled_at" = NULL`)
  );
}

/** V4-17: a 307 to the given login page. */
function redirectsTo(res: Response, login: string): boolean {
  return res.status === 307 && redirectPath(res) === login;
}

/** V4-18: an End/Close SET list that never rewrites the snapshots, started_at or the owner. */
function setListKeepsHistory(setList: string): boolean {
  return setList !== "" && !/"(name_snapshot|roll_number_snapshot|block_room_snapshot|started_at|student_id)" =/.test(setList);
}

/** V4-18: any DELETE in a statement or source. */
function hasDelete(text: string): boolean {
  return /\bDELETE\s+FROM\b|\.delete\(/i.test(text);
}

/** V4-19: npm test runs `tsx tests/<name>.test.ts` exactly once. */
function runsSuiteOnce(name: string, script: string): boolean {
  return script.split(`tsx tests/${name}.test.ts`).length - 1 === 1;
}

/** V4-20: one statement (no statement separator in the text; values are bound params). */
function oneStatement(q: Built): boolean {
  return q.sql.trim() !== "" && !q.sql.includes(";");
}

// V4-19: copy of acceptance-v3's nonAdditiveStatements (not imported), for 0005.
const NEW_V4_TABLES = ["pantry_availability_events", "pantry_bookings", "pantry_settings"];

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
      return alter !== null && !NEW_V4_TABLES.includes(alter[1]);
    });
}

/** The ONLY changes 0005 may make to an existing table (ADR-v4-01: notifications gains a pantry subject). */
const ALLOWED_NOTIFICATIONS_CHANGES: readonly RegExp[] = [
  /^ALTER TABLE "notifications" ALTER COLUMN "request_id" DROP NOT NULL;$/,
  /^ALTER TABLE "notifications" ADD COLUMN "pantry_booking_id" integer;$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_booking_id_pantry_bookings_id_fk" FOREIGN KEY \("pantry_booking_id"\) REFERENCES "public"\."pantry_bookings"\("id"\) ON DELETE no action ON UPDATE no action;$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject" CHECK \([^;]*\);$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_recipient" CHECK \([^;]*\);$/,
];

/** Non-additive statements that are not one of the allowed notifications changes. */
function unexpectedTableChanges(sqlText: string): string[] {
  return nonAdditiveStatements(sqlText).filter((s) => !ALLOWED_NOTIFICATIONS_CHANGES.some((re) => re.test(s)));
}

// ── Scripted dependencies for the REAL runners (pattern of tests/pantry-runner.test.ts) ──
type ExecStep = { returns: unknown } | { throws: unknown };

interface Script {
  exec?: ExecStep[];
  settings?: PantrySettingsView | null;
  activeBooking?: PantryActiveBooking | null;
  booking?: PantryBookingFacts | null;
  studentActive?: boolean;
  staffActive?: boolean;
}

/** A read or exec the case did not script throws, so an unexpected call fails loudly. */
function scripted(script: Script) {
  const execs: Built[] = [];
  const calls = {
    settings: 0,
    activeBooking: 0,
    bookingById: [] as number[],
    studentIsActive: [] as number[],
    staffIsActive: [] as PantryStaffActorRef[],
  };
  let step = 0;
  function value<T>(key: keyof Script, v: T | undefined): T {
    if (!(key in script)) throw new Error(`Unscripted read: ${key}`);
    return v as T;
  }
  const deps: PantryDeps = {
    async exec(q: SQL) {
      execs.push(render(q));
      const s = script.exec?.[step++];
      if (s === undefined) throw new Error("Unscripted exec");
      if ("throws" in s) throw s.throws;
      return s.returns;
    },
    reads: {
      async settings() {
        calls.settings++;
        return value("settings", script.settings);
      },
      async activeBooking() {
        calls.activeBooking++;
        return value("activeBooking", script.activeBooking);
      },
      async bookingById(id: number) {
        calls.bookingById.push(id);
        return value("booking", script.booking);
      },
      async studentIsActive(studentId: number) {
        calls.studentIsActive.push(studentId);
        return value("studentActive", script.studentActive);
      },
      async staffIsActive(actor: PantryStaffActorRef) {
        calls.staffIsActive.push(actor);
        return value("staffActive", script.staffActive);
      },
    },
  };
  return { runners: makePantryRunners(deps), execs, calls };
}

const ROW12: ExecStep = { returns: [{ id: 12 }] };
const NONE: ExecStep = { returns: [] };

async function rejects(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch {
    return true;
  }
}

async function runTests() {
  // Fixed clock: Monday 21 Dec 2026, 2:30 PM IST. Never `new Date()` without an argument.
  const NOW = new Date("2026-12-21T09:00:00.000Z");
  const START = new Date(NOW.getTime() - 65 * 60_000); // 1:25 PM IST, 1 h 5 min ago
  const S1 = 5; // owner
  const S2 = 6; // another boarder

  const ENABLED: PantrySettingsView = {
    bookingEnabled: true,
    disabledReason: null,
    disabledByType: null,
    disabledAt: null,
    updatedAt: NOW,
    updatedBy: null,
  };
  const DISABLED: PantrySettingsView = {
    bookingEnabled: false,
    disabledReason: "Maintenance",
    disabledByType: "smc",
    disabledAt: NOW,
    updatedAt: NOW,
    updatedBy: "smc:21BCE1001",
  };
  const ACTIVE_S1: PantryActiveBooking = {
    id: 12,
    studentId: S1,
    nameSnapshot: "Asha Rao",
    rollNumberSnapshot: "21BCE1042",
    blockRoomSnapshot: "A-101",
    startedAt: START,
  };
  const IDENTITY = [ACTIVE_S1.nameSnapshot, ACTIVE_S1.rollNumberSnapshot, ACTIVE_S1.blockRoomSnapshot];

  // Hostel status objects come from the REAL getPantryStatus runner over scripted reads.
  const availableStatus = await scripted({ settings: ENABLED, activeBooking: null }).runners.getPantryStatus();
  const occupiedStatus = await scripted({ settings: ENABLED, activeBooking: ACTIVE_S1 }).runners.getPantryStatus();

  const boarderToken = await signToken(
    { role: "boarder", studentId: S2, rollNumber: "R6", name: "Ravi", block: "B", roomNumber: "12", blockRoom: "B-12" },
    BOARDER_SESSION_TTL
  );
  const cleanerToken = await signToken({ role: "cleaner", cleanerUserId: 4, username: "clean1" }, CLEANER_SESSION_TTL);
  const boarderCookie = `${COOKIE_BOARDER}=${boarderToken}`;

  const migration = read("drizzle/0005_pantry_v4.sql");
  const harnessSrc = read(HARNESS_REL);
  const pageSrc = read("src/app/pantry/page.tsx");
  const homeSrc = read("src/app/page.tsx");
  const boarderActions = read("src/actions/pantry-boarder.ts");
  const stateSrc = read("src/app/pantry/PantryState.tsx");
  const swSrc = read("public/sw.js");

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-1 "A boarder books an available pantry."');
  assert(
    deriveAvailability({ bookingEnabled: true, hasActiveBooking: false }) === "AVAILABLE",
    "deriveAvailability(enabled, no active booking) = AVAILABLE"
  );
  assert(availableStatus.availability === "AVAILABLE", "Real getPantryStatus over an enabled row and no booking → AVAILABLE");
  const availView = buildPantryBoarderView({ status: availableStatus, studentId: S1, studentActive: true, now: NOW });
  assert(
    availView.state.kind === "available" && availView.canBook === true,
    `Active roster boarder sees "available" with canBook (got ${availView.state.kind}, ${availView.canBook})`
  );
  const inactiveView = buildPantryBoarderView({ status: availableStatus, studentId: S1, studentActive: false, now: NOW });
  assert(inactiveView.canBook === false, "An inactive roster boarder gets canBook === false");

  const bookQ = render(buildPantryBookSql({ studentId: S1, now: NOW }));
  assert(bookQ.sql.includes(`s."is_active" = true`), 'Book SQL requires the fresh roster row: s."is_active" = true');
  assert(
    bookQ.sql.includes(`ps."booking_enabled" = true FOR SHARE`),
    'Book SQL requires booking enabled and share-locks the settings row: ps."booking_enabled" = true FOR SHARE'
  );
  assert(
    bookQ.sql.includes(`NOT EXISTS (SELECT 1 FROM "pantry_bookings" b WHERE b."status" = `) &&
      paramAt(bookQ, `NOT EXISTS (SELECT 1 FROM "pantry_bookings" b WHERE b."status" = `) === "active",
    "Book SQL refuses when an active booking exists (NOT EXISTS … status = 'active')"
  );
  assert(
    bookQ.sql.includes(`"name_snapshot", "roll_number_snapshot", "block_room_snapshot"`) &&
      bookQ.sql.includes(`SELECT me."id", me."name", me."roll_number", me."block_room"`),
    "Book SQL inserts the three snapshots from the fresh students row"
  );
  assert(paramAt(bookQ, `WHERE s."id" = `) === S1, `Book SQL binds the student id param = ${S1}`);
  const [bookStatus, startedAt] = paramsOf(bookQ, /me\."block_room", \$(\d+)::varchar, \$(\d+)::timestamp/);
  assert(
    bookStatus === "active" && startedAt === NOW.toISOString(),
    `Book SQL binds status "active" and started_at = now.toISOString() (server time) (got ${String(bookStatus)}, ${String(startedAt)})`
  );
  {
    const f = scripted({ exec: [ROW12] });
    const r = await f.runners.bookPantry({ studentId: S1, now: NOW });
    assert(same(r, { ok: true, id: 12 }), `Real bookPantry runner: exec returns [{ id: 12 }] → { ok: true, id: 12 } (got ${JSON.stringify(r)})`);
    assert(f.execs.length === 1 && f.execs[0].sql === bookQ.sql, "The runner executed exactly the Book builder's statement, once");
    assert(writeResultRedirect("book", r) === "/pantry?booked=1", "The action redirect after a won booking is /pantry?booked=1");
  }
  assert(/href=["']\/pantry["']/.test(homeSrc) && homeSrc.includes("<h2>Pantry booking</h2>"), 'Home (src/app/page.tsx) has the "Pantry booking" tile linking /pantry');
  assert(
    boarderActions.includes("export async function bookPantryAction(") &&
      boarderActions.includes("bookPantry({ studentId: session.studentId, now: new Date() })"),
    "bookPantryAction passes studentId: session.studentId (verified session, never the form)"
  );
  const pantryAsBoarder = await middleware(get("/pantry", boarderCookie));
  assert(pantryAsBoarder.status === 200 && redirectPath(pantryAsBoarder) === null, `Boarder cookie → GET /pantry passes (got ${pantryAsBoarder.status})`);
  const pantryAnon = await middleware(get("/pantry"));
  assert(redirectPath(pantryAnon) === "/login", `No cookie → GET /pantry redirects to /login (got ${pantryAnon.status} ${redirectPath(pantryAnon)})`);
  const pantrySmuggled = await middleware(get("/pantry", `${COOKIE_BOARDER}=${cleanerToken}`));
  assert(redirectPath(pantrySmuggled) === "/login", "A cleaner token in the boarder cookie → /pantry redirects to /login (role checked)");
  assert(harnessHas("scenarioA", harnessSrc), `Book on a real database: harness scenarioA, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-2 "Other boarders immediately (on the next refresh) see it occupied."');
  assert(
    deriveAvailability({ bookingEnabled: true, hasActiveBooking: true }) === "OCCUPIED" && occupiedStatus.availability === "OCCUPIED",
    "deriveAvailability and the real getPantryStatus give OCCUPIED while a booking is active"
  );
  const occView = buildPantryBoarderView({ status: occupiedStatus, studentId: S2, studentActive: true, now: NOW });
  assert(occView.state.kind === "occupied" && occView.canBook === false, `Viewer ${S2} sees "occupied" with canBook === false`);
  const occJson = JSON.stringify(occView);
  assert(!leaksIdentity(occJson, IDENTITY), "ADR-v4-02: the occupied view carries no name, roll, block-room or student id");
  assert(
    same(Object.keys(occView.state).sort(), ["dateLabel", "duration", "kind", "startTime"]),
    `The occupied state holds timing only (keys: ${Object.keys(occView.state).join(", ")})`
  );
  assert(
    pageSrc.includes(`import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";`) && pageSrc.includes("<CleanerLiveRefresh />"),
    "/pantry renders <CleanerLiveRefresh /> (the 20 s refresh)"
  );
  assert(
    pageSrc.includes(`export const dynamic = "force-dynamic";`) && !/export const revalidate/.test(pageSrc),
    '/pantry exports dynamic = "force-dynamic" and no revalidate (rendered fresh each request)'
  );
  const noCache = swSrc.match(/const NO_CACHE_PREFIXES = \[([^\]]*)\]/);
  assert(noCache !== null && /"\/pantry"/.test(noCache[1]), 'public/sw.js NO_CACHE_PREFIXES contains "/pantry" (never served stale)');
  const occTag = pantryTileTag(occupiedStatus, S2);
  assert(
    occTag !== null && occTag.label === "Occupied" && PANTRY_COPY.occupied === PANTRY_ERROR_MESSAGES.occupied,
    `Home tile tag for viewer ${S2} is "Occupied" (got ${occTag?.label}); the page copy is "${PANTRY_COPY.occupied}"`
  );
  assert(!leaksIdentity(JSON.stringify(occTag), IDENTITY), "The home tile tag carries no identity either");

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-3 "Two simultaneous bookings cannot both succeed."');
  assert(oneActiveIndexOk(migration), `drizzle/0005_pantry_v4.sql: CREATE UNIQUE INDEX "${PANTRY_ONE_ACTIVE_INDEX}" … WHERE "pantry_bookings"."status" = 'active'`);
  assert(PANTRY_ONE_ACTIVE_INDEX === "pantry_bookings_one_active_uq", "PANTRY_ONE_ACTIVE_INDEX names that index");
  const dupErr = { code: "23505", constraint: PANTRY_ONE_ACTIVE_INDEX };
  assert(pantryConflictOf(dupErr) === "pantry_taken", "pantryConflictOf(23505 on the one-active index) = pantry_taken");
  assert(
    pantryConflictOf({ message: "wrap", cause: dupErr }) === "pantry_taken",
    "pantryConflictOf also reads the DrizzleQueryError wrapper's .cause"
  );
  assert(pantryConflictOf({ code: "23505", constraint: "other_uq" }) === null, "A 23505 on another constraint → null");
  assert(pantryConflictOf({ code: "40001" }) === null && pantryConflictOf(new Error("boom")) === null, "A non-23505 error → null");
  {
    const f = scripted({ exec: [{ throws: { message: "wrap", cause: dupErr } }] });
    const r = await f.runners.bookPantry({ studentId: S2, now: NOW });
    assert(same(r, { ok: false, code: "pantry_taken" }), `Real runner: the loser of the race gets { ok: false, code: "pantry_taken" } (got ${JSON.stringify(r)})`);
    assert(
      !r.ok && pantryErrorMessage(r.code) === "Someone just booked the pantry." && writeResultRedirect("book", r) === "/pantry?error=pantry_taken",
      'The loser sees "Someone just booked the pantry." (/pantry?error=pantry_taken)'
    );
  }
  {
    const f = scripted({ exec: [{ throws: new Error("connection reset") }] });
    assert(await rejects(f.runners.bookPantry({ studentId: S2, now: NOW })), "Real runner: any other error rejects (no silent success)");
    const g = scripted({ exec: [{ throws: { code: "23505", constraint: "other_uq" } }] });
    assert(await rejects(g.runners.bookPantry({ studentId: S2, now: NOW })), "Real runner: a 23505 on another constraint rejects too");
  }
  assert(harnessHas("scenarioR1", harnessSrc), `Two concurrent bookers, exactly one wins: harness scenarioR1, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-4 "The owner can show the active confirmation."');
  const ownView = buildPantryBoarderView({ status: occupiedStatus, studentId: S1, studentActive: true, now: NOW });
  assert(ownView.state.kind === "own", `Viewer ${S1} (the owner) sees the "own" state (got ${ownView.state.kind})`);
  if (ownView.state.kind === "own") {
    const b = ownView.state.booking;
    assert(
      b.name === "Asha Rao" && b.rollNumber === "21BCE1042" && b.blockRoom === "A-101",
      "The confirmation shows the name, roll number and block-room snapshots"
    );
    assert(b.ref === "P-12" && b.id === 12, `The confirmation shows the reference P-12 (got ${b.ref})`);
    assert(b.dateLabel.startsWith("Today, "), `It shows a date label (got "${b.dateLabel}")`);
    assert(b.startTime === "1:25 PM", `It shows the start time in IST (got "${b.startTime}")`);
    assert(b.duration === "1 h 5 min", `It shows the duration so far (got "${b.duration}")`);
  }
  assert(pantryRef(12) === "P-12" && parsePantryRef("P-12") === 12, 'pantryRef(12) = "P-12" and parsePantryRef("P-12") = 12');
  assert(
    parsePantryRef("P-0") === null && parsePantryRef("12") === null && parsePantryRef("P-12x") === null,
    'parsePantryRef rejects "P-0", "12" and "P-12x"'
  );
  const pageBody = between(pageSrc, "export default async function PantryPage(", "\n}\n");
  const guardAt = pageBody.indexOf("await getVerifiedBoarderSession()");
  const statusAt = pageBody.indexOf("getPantryStatus()");
  assert(guardAt !== -1 && statusAt > guardAt, "/pantry calls getVerifiedBoarderSession() before it reads the status");
  assert(
    !/unstable_cache|from "react"[^\n]*\bcache\b|\bcache\(/.test(pageSrc),
    "/pantry reads the status on every render (no cache wrapper)"
  );
  const endedRow = endedBookingView(
    { id: 12, status: "ended", startedAt: START, endedAt: NOW, closedByType: "boarder", closeReason: null },
    NOW
  );
  assert(
    endedRow !== null && endedRow.ref === "P-12" && endedRow.endTime === "2:30 PM" && endedRow.closedBy === "Closed by boarder",
    `An ended booking gets the ended card (end time and closer, which the active card lacks) (got ${JSON.stringify(endedRow)})`
  );
  assert(
    endedBookingView({ id: 12, status: "active", startedAt: START, endedAt: null, closedByType: null, closeReason: null }, NOW) === null,
    "An active booking never gets the ended card"
  );
  const endedCardSrc = between(stateSrc, "export function EndedCard(", "\n}\n");
  assert(
    endedCardSrc.includes("PANTRY_COPY.endedTitle") && endedCardSrc.includes("PANTRY_COPY.endedNote") &&
      PANTRY_COPY.endedNote === "This booking is no longer active. Do not show it at the security desk.",
    'The ended card says "Booking ended" and "Do not show it at the security desk"'
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-5 "Another boarder cannot close the booking."');
  const endAsS2 = render(buildPantryOwnerEndSql({ studentId: S2, bookingId: 12, now: NOW }));
  assert(paramAt(endAsS2, `b."student_id" = `) === S2, `Owner End SQL binds b."student_id" to the caller (${S2})`);
  assert(paramAt(endAsS2, `b."id" = `) === 12 && paramAt(endAsS2, `AND b."status" = `) === "active", "…and to the booking id and the active status");
  {
    const f = scripted({ exec: [NONE], booking: { id: 12, studentId: S1, status: "active" } });
    const r = await f.runners.endPantryBooking({ studentId: S2, bookingId: 12, now: NOW });
    assert(same(r, { ok: false, code: "not_owner" }), `Real runner: student ${S2} ending booking 12 of student ${S1} → not_owner (got ${JSON.stringify(r)})`);
    assert(same(f.calls.bookingById, [12]) && f.execs.length === 1, "The refusal is explained by a fresh read of booking 12 after the guarded 0-row update");
    assert(!r.ok && PANTRY_ERROR_MESSAGES[r.code] === "You can only end your own booking.", 'The boarder sees "You can only end your own booking."');
  }
  const boarderActor = { type: "boarder", id: S2 } as unknown as PantryStaffActorRef;
  let closeThrew = "";
  try {
    buildPantryStaffCloseSql({ actor: boarderActor, bookingId: 12, reason: null, now: NOW });
  } catch (e) {
    closeThrew = (e as Error).message;
  }
  assert(closeThrew === "Invalid actor", `The staff close builder rejects a boarder actor ("${closeThrew}")`);
  assert(
    boarderActions.includes("endPantryBooking({ studentId: session.studentId, bookingId, now: new Date() })") &&
      !/formData\.get\(["'](studentId|student_id)/.test(boarderActions),
    "endPantryBookingAction takes the student id from the session, never from the form"
  );
  assert(
    occView.state.kind === "occupied" && !("booking" in occView.state) && !/"id"/.test(occJson),
    "The occupied view carries no booking id (only the own state does), so there is nothing to end"
  );
  const occupiedCardSrc = between(stateSrc, "function OccupiedCard(", "\n}\n");
  assert(occupiedCardSrc !== "" && !occupiedCardSrc.includes("confirm=end"), "The occupied card has no End link");
  assert(
    pageSrc.includes(`confirm === "end" && view.state.kind === "own"`),
    "/pantry opens the End dialog only for the owner's own state"
  );
  assert(harnessHas("scenarioB", harnessSrc), `Owner end and a non-owner refused: harness scenarioB, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-6 "The owner can end it."');
  const endQ = render(buildPantryOwnerEndSql({ studentId: S1, bookingId: 12, now: NOW }));
  assert(paramAt(endQ, `SET "status" = `) === "ended", 'End SQL sets "status" = ended');
  assert(
    endQ.sql.includes(`"ended_at" = GREATEST(`) && paramAt(endQ, `"ended_at" = GREATEST(`) === NOW.toISOString(),
    'End SQL sets "ended_at" = GREATEST(now, started_at) with the server now'
  );
  assert(
    paramAt(endQ, `"closed_by_type" = `) === "boarder" && endQ.sql.includes(`"closed_by_id" = b."student_id"`),
    'End SQL records the closer: "closed_by_type" = boarder, "closed_by_id" = b."student_id"'
  );
  assert(
    paramAt(endQ, `AND b."status" = `) === "active" && paramAt(endQ, `b."student_id" = `) === S1,
    "End SQL is guarded on the active status and the owner's id"
  );
  {
    const f = scripted({ exec: [ROW12] });
    const r = await f.runners.endPantryBooking({ studentId: S1, bookingId: 12, now: NOW });
    assert(same(r, { ok: true, id: 12 }), `Real runner: the owner ends booking 12 → { ok: true, id: 12 } (got ${JSON.stringify(r)})`);
    assert(f.execs.length === 1 && f.execs[0].sql === endQ.sql && f.calls.bookingById.length === 0, "The runner executed the End builder's statement once, with no extra reads");
    assert(writeResultRedirect("end", r) === "/pantry?ended=P-12", "The action redirect after ending is /pantry?ended=P-12 (the ended card)");
  }
  const dialogSrc = read("src/app/pantry/ConfirmDialog.tsx");
  assert(
    PANTRY_COPY.endQuestion === "Have you returned the pantry keys to the security desk?" &&
      PANTRY_COPY.goBack === "Go back" &&
      PANTRY_COPY.endConfirm === "Confirm and end booking",
    'End dialog copy: "Have you returned the pantry keys to the security desk?", "Go back", "Confirm and end booking"'
  );
  assert(
    ["PANTRY_COPY.endQuestion", "PANTRY_COPY.endConfirm", "PANTRY_COPY.goBack", "<form action={endPantryBookingAction}>"].every((s) => dialogSrc.includes(s)),
    "ConfirmDialog renders that copy and posts to endPantryBookingAction"
  );
  assert(closureLabel("boarder") === "Closed by boarder", 'closureLabel("boarder") = "Closed by boarder"');
  assert(pantryDurationBetween(START, NOW) === "1 h 5 min", "The duration is derived from start and end (1 h 5 min)");
  assert(harnessHas("scenarioB", harnessSrc), `Owner end on a real database: harness scenarioB, ${HARNESS_LABEL}`);

  // V4-7 / V4-8: the exact path the staff actions take after their guard.
  async function staffCloseEvidence(actor: PantryStaffActorRef, home: string, actorCte: { idFrag: string; active: string }) {
    const f = scripted({ exec: [ROW12] });
    const href = await runStaffPantryWrite(
      { actor, kind: "close", form: new Map([["bookingId", "12"], ["reason", "Left open"]]), now: NOW },
      f.runners
    );
    assert(href === `${home}?ok=closed`, `runStaffPantryWrite close as ${actor.type} ${actor.id} → ${home}?ok=closed (got ${href})`);
    const q = f.execs[0];
    assert(f.execs.length === 1 && q !== undefined, "Exactly one statement ran");
    if (q === undefined) return;
    assert(
      q.sql.includes(actorCte.active) && paramAt(q, actorCte.idFrag) === actor.id,
      `The statement re-checks the ${actor.type} account fresh: ${actorCte.active}, id ${actor.id}`
    );
    assert(paramAt(q, `"closed_by_type" = `) === actor.type, `"closed_by_type" = ${actor.type}`);
    assert(paramAt(q, `"close_reason" = `) === "Left open", 'The reason is bound: "close_reason" = "Left open"');
    assert(paramAt(q, `AND b."status" = `) === "active" && paramAt(q, `b."id" = `) === 12, "Guarded on booking 12 being active");

    const g = scripted({ exec: [ROW12] });
    await runStaffPantryWrite({ actor, kind: "close", form: new Map([["bookingId", "12"], ["reason", "   "]]), now: NOW }, g.runners);
    assert(g.execs.length === 1 && paramAt(g.execs[0], `"close_reason" = `) === null, "The reason is optional: a blank reason binds null");

    const h = scripted({});
    const long = await runStaffPantryWrite(
      { actor, kind: "close", form: new Map([["bookingId", "12"], ["reason", "x".repeat(201)]]), now: NOW },
      h.runners
    );
    assert(
      long === `${home}?confirm=close&booking=P-12&error=reason_too_long` && h.execs.length === 0,
      `A 201-character reason → error=reason_too_long and 0 statements (got ${long})`
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-7 "SMC can close an active booking."');
  await staffCloseEvidence({ type: "smc", id: 3 }, "/smc/pantry", { idFrag: `u."id" = `, active: `u."is_active" = true` });
  const smcActions = read("src/actions/pantry-smc.ts");
  const smcClose = between(smcActions, "export async function closePantryBookingBySmcAction(", "\n}\n");
  assert(
    /^export async function closePantryBookingBySmcAction\(formData: FormData\): Promise<void> \{\n\s*const smc = await getActiveSmcUser\(\);/.test(smcClose) &&
      smcClose.includes(`write("close", formData, smc.smcUserId)`) &&
      smcActions.includes(`actor: { type: "smc", id: smcUserId }`),
    "closePantryBookingBySmcAction calls getActiveSmcUser() first and passes the actor built from it"
  );
  assert(read("src/app/smc/pantry/page.tsx").includes("close: closePantryBookingBySmcAction"), "/smc/pantry wires the Close dialog to that action");
  assert(harnessHas("scenarioC", harnessSrc), `Staff close on a real database: harness scenarioC, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-8 "Admin can close an active booking."');
  await staffCloseEvidence({ type: "admin", id: 1 }, "/admin/pantry", { idFrag: `a."id" = `, active: `a."is_active" = true` });
  const adminActions = read("src/actions/pantry-admin.ts");
  const adminClose = between(adminActions, "export async function closePantryBookingByAdminAction(", "\n}\n");
  assert(
    /^export async function closePantryBookingByAdminAction\(formData: FormData\): Promise<void> \{\n\s*const admin = await getActiveAdmin\(\);/.test(adminClose) &&
      adminClose.includes(`write("close", formData, admin.adminId)`) &&
      adminActions.includes(`actor: { type: "admin", id: adminId }`),
    "closePantryBookingByAdminAction calls getActiveAdmin() first and passes the actor built from it"
  );
  assert(read("src/app/admin/pantry/page.tsx").includes("close: closePantryBookingByAdminAction"), "/admin/pantry wires the Close dialog to that action");
  assert(harnessHas("scenarioC", harnessSrc), `Admin close on a real database: harness scenarioC, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-9 "A manual close is recorded and the boarder is notified."');
  const closeQ = render(buildPantryStaffCloseSql({ actor: { type: "smc", id: 3 }, bookingId: 12, reason: "Left open", now: NOW }));
  assert(closeQ.sql.startsWith("WITH actor AS (") && closeQ.sql.trimEnd().endsWith(`SELECT "id" FROM upd`), "The close is ONE statement (CTEs off the UPDATE's RETURNING rows)");
  assert(closeRecordsAndNotifies(closeQ, "Left open"), `The same statement inserts the boarder's notification (kind ${PANTRY_NOTIFICATION_KIND}, detail = the reason, linked by pantry_booking_id) and the audit row (${PANTRY_AUDIT_ACTIONS.close})`);
  const setList = between(closeQ.sql, `UPDATE "pantry_bookings" b SET`, "FROM actor");
  assert(setList.includes(`"close_reason" = `), "close_reason is recorded on the booking");
  assert(
    setList !== "" && !/"(name_snapshot|roll_number_snapshot|block_room_snapshot|started_at|student_id)" =/.test(setList),
    "The close never rewrites the snapshots, started_at or student_id (history survives)"
  );
  const noticeRows = pantryNoticeRows(
    [
      { id: 7, detail: "Left open", readAt: null, createdAt: NOW, bookingId: 12, closedByType: "smc" },
      { id: 8, detail: null, readAt: NOW, createdAt: NOW, bookingId: 13, closedByType: "admin" },
    ],
    NOW
  );
  assert(
    noticeRows[0].text === "Your pantry booking P-12 was closed by SMC." && noticeRows[0].reason === "Left open" && noticeRows[0].unread,
    `The boarder's notice says who closed it and shows the reason (got ${JSON.stringify(noticeRows[0])})`
  );
  assert(noticeRows[1].text.endsWith("closed by admin.") && noticeRows[1].reason === null && !noticeRows[1].unread, "An admin close without a reason reads \"closed by admin\", no reason line");
  const noticesSrc = read("src/app/pantry/PantryNotices.tsx");
  assert(
    noticesSrc.includes("{r.text}") && noticesSrc.includes("PANTRY_COPY.reasonPrefix} {r.reason}") && pageSrc.includes("<PantryNotices rows={pantryNoticeRows(notices, now)} />"),
    "/pantry renders the notices with the reason"
  );
  assert(
    homeSrc.includes("countPantryUnread(session.studentId)") && homeSrc.includes("unreadBadge(pantryUnread)"),
    "Home shows the unread pantry badge from countPantryUnread"
  );
  assert(!endQ.sql.includes("notifications") && !endQ.sql.includes("audit_log"), "A boarder's own End writes no notification (and no audit row)");

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-10 "SMC can disable booking."');
  {
    const f = scripted({ exec: [{ returns: [{ id: 1 }] }] });
    const href = await runStaffPantryWrite(
      { actor: { type: "smc", id: 3 }, kind: "disable", form: new Map([["reason", "Maintenance"]]), now: NOW },
      f.runners
    );
    assert(href === "/smc/pantry?ok=disabled", `runStaffPantryWrite disable as SMC 3 → /smc/pantry?ok=disabled (got ${href})`);
    const q = f.execs[0];
    assert(f.execs.length === 1 && q !== undefined, "Exactly one statement ran");
    if (q !== undefined) {
      assert(q.sql.includes(`"booking_enabled" = false`) && paramAt(q, `"disabled_reason" = `) === "Maintenance", 'It sets "booking_enabled" = false with the reason "Maintenance"');
      assert(q.sql.includes(`AND ps."booking_enabled" = true`), 'Guarded on ps."booking_enabled" = true (a second Disable writes nothing)');
      assert(q.sql.includes(`u."is_active" = true`) && paramAt(q, `u."id" = `) === 3, "It re-checks the SMC account fresh (active, id 3)");
      assert(
        q.sql.includes(`INSERT INTO "pantry_availability_events"`) && paramsOf(q, /SELECT \$(\d+)::varchar, \$(\d+)::varchar, \$\d+::varchar, actor\."id"/)[1] === "Maintenance",
        "It records an availability event with the reason"
      );
      assert(
        q.sql.includes(`INSERT INTO "audit_log"`) && paramsOf(q, /actor\."label", \$(\d+)::varchar/)[0] === PANTRY_AUDIT_ACTIONS.disable,
        `It writes the audit row ${PANTRY_AUDIT_ACTIONS.disable}`
      );
      assert(!q.sql.includes(`"pantry_bookings"`), "Disable never touches pantry_bookings");
    }
  }
  for (const blank of ["", "   "]) {
    const f = scripted({});
    const href = await runStaffPantryWrite(
      { actor: { type: "smc", id: 3 }, kind: "disable", form: new Map([["reason", blank]]), now: NOW },
      f.runners
    );
    assert(
      href === "/smc/pantry?confirm=disable&error=reason_required" && f.execs.length === 0,
      `Reason required: ${JSON.stringify(blank)} → error=reason_required, 0 statements (got ${href})`
    );
  }
  let disableThrew = "";
  try {
    buildPantryDisableSql({ actor: { type: "smc", id: 3 }, reason: "", now: NOW });
  } catch (e) {
    disableThrew = (e as Error).message;
  }
  assert(disableThrew === "Invalid reason", `The Disable builder itself throws on an empty reason ("${disableThrew}")`);
  const smcDisable = between(smcActions, "export async function disablePantryBookingBySmcAction(", "\n}\n");
  assert(
    /const smc = await getActiveSmcUser\(\);/.test(smcDisable.split("\n")[1] ?? "") && smcDisable.includes(`write("disable", formData, smc.smcUserId)`),
    "disablePantryBookingBySmcAction calls getActiveSmcUser() first"
  );
  assert(read("src/app/smc/pantry/page.tsx").includes("disable: disablePantryBookingBySmcAction"), "/smc/pantry wires the Disable dialog to that action");
  assert(harnessHas("scenarioD", harnessSrc), `Disable on a real database: harness scenarioD, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section("Negative sanity checks (part 1: the V4-1 to V4-10 matchers above can fail)");
  assert(paramAt({ sql: `WHERE b."id" = $1`, params: [12] }, `b."student_id" = `) === undefined, 'paramAt returns undefined when b."student_id" = is absent');
  assert(!harnessHas("scenarioZZ", harnessSrc), 'harnessHas("scenarioZZ") is false (no such scenario)');
  assert(
    !harnessHas("scenarioR1", harnessSrc.replace("await scenarioR1();", "")),
    "harnessHas rejects a scenario that is defined but never run from main()"
  );
  assert(
    leaksIdentity(JSON.stringify({ ...occView, state: { ...occView.state, name: ACTIVE_S1.nameSnapshot } }), IDENTITY),
    "The identity-leak check flags an occupied view that includes the name"
  );
  assert(leaksIdentity(JSON.stringify({ kind: "occupied", studentId: 5 }), IDENTITY), "The identity-leak check flags a studentId key");
  {
    const f = scripted({ exec: [NONE], studentActive: true, settings: ENABLED, activeBooking: ACTIVE_S1 });
    const r = await f.runners.bookPantry({ studentId: S2, now: NOW });
    assert(!r.ok && r.code === "occupied", `A Book whose exec returns [] is NOT ok (got ${JSON.stringify(r)}), so V4-1's ok came from the returned id`);
  }
  const fakeNoWhere = migration.replace(` WHERE "pantry_bookings"."status" = 'active'`, "");
  assert(fakeNoWhere !== migration && !oneActiveIndexOk(fakeNoWhere), "The V4-3 index matcher rejects a fake 0005 without the WHERE … 'active' clause");
  const fakeNotUnique = migration.replace(`CREATE UNIQUE INDEX "${PANTRY_ONE_ACTIVE_INDEX}"`, `CREATE INDEX "${PANTRY_ONE_ACTIVE_INDEX}"`);
  assert(fakeNotUnique !== migration && !oneActiveIndexOk(fakeNotUnique), "The V4-3 index matcher rejects a fake non-UNIQUE index");
  const fakeNoNotice = { ...closeQ, sql: closeQ.sql.replace(`INSERT INTO "notifications"`, `INSERT INTO "notices_x"`) };
  assert(fakeNoNotice.sql !== closeQ.sql && !closeRecordsAndNotifies(fakeNoNotice, "Left open"), 'The V4-9 matcher rejects a close SQL without INSERT INTO "notifications"');
  const fakeNoAudit = { ...closeQ, sql: closeQ.sql.replace(`INSERT INTO "audit_log"`, `INSERT INTO "log_x"`) };
  assert(fakeNoAudit.sql !== closeQ.sql && !closeRecordsAndNotifies(fakeNoAudit, "Left open"), 'The V4-9 matcher rejects a close SQL without INSERT INTO "audit_log"');
  assert(!closeRecordsAndNotifies(closeQ, "Another reason"), "The V4-9 matcher rejects a notification whose detail is not the reason");
  assert(!oneActiveIndexOk(""), "The V4-3 index matcher rejects an empty migration");

  // ── Fixtures for V4-11 to V4-20 ────────────────────────────────────────────
  // Hostel status objects again come from the REAL getPantryStatus runner.
  const disabledStatus = await scripted({ settings: DISABLED, activeBooking: null }).runners.getPantryStatus();
  const disabledOccupiedStatus = await scripted({ settings: DISABLED, activeBooking: ACTIVE_S1 }).runners.getPantryStatus();
  const SMC3: PantryStaffActorRef = { type: "smc", id: 3 };
  const ADMIN1: PantryStaffActorRef = { type: "admin", id: 1 };
  const disableQ = render(buildPantryDisableSql({ actor: SMC3, reason: "Maintenance", now: NOW }));
  const adminDisableQ = render(buildPantryDisableSql({ actor: ADMIN1, reason: "Cleaning", now: NOW }));
  const enableQ = render(buildPantryEnableSql({ actor: SMC3, now: NOW }));
  const adminCloseQ = render(buildPantryStaffCloseSql({ actor: ADMIN1, bookingId: 12, reason: null, now: NOW }));

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-11 "Admin can disable booking."');
  {
    const f = scripted({ exec: [{ returns: [{ id: 1 }] }] });
    const href = await runStaffPantryWrite({ actor: ADMIN1, kind: "disable", form: new Map([["reason", "Cleaning"]]), now: NOW }, f.runners);
    assert(href === "/admin/pantry?ok=disabled", `runStaffPantryWrite disable as admin 1 → /admin/pantry?ok=disabled (got ${href})`);
    const q = f.execs[0];
    assert(f.execs.length === 1 && q !== undefined && q.sql === adminDisableQ.sql, "Exactly one statement ran: the Disable builder's, for admin 1");
    if (q !== undefined) {
      assert(staffActorOk(q, ADMIN1), 'It re-checks the admin account fresh in the actor CTE: a."is_active" = true, a."id" = 1');
      assert(paramAt(q, `"disabled_by_type" = `) === "admin", '"disabled_by_type" = admin');
      assert(q.sql.includes(`"booking_enabled" = false`) && paramAt(q, `"disabled_reason" = `) === "Cleaning", 'It sets "booking_enabled" = false with the reason "Cleaning"');
      assert(q.sql.includes(`AND ps."booking_enabled" = true`), 'Guarded on ps."booking_enabled" = true');
      assert(paramsOf(q, /actor\."label", \$(\d+)::varchar/)[0] === PANTRY_AUDIT_ACTIONS.disable, `It writes the audit row ${PANTRY_AUDIT_ACTIONS.disable} with the admin's label`);
    }
  }
  {
    const f = scripted({ exec: [NONE], staffActive: true, settings: DISABLED });
    const href = await runStaffPantryWrite({ actor: ADMIN1, kind: "disable", form: new Map([["reason", "Cleaning"]]), now: NOW }, f.runners);
    assert(href === "/admin/pantry?error=already_disabled", `A redundant Disable (0 rows, admin active, already disabled) → error=already_disabled (got ${href})`);
    assert(PANTRY_ERROR_MESSAGES.already_disabled === "Booking is already disabled.", 'The admin sees "Booking is already disabled."');
    const g = scripted({ exec: [NONE], staffActive: false, settings: ENABLED });
    const gone = await runStaffPantryWrite({ actor: ADMIN1, kind: "disable", form: new Map([["reason", "Cleaning"]]), now: NOW }, g.runners);
    assert(gone === "/admin/pantry?error=inactive_account", `A deactivated admin's Disable (0 rows) → error=inactive_account (got ${gone})`);
  }
  const adminDisable = between(adminActions, "export async function disablePantryBookingByAdminAction(", "\n}\n");
  assert(
    /^export async function disablePantryBookingByAdminAction\(formData: FormData\): Promise<void> \{\n\s*const admin = await getActiveAdmin\(\);/.test(adminDisable) &&
      adminDisable.includes(`write("disable", formData, admin.adminId)`),
    "disablePantryBookingByAdminAction calls getActiveAdmin() first and passes the actor built from it"
  );
  assert(read("src/app/admin/pantry/page.tsx").includes("disable: disablePantryBookingByAdminAction"), "/admin/pantry wires the Disable dialog to that action");
  assert(harnessHas("scenarioD", harnessSrc), `Disable/Enable on a real database: harness scenarioD, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-12 "Disabled booking prevents all new bookings."');
  assert(bookNeedsEnabled(bookQ), 'Book SQL takes the settings row only while booking_enabled = true (FOR SHARE) and inserts FROM me CROSS JOIN cfg (no cfg row → no insert)');
  {
    const f = scripted({ exec: [NONE], studentActive: true, settings: DISABLED, activeBooking: null });
    const r = await f.runners.bookPantry({ studentId: S2, now: NOW });
    assert(same(r, { ok: false, code: "booking_disabled" }), `Real runner: 0 rows while disabled (no booking, roster active) → booking_disabled (got ${JSON.stringify(r)})`);
    assert(
      !r.ok && pantryErrorMessage(r.code) === "Pantry booking was just disabled." && writeResultRedirect("book", r) === "/pantry?error=booking_disabled",
      'The boarder sees "Pantry booking was just disabled." (/pantry?error=booking_disabled)'
    );
    assert(f.execs.length === 1 && f.execs[0].sql === render(buildPantryBookSql({ studentId: S2, now: NOW })).sql, "The refusal came from the guarded Book statement itself");
  }
  assert(
    explainBookRefusal({ studentId: S2, studentActive: true, settings: { bookingEnabled: false }, activeStudentId: null }) === "booking_disabled",
    "explainBookRefusal(disabled, free) = booking_disabled"
  );
  assert(disabledStatus.availability === "TEMPORARILY_UNAVAILABLE", "Real getPantryStatus over a disabled row and no booking → TEMPORARILY_UNAVAILABLE");
  for (const [sid, active] of [[S1, true], [S2, true], [S2, false]] as const) {
    const v = buildPantryBoarderView({ status: disabledStatus, studentId: sid, studentActive: active, now: NOW });
    assert(v.canBook === false && v.state.kind === "unavailable", `Viewer ${sid} (roster ${active ? "active" : "inactive"}) gets canBook === false in the unavailable state`);
  }
  assert(pantryTileTag(disabledStatus, S1)?.label === "Temporarily unavailable", 'The home tile reads "Temporarily unavailable"');
  const unavailableCardSrc = between(stateSrc, "function UnavailableCard(", "\n}\n");
  assert(unavailableCardSrc !== "" && !unavailableCardSrc.includes("confirm=book"), "The unavailable card has no Book link");
  assert(pageSrc.includes(`confirm === "book" && view.canBook && <ConfirmDialog kind="book" />`), "/pantry opens the Book dialog only when canBook");
  assert(harnessHas("scenarioR2", harnessSrc), `Disable vs Book, both orders and the case 8 window: harness scenarioR2, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-13 "Boarders see the reason."');
  const disabledView = buildPantryBoarderView({ status: disabledStatus, studentId: S2, studentActive: true, now: NOW });
  assert(showsReason(disabledView, "Maintenance"), `The unavailable state carries the reason "Maintenance" (got ${JSON.stringify(disabledView.state)})`);
  for (const sid of [S1, S2]) {
    const v = buildPantryBoarderView({ status: disabledOccupiedStatus, studentId: sid, studentActive: true, now: NOW });
    assert(
      v.disabledNote === "Booking disabled: Maintenance",
      `Disabled while occupied: viewer ${sid} (${sid === S1 ? "owner" : "non-owner"}, state ${v.state.kind}) gets the note "Booking disabled: Maintenance" (got ${v.disabledNote})`
    );
  }
  {
    const realError = console.error;
    console.error = () => undefined; // getPantryStatus logs the missing row; expected here
    const missingStatus = await scripted({ settings: null, activeBooking: null })
      .runners.getPantryStatus()
      .finally(() => {
        console.error = realError;
      });
    const v = buildPantryBoarderView({ status: missingStatus, studentId: S2, studentActive: true, now: NOW });
    assert(
      showsReason(v, PANTRY_ERROR_MESSAGES.settings_missing) && !JSON.stringify(v.state).includes("null") && v.canBook === false,
      `Settings row missing: the reason falls back to "${PANTRY_ERROR_MESSAGES.settings_missing}" (no raw null, canBook false) (got ${JSON.stringify(v.state)})`
    );
  }
  assert(
    unavailableCardSrc.includes("<p>{reason}</p>") && stateSrc.includes(`case "unavailable":\n      return <UnavailableCard reason={s.reason} />;`),
    "PantryState renders the reason in the unavailable card"
  );
  assert(pageSrc.includes(`{view.disabledNote && <p className="pa-note">{view.disabledNote}</p>}`), "/pantry renders the disabled note");
  assert(buildPantryStaffView({ status: disabledStatus, now: NOW }).disabledReason === "Maintenance", "Staff see the same reason on their status panel");

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-14 "Disabling does not silently end an active booking."');
  assert(!touchesTable(disableQ.sql, "pantry_bookings") && !touchesTable(adminDisableQ.sql, "pantry_bookings"), 'The Disable SQL (SMC and admin) never names "pantry_bookings": only settings, event and audit rows');
  assert(
    deriveAvailability({ bookingEnabled: false, hasActiveBooking: true }) === "OCCUPIED" && disabledWhileOccupied({ bookingEnabled: false, hasActiveBooking: true }),
    "deriveAvailability(disabled, active booking) = OCCUPIED and disabledWhileOccupied is true"
  );
  assert(
    disabledOccupiedStatus.availability === "OCCUPIED" && disabledOccupiedStatus.disabledWhileOccupied && disabledOccupiedStatus.activeBooking?.id === 12,
    "The real getPantryStatus keeps booking 12 as the active booking after a disable"
  );
  const staffDisabledOcc = buildPantryStaffView({ status: disabledOccupiedStatus, now: NOW });
  assert(
    staffDisabledOcc.canClose && staffDisabledOcc.active?.ref === "P-12" && staffDisabledOcc.active.name === "Asha Rao" && staffDisabledOcc.active.rollNumber === "21BCE1042",
    "The staff view still shows booking P-12's details and offers Close"
  );
  assert(
    staffDisabledOcc.availability === "OCCUPIED" && staffDisabledOcc.disabledReason === "Maintenance" && staffDisabledOcc.canEnable && !staffDisabledOcc.canDisable,
    "…with OCCUPIED, the disable reason and Enable (not Disable) offered"
  );
  const closeDlg = staffDialogOf({ view: staffDisabledOcc, confirm: "close", bookingRef: "P-12" });
  assert(closeDlg.dialog?.kind === "close" && closeDlg.stale === null, "The Close dialog opens for P-12 while booking is disabled");
  const ownDisabled = buildPantryBoarderView({ status: disabledOccupiedStatus, studentId: S1, studentActive: true, now: NOW });
  assert(ownDisabled.state.kind === "own" && ownDisabled.state.booking.ref === "P-12", "The owner still sees the active confirmation P-12");
  assert(
    harnessHas("scenarioE", harnessSrc) && harnessSrc.includes(`"e. (14) the active booking is not ended by Disable"`),
    `Disable while occupied leaves the booking active on a real database: harness scenarioE, ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-15 "Ending while disabled does not reopen the pantry."');
  assert(!touchesTable(endQ.sql, "pantry_settings"), 'The owner End SQL never names "pantry_settings"');
  assert(!touchesTable(closeQ.sql, "pantry_settings") && !touchesTable(adminCloseQ.sql, "pantry_settings"), 'The staff Close SQL (SMC and admin) never names "pantry_settings"');
  assert(
    deriveAvailability({ bookingEnabled: false, hasActiveBooking: false }) === "TEMPORARILY_UNAVAILABLE",
    "deriveAvailability(disabled, no active booking) = TEMPORARILY_UNAVAILABLE (not AVAILABLE)"
  );
  {
    const f = scripted({ exec: [ROW12] });
    const r = await f.runners.endPantryBooking({ studentId: S1, bookingId: 12, now: NOW });
    assert(same(r, { ok: true, id: 12 }) && !touchesTable(f.execs[0].sql, "pantry_settings"), "Real runner: the owner ends P-12 while disabled with a statement that leaves the settings row alone");
    const g = scripted({ exec: [ROW12] });
    const href = await runStaffPantryWrite({ actor: SMC3, kind: "close", form: new Map([["bookingId", "12"], ["reason", ""]]), now: NOW }, g.runners);
    assert(href === "/smc/pantry?ok=closed" && !touchesTable(g.execs[0].sql, "pantry_settings"), "A staff close while disabled also leaves the settings row alone");
  }
  assert(disabledStatus.availability === "TEMPORARILY_UNAVAILABLE", "After the end (disabled row, no booking) the real getPantryStatus gives TEMPORARILY_UNAVAILABLE");
  const afterEndView = buildPantryBoarderView({ status: disabledStatus, studentId: S1, studentActive: true, now: NOW });
  assert(showsReason(afterEndView, "Maintenance") && afterEndView.canBook === false, "The former owner now sees the unavailable state with the reason and canBook === false");
  assert(buildPantryStaffView({ status: disabledStatus, now: NOW }).canEnable, "Staff must Enable explicitly to reopen it");
  assert(
    harnessHas("scenarioE", harnessSrc) && harnessSrc.includes(`"e. (15) settings still disabled after the end"`),
    `End while disabled keeps the pantry disabled on a real database: harness scenarioE, ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-16 "Re-enabling restores the correct state."');
  assert(enableGuardOk(enableQ), 'Enable SQL is guarded on ps."booking_enabled" = false, sets it true and clears every disabled_* field');
  assert(staffActorOk(enableQ, SMC3) && paramAt(enableQ, `"updated_by" = `) === undefined && enableQ.sql.includes(`"updated_by" = actor."label"`), "It re-checks the SMC account and records the enabler as updated_by");
  assert(
    same(paramsOf(enableQ, /SELECT \$(\d+)::varchar, NULL::varchar, \$(\d+)::varchar, actor\."id"/), ["enabled", "smc"]) &&
      enableQ.sql.includes(`INSERT INTO "pantry_availability_events" ("action", "reason", "actor_type", "actor_id", "created_at")`),
    "It writes an 'enabled' availability event (reason NULL, actor smc)"
  );
  assert(
    enableQ.sql.includes(`prev AS (\n  SELECT ps."disabled_reason" FROM "pantry_settings" ps`) &&
      paramsOf(enableQ, /json_build_object\(\$(\d+)::text, \(SELECT p\."disabled_reason" FROM prev p\)\)/)[0] === "previousReason" &&
      paramsOf(enableQ, /actor\."label", \$(\d+)::varchar/)[0] === PANTRY_AUDIT_ACTIONS.enable,
    `Its audit row (${PANTRY_AUDIT_ACTIONS.enable}) carries previousReason from the prev CTE`
  );
  {
    const f = scripted({ exec: [{ returns: [{ id: 1 }] }] });
    const href = await runStaffPantryWrite({ actor: SMC3, kind: "enable", form: new Map(), now: NOW }, f.runners);
    assert(href === "/smc/pantry?ok=enabled" && f.execs.length === 1 && f.execs[0].sql === enableQ.sql, `runStaffPantryWrite enable as SMC 3 → /smc/pantry?ok=enabled, one Enable statement (got ${href})`);
    const g = scripted({ exec: [NONE], staffActive: true, settings: ENABLED });
    const again = await runStaffPantryWrite({ actor: SMC3, kind: "enable", form: new Map(), now: NOW }, g.runners);
    assert(
      again === "/smc/pantry?error=already_enabled" && PANTRY_ERROR_MESSAGES.already_enabled === "Booking is already enabled.",
      `A redundant Enable (0 rows, already enabled) → error=already_enabled, "Booking is already enabled." (got ${again})`
    );
  }
  assert(deriveAvailability({ bookingEnabled: true, hasActiveBooking: false }) === "AVAILABLE", "After Enable with no active booking: AVAILABLE");
  assert(deriveAvailability({ bookingEnabled: true, hasActiveBooking: true }) === "OCCUPIED", "After Enable with an active booking: OCCUPIED");
  {
    const freeAgain = await scripted({ settings: ENABLED, activeBooking: null }).runners.getPantryStatus();
    const v = buildPantryBoarderView({ status: freeAgain, studentId: S2, studentActive: true, now: NOW });
    assert(v.state.kind === "available" && v.canBook && v.disabledNote === null, "The boarder view after Enable (no booking) is available with canBook and no disabled note");
    const heldAgain = await scripted({ settings: ENABLED, activeBooking: ACTIVE_S1 }).runners.getPantryStatus();
    const w = buildPantryBoarderView({ status: heldAgain, studentId: S2, studentActive: true, now: NOW });
    assert(
      heldAgain.availability === "OCCUPIED" && !heldAgain.disabledWhileOccupied && w.state.kind === "occupied" && w.disabledNote === null && !w.canBook,
      "After Enable with a booking still active: occupied, no disabled note, canBook false"
    );
  }
  const eventRows = pantryEventRows(
    [
      { id: 1, action: "disabled", reason: "Maintenance", actorType: "smc", createdAt: START, smcRoll: "21BCE1001", adminName: null },
      { id: 2, action: "enabled", reason: null, actorType: "admin", createdAt: NOW, smcRoll: null, adminName: "warden" },
    ],
    NOW
  );
  assert(
    eventRows[0].actionLabel === "Booking disabled" && eventRows[0].reason === "Maintenance" && eventRows[0].by === "SMC 21BCE1001",
    `The previous reason survives on the disabled event row (got ${JSON.stringify(eventRows[0])})`
  );
  assert(eventRows[1].actionLabel === "Booking enabled" && eventRows[1].reason === null && eventRows[1].by === "Admin warden", "The enabled event row has no reason and names the enabler");
  assert(
    harnessHas("scenarioE", harnessSrc) && harnessSrc.includes(`"e. (16) derived AVAILABLE"`) && harnessHas("scenarioD", harnessSrc) && harnessSrc.includes("previousReason = 'Deep cleaning'"),
    `Re-enable on a real database: harness scenarioE (16) and scenarioD (previousReason), ${HARNESS_LABEL}`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-17 "Unauthorised users cannot change pantry settings."');
  const smcToken = await signToken({ role: "smc", smcUserId: 3, rollNumber: "21BCE1001" }, SMC_SESSION_TTL);
  const adminToken = await signToken({ role: "admin", adminId: 1, username: "warden", isSuperAdmin: false }, ADMIN_SESSION_TTL);
  const canteenToken = await signToken({ role: "canteen", canteenUserId: 7, username: "canteen1" }, CANTEEN_SESSION_TTL);
  const post = (pathname: string, cookie: string | undefined, origin: string) =>
    new NextRequest(`${BASE}${pathname}`, { method: "POST", headers: { origin, ...(cookie ? { cookie } : {}) } });
  const staffRoutes = [
    { route: "/smc/pantry", login: "/smc", cookieName: COOKIE_SMC, valid: smcToken, otherStaff: adminToken },
    { route: "/admin/pantry", login: "/admin/login", cookieName: COOKIE_ADMIN, valid: adminToken, otherStaff: smcToken },
  ];
  for (const { route, login, cookieName, valid, otherStaff } of staffRoutes) {
    const wrong: [string, string | undefined][] = [
      ["no cookie", undefined],
      ["a boarder cookie", `${COOKIE_BOARDER}=${boarderToken}`],
      ["a cleaner cookie", `${COOKIE_CLEANER}=${cleanerToken}`],
      ["a canteen cookie", `${COOKIE_CANTEEN}=${canteenToken}`],
      ["a boarder token in the staff cookie", `${cookieName}=${boarderToken}`],
      ["a cleaner token in the staff cookie", `${cookieName}=${cleanerToken}`],
      ["a canteen token in the staff cookie", `${cookieName}=${canteenToken}`],
      ["the other staff role's token in the staff cookie", `${cookieName}=${otherStaff}`],
    ];
    const bad: string[] = [];
    for (const [label, cookie] of wrong) {
      if (!redirectsTo(await middleware(get(route, cookie)), login)) bad.push(`GET ${label}`);
      if (!redirectsTo(await middleware(post(route, cookie, BASE)), login)) bad.push(`POST ${label}`);
    }
    assert(bad.length === 0, `${route}: GET and same-origin POST with ${wrong.length} wrong or missing cookies all 307 to ${login} (failed: ${bad.join("; ") || "none"})`);
    const ok = await middleware(get(route, `${cookieName}=${valid}`));
    assert(ok.status === 200 && redirectPath(ok) === null, `${route}: control, a valid staff cookie passes (got ${ok.status})`);
    const xo = await middleware(post(route, `${cookieName}=${valid}`, "https://evil.example"));
    assert(xo.status === 403, `${route}: a cross-origin POST with a valid staff cookie → 403 (got ${xo.status})`);
  }
  {
    delete process.env.DATABASE_URL; // the guards' module loads src/db; nothing below may reach it
    const { db } = await import("../src/db");
    const { getActiveAdmin } = await import("../src/lib/admin-guard");
    const { getActiveSmcUser } = await import("../src/lib/smc-guard");
    let dbCalls = 0;
    const trip = () => {
      dbCalls++;
      throw new Error("DB reached");
    };
    Object.defineProperty(db, "select", { value: trip, configurable: true, writable: true });
    Object.defineProperty(db, "execute", { value: trip, configurable: true, writable: true });
    const nulls: string[] = [];
    try {
      for (const [label, token] of [["boarder", boarderToken], ["cleaner", cleanerToken], ["canteen", canteenToken]] as const) {
        if ((await getActiveSmcUser(token)) === null) nulls.push(`${label}→smc`);
        if ((await getActiveAdmin(token)) === null) nulls.push(`${label}→admin`);
      }
      if ((await getActiveSmcUser(adminToken)) === null) nulls.push("admin→smc");
      if ((await getActiveAdmin(smcToken)) === null) nulls.push("smc→admin");
    } finally {
      delete (db as unknown as Record<string, unknown>).select;
      delete (db as unknown as Record<string, unknown>).execute;
    }
    assert(nulls.length === 8, `getActiveSmcUser / getActiveAdmin return null for boarder, cleaner, canteen and the other staff role's tokens (${nulls.join(", ")})`);
    assert(dbCalls === 0, `…before any lookup: 0 db.select/db.execute calls (got ${dbCalls})`);
    assert(!Object.prototype.hasOwnProperty.call(db, "select") && !Object.prototype.hasOwnProperty.call(db, "execute"), "The db stubs are removed afterwards");
  }
  const boarderAsStaff = { type: "boarder", id: S2 } as unknown as PantryStaffActorRef;
  const throwsInvalidActor = (fn: () => unknown): boolean => {
    try {
      fn();
      return false;
    } catch (e) {
      return (e as Error).message === "Invalid actor";
    }
  };
  assert(
    throwsInvalidActor(() => buildPantryDisableSql({ actor: boarderAsStaff, reason: "Mine now", now: NOW })) &&
      throwsInvalidActor(() => buildPantryEnableSql({ actor: boarderAsStaff, now: NOW })),
    'The Disable and Enable builders throw "Invalid actor" for a boarder actor'
  );
  const testScript = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts.test ?? "";
  assert(
    runsSuiteOnce("pantry-authz", testScript) && runsSuiteOnce("security-hardening", testScript),
    "Deeper evidence is registered: npm test runs pantry-authz (guards, IDOR, deactivated accounts) and security-hardening (staff pantry redirects) exactly once each"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-18 "History survives closure."');
  const allBuilt: [string, Built][] = [
    ["book", bookQ],
    ["owner end", endQ],
    ["staff close", closeQ],
    ["disable", disableQ],
    ["enable", enableQ],
    ["mark read", render(buildMarkPantryNotificationsReadSql({ studentId: S1, upToId: 9, now: NOW }))],
  ];
  const deleting = allBuilt.filter(([, q]) => hasDelete(q.sql)).map(([n]) => n);
  assert(allBuilt.length === 6 && deleting.length === 0, `None of the 6 pantry-sql builders' statements contains DELETE (flagged: ${deleting.join(", ") || "none"})`);
  const pantryModules = [
    ...readdirSync(path.join(ROOT, "src/lib")).filter((f) => /^pantry-.*\.ts$/.test(f)).map((f) => `src/lib/${f}`),
    ...readdirSync(path.join(ROOT, "src/actions")).filter((f) => /^pantry-.*\.ts$/.test(f)).map((f) => `src/actions/${f}`),
  ];
  const deletingModules = pantryModules.filter((f) => hasDelete(read(f)));
  assert(
    pantryModules.length >= 13 && pantryModules.includes("src/lib/pantry-boarder-db.ts") && pantryModules.includes("src/lib/pantry-history-db.ts") && deletingModules.length === 0,
    `No pantry module (${pantryModules.length}: boarder, staff, history, db, actions) has .delete( or DELETE FROM (flagged: ${deletingModules.join(", ") || "none"})`
  );
  assert(setListKeepsHistory(between(endQ.sql, `UPDATE "pantry_bookings" b SET`, "\nWHERE")), "The End SET list never rewrites the snapshots, started_at or student_id");
  assert(setListKeepsHistory(between(adminCloseQ.sql, `UPDATE "pantry_bookings" b SET`, "FROM actor")), "The Close SET list never rewrites them either");
  assert(same([...PANTRY_STATUSES], ["active", "ended"]), 'PANTRY_STATUSES is exactly ["active", "ended"] (no deleted or reopened state)');
  assert(migration.includes(`CONSTRAINT "pantry_bookings_lifecycle" CHECK (`), 'drizzle/0005 has the CHECK "pantry_bookings_lifecycle"');
  assert(
    paramAt(endQ, `AND b."status" = `) === "active" && paramAt(closeQ, `AND b."status" = `) === "active" && paramAt(adminCloseQ, `AND b."status" = `) === "active",
    "End and Close only touch a row whose status is active, so an ended booking is never reopened or rewritten"
  );
  const fkLines = migration.split("\n").filter((l) => l.includes("FOREIGN KEY"));
  assert(
    fkLines.length === 2 && fkLines.every((l) => l.includes("ON DELETE no action")) && !/ON DELETE (cascade|set null)/i.test(migration),
    `0005's ${fkLines.length} foreign keys use ON DELETE no action (a student or booking delete cannot cascade the history away)`
  );
  const endedOnly = parsePantryHistoryFilters({ status: "ended" });
  const endedWhere = pantryHistoryWhere(endedOnly.filters);
  assert(
    endedOnly.filters.status === "ended" && endedWhere !== undefined && paramAt(render(endedWhere), `"pantry_bookings"."status" = `) === "ended",
    'The staff history filter "ended" binds "pantry_bookings"."status" to ended'
  );
  assert(pantryHistoryWhere(parsePantryHistoryFilters({}).filters) === undefined, "With no filters the history reads every row (WHERE undefined)");
  const histRows = pantryStaffHistoryRows(
    [
      {
        id: 12,
        nameSnapshot: "Asha Rao",
        rollNumberSnapshot: "21BCE1042",
        blockRoomSnapshot: "A-101",
        status: "ended",
        startedAt: START,
        endedAt: NOW,
        closedByType: "smc",
        closeReason: "Left open",
        closerSmcRoll: "21BCE1001",
        closerAdminName: null,
      },
    ],
    NOW
  );
  const h0 = histRows[0];
  assert(
    h0.statusLabel === "Ended" && h0.closedBy === "SMC 21BCE1001" && h0.reason === "Left open" && h0.duration === "1 h 5 min" && h0.name === "Asha Rao" && h0.ref === "P-12",
    `An ended row keeps its snapshot, closure label, reason and duration in the history (got ${JSON.stringify(h0)})`
  );
  assert(harnessHas("scenarioF", harnessSrc) && harnessHas("scenarioH", harnessSrc), `Constraints and history reads on a real database: harness scenarioF and scenarioH, ${HARNESS_LABEL}`);

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-19 "Existing features keep working."');
  const v3Src = read("tests/acceptance-v3.test.ts");
  const v3Required = [...between(v3Src, "const REQUIRED_SUITES = [", "];").matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
  const EARLIER_SUITES = ["auth", "complaint-submission", "admin-management", "canteen-orders", "canteen-desk", "cleaning-sql", "cleaner-todo", "notification-bell"];
  const mustRun = [...new Set([...v3Required, "acceptance-criteria", "acceptance-v2", "acceptance-v3", ...EARLIER_SUITES])];
  const notOnce = mustRun.filter((s) => !runsSuiteOnce(s, testScript));
  assert(
    v3Required.length === 9 && v3Required.includes("acceptance-v3") && notOnce.length === 0,
    `npm test runs acceptance-criteria, acceptance-v2, acceptance-v3, acceptance-v3's REQUIRED_SUITES and v1.0 to v3.0 suites exactly once (${mustRun.length} checked; not once: ${notOnce.join(", ") || "none"})`
  );
  const testFiles = readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.ts"));
  const unregistered = testFiles.filter((f) => !testScript.includes(`tsx tests/${f}`));
  assert(
    unregistered.length === 0 && (testScript.match(/tsx tests\//g) ?? []).length === testFiles.length,
    `Every tests/*.test.ts is registered and npm test runs ${testFiles.length} suites (unregistered: ${unregistered.join(", ") || "none"})`
  );
  const flagged = nonAdditiveStatements(migration);
  assert(
    flagged.length === ALLOWED_NOTIFICATIONS_CHANGES.length && ALLOWED_NOTIFICATIONS_CHANGES.every((re) => flagged.filter((s) => re.test(s)).length === 1),
    `0005 touches an existing table only with the ${ALLOWED_NOTIFICATIONS_CHANGES.length} allowed notifications changes (request_id DROP NOT NULL, ADD pantry_booking_id, its FK and 2 CHECKs) (flagged: ${flagged.length})`
  );
  assert(unexpectedTableChanges(migration).length === 0, "0005 is otherwise additive: no other DROP/TRUNCATE/RENAME/ALTER on an existing table");
  const notifDb = read("src/lib/notifications-db.ts");
  const readerBodies = ["listStudentNotifications(", "countStudentUnread(", "listCleanerNotifications("].map((fn) => between(notifDb, `export async function ${fn}`, "\n}\n"));
  assert(
    readerBodies.every((b) => b.includes(".innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))")),
    "The cleaning notification lists and the student unread count inner-join cleaning_requests, so pantry rows (request_id NULL) never appear"
  );
  assert(
    between(notifDb, "function cleanerWhere(", "\n}\n").includes(`eq(notifications.recipientType, "cleaner")`) &&
      migration.includes(`CHECK ("notifications"."pantry_booking_id" IS NULL OR "notifications"."recipient_type" = 'student')`),
    "The cleaner unread count filters recipient_type cleaner, and 0005's CHECK keeps pantry rows student-only"
  );
  const cleanMark = render(buildMarkNotificationsReadSql({ recipient: "student", recipientId: S1, upToId: 9, now: NOW }));
  assert(cleanMark.sql.includes(`n."request_id" IS NOT NULL`), 'The cleaning mark-read SQL is limited to n."request_id" IS NOT NULL (never marks pantry rows)');
  assert(
    ["/feedback", "/canteen", "/cleaning", "/pantry"].every((href) => homeSrc.includes(`href="${href}"`)),
    "The home chooser still links /feedback, /canteen and /cleaning next to /pantry"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section('V4-20 "Concurrent booking and availability changes keep the data consistent."');
  const writes: [string, Built][] = [
    ["book", bookQ],
    ["owner end", endQ],
    ["staff close", closeQ],
    ["disable", disableQ],
    ["enable", enableQ],
  ];
  const multi = writes.filter(([, q]) => !oneStatement(q)).map(([n]) => n);
  assert(multi.length === 0, `Book, End, Close, Disable and Enable are each ONE statement (not one: ${multi.join(", ") || "none"})`);
  assert(
    bookQ.sql.includes(`WHERE NOT EXISTS (SELECT 1 FROM "pantry_bookings" b WHERE b."status" = `) && bookNeedsEnabled(bookQ) && bookQ.sql.trimEnd().endsWith(`SELECT "id" FROM ins`),
    "Book: NOT EXISTS an active booking plus the FOR SHARE settings row, in one INSERT … SELECT"
  );
  assert(
    paramAt(endQ, `AND b."status" = `) === "active" && paramAt(closeQ, `AND b."status" = `) === "active",
    "End and Close: status = 'active' in the UPDATE's WHERE (the loser of End vs Close writes 0 rows)"
  );
  assert(
    disableQ.sql.includes(`AND ps."booking_enabled" = true`) && enableGuardOk(enableQ),
    "Disable and Enable: guarded on the current booking_enabled (the second of two writes 0 rows)"
  );
  assert(
    closeQ.sql.includes("), nb AS (") && closeQ.sql.includes("), au AS (") &&
      [disableQ, enableQ].every((q) => q.sql.includes("), ev AS (") && q.sql.includes("), au AS (")) &&
      [closeQ, disableQ, enableQ].every((q) => q.sql.startsWith("WITH actor AS (") && q.sql.trimEnd().endsWith(`SELECT "id" FROM upd`)),
    "The notification, availability event and audit rows are CTEs of the same statement, off the UPDATE's RETURNING rows"
  );
  {
    const f = scripted({ exec: [ROW12, ROW12, ROW12, { returns: [{ id: 1 }] }, { returns: [{ id: 1 }] }] });
    await f.runners.bookPantry({ studentId: S1, now: NOW });
    await f.runners.endPantryBooking({ studentId: S1, bookingId: 12, now: NOW });
    await f.runners.closePantryBooking({ actor: SMC3, bookingId: 12, reason: null, now: NOW });
    await f.runners.disablePantryBooking({ actor: SMC3, reason: "Maintenance", now: NOW });
    await f.runners.enablePantryBooking({ actor: SMC3, now: NOW });
    assert(f.execs.length === 5, `The real runners send exactly one statement per write (5 writes → ${f.execs.length} statements, no extra reads)`);
  }
  assert(pantryConflictOf({ code: "23505", constraint: PANTRY_ONE_ACTIVE_INDEX }) === "pantry_taken", "pantryConflictOf maps the one-active index's 23505 to pantry_taken");
  const races = ["scenarioR1", "scenarioR2", "scenarioR3", "scenarioR4", "scenarioR5"];
  const missingRaces = races.filter((r) => !harnessHas(r, harnessSrc));
  assert(
    missingRaces.length === 0,
    `All 5 races run on a real database: R1 two bookers, R2 Disable vs Book, R3 End vs Close, R4 Book vs Close, R5 two Disables/Enables (missing: ${missingRaces.join(", ") || "none"}), ${HARNESS_LABEL}`
  );
  assert(!testScript.includes("tests/db/"), "No tests/db/ harness is in npm test (it needs a throwaway local PostgreSQL)");
  assert(
    harnessSrc.includes("NOT part of `npm test`.") &&
      harnessSrc.includes(`console.error("Refusing to run: set PGCHECK_PORT and PGCHECK_DB (throwaway local database only).");`) &&
      harnessSrc.indexOf("delete process.env.DATABASE_URL;") < harnessSrc.indexOf("const PG_PORT = process.env.PGCHECK_PORT;"),
    "The harness header says it is not part of npm test, and it refuses to run without PGCHECK_PORT and PGCHECK_DB"
  );

  // ═══════════════════════════════════════════════════════════════════════════
  section("Negative sanity checks (part 2: the V4-11 to V4-20 matchers above can fail)");
  const noActiveCheck = { ...adminDisableQ, sql: adminDisableQ.sql.replace(`a."is_active" = true`, "true") };
  assert(noActiveCheck.sql !== adminDisableQ.sql && !staffActorOk(noActiveCheck, ADMIN1), "V4-11: staffActorOk rejects a Disable SQL without the admin is_active check");
  assert(!staffActorOk(adminDisableQ, { type: "admin", id: 2 }), "V4-11: staffActorOk rejects the wrong admin id");
  const fakeNoCfg = { ...bookQ, sql: bookQ.sql.replace("FROM me CROSS JOIN cfg", "FROM me") };
  assert(fakeNoCfg.sql !== bookQ.sql && !bookNeedsEnabled(fakeNoCfg), "V4-12: bookNeedsEnabled rejects a Book SQL that no longer joins the cfg row");
  assert(!showsReason(availView, "Maintenance") && !showsReason(disabledView, "Other reason"), "V4-13: showsReason rejects an available view and a different reason");
  const fakeDisableEnds = `${disableQ.sql}, x AS (UPDATE "pantry_bookings" SET "status" = 'ended')`;
  assert(touchesTable(fakeDisableEnds, "pantry_bookings"), 'V4-14: a Disable SQL that also has UPDATE "pantry_bookings" is flagged');
  assert(touchesTable(`${endQ.sql}; UPDATE "pantry_settings" SET "booking_enabled" = true`, "pantry_settings"), 'V4-15: an End SQL that also writes "pantry_settings" is flagged');
  const fakeNoEnableGuard = { ...enableQ, sql: enableQ.sql.replace(` AND ps."booking_enabled" = false`, "") };
  assert(fakeNoEnableGuard.sql !== enableQ.sql && !enableGuardOk(fakeNoEnableGuard), "V4-16: enableGuardOk rejects an Enable SQL without the booking_enabled = false guard");
  const fakeKeepsReason = { ...enableQ, sql: enableQ.sql.replace(`"disabled_reason" = NULL, `, "") };
  assert(fakeKeepsReason.sql !== enableQ.sql && !enableGuardOk(fakeKeepsReason), "V4-16: enableGuardOk rejects an Enable SQL that does not clear disabled_reason");
  assert(!redirectsTo(new Response("ok", { status: 200 }), "/admin/login"), "V4-17: a 200 for a boarder cookie on /admin/pantry would fail the redirect matcher");
  assert(
    !redirectsTo(new Response(null, { status: 307, headers: { location: `${BASE}/login` } }), "/admin/login"),
    "V4-17: a redirect to the wrong login fails the matcher"
  );
  const closeSet = between(adminCloseQ.sql, `UPDATE "pantry_bookings" b SET`, "FROM actor");
  assert(!setListKeepsHistory(`${closeSet}, "name_snapshot" = $9::varchar `), 'V4-18: a Close SET list with "name_snapshot" = fails');
  assert(!setListKeepsHistory(""), "V4-18: an empty (not found) SET list fails");
  assert(hasDelete(`DELETE FROM "pantry_bookings" WHERE "id" = $1`) && hasDelete("await db.delete(pantryBookings)"), "V4-18: hasDelete flags DELETE FROM and .delete(");
  const fakeDropTable = `${migration}--> statement-breakpoint\nDROP TABLE "notifications";`;
  assert(unexpectedTableChanges(fakeDropTable).length === 1, 'V4-19: a fake 0005 with DROP TABLE "notifications" is flagged');
  const fakeDropCol = `${migration}--> statement-breakpoint\nALTER TABLE "students" DROP COLUMN "phone";`;
  assert(unexpectedTableChanges(fakeDropCol).length === 1, 'V4-19: a fake 0005 with ALTER TABLE "students" DROP COLUMN is flagged');
  const fakeNotifType = migration.replace(`ADD COLUMN "pantry_booking_id" integer;`, `ADD COLUMN "pantry_booking_id" integer; ALTER TABLE "notifications" ALTER COLUMN "kind" TYPE text;`);
  assert(fakeNotifType !== migration && unexpectedTableChanges(fakeNotifType).length === 1, "V4-19: an extra notifications change smuggled into an allowed statement is flagged");
  const scriptNoV3 = testScript.replace(" && tsx tests/acceptance-v3.test.ts", "");
  assert(scriptNoV3 !== testScript && !runsSuiteOnce("acceptance-v3", scriptNoV3), "V4-19: a test script without tsx tests/acceptance-v3.test.ts fails");
  assert(!runsSuiteOnce("acceptance-v2", `${testScript} && tsx tests/acceptance-v2.test.ts`), "V4-19: a suite registered twice fails the exactly-once check");
  const harnessNoR3 = harnessSrc.replace("await scenarioR3();", "");
  assert(harnessNoR3 !== harnessSrc && !harnessHas("scenarioR3", harnessNoR3), 'V4-20: a fake harness without await scenarioR3() in main() fails harnessHas("scenarioR3")');
  assert(!oneStatement({ ...bookQ, sql: `${bookQ.sql}; SELECT 1` }), "V4-20: a SQL text with a second statement fails oneStatement");

  // Section titles: exactly V4-1 to V4-20, in order, no gaps, each quoting SPEC v4.0 criterion n verbatim.
  const thisSrc = read("tests/acceptance-v4.test.ts");
  const sectionNums = [...thisSrc.matchAll(/section\(\s*'V4-(\d+) "/g)].map((m) => Number(m[1]));
  assert(
    same(sectionNums, Array.from({ length: 20 }, (_, i) => i + 1)),
    `Sections run V4-1 to V4-20 in order (got ${sectionNums.join(", ")})`
  );
  // .gsd/ is gitignored, so this check runs only where the planning docs exist.
  const specPath = path.join(ROOT, ".gsd/SPEC.md");
  const specCriteria = existsSync(specPath) ? between(read(".gsd/SPEC.md").replace(/\r\n/g, "\n"), "## v4.0 Acceptance Criteria", "\nVerification:") : "";
  if (specCriteria !== "") {
    const titles = [...thisSrc.matchAll(/section\(\s*'V4-(\d+) "([^"]+)"'\)/g)].map((m) => [Number(m[1]), m[2]] as const);
    const drift = titles.filter(([n, t]) => !specCriteria.includes(`\n${n}. ${t}\n`)).map(([n]) => n);
    assert(titles.length === 20 && drift.length === 0, `All 20 section titles match .gsd/SPEC.md criteria verbatim (drifted: ${drift.join(", ") || "none"})`);
  }

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME v4.0 ACCEPTANCE TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ v4.0 ACCEPTANCE SCENARIOS VERIFIED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
