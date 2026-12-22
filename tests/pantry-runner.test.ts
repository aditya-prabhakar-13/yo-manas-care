/**
 * Unit tests for pantry-runner.ts (v4.0 Pantry Booking runners) and source
 * checks on pantry-db.ts, the binding to the real database.
 * Run: npx tsx tests/pantry-runner.test.ts
 *
 * The real `makePantryRunners` is driven with a scripted executor and scripted
 * reads (no DB). The executor renders each statement with PgDialect.sqlToQuery
 * so every case also asserts which SQL ran. Expected values are literals.
 */
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  makePantryRunners,
  type PantryActiveBooking,
  type PantryBookingFacts,
  type PantryDeps,
  type PantrySettingsView,
  type PantryStaffActorRef,
} from "../src/lib/pantry-runner";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  const ok = actual === expected;
  if (ok) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    console.error(`         Expected: ${JSON.stringify(expected)}`);
    console.error(`         Actual:   ${JSON.stringify(actual)}`);
    failed++;
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    console.error(`         Expected: ${e}`);
    console.error(`         Actual:   ${a}`);
    failed++;
  }
}

/** Awaits the promise and returns what it rejected with, or NO_REJECTION. */
const NO_REJECTION = Symbol("no rejection");
async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  return NO_REJECTION;
}

const ROOT = path.join(__dirname, "..");
const dialect = new PgDialect();

// ─────────────────────────────────────────────────────────────────────────────
// FIXTURES
// ─────────────────────────────────────────────────────────────────────────────
const NOW = new Date("2026-12-21T14:30:00.000Z");
const STUDENT = 7;
const OTHER = 8;
const SMC: PantryStaffActorRef = { type: "smc", id: 3 };
const ADMIN: PantryStaffActorRef = { type: "admin", id: 2 };
const PANTRY_INDEX = "pantry_bookings_one_active_uq";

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
  disabledReason: "Deep cleaning",
  disabledByType: "smc",
  disabledAt: NOW,
  updatedAt: NOW,
  updatedBy: "smc:21BCE1001",
};

function activeOf(studentId: number): PantryActiveBooking {
  return {
    id: 41,
    studentId,
    nameSnapshot: "Asha Rao",
    rollNumberSnapshot: "21BCE1001",
    blockRoomSnapshot: "A-101",
    startedAt: NOW,
  };
}

function bookingOf(studentId: number, status: string): PantryBookingFacts {
  return { id: 41, studentId, status };
}

// ─────────────────────────────────────────────────────────────────────────────
// SCRIPTED DEPENDENCIES
// ─────────────────────────────────────────────────────────────────────────────
type ExecStep = { returns: unknown } | { throws: unknown };

interface Script {
  exec?: ExecStep[];
  settings?: PantrySettingsView | null;
  activeBooking?: PantryActiveBooking | null;
  booking?: PantryBookingFacts | null;
  studentActive?: boolean;
  staffActive?: boolean;
}

/** A read the case did not script throws, so an unexpected read fails loudly. */
function fakeDeps(script: Script) {
  const execs: { sql: string; params: unknown[] }[] = [];
  const calls = {
    settings: 0,
    activeBooking: 0,
    bookingById: [] as number[],
    studentIsActive: [] as number[],
    staffIsActive: [] as PantryStaffActorRef[],
  };
  let step = 0;

  function scripted<T>(key: keyof Script, value: T | undefined): T {
    if (!(key in script)) throw new Error(`Unscripted read: ${key}`);
    return value as T;
  }

  const deps: PantryDeps = {
    async exec(q: SQL) {
      const r = dialect.sqlToQuery(q);
      execs.push({ sql: r.sql, params: r.params });
      const s = script.exec?.[step++];
      if (s === undefined) throw new Error("Unscripted exec");
      if ("throws" in s) throw s.throws;
      return s.returns;
    },
    reads: {
      async settings() {
        calls.settings++;
        return scripted("settings", script.settings);
      },
      async activeBooking() {
        calls.activeBooking++;
        return scripted("activeBooking", script.activeBooking);
      },
      async bookingById(id: number) {
        calls.bookingById.push(id);
        return scripted("booking", script.booking);
      },
      async studentIsActive(studentId: number) {
        calls.studentIsActive.push(studentId);
        return scripted("studentActive", script.studentActive);
      },
      async staffIsActive(actor: PantryStaffActorRef) {
        calls.staffIsActive.push(actor);
        return scripted("staffActive", script.staffActive);
      },
    },
  };

  const readCount = () =>
    calls.settings +
    calls.activeBooking +
    calls.bookingById.length +
    calls.studentIsActive.length +
    calls.staffIsActive.length;

  return { deps, execs, calls, readCount, runners: makePantryRunners(deps) };
}

