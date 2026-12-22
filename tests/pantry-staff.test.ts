/**
 * Unit and flow tests for pantry-staff.ts (v4.0 staff pantry view model,
 * dialogs, notices, hrefs, reason rules and the Close / Disable / Enable flow).
 * Run: npx tsx tests/pantry-staff.test.ts
 *
 * pantry-staff.ts is pure, so it is imported directly. The write flow is driven
 * through the REAL Phase 1 runners (makePantryRunners) with a scripted executor
 * and scripted reads (no DB), copied from tests/pantry-runner.test.ts.
 * Instants are fixed: now = 2026-12-22T11:50Z (5:20 PM IST, Tue 22 Dec),
 * startedAt = 2026-12-22T10:45Z (4:15 PM IST). Expected values are literals.
 */
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  PANTRY_OVERDUE_AFTER_MS,
  PANTRY_REASON_PRESETS,
  PANTRY_STAFF_COPY,
  PANTRY_STAFF_DIALOGS,
  PANTRY_STAFF_ERROR_CODES,
  PANTRY_STAFF_FIELDS,
  PANTRY_STAFF_OK_CODES,
  PANTRY_STAFF_OK_MESSAGES,
  PANTRY_STAFF_PATHS,
  PANTRY_STAFF_REASON_CODES,
  buildPantryStaffView,
  pantryStaffHref,
  pantryStaffMessage,
  parseStaffConfirm,
  parseStaffNotice,
  runStaffPantryWrite,
  staffActorLabel,
  staffDialogOf,
  staffReasonOf,
  type PantryStaffRunners,
  type PantryStaffView,
} from "../src/lib/pantry-staff";
import { PANTRY_ERROR_CODES, PANTRY_ERROR_MESSAGES, parseReason } from "../src/lib/pantry-rules";
import {
  makePantryRunners,
  type PantryActiveBooking,
  type PantryBookingFacts,
  type PantryDeps,
  type PantrySettingsView,
  type PantryStaffActorRef,
  type PantryStatus,
  type PantryWriteResult,
} from "../src/lib/pantry-runner";

const ROOT = path.join(__dirname, "..");
const dialect = new PgDialect();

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
    console.error(`  ❌ FAIL: ${message}\n     expected: ${JSON.stringify(expected)}\n     actual:   ${JSON.stringify(actual)}`);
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
    console.error(`  ❌ FAIL: ${message}\n     expected: ${e}\n     actual:   ${a}`);
    failed++;
  }
}

function throws(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FIXTURES
// ─────────────────────────────────────────────────────────────────────────────
const NOW = new Date("2026-12-22T11:50:00.000Z"); // 5:20 PM IST
const STARTED = new Date("2026-12-22T10:45:00.000Z"); // 4:15 PM IST
const DISABLED_AT = new Date("2026-12-22T09:00:00.000Z"); // 2:30 PM IST
const ENABLED_AT = new Date("2026-12-21T05:00:00.000Z"); // 10:30 AM IST, Mon 21 Dec
const STUDENT = 7;
const SMC: PantryStaffActorRef = { type: "smc", id: 3 };
const ADMIN: PantryStaffActorRef = { type: "admin", id: 2 };

const ENABLED: PantrySettingsView = {
  bookingEnabled: true,
  disabledReason: null,
  disabledByType: null,
  disabledAt: null,
  updatedAt: ENABLED_AT,
  updatedBy: null,
};
const ENABLED_BY_ADMIN: PantrySettingsView = { ...ENABLED, updatedBy: "hostel_admin" };
const DISABLED: PantrySettingsView = {
  bookingEnabled: false,
  disabledReason: "Maintenance",
  disabledByType: "smc",
  disabledAt: DISABLED_AT,
  updatedAt: DISABLED_AT,
  updatedBy: "smc:21BCE1001",
};

function activeAt(startedAt: Date): PantryActiveBooking {
  return {
    id: 41,
    studentId: STUDENT,
    nameSnapshot: "Asha Rao",
    rollNumberSnapshot: "21BCE1001",
    blockRoomSnapshot: "A-101",
    startedAt,
  };
}
const ACTIVE = activeAt(STARTED);

function statusOf(p: { settings: PantrySettingsView | null; active: PantryActiveBooking | null }): PantryStatus {
  const enabled = p.settings?.bookingEnabled === true;
  const has = p.active !== null;
  return {
    availability: has ? "OCCUPIED" : enabled ? "AVAILABLE" : "TEMPORARILY_UNAVAILABLE",
    settings: p.settings,
    settingsMissing: p.settings === null,
    activeBooking: p.active,
    disabledWhileOccupied: !enabled && has,
  };
}

function viewOf(settings: PantrySettingsView | null, active: PantryActiveBooking | null, now = NOW): PantryStaffView {
  return buildPantryStaffView({ status: statusOf({ settings, active }), now });
}

function bookingOf(status: string): PantryBookingFacts {
  return { id: 41, studentId: STUDENT, status };
}

// ─────────────────────────────────────────────────────────────────────────────
// SCRIPTED DEPENDENCIES (copied from tests/pantry-runner.test.ts)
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
const ROW1 = { returns: { rows: [{ id: 1 }] } };

/** A FormData-like form that records every field name read; missing gives null. */
function formOf(fields: Record<string, string>) {
  const seen: string[] = [];
  return {
    seen,
    get(name: string): unknown {
      seen.push(name);
      return Object.prototype.hasOwnProperty.call(fields, name) ? fields[name] : null;
    },
  };
}

/** A recording PantryStaffRunners stub (no SQL). */
function recordingRunners(result: PantryWriteResult = { ok: true, id: 41 }) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const runners: PantryStaffRunners = {
    async closePantryBooking(a) {
      calls.push({ name: "close", args: a });
      return result;
    },
    async disablePantryBooking(a) {
      calls.push({ name: "disable", args: a });
      return result;
    },
    async enablePantryBooking(a) {
      calls.push({ name: "enable", args: a });
      return result;
    },
  };
  return { calls, runners };
}