const NONE = { returns: { rows: [] } };
const ROW41 = { returns: { rows: [{ id: 41 }] } };

async function runTests() {
  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 1. Book ok ─────────────────────────────────────────────────");
  {
    const f = fakeDeps({ exec: [ROW41] });
    const r = await f.runners.bookPantry({ studentId: STUDENT, now: NOW });
    assertDeepEqual(r, { ok: true, id: 41 }, "Book with a returned row gives { ok: true, id: 41 }");
    assertEqual(f.execs.length, 1, "Book runs exactly one statement");
    assert(f.execs[0]?.sql.includes("FOR SHARE") === true, "The statement is the Book builder (FOR SHARE on settings)");
    assert(f.execs[0]?.params.includes(STUDENT) === true, "The student id is bound as a parameter");
    assert(f.execs[0]?.params.includes(NOW.toISOString()) === true, "The caller's now is bound as an ISO string");
    assertEqual(f.readCount(), 0, "A successful Book makes zero reads");
  }
  {
    const f = fakeDeps({ exec: [{ returns: [{ id: "42" }] }] });
    const r = await f.runners.bookPantry({ studentId: STUDENT, now: NOW });
    assertDeepEqual(r, { ok: true, id: 42 }, 'Array result [{ id: "42" }] gives id 42');
    assertEqual(f.readCount(), 0, "Array form: zero reads");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 2. Book conflict and rethrow ───────────────────────────────");
  {
    const err = { message: "wrap", cause: { code: "23505", constraint: PANTRY_INDEX } };
    const f = fakeDeps({ exec: [{ throws: err }] });
    const r = await f.runners.bookPantry({ studentId: STUDENT, now: NOW });
    assertDeepEqual(r, { ok: false, code: "pantry_taken" }, "23505 on the pantry index (wrapped) gives pantry_taken");
    assertEqual(f.readCount(), 0, "A lost race makes zero reads");
    assertEqual(f.execs.length, 1, "A lost race runs exactly one statement");
  }
  {
    const err = { code: "23505", constraint: PANTRY_INDEX };
    const f = fakeDeps({ exec: [{ throws: err }] });
    const r = await f.runners.bookPantry({ studentId: STUDENT, now: NOW });
    assertDeepEqual(r, { ok: false, code: "pantry_taken" }, "23505 on the pantry index (raw) gives pantry_taken");
  }
  {
    const err = { message: "wrap", cause: { code: "23514", constraint: "pantry_bookings_lifecycle" } };
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: STUDENT, now: NOW }));
    assert(got === err, "A 23514 error rejects with the same object");
    assertEqual(f.readCount(), 0, "A rethrown error makes zero reads");
  }
  {
    const err = new Error("boom");
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: STUDENT, now: NOW }));
    assert(got === err, 'new Error("boom") rejects with the same object');
  }
  {
    const err = { message: "wrap", cause: { code: "23505", constraint: "students_roll_number_unique" } };
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: STUDENT, now: NOW }));
    assert(got === err, "23505 on another constraint rejects with the same object");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 3. Book refused (0 rows) ───────────────────────────────────");
  const bookRefusals: { label: string; script: Script; code: string }[] = [
    {
      label: "student inactive",
      script: { studentActive: false, settings: ENABLED, activeBooking: null },
      code: "inactive_roster",
    },
    {
      label: "active booking of student 8",
      script: { studentActive: true, settings: ENABLED, activeBooking: activeOf(OTHER) },
      code: "occupied",
    },
    {
      label: "active booking of student 7",
      script: { studentActive: true, settings: ENABLED, activeBooking: activeOf(STUDENT) },
      code: "already_holding",
    },
    {
      label: "settings row missing",
      script: { studentActive: true, settings: null, activeBooking: null },
      code: "settings_missing",
    },
    {
      label: "booking disabled",
      script: { studentActive: true, settings: DISABLED, activeBooking: null },
      code: "booking_disabled",
    },
    {
      label: "all clear",
      script: { studentActive: true, settings: ENABLED, activeBooking: null },
      code: "state_changed",
    },
  ];
  for (const c of bookRefusals) {
    const f = fakeDeps({ exec: [NONE], ...c.script });
    const r = await f.runners.bookPantry({ studentId: STUDENT, now: NOW });
    assertDeepEqual(r, { ok: false, code: c.code }, `Book refused, ${c.label}: ${c.code}`);
    assertEqual(f.execs.length, 1, `Book refused, ${c.label}: one statement, no retry`);
    assertDeepEqual(
      [f.calls.studentIsActive, f.calls.settings, f.calls.activeBooking],
      [[STUDENT], 1, 1],
      `Book refused, ${c.label}: reads roster (student 7), settings and active booking once each`
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 4. Book bad input and bad ids ──────────────────────────────");
  {
    const f = fakeDeps({ exec: [ROW41] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: 0, now: NOW }));
    assert(got !== NO_REJECTION, "bookPantry with student id 0 rejects");
    assertEqual(f.execs.length, 0, "Student id 0: exec never called");
  }
  {
    const f = fakeDeps({ exec: [ROW41] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: STUDENT, now: new Date("nope") }));
    assert(got !== NO_REJECTION, "bookPantry with an invalid now rejects");
    assertEqual(f.execs.length, 0, "Invalid now: exec never called");
  }
  for (const bad of [0, "x", -3, 1.5]) {
    const f = fakeDeps({ exec: [{ returns: { rows: [{ id: bad }] } }] });
    const got = await rejectionOf(() => f.runners.bookPantry({ studentId: STUDENT, now: NOW }));
    assert(
      got instanceof Error && got.message === "Pantry statement returned no id",
      `Exec returning id ${JSON.stringify(bad)} rejects with "Pantry statement returned no id"`
    );
  }
  {
    const f = fakeDeps({ exec: [{ returns: { rows: [{ id: 0 }] } }] });
    const got = await rejectionOf(() =>
      f.runners.endPantryBooking({ studentId: STUDENT, bookingId: 41, now: NOW })
    );
    assert(got !== NO_REJECTION, "End: exec returning id 0 rejects too");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 5. End (owner) ─────────────────────────────────────────────");
  {
    const f = fakeDeps({ exec: [ROW41] });
    const r = await f.runners.endPantryBooking({ studentId: STUDENT, bookingId: 41, now: NOW });
    assertDeepEqual(r, { ok: true, id: 41 }, "End ok gives { ok: true, id: 41 }");
    assertEqual(f.execs.length, 1, "End runs exactly one statement");
    assert(f.execs[0]?.sql.includes('b."student_id" = $') === true, "End is scoped to the owner's student id");
    assert(f.execs[0]?.params.includes(STUDENT) === true, "End binds student 7");
    assert(f.execs[0]?.params.includes(41) === true, "End binds booking 41");
    assertEqual(f.readCount(), 0, "End ok: zero reads");
  }
  const endRefusals: { label: string; booking: PantryBookingFacts | null; code: string }[] = [
    { label: "booking missing", booking: null, code: "not_found" },
    { label: "owned by student 8", booking: bookingOf(OTHER, "active"), code: "not_owner" },
    { label: "already ended", booking: bookingOf(STUDENT, "ended"), code: "already_ended" },
    { label: "still active and owned", booking: bookingOf(STUDENT, "active"), code: "state_changed" },
  ];
  for (const c of endRefusals) {
    const f = fakeDeps({ exec: [NONE], booking: c.booking });
    const r = await f.runners.endPantryBooking({ studentId: STUDENT, bookingId: 41, now: NOW });
    assertDeepEqual(r, { ok: false, code: c.code }, `End refused, ${c.label}: ${c.code}`);
    assertDeepEqual(f.calls.bookingById, [41], `End refused, ${c.label}: reads booking 41 once`);
  }
  {
    const err = new Error("end boom");
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() =>
      f.runners.endPantryBooking({ studentId: STUDENT, bookingId: 41, now: NOW })
    );
    assert(got === err, "End: an exec error propagates unchanged");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 6. Close (staff) ───────────────────────────────────────────");
  {
    const f = fakeDeps({ exec: [ROW41] });
    const r = await f.runners.closePantryBooking({ actor: SMC, bookingId: 41, reason: "Left the stove on", now: NOW });
    assertDeepEqual(r, { ok: true, id: 41 }, "SMC close ok gives { ok: true, id: 41 }");
    const text = f.execs[0]?.sql ?? "";
    assert(text.includes('"smc_users"'), "SMC close reads smc_users");
    assert(!text.includes('"admins"'), "SMC close does not read admins");
    assert(f.execs[0]?.params.includes("Left the stove on") === true, "SMC close binds the reason");
    assertEqual(f.readCount(), 0, "SMC close ok: zero reads");
  }
  {
    const f = fakeDeps({ exec: [ROW41] });
    const r = await f.runners.closePantryBooking({ actor: ADMIN, bookingId: 41, reason: null, now: NOW });
    assertDeepEqual(r, { ok: true, id: 41 }, "Admin close ok gives { ok: true, id: 41 }");
    const text = f.execs[0]?.sql ?? "";
    assert(text.includes('"admins"'), "Admin close reads admins");
    assert(!text.includes('"smc_users"'), "Admin close does not read smc_users");
  }
  const closeRefusals: {
    label: string;
    staffActive: boolean;
    booking: PantryBookingFacts | null;
    code: string;
  }[] = [
    { label: "actor inactive, booking ended", staffActive: false, booking: bookingOf(STUDENT, "ended"), code: "inactive_account" },
    { label: "actor inactive, booking active", staffActive: false, booking: bookingOf(STUDENT, "active"), code: "inactive_account" },
    { label: "booking ended", staffActive: true, booking: bookingOf(STUDENT, "ended"), code: "already_ended" },
    { label: "booking missing", staffActive: true, booking: null, code: "not_found" },
    { label: "booking still active", staffActive: true, booking: bookingOf(STUDENT, "active"), code: "state_changed" },
  ];
  for (const c of closeRefusals) {
    const f = fakeDeps({ exec: [NONE], staffActive: c.staffActive, booking: c.booking });
    const r = await f.runners.closePantryBooking({ actor: ADMIN, bookingId: 41, reason: null, now: NOW });
    assertDeepEqual(r, { ok: false, code: c.code }, `Close refused, ${c.label}: ${c.code}`);
    assertDeepEqual(
      [f.calls.staffIsActive, f.calls.bookingById],
      [[ADMIN], [41]],
      `Close refused, ${c.label}: reads the admin actor and booking 41 once`
    );
  }
  {
    const err = { message: "wrap", cause: { code: "23505", constraint: PANTRY_INDEX } };
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() =>
      f.runners.closePantryBooking({ actor: SMC, bookingId: 41, reason: null, now: NOW })
    );
    assert(got === err, "Close: exec errors propagate unchanged (only Book maps 23505)");
  }
  {
    const f = fakeDeps({ exec: [ROW41] });
    const got = await rejectionOf(() =>
      f.runners.closePantryBooking({ actor: SMC, bookingId: 41, reason: "  padded  ", now: NOW })
    );
    assert(got !== NO_REJECTION, "Close with an untrimmed reason rejects");
    assertEqual(f.execs.length, 0, "Untrimmed reason: exec never called");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 7. Disable and Enable ──────────────────────────────────────");
  {
    const f = fakeDeps({ exec: [{ returns: { rows: [{ id: 1 }] } }] });
    const r = await f.runners.disablePantryBooking({ actor: SMC, reason: "Deep cleaning", now: NOW });
    assertDeepEqual(r, { ok: true, id: 1 }, "Disable ok gives { ok: true, id: 1 }");
    assert(f.execs[0]?.sql.includes('"booking_enabled" = false,') === true, "Disable runs the Disable builder");
    assert(f.execs[0]?.params.includes("Deep cleaning") === true, "Disable binds the reason");
    assertEqual(f.readCount(), 0, "Disable ok: zero reads");
  }
  {
    const f = fakeDeps({ exec: [{ returns: [{ id: 1 }] }] });
    const r = await f.runners.enablePantryBooking({ actor: ADMIN, now: NOW });
    assertDeepEqual(r, { ok: true, id: 1 }, "Enable ok gives { ok: true, id: 1 }");
    assert(f.execs[0]?.sql.includes('"booking_enabled" = true,') === true, "Enable runs the Enable builder");
    assertEqual(f.readCount(), 0, "Enable ok: zero reads");
  }
  const availabilityRefusals: {
    label: string;
    action: "disable" | "enable";
    staffActive: boolean;
    settings: PantrySettingsView | null;
    code: string;
  }[] = [
    { label: "disable, actor inactive", action: "disable", staffActive: false, settings: DISABLED, code: "inactive_account" },
    { label: "enable, actor inactive", action: "enable", staffActive: false, settings: ENABLED, code: "inactive_account" },
    { label: "disable, settings missing", action: "disable", staffActive: true, settings: null, code: "settings_missing" },
    { label: "enable, settings missing", action: "enable", staffActive: true, settings: null, code: "settings_missing" },
    { label: "disable when disabled", action: "disable", staffActive: true, settings: DISABLED, code: "already_disabled" },
    { label: "enable when enabled", action: "enable", staffActive: true, settings: ENABLED, code: "already_enabled" },
    { label: "disable when enabled", action: "disable", staffActive: true, settings: ENABLED, code: "state_changed" },
    { label: "enable when disabled", action: "enable", staffActive: true, settings: DISABLED, code: "state_changed" },
  ];
  for (const c of availabilityRefusals) {
    const f = fakeDeps({ exec: [NONE], staffActive: c.staffActive, settings: c.settings });
    const r =
      c.action === "disable"
        ? await f.runners.disablePantryBooking({ actor: SMC, reason: "Deep cleaning", now: NOW })
        : await f.runners.enablePantryBooking({ actor: SMC, now: NOW });
    assertDeepEqual(r, { ok: false, code: c.code }, `Refused, ${c.label}: ${c.code}`);
    assertDeepEqual(
      [f.calls.staffIsActive, f.calls.settings],
      [[SMC], 1],
      `Refused, ${c.label}: reads the SMC actor and settings once`
    );
  }
  {
    const f = fakeDeps({ exec: [ROW41] });
    const got = await rejectionOf(() => f.runners.disablePantryBooking({ actor: SMC, reason: "", now: NOW }));
    assert(got !== NO_REJECTION, 'Disable with reason "" rejects');
    assertEqual(f.execs.length, 0, 'Disable with reason "": exec never called');
  }
  {
    const err = new Error("enable boom");
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() => f.runners.enablePantryBooking({ actor: SMC, now: NOW }));
    assert(got === err, "Enable: an exec error propagates unchanged");
  }
  {
    const err = new Error("disable boom");
    const f = fakeDeps({ exec: [{ throws: err }] });
    const got = await rejectionOf(() =>
      f.runners.disablePantryBooking({ actor: SMC, reason: "Deep cleaning", now: NOW })
    );
    assert(got === err, "Disable: an exec error propagates unchanged");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 8. getPantryStatus ─────────────────────────────────────────");
  const statusCases: {
    label: string;
    settings: PantrySettingsView;
    active: PantryActiveBooking | null;
    availability: string;
    note: boolean;
  }[] = [
    { label: "enabled, free", settings: ENABLED, active: null, availability: "AVAILABLE", note: false },
    { label: "enabled, held", settings: ENABLED, active: activeOf(STUDENT), availability: "OCCUPIED", note: false },
    { label: "disabled, free", settings: DISABLED, active: null, availability: "TEMPORARILY_UNAVAILABLE", note: false },
    { label: "disabled, held", settings: DISABLED, active: activeOf(STUDENT), availability: "OCCUPIED", note: true },
  ];
  for (const c of statusCases) {
    const f = fakeDeps({ settings: c.settings, activeBooking: c.active });
    const s = await f.runners.getPantryStatus();
    assertEqual(s.availability, c.availability, `Status ${c.label}: ${c.availability}`);
    assertEqual(s.disabledWhileOccupied, c.note, `Status ${c.label}: disabledWhileOccupied ${c.note}`);
    assertEqual(s.settingsMissing, false, `Status ${c.label}: settingsMissing false`);
    assert(s.settings === c.settings && s.activeBooking === c.active, `Status ${c.label}: passes the reads through`);
    assertEqual(f.execs.length, 0, `Status ${c.label}: no statement runs`);
  }
  {
    const f = fakeDeps({ settings: null, activeBooking: null });
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    const s = await f.runners.getPantryStatus().finally(() => {
      console.error = original;
    });
    assertEqual(s.availability, "TEMPORARILY_UNAVAILABLE", "Settings missing: TEMPORARILY_UNAVAILABLE, not bookable");
    assertEqual(s.settingsMissing, true, "Settings missing: settingsMissing true");
    assertEqual(s.settings, null, "Settings missing: settings null");
    assertEqual(errors.length, 1, "Settings missing: console.error once per call");
    assert(String(errors[0]?.[0]).includes("0005"), "Settings missing: the error names migration 0005");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 9. markPantryNotificationsRead ─────────────────────────────");
  {
    const f = fakeDeps({ exec: [{ returns: { rows: [{ id: 3 }, { id: "4" }] } }] });
    const ids = await f.runners.markPantryNotificationsRead({ studentId: STUDENT, upToId: 9, now: NOW });
    assertDeepEqual(ids, [3, 4], 'Rows [{ id: 3 }, { id: "4" }] give [3, 4]');
    assert(f.execs[0]?.sql.includes('pantry_booking_id" IS NOT NULL') === true, "Mark-read is scoped to pantry rows");
    assert(f.execs[0]?.params.includes(STUDENT) === true, "Mark-read binds student 7");
    assertEqual(f.readCount(), 0, "Mark-read: zero reads");
  }
  {
    const f = fakeDeps({ exec: [NONE] });
    const ids = await f.runners.markPantryNotificationsRead({ studentId: STUDENT, upToId: 9, now: NOW });
    assertDeepEqual(ids, [], "Nothing unread gives []");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 10. Source checks ──────────────────────────────────────────");
  {
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const dbSrc = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-db.ts"), "utf8"));
    const runnerSrc = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-runner.ts"), "utf8"));

    const dbImport = /from\s+["']@\/db["']/;
    const usesBatch = /db\.batch\b/;
    const usesTransaction = /db\.transaction\b/;
    const usesRaw = /sql\.raw\b/;
    const useServer = /["']use server["']/;
    const serverClock = /\bnow\(\)/i;
    const bindsExecute = /exec:\s*\(\s*(\w+)\s*\)\s*=>\s*db\.execute\(\s*\1\s*\)/;
    const countCalls = (s: string) => (s.match(/makePantryRunners\(/g) ?? []).length;
    const EXPECTED = [
      "bookPantry",
      "closePantryBooking",
      "disablePantryBooking",
      "enablePantryBooking",
      "endPantryBooking",
      "getPantryStatus",
      "markPantryNotificationsRead",
    ];
    function exportedValues(s: string): string[] {
      const names: string[] = [];
      for (const m of s.matchAll(/export\s+const\s*\{([^}]*)\}/g)) {
        for (const part of m[1].split(",")) {
          const name = part.split(":").pop()?.trim();
          if (name) names.push(name);
        }
      }
      for (const m of s.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*(\w+)/g)) names.push(m[1]);
      for (const m of s.matchAll(/export\s+(?:const|let|var|class)\s+(\w+)/g)) names.push(m[1]);
      return names.sort();
    }

    assert(dbImport.test(dbSrc), 'pantry-db.ts imports from "@/db"');
    assertEqual(countCalls(dbSrc), 1, "pantry-db.ts calls makePantryRunners( exactly once");
    assert(bindsExecute.test(dbSrc), "pantry-db.ts passes db.execute as the executor");
    assert(!usesBatch.test(dbSrc), "pantry-db.ts has no db.batch");
    assert(!usesTransaction.test(dbSrc), "pantry-db.ts has no db.transaction");
    assert(!usesRaw.test(dbSrc), "pantry-db.ts has no sql.raw");
    assert(!useServer.test(dbSrc), 'pantry-db.ts is not a "use server" module');
    assert(!serverClock.test(dbSrc), "pantry-db.ts has no now()");
    assertDeepEqual(exportedValues(dbSrc), EXPECTED, "pantry-db.ts exports exactly the 7 runners");
    assert(!dbImport.test(runnerSrc) && !runnerSrc.includes("@/db"), "pantry-runner.ts has no @/db import");
    assert(!/new Date\(\s*\)/.test(runnerSrc), "pantry-runner.ts never reads the clock (no new Date())");
    assert(!usesBatch.test(runnerSrc) && !usesRaw.test(runnerSrc), "pantry-runner.ts has no db.batch or sql.raw");

    // Each matcher on a flagged negative sample.
    assert(usesBatch.test("await db.batch([a, b]);"), "Negative check: `await db.batch([a, b]);` is flagged");
    assert(usesTransaction.test("await db.transaction(async (tx) => {});"), "Negative check: db.transaction is flagged");
    assert(usesRaw.test("sql.raw(text)"), "Negative check: sql.raw is flagged");
    assert(useServer.test('"use server";'), 'Negative check: "use server" is flagged');
    assert(serverClock.test("SELECT now()"), "Negative check: now() is flagged");
    assert(dbImport.test('import { db } from "@/db";'), "Negative check: an @/db import is flagged");
    assert(
      !bindsExecute.test("exec: (q) => db.batch([db.execute(q)])"),
      "Negative check: an executor wrapped in a batch is not accepted as db.execute"
    );
    assertEqual(countCalls("makePantryRunners(a); makePantryRunners(b);"), 2, "Negative check: two calls are counted");
    assert(
      JSON.stringify(exportedValues(dbSrc + "\nexport async function sneaky() {}")) !== JSON.stringify(EXPECTED),
      "Negative check: an extra exported function breaks the closed world"
    );
    assert(
      JSON.stringify(exportedValues("export const { bookPantry, rawExec } = runners;")) !== JSON.stringify(EXPECTED),
      "Negative check: an extra destructured export breaks the closed world"
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