const R201 = "a".repeat(201);
const R200 = "b".repeat(200);

async function runTests() {
  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 1. Constants and copy ──────────────────────────────────────");
  {
    assertDeepEqual(PANTRY_STAFF_PATHS, { smc: "/smc/pantry", admin: "/admin/pantry" }, "Paths");
    assertDeepEqual(PANTRY_STAFF_FIELDS, { bookingId: "bookingId", reason: "reason" }, "Fields");
    assertDeepEqual(PANTRY_STAFF_DIALOGS, ["close", "disable", "enable"], "Dialog kinds");
    assertDeepEqual(PANTRY_STAFF_OK_CODES, ["closed", "disabled", "enabled"], "Ok codes");
    assertDeepEqual(PANTRY_STAFF_REASON_CODES, ["reason_required", "reason_too_long", "reason_invalid"], "Reason codes");
    assertDeepEqual(
      PANTRY_STAFF_ERROR_CODES,
      [...PANTRY_ERROR_CODES, "reason_required", "reason_too_long", "reason_invalid", "failed"],
      "Error codes: every pantry code, then the 3 reason codes, then failed"
    );
    assertEqual(PANTRY_OVERDUE_AFTER_MS, 10_800_000, "(nice-to-have) overdue after 3 h");
    assertDeepEqual(
      PANTRY_REASON_PRESETS,
      ["Maintenance", "Cleaning", "Manthan culinary team", "Equipment issue"],
      "(nice-to-have) reason presets"
    );
    assertEqual(PANTRY_STAFF_COPY.title, "Pantry", "Copy title");
    assertEqual(PANTRY_STAFF_COPY.closeConfirm, "Confirm and close booking", "Copy closeConfirm");
    assertEqual(PANTRY_STAFF_COPY.disableConfirm, "Confirm and disable", "Copy disableConfirm");
    assertEqual(PANTRY_STAFF_COPY.enableConfirm, "Confirm and enable", "Copy enableConfirm");
    assertEqual(PANTRY_STAFF_COPY.overdueTag, "Open over 3 h", "(nice-to-have) copy overdueTag");

    const req = (v: unknown) => {
      const r = parseReason(v, { required: true });
      return r.ok ? null : r.error;
    };
    assertEqual(pantryStaffMessage("reason_required"), req(""), "reason_required text equals parseReason's");
    assertEqual(pantryStaffMessage("reason_too_long"), req(R201), "reason_too_long text equals parseReason's");
    assertEqual(pantryStaffMessage("reason_invalid"), req("a\u0001"), "reason_invalid text equals parseReason's");
    assertEqual(pantryStaffMessage("failed"), "Something went wrong. Please try again.", "failed text");
    for (const c of PANTRY_ERROR_CODES) {
      assertEqual(pantryStaffMessage(c), PANTRY_ERROR_MESSAGES[c], `${c} uses PANTRY_ERROR_MESSAGES`);
    }

    const texts = [
      ...Object.values(PANTRY_STAFF_COPY),
      ...Object.values(PANTRY_STAFF_OK_MESSAGES),
      ...PANTRY_STAFF_ERROR_CODES.map((c) => pantryStaffMessage(c) ?? ""),
      ...PANTRY_REASON_PRESETS,
    ];
    assert(texts.every((t) => !/[\u2013\u2014]/.test(t)), "No copy value contains an en or em dash");
    const isAllCaps = (t: string) => /[A-Z]/.test(t) && t === t.toUpperCase();
    assert(texts.every((t) => !isAllCaps(t)), "No copy value is ALL CAPS");
    assert(/[\u2014]/.test("a \u2014 b"), "Negative check: an em dash is flagged");
    assert(isAllCaps("CLOSE BOOKING"), "Negative check: an ALL CAPS value is flagged");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 2. staffReasonOf ───────────────────────────────────────────");
  {
    assertDeepEqual(staffReasonOf("", { required: false }), { ok: true, reason: null }, 'Optional "" gives null');
    assertDeepEqual(staffReasonOf("   ", { required: false }), { ok: true, reason: null }, 'Optional "   " gives null');
    assertDeepEqual(staffReasonOf("", { required: true }), { ok: false, code: "reason_required" }, 'Required "" gives reason_required');
    assertDeepEqual(staffReasonOf("   ", { required: true }), { ok: false, code: "reason_required" }, 'Required "   " gives reason_required');
    assertDeepEqual(
      staffReasonOf("  Maintenance  ", { required: true }),
      { ok: true, reason: "Maintenance" },
      "Reason is trimmed"
    );
    assertDeepEqual(staffReasonOf(R200, { required: true }), { ok: true, reason: R200 }, "Exactly 200 chars is ok");
    assertDeepEqual(staffReasonOf(R201, { required: true }), { ok: false, code: "reason_too_long" }, "201 chars gives reason_too_long");
    assertDeepEqual(staffReasonOf(R201, { required: false }), { ok: false, code: "reason_too_long" }, "201 chars optional gives reason_too_long");
    assertDeepEqual(staffReasonOf("bad\u0000", { required: true }), { ok: false, code: "reason_invalid" }, "NUL gives reason_invalid");
    assertDeepEqual(
      staffReasonOf("x\u0001" + R201, { required: true }),
      { ok: false, code: "reason_invalid" },
      "Unsupported chars win over length (parseReason's order)"
    );
    assertDeepEqual(staffReasonOf(42, { required: true }), { ok: false, code: "reason_required" }, "A number gives reason_required when required");
    assertDeepEqual(staffReasonOf(["Maintenance"], { required: true }), { ok: false, code: "reason_required" }, "An array gives reason_required when required");
    assertDeepEqual(staffReasonOf(null, { required: false }), { ok: true, reason: null }, "null optional gives null");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 3. Hrefs, notices, confirm, actor label ────────────────────");
  {
    assertEqual(
      pantryStaffHref("smc", { confirm: "close", booking: 12, error: "reason_too_long" }),
      "/smc/pantry?confirm=close&booking=P-12&error=reason_too_long",
      "Example href in fixed param order"
    );
    assertEqual(pantryStaffHref("smc"), "/smc/pantry", "Bare SMC path");
    assertEqual(pantryStaffHref("admin", {}), "/admin/pantry", "Bare admin path");
    assertEqual(pantryStaffHref("smc", { ok: "closed" }), "/smc/pantry?ok=closed", "ok=closed");
    assertEqual(
      pantryStaffHref("admin", { error: "failed", ok: "enabled", booking: 5, confirm: "enable" }),
      "/admin/pantry?confirm=enable&booking=P-5&ok=enabled&error=failed",
      "Order is fixed whatever the object order"
    );
    assert(throws(() => pantryStaffHref("smc", { booking: 0 })), "booking 0 throws");
    assert(throws(() => pantryStaffHref("smc", { booking: 1.5 })), "booking 1.5 throws");

    for (const c of PANTRY_STAFF_OK_CODES) {
      assertDeepEqual(parseStaffNotice({ ok: c }), { tone: "success", text: PANTRY_STAFF_OK_MESSAGES[c] }, `ok=${c} notice`);
    }
    assertEqual(PANTRY_STAFF_OK_MESSAGES.closed, "Booking closed. The boarder has been notified.", "closed text");
    assertEqual(PANTRY_STAFF_OK_MESSAGES.disabled, "Pantry booking is now disabled.", "disabled text");
    assertEqual(PANTRY_STAFF_OK_MESSAGES.enabled, "Pantry booking is now enabled.", "enabled text");
    for (const c of PANTRY_STAFF_ERROR_CODES) {
      const n = parseStaffNotice({ error: c });
      assert(n !== null && n.tone === "error" && n.text === pantryStaffMessage(c), `error=${c} notice`);
    }
    assertDeepEqual(parseStaffNotice({ error: "already_ended" }), { tone: "error", text: "This booking has already ended." }, "already_ended literal");
    assertDeepEqual(parseStaffNotice({ error: "inactive_account" }), { tone: "error", text: "Your account is not active." }, "inactive_account literal");
    assertDeepEqual(parseStaffNotice({ error: "reason_required" }), { tone: "error", text: "Enter a reason." }, "reason_required literal");
    assertDeepEqual(parseStaffNotice({ error: "failed" }), { tone: "error", text: "Something went wrong. Please try again." }, "failed literal");
    assertDeepEqual(
      parseStaffNotice({ ok: "closed", error: "already_ended" }),
      { tone: "error", text: "This booking has already ended." },
      "error wins over ok"
    );
    assertDeepEqual(
      parseStaffNotice({ ok: "closed", error: "boom" }),
      { tone: "success", text: PANTRY_STAFF_OK_MESSAGES.closed },
      "An unknown error falls through to a valid ok"
    );
    for (const bad of ["boom", "__proto__", "toString", "constructor", "hasOwnProperty"]) {
      assertEqual(parseStaffNotice({ error: bad }), null, `error=${bad} gives null`);
      assertEqual(parseStaffNotice({ ok: bad }), null, `ok=${bad} gives null`);
      assertEqual(pantryStaffMessage(bad), null, `pantryStaffMessage(${bad}) is null (no fallback)`);
    }
    assertEqual(parseStaffNotice({ ok: ["closed"] }), null, 'ok=["closed"] gives null');
    assertEqual(parseStaffNotice({ error: ["failed"] }), null, 'error=["failed"] gives null');
    assertEqual(parseStaffNotice({}), null, "No params gives null");
    assertEqual(parseStaffNotice({ ok: undefined, error: undefined }), null, "undefined gives null");
    assertEqual(pantryStaffMessage(undefined), null, "pantryStaffMessage(undefined) is null");
    assertEqual(pantryStaffMessage(["failed"]), null, "pantryStaffMessage(array) is null");
    assertEqual(pantryStaffMessage("closed"), null, "An ok code is not an error message");

    assertEqual(parseStaffConfirm("close"), "close", 'confirm "close"');
    assertEqual(parseStaffConfirm("disable"), "disable", 'confirm "disable"');
    assertEqual(parseStaffConfirm("enable"), "enable", 'confirm "enable"');
    assertEqual(parseStaffConfirm("Close"), null, 'confirm "Close" is null');
    assertEqual(parseStaffConfirm(["close"]), null, 'confirm ["close"] is null');
    assertEqual(parseStaffConfirm("book"), null, 'confirm "book" is null');
    assertEqual(parseStaffConfirm(undefined), null, "confirm undefined is null");

    assertEqual(staffActorLabel("smc:21CS001"), "SMC 21CS001", "SMC label");
    assertEqual(staffActorLabel("hostel_admin"), "Admin hostel_admin", "Admin label");
    assertEqual(staffActorLabel(null), null, "null label");
    assertEqual(staffActorLabel(""), null, "empty label");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 4. View ────────────────────────────────────────────────────");
  {
    const available = viewOf(ENABLED, null);
    assertEqual(available.availability, "AVAILABLE", "Available: availability");
    assertDeepEqual(available.availabilityTag, { label: "Available", className: "tag tag-lime" }, "Available: tag");
    assertEqual(available.bookingEnabled, true, "Available: bookingEnabled");
    assertEqual(available.canDisable, true, "Available: canDisable");
    assertEqual(available.canEnable, false, "Available: canEnable false");
    assertEqual(available.canClose, false, "Available: canClose false");
    assertEqual(available.active, null, "Available: active null");
    assertEqual(available.disabledReason, null, "Available: no disabled reason");
    assertEqual(available.changedBy, null, "Enabled with updatedBy null: changedBy null");
    assertEqual(available.changedAt, null, "Enabled with updatedBy null: changedAt null");

    const enabledByAdmin = viewOf(ENABLED_BY_ADMIN, null);
    assertEqual(enabledByAdmin.changedBy, "Admin hostel_admin", "Enabled by admin: changedBy");
    assertEqual(enabledByAdmin.changedAt, "Mon 21 Dec, 10:30 AM", "Enabled by admin: changedAt from updatedAt");

    const occupied = viewOf(ENABLED, ACTIVE);
    assertEqual(occupied.availability, "OCCUPIED", "Occupied: availability");
    assertDeepEqual(occupied.availabilityTag, { label: "Occupied", className: "tag tag-ink" }, "Occupied: tag");
    assertDeepEqual(
      occupied.active,
      {
        id: 41,
        ref: "P-41",
        name: "Asha Rao",
        rollNumber: "21BCE1001",
        blockRoom: "A-101",
        dateLabel: "Today, Tue 22 Dec",
        startTime: "4:15 PM",
        duration: "1 h 5 min",
        overdue: false,
      },
      "Occupied: every active field (staff see full details, ADR-v4-02)"
    );
    assertEqual(occupied.canClose, true, "Occupied: canClose");
    assertEqual(occupied.canDisable, true, "Occupied: canDisable");
    assertEqual(occupied.canEnable, false, "Occupied: canEnable false");

    const disabledOcc = viewOf(DISABLED, ACTIVE);
    assertEqual(disabledOcc.availability, "OCCUPIED", "Disabled while occupied: availability");
    assertEqual(disabledOcc.bookingEnabled, false, "Disabled while occupied: bookingEnabled false");
    assertEqual(disabledOcc.canClose, true, "Disabled while occupied: canClose");
    assertEqual(disabledOcc.canEnable, true, "Disabled while occupied: canEnable");
    assertEqual(disabledOcc.canDisable, false, "Disabled while occupied: canDisable false");
    assertEqual(disabledOcc.disabledReason, "Maintenance", "Disabled while occupied: reason");
    assertEqual(disabledOcc.changedBy, "SMC 21BCE1001", "Disabled while occupied: changedBy");
    assertEqual(disabledOcc.changedAt, "Today, Tue 22 Dec, 2:30 PM", "Disabled while occupied: changedAt from disabledAt");

    const disabledAtOnly = viewOf({ ...DISABLED, updatedAt: ENABLED_AT }, null);
    assertEqual(disabledAtOnly.changedAt, "Today, Tue 22 Dec, 2:30 PM", "While disabled, changedAt uses disabledAt not updatedAt");

    const unavailable = viewOf(DISABLED, null);
    assertEqual(unavailable.availability, "TEMPORARILY_UNAVAILABLE", "Unavailable: availability");
    assertDeepEqual(
      unavailable.availabilityTag,
      { label: "Temporarily unavailable", className: "tag tag-error" },
      "Unavailable: tag"
    );
    assertEqual(unavailable.canClose, false, "Unavailable: canClose false");
    assertEqual(unavailable.canEnable, true, "Unavailable: canEnable");
    assertEqual(unavailable.canDisable, false, "Unavailable: canDisable false");
    assertEqual(unavailable.active, null, "Unavailable: active null");

    const missing = viewOf(null, null);
    assertEqual(missing.settingsMissing, true, "Missing settings: settingsMissing");
    assertEqual(missing.canDisable, false, "Missing settings: canDisable false");
    assertEqual(missing.canEnable, false, "Missing settings: canEnable false");
    assertEqual(missing.bookingEnabled, false, "Missing settings: bookingEnabled false");
    assertEqual(missing.disabledReason, null, "Missing settings: reason null");
    assertEqual(missing.changedBy, null, "Missing settings: changedBy null");
    assertEqual(missing.changedAt, null, "Missing settings: changedAt null");

    // (nice-to-have) overdue boundary
    const justUnder = new Date(NOW.getTime() - (3 * 3600 - 1) * 1000);
    const exactly = new Date(NOW.getTime() - 3 * 3600 * 1000);
    assertEqual(viewOf(ENABLED, activeAt(justUnder)).active?.overdue, false, "(nice-to-have) 2 h 59 min 59 s is not overdue");
    assertEqual(viewOf(ENABLED, activeAt(exactly)).active?.overdue, true, "(nice-to-have) exactly 3 h is overdue");
    assertEqual(viewOf(ENABLED, activeAt(exactly)).active?.duration, "3 h", "(nice-to-have) the duration still reads 3 h");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 5. staffDialogOf ───────────────────────────────────────────");
  {
    const occupied = viewOf(ENABLED, ACTIVE);
    const available = viewOf(ENABLED, null);
    const disabledOcc = viewOf(DISABLED, ACTIVE);
    const missing = viewOf(null, null);

    assertDeepEqual(staffDialogOf({ view: occupied, confirm: null, bookingRef: "P-41" }), { dialog: null, stale: null }, "No confirm: nothing");
    const close = staffDialogOf({ view: occupied, confirm: "close", bookingRef: "P-41" });
    assertEqual(close.dialog?.kind, "close", "Close with the matching ref opens");
    assertEqual(close.dialog?.kind === "close" ? close.dialog.booking.id : null, 41, "Close dialog carries booking 41");
    assertEqual(close.stale, null, "Close with the matching ref is not stale");
    assertDeepEqual(
      staffDialogOf({ view: occupied, confirm: "close", bookingRef: "P-40" }),
      { dialog: null, stale: "already_ended" },
      "Close with a mismatched ref (P-40 while P-41 is active) is stale, no dialog"
    );
    assertDeepEqual(
      staffDialogOf({ view: available, confirm: "close", bookingRef: "P-41" }),
      { dialog: null, stale: "already_ended" },
      "Close with no active booking is stale"
    );
    assertDeepEqual(
      staffDialogOf({ view: occupied, confirm: "close", bookingRef: "41" }),
      { dialog: null, stale: "already_ended" },
      'Close with ref "41" (no prefix) is stale'
    );
    assertDeepEqual(
      staffDialogOf({ view: occupied, confirm: "close", bookingRef: undefined }),
      { dialog: null, stale: "already_ended" },
      "Close with no ref is stale"
    );
    assertDeepEqual(
      staffDialogOf({ view: occupied, confirm: "close", bookingRef: ["P-41"] }),
      { dialog: null, stale: "already_ended" },
      "Close with an array ref is stale"
    );

    assertDeepEqual(
      staffDialogOf({ view: available, confirm: "disable", bookingRef: undefined }),
      { dialog: { kind: "disable" }, stale: null },
      "Disable while enabled opens"
    );
    assertDeepEqual(
      staffDialogOf({ view: disabledOcc, confirm: "disable", bookingRef: undefined }),
      { dialog: null, stale: "already_disabled" },
      "Disable while disabled is stale already_disabled"
    );
    assertDeepEqual(
      staffDialogOf({ view: disabledOcc, confirm: "enable", bookingRef: undefined }),
      { dialog: { kind: "enable", reason: "Maintenance" }, stale: null },
      "Enable carries the old reason"
    );
    assertDeepEqual(
      staffDialogOf({ view: available, confirm: "enable", bookingRef: undefined }),
      { dialog: null, stale: "already_enabled" },
      "Enable while enabled is stale already_enabled"
    );
    assertDeepEqual(
      staffDialogOf({ view: missing, confirm: "disable", bookingRef: undefined }),
      { dialog: null, stale: "settings_missing" },
      "Missing settings: disable is settings_missing"
    );
    assertDeepEqual(
      staffDialogOf({ view: missing, confirm: "enable", bookingRef: undefined }),
      { dialog: null, stale: "settings_missing" },
      "Missing settings: enable is settings_missing"
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 6. Write flow through the REAL runners ─────────────────────");
  {
    const origError = console.error;
    // 6a. SMC close ok
    {
      const f = fakeDeps({ exec: [ROW41] });
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "close", form: formOf({ bookingId: "41", reason: "Keys returned" }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?ok=closed", "SMC close ok");
      assertEqual(f.execs.length, 1, "SMC close ok: exactly 1 exec");
      assert(f.execs[0]?.params.includes("Keys returned") === true, "SMC close binds the reason");
      assert(f.execs[0]?.params.includes(41) === true, "SMC close binds booking 41");
      assertEqual(f.readCount(), 0, "SMC close ok: no reads");
    }
    // 6b. already ended
    {
      const f = fakeDeps({ exec: [NONE], staffActive: true, booking: bookingOf("ended") });
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "close", form: formOf({ bookingId: "41" }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?error=already_ended", "Close of an already-ended booking");
      assertEqual(f.execs.length, 1, "Already ended: 1 exec");
      assertDeepEqual(f.calls.staffIsActive, [SMC], "Already ended: staff checked as SMC");
      assertEqual(parseStaffNotice({ error: "already_ended" })?.text, "This booking has already ended.", "Already ended: message");
    }
    // 6c. deactivated admin
    {
      const f = fakeDeps({ exec: [NONE], staffActive: false, booking: bookingOf("active") });
      const href = await runStaffPantryWrite(
        { actor: ADMIN, kind: "close", form: formOf({ bookingId: "41", reason: "Left open" }), now: NOW },
        f.runners
      );
      assertEqual(href, "/admin/pantry?error=inactive_account", "Close by a deactivated admin");
      assertEqual(f.execs.length, 1, "Deactivated admin: 1 exec");
      assertDeepEqual(f.calls.staffIsActive, [ADMIN], "Deactivated admin: staff checked as admin");
      assertEqual(parseStaffNotice({ error: "inactive_account" })?.text, "Your account is not active.", "Deactivated: message");
    }
    // 6d. disable with a missing reason
    {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "disable", form: formOf({ reason: "   " }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?confirm=disable&error=reason_required", "Disable with a blank reason");
      assertEqual(f.execs.length, 0, "Blank reason: 0 execs");
      assertEqual(f.readCount(), 0, "Blank reason: 0 reads");
    }
    {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite({ actor: SMC, kind: "disable", form: formOf({}), now: NOW }, f.runners);
      assertEqual(href, "/smc/pantry?confirm=disable&error=reason_required", "Disable with no reason field");
      assertEqual(f.execs.length, 0, "No reason field: 0 execs");
    }
    // 6e. disable with 201 chars
    {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite(
        { actor: ADMIN, kind: "disable", form: formOf({ reason: R201 }), now: NOW },
        f.runners
      );
      assertEqual(href, "/admin/pantry?confirm=disable&error=reason_too_long", "Disable with 201 chars");
      assertEqual(f.execs.length, 0, "201 chars: 0 execs");
      assertEqual(f.readCount(), 0, "201 chars: 0 reads");
    }
    {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "disable", form: formOf({ reason: "bad\u0000" }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?confirm=disable&error=reason_invalid", "Disable with a NUL");
      assertEqual(f.execs.length, 0, "NUL: 0 execs");
    }
    // 6f. disable ok, and when already disabled
    {
      const f = fakeDeps({ exec: [ROW1] });
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "disable", form: formOf({ reason: "  Maintenance  " }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?ok=disabled", "Disable ok");
      assertEqual(f.execs.length, 1, "Disable ok: 1 exec");
      assert(f.execs[0]?.params.includes("Maintenance") === true, "Disable binds the trimmed reason");
    }
    {
      const f = fakeDeps({ exec: [NONE], staffActive: true, settings: DISABLED });
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "disable", form: formOf({ reason: "Cleaning" }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?error=already_disabled", "Disable when already disabled");
      assertEqual(f.execs.length, 1, "Already disabled: 1 exec");
      assertDeepEqual(f.calls.staffIsActive, [SMC], "Already disabled: staff checked");
    }
    // 6g. enable
    {
      const f = fakeDeps({ exec: [ROW1] });
      const href = await runStaffPantryWrite({ actor: ADMIN, kind: "enable", form: formOf({}), now: NOW }, f.runners);
      assertEqual(href, "/admin/pantry?ok=enabled", "Enable ok");
      assertEqual(f.execs.length, 1, "Enable ok: 1 exec");
    }
    {
      const f = fakeDeps({ exec: [NONE], staffActive: true, settings: ENABLED });
      const href = await runStaffPantryWrite({ actor: ADMIN, kind: "enable", form: formOf({}), now: NOW }, f.runners);
      assertEqual(href, "/admin/pantry?error=already_enabled", "Enable when already enabled");
      assertEqual(f.execs.length, 1, "Already enabled: 1 exec");
    }
    // 6h. bad booking ids
    for (const [label, fields] of [
      ['"abc"', { bookingId: "abc" }],
      ['"0"', { bookingId: "0" }],
      ["missing", {}],
      ['"P-41"', { bookingId: "P-41" }],
    ] as [string, Record<string, string>][]) {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite({ actor: SMC, kind: "close", form: formOf(fields), now: NOW }, f.runners);
      assertEqual(href, "/smc/pantry?error=not_found", `Close with bookingId ${label} gives not_found`);
      assertEqual(f.execs.length, 0, `bookingId ${label}: 0 execs`);
      assertEqual(f.readCount(), 0, `bookingId ${label}: 0 reads`);
    }
    // 6i. close with a 201-char reason
    {
      const f = fakeDeps({});
      const href = await runStaffPantryWrite(
        { actor: SMC, kind: "close", form: formOf({ bookingId: "41", reason: R201 }), now: NOW },
        f.runners
      );
      assertEqual(href, "/smc/pantry?confirm=close&booking=P-41&error=reason_too_long", "Close with a 201-char reason");
      assertEqual(f.execs.length, 0, "Close 201 chars: 0 execs");
      assertEqual(f.readCount(), 0, "Close 201 chars: 0 reads");
    }
    // 6j. exec throws a non-23505 error
    {
      const logged: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        logged.push(args);
      };
      const f = fakeDeps({ exec: [{ throws: new Error("connection reset") }] });
      let href: string;
      try {
        href = await runStaffPantryWrite(
          { actor: SMC, kind: "close", form: formOf({ bookingId: "41" }), now: NOW },
          f.runners
        );
      } finally {
        console.error = origError;
      }
      assertEqual(href, "/smc/pantry?error=failed", "Exec throws: error=failed");
      assertEqual(f.execs.length, 1, "Exec throws: 1 exec");
      assertEqual(logged[0]?.[0], "[pantry] staff close failed:", "Exec throws: logged with the kind");
    }
    {
      console.error = () => {};
      const f = fakeDeps({ exec: [{ throws: new Error("timeout") }] });
      let href: string;
      try {
        href = await runStaffPantryWrite({ actor: ADMIN, kind: "enable", form: formOf({}), now: NOW }, f.runners);
      } finally {
        console.error = origError;
      }
      assertEqual(href, "/admin/pantry?error=failed", "Enable exec throws: error=failed");
    }

    // 6k. recording stub: exact args, fields read, form cannot override the actor
    {
      const r = recordingRunners();
      const form = formOf({ bookingId: "41", reason: "   " });
      const href = await runStaffPantryWrite({ actor: SMC, kind: "close", form, now: NOW }, r.runners);
      assertEqual(href, "/smc/pantry?ok=closed", "Stub close ok");
      assertEqual(r.calls.length, 1, "Stub close: one runner call");
      assertEqual(r.calls[0]?.name, "close", "Stub close: closePantryBooking");
      const a = r.calls[0]?.args ?? {};
      assertDeepEqual(Object.keys(a).sort(), ["actor", "bookingId", "now", "reason"], "Close args keys");
      assert(a.actor === SMC, "Close actor is the caller's actor");
      assertEqual(a.bookingId, 41, "Close bookingId 41");
      assertEqual(a.reason, null, "Empty optional reason is null");
      assert(a.now === NOW, "Close now is the caller's now");
      assertDeepEqual([...form.seen].sort(), ["bookingId", "reason"], "Close reads only bookingId and reason");
    }
    {
      const r = recordingRunners({ ok: true, id: 1 });
      const form = formOf({ reason: "Maintenance" });
      await runStaffPantryWrite({ actor: ADMIN, kind: "disable", form, now: NOW }, r.runners);
      const a = r.calls[0]?.args ?? {};
      assertEqual(r.calls.length, 1, "Stub disable: one runner call");
      assertDeepEqual(Object.keys(a).sort(), ["actor", "now", "reason"], "Disable args keys");
      assert(a.actor === ADMIN && a.reason === "Maintenance" && a.now === NOW, "Disable args are { actor, reason, now }");
      assertDeepEqual(form.seen, ["reason"], "Disable reads only reason");
    }
    {
      const r = recordingRunners({ ok: true, id: 1 });
      const form = formOf({ reason: "ignored", bookingId: "41" });
      await runStaffPantryWrite({ actor: SMC, kind: "enable", form, now: NOW }, r.runners);
      const a = r.calls[0]?.args ?? {};
      assertEqual(r.calls.length, 1, "Stub enable: one runner call");
      assertDeepEqual(Object.keys(a).sort(), ["actor", "now"], "Enable args keys");
      assert(a.actor === SMC && a.now === NOW, "Enable args are { actor, now }");
      assertDeepEqual(form.seen, [], "Enable reads no field");
    }
    {
      const r = recordingRunners();
      const form = formOf({ bookingId: "41", reason: "Keys back", actor: "admin", adminId: "1", role: "admin", type: "admin", id: "99" });
      const href = await runStaffPantryWrite({ actor: SMC, kind: "close", form, now: NOW }, r.runners);
      const a = r.calls[0]?.args ?? {};
      assert(a.actor === SMC, "Form actor/adminId/role fields do not change the actor");
      assertDeepEqual(a.actor, { type: "smc", id: 3 }, "Actor is still smc 3");
      assertEqual(href, "/smc/pantry?ok=closed", "Href role follows actor.type, not the form");
      assertDeepEqual([...form.seen].sort(), ["bookingId", "reason"], "Extra form fields are never read");
    }
    {
      const r = recordingRunners({ ok: false, code: "not_found" });
      const href = await runStaffPantryWrite(
        { actor: ADMIN, kind: "close", form: formOf({ bookingId: "41" }), now: NOW },
        r.runners
      );
      assertEqual(href, "/admin/pantry?error=not_found", "A refusal code goes into ?error=");
    }
    {
      const r = recordingRunners();
      await runStaffPantryWrite(
        { actor: SMC, kind: "disable", form: formOf({ reason: "" }), now: NOW },
        r.runners
      );
      await runStaffPantryWrite(
        { actor: SMC, kind: "close", form: formOf({ bookingId: "41", reason: "x\u0007" }), now: NOW },
        r.runners
      );
      assertEqual(r.calls.length, 0, "Invalid reasons never reach a runner (stub)");
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n── 7. Source checks ───────────────────────────────────────────");
  {
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const src = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-staff.ts"), "utf8"));

    const forbiddenImport = /from\s+["'](?:@\/db(?:\/[^"']*)?|next\/[^"']*|\.\/pantry-db|\.\/pantry-sql)["']/;
    const runnerValueImport = /import\s+(?!type\b)[^;]*?from\s+["']\.\/pantry-runner["']/;
    const runnerTypeImport = /import\s+type\s+[^;]*?from\s+["']\.\/pantry-runner["']/;
    const clock = /Date\.now\(|new Date\(/;
    const requireCall = /\brequire\(/;
    const redirectCall = /\bredirect\(/;
    const writeBody = (s: string) => {
      const i = s.indexOf("export async function runStaffPantryWrite");
      if (i < 0) return "";
      const next = s.indexOf("\nexport ", i + 1);
      return next < 0 ? s.slice(i) : s.slice(i, next);
    };

    assert(!forbiddenImport.test(src), "pantry-staff.ts imports nothing from @/db, next/, ./pantry-db or ./pantry-sql");
    assert(!runnerValueImport.test(src), "pantry-staff.ts has no value import from ./pantry-runner");
    assert(runnerTypeImport.test(src), "pantry-staff.ts imports ./pantry-runner as import type");
    assert(!clock.test(src), "pantry-staff.ts never reads the clock");
    assert(!requireCall.test(src), "pantry-staff.ts has no require(");
    const body = writeBody(src);
    assert(body.length > 0, "runStaffPantryWrite body found");
    assert(!redirectCall.test(body), "runStaffPantryWrite has no redirect(");

    // Each matcher on a flagged negative sample.
    assert(forbiddenImport.test('import { db } from "@/db";'), "Negative check: @/db import is flagged");
    assert(forbiddenImport.test('import { students } from "@/db/schema";'), "Negative check: @/db/schema import is flagged");
    assert(forbiddenImport.test('import { redirect } from "next/navigation";'), "Negative check: next/ import is flagged");
    assert(forbiddenImport.test('import { getPantryStatus } from "./pantry-db";'), "Negative check: ./pantry-db import is flagged");
    assert(forbiddenImport.test('import { buildPantryBookSql } from "./pantry-sql";'), "Negative check: ./pantry-sql import is flagged");
    assert(
      runnerValueImport.test('import { makePantryRunners } from "./pantry-runner";'),
      "Negative check: a value import from ./pantry-runner is flagged"
    );
    assert(
      !runnerValueImport.test('import type { PantryWriteResult } from "./pantry-runner";'),
      "A type-only import is not flagged as a value import"
    );
    assert(clock.test("const t = Date.now();"), "Negative check: Date.now( is flagged");
    assert(clock.test("const d = new Date();"), "Negative check: new Date( is flagged");
    assert(requireCall.test('const x = require("./pantry-db");'), "Negative check: require( is flagged");
    assert(
      redirectCall.test(writeBody('export async function runStaffPantryWrite() { redirect("/smc/pantry"); }')),
      "Negative check: redirect( in runStaffPantryWrite is flagged"
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
