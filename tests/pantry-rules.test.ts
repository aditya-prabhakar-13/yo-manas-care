/**
 * Unit tests for pantry-rules.ts (v4.0 Pantry Booking, Phase 1 Plan 1.1)
 * Run: npx tsx tests/pantry-rules.test.ts
 *
 * Pure rules only (no DB, no clock). Expected values are literals, never
 * computed with the function under test.
 */
import fs from "node:fs";
import path from "node:path";
import {
  PANTRY_STATUSES,
  PANTRY_ACTIVE_STATUS,
  PANTRY_ENDED_STATUS,
  PANTRY_CLOSERS,
  PANTRY_STAFF_ACTORS,
  PANTRY_AVAILABILITY_ACTIONS,
  PANTRY_SETTINGS_ID,
  PANTRY_REASON_MAX,
  PANTRY_ONE_ACTIVE_INDEX,
  PANTRY_NOTIFICATION_KIND,
  PANTRY_AUDIT_ACTIONS,
  PANTRY_AUDIT_TARGETS,
  PANTRY_CLOSURE_METHODS,
  PANTRY_ERROR_CODES,
  PANTRY_ERROR_MESSAGES,
  isPantryStatus,
  isPantryStaffActor,
  deriveAvailability,
  disabledWhileOccupied,
  formatPantryDuration,
  pantryDurationBetween,
  pantryRef,
  parsePantryRef,
  closureMethodOf,
  closureLabel,
  parseReason,
  pantryErrorMessage,
  explainBookRefusal,
  explainEndRefusal,
  explainCloseRefusal,
  explainAvailabilityRefusal,
} from "../src/lib/pantry-rules";
import { waitLabel } from "../src/lib/smc-cleaning";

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

function assertThrows(fn: () => unknown, message: string) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert(threw, message);
}

const MIN = 60_000;
const D = (iso: string) => new Date(iso);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. Lists and constants");
{
  assertDeepEqual(PANTRY_STATUSES, ["active", "ended"], "PANTRY_STATUSES");
  assertDeepEqual(PANTRY_CLOSERS, ["boarder", "smc", "admin"], "PANTRY_CLOSERS");
  assertDeepEqual(PANTRY_STAFF_ACTORS, ["smc", "admin"], "PANTRY_STAFF_ACTORS");
  assertDeepEqual(PANTRY_AVAILABILITY_ACTIONS, ["enabled", "disabled"], "PANTRY_AVAILABILITY_ACTIONS");
  assertEqual(PANTRY_ACTIVE_STATUS, "active", "PANTRY_ACTIVE_STATUS is active");
  assertEqual(PANTRY_ENDED_STATUS, "ended", "PANTRY_ENDED_STATUS is ended");
  assertEqual(PANTRY_SETTINGS_ID, 1, "PANTRY_SETTINGS_ID is 1");
  assertEqual(PANTRY_REASON_MAX, 200, "PANTRY_REASON_MAX is 200");
  assertEqual(PANTRY_ONE_ACTIVE_INDEX, "pantry_bookings_one_active_uq", "PANTRY_ONE_ACTIVE_INDEX");
  assertEqual(PANTRY_NOTIFICATION_KIND, "pantry_closed", "PANTRY_NOTIFICATION_KIND");
  assertDeepEqual(
    PANTRY_AUDIT_ACTIONS,
    { close: "pantry_booking_closed", disable: "pantry_booking_disabled", enable: "pantry_booking_enabled" },
    "PANTRY_AUDIT_ACTIONS",
  );
  assertDeepEqual(
    PANTRY_AUDIT_TARGETS,
    { booking: "pantry_booking", settings: "pantry_settings" },
    "PANTRY_AUDIT_TARGETS",
  );
  assertEqual(isPantryStatus("active"), true, "isPantryStatus('active') is true");
  assertEqual(isPantryStatus("ended"), true, "isPantryStatus('ended') is true");
  assertEqual(isPantryStatus("cancelled"), false, "isPantryStatus('cancelled') is false");
  assertEqual(isPantryStatus(null), false, "isPantryStatus(null) is false");
  assertEqual(isPantryStatus("__proto__"), false, "isPantryStatus('__proto__') is false");
  assertEqual(isPantryStaffActor("smc"), true, "isPantryStaffActor('smc') is true");
  assertEqual(isPantryStaffActor("admin"), true, "isPantryStaffActor('admin') is true");
  assertEqual(isPantryStaffActor("boarder"), false, "isPantryStaffActor('boarder') is false");
  assertEqual(isPantryStaffActor(undefined), false, "isPantryStaffActor(undefined) is false");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. Availability");
{
  assertEqual(
    deriveAvailability({ bookingEnabled: true, hasActiveBooking: true }),
    "OCCUPIED",
    "enabled + active booking is OCCUPIED",
  );
  assertEqual(
    deriveAvailability({ bookingEnabled: false, hasActiveBooking: true }),
    "OCCUPIED",
    "disabled + active booking is OCCUPIED (occupied wins)",
  );
  assertEqual(
    deriveAvailability({ bookingEnabled: false, hasActiveBooking: false }),
    "TEMPORARILY_UNAVAILABLE",
    "disabled + no booking is TEMPORARILY_UNAVAILABLE",
  );
  assertEqual(
    deriveAvailability({ bookingEnabled: true, hasActiveBooking: false }),
    "AVAILABLE",
    "enabled + no booking is AVAILABLE",
  );
  assertEqual(disabledWhileOccupied({ bookingEnabled: false, hasActiveBooking: true }), true, "disabledWhileOccupied: disabled + active is true");
  assertEqual(disabledWhileOccupied({ bookingEnabled: true, hasActiveBooking: true }), false, "disabledWhileOccupied: enabled + active is false");
  assertEqual(disabledWhileOccupied({ bookingEnabled: false, hasActiveBooking: false }), false, "disabledWhileOccupied: disabled + none is false");
  assertEqual(disabledWhileOccupied({ bookingEnabled: true, hasActiveBooking: false }), false, "disabledWhileOccupied: enabled + none is false");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. Duration");
{
  assertEqual(formatPantryDuration(0), "0 min", "0 ms is 0 min");
  assertEqual(formatPantryDuration(59_999), "0 min", "59999 ms is 0 min (floor)");
  assertEqual(formatPantryDuration(60_000), "1 min", "60000 ms is 1 min");
  assertEqual(formatPantryDuration(59 * MIN), "59 min", "59 min");
  assertEqual(formatPantryDuration(60 * MIN), "1 h", "60 min is 1 h");
  assertEqual(formatPantryDuration(65 * MIN), "1 h 5 min", "65 min is 1 h 5 min");
  assertEqual(formatPantryDuration(1439 * MIN), "23 h 59 min", "1439 min is 23 h 59 min");
  assertEqual(formatPantryDuration(1440 * MIN), "1 day", "1440 min is 1 day");
  assertEqual(formatPantryDuration(1500 * MIN), "1 day 1 h", "1500 min is 1 day 1 h");
  assertEqual(formatPantryDuration((2 * 1440 + 180) * MIN), "2 days 3 h", "2 days 180 min is 2 days 3 h");
  assertEqual(formatPantryDuration(3 * 1440 * MIN), "3 days", "3 days");
  assertEqual(formatPantryDuration(-5000), "0 min", "negative is 0 min");
  assertThrows(() => formatPantryDuration(Number.NaN), "NaN throws");
  assertThrows(() => formatPantryDuration(Number.POSITIVE_INFINITY), "Infinity throws");
  assertEqual(
    pantryDurationBetween(D("2026-12-21T05:30:00Z"), D("2026-12-21T06:35:59Z")),
    "1 h 5 min",
    "pantryDurationBetween 05:30:00 to 06:35:59 is 1 h 5 min",
  );
  assertEqual(
    pantryDurationBetween(D("2026-12-21T06:35:59Z"), D("2026-12-21T05:30:00Z")),
    "0 min",
    "end before start is 0 min",
  );
  assertThrows(
    () => pantryDurationBetween(new Date(Number.NaN), D("2026-12-21T05:30:00Z")),
    "invalid start Date throws",
  );
  assertThrows(
    () => pantryDurationBetween(D("2026-12-21T05:30:00Z"), new Date(Number.NaN)),
    "invalid end Date throws",
  );

  let checked = 0;
  let mismatches = 0;
  for (let m = 0; m <= 4000; m += 7) {
    checked++;
    const ours = "Waiting " + formatPantryDuration(m * MIN);
    const theirs = waitLabel(new Date(0), new Date(m * MIN));
    if (ours !== theirs) mismatches++;
  }
  assert(checked === 572 && mismatches === 0, `waitLabel parity: 572 values checked (got ${checked}), 0 mismatches (got ${mismatches})`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. Reference");
{
  assertEqual(pantryRef(42), "P-42", "pantryRef(42) is P-42");
  assertEqual(pantryRef(1), "P-1", "pantryRef(1) is P-1");
  assertEqual(pantryRef(2147483647), "P-2147483647", "pantryRef(int max)");
  assertThrows(() => pantryRef(0), "pantryRef(0) throws");
  assertThrows(() => pantryRef(-1), "pantryRef(-1) throws");
  assertThrows(() => pantryRef(1.5), "pantryRef(1.5) throws");
  assertThrows(() => pantryRef(2147483648), "pantryRef(int max + 1) throws");
  assertThrows(() => pantryRef(Number.NaN), "pantryRef(NaN) throws");

  assertEqual(parsePantryRef("P-42"), 42, "parsePantryRef('P-42') is 42");
  assertEqual(parsePantryRef("P-2147483647"), 2147483647, "parsePantryRef(int max) is int max");
  for (const bad of ["p-42", "P-042", "P-0", "P-", "P-2147483648", " P-1", "P-1 ", "P-1e3", "P42", "P-99999999999"]) {
    assertEqual(parsePantryRef(bad), null, `parsePantryRef(${JSON.stringify(bad)}) is null`);
  }
  assertEqual(parsePantryRef(42), null, "parsePantryRef(42) is null");
  assertEqual(parsePantryRef(undefined), null, "parsePantryRef(undefined) is null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. Closure");
{
  assertDeepEqual(
    PANTRY_CLOSURE_METHODS,
    { boarder: "closed_by_boarder", smc: "closed_by_smc", admin: "closed_by_admin" },
    "PANTRY_CLOSURE_METHODS",
  );
  assertEqual(closureMethodOf("boarder"), "closed_by_boarder", "boarder method");
  assertEqual(closureMethodOf("smc"), "closed_by_smc", "smc method");
  assertEqual(closureMethodOf("admin"), "closed_by_admin", "admin method");
  assertEqual(closureLabel("boarder"), "Closed by boarder", "boarder label");
  assertEqual(closureLabel("smc"), "Closed by SMC", "smc label");
  assertEqual(closureLabel("admin"), "Closed by admin", "admin label");
  for (const bad of ["system", "__proto__", "toString", "", null, 1] as unknown[]) {
    assertEqual(closureMethodOf(bad), null, `closureMethodOf(${JSON.stringify(bad)}) is null`);
    assertEqual(closureLabel(bad), null, `closureLabel(${JSON.stringify(bad)}) is null`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n6. Reason");
{
  const LEN_ERR = "Keep the reason to 200 characters or fewer.";
  const CHAR_ERR = "Remove unsupported characters from the reason.";
  const REQ_ERR = "Enter a reason.";
  const a200 = "a".repeat(200);
  assertDeepEqual(parseReason("", { required: false }), { ok: true, reason: null }, "optional empty gives null");
  assertDeepEqual(parseReason("   ", { required: false }), { ok: true, reason: null }, "optional blank gives null");
  assertDeepEqual(parseReason(null, { required: false }), { ok: true, reason: null }, "optional null gives null");
  assertDeepEqual(
    parseReason("  Leak in sink  ", { required: false }),
    { ok: true, reason: "Leak in sink" },
    "optional value is trimmed",
  );
  assertDeepEqual(parseReason("", { required: true }), { ok: false, error: REQ_ERR }, "required empty is refused");
  assertDeepEqual(parseReason("   ", { required: true }), { ok: false, error: REQ_ERR }, "required blank is refused");
  assertDeepEqual(parseReason(null, { required: true }), { ok: false, error: REQ_ERR }, "required null is refused");
  assertDeepEqual(parseReason(42, { required: true }), { ok: false, error: REQ_ERR }, "required non-string number is refused");
  assertDeepEqual(parseReason(a200, { required: true }), { ok: true, reason: a200 }, "200 characters is ok");
  assertDeepEqual(parseReason("a".repeat(201), { required: true }), { ok: false, error: LEN_ERR }, "201 characters is refused");
  assertDeepEqual(parseReason("a".repeat(201), { required: false }), { ok: false, error: LEN_ERR }, "201 characters is refused when optional");
  assertDeepEqual(
    parseReason("  " + a200 + "  ", { required: true }),
    { ok: true, reason: a200 },
    "200 characters padded with spaces is ok (trim first)",
  );
  assertDeepEqual(parseReason("a\u0000b", { required: true }), { ok: false, error: CHAR_ERR }, "NUL is refused");
  assertDeepEqual(parseReason("a\u0007b", { required: true }), { ok: false, error: CHAR_ERR }, "BEL is refused");
  assertDeepEqual(parseReason("a\u007Fb", { required: false }), { ok: false, error: CHAR_ERR }, "DEL is refused");
  assertDeepEqual(
    parseReason("line1\nline2", { required: true }),
    { ok: true, reason: "line1\nline2" },
    "LF inside is ok",
  );
  assertDeepEqual(
    parseReason("col1\tcol2\r\nx", { required: true }),
    { ok: true, reason: "col1\tcol2\r\nx" },
    "tab and CRLF inside are ok",
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n7. Errors");
{
  const keys = Object.keys(PANTRY_ERROR_MESSAGES).sort();
  const codes = [...PANTRY_ERROR_CODES].sort();
  assertDeepEqual(keys, codes, "message keys equal PANTRY_ERROR_CODES");
  assertEqual(PANTRY_ERROR_CODES.length, 13, "13 error codes");
  assertEqual(new Set(PANTRY_ERROR_CODES).size, 13, "error codes are unique");
  assertEqual(PANTRY_ERROR_MESSAGES.pantry_taken, "Someone just booked the pantry.", "pantry_taken message");
  assertEqual(PANTRY_ERROR_MESSAGES.booking_disabled, "Pantry booking was just disabled.", "booking_disabled message");
  assertEqual(PANTRY_ERROR_MESSAGES.already_ended, "This booking has already ended.", "already_ended message");
  assertEqual(PANTRY_ERROR_MESSAGES.already_disabled, "Booking is already disabled.", "already_disabled message");
  assertEqual(PANTRY_ERROR_MESSAGES.already_enabled, "Booking is already enabled.", "already_enabled message");
  assertEqual(
    PANTRY_ERROR_MESSAGES.occupied,
    "The pantry is currently occupied. Please check again later.",
    "occupied message",
  );
  const state = "The pantry status just changed. Please refresh and try again.";
  assertEqual(PANTRY_ERROR_MESSAGES.state_changed, state, "state_changed message");
  const all = Object.values(PANTRY_ERROR_MESSAGES);
  assert(all.every((m) => m.endsWith(".")), "every message ends with a full stop");
  assert(all.every((m) => !m.includes("—") && !m.includes("–")), "no message contains an em or en dash");
  assert(all.every((m) => m.length > 0 && m[0] === m[0].toUpperCase()), "every message starts with a capital");
  assertEqual(pantryErrorMessage("occupied"), "The pantry is currently occupied. Please check again later.", "pantryErrorMessage(known)");
  assertEqual(pantryErrorMessage("nope"), state, "pantryErrorMessage(unknown) gives state_changed");
  assertEqual(pantryErrorMessage("__proto__"), state, "pantryErrorMessage('__proto__') gives state_changed");
  assertEqual(pantryErrorMessage(undefined), state, "pantryErrorMessage(undefined) gives state_changed");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n8. Explainers");
{
  const on = { bookingEnabled: true };
  const off = { bookingEnabled: false };

  // Book: 6 branches + ordering
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: false, settings: on, activeStudentId: null }),
    "inactive_roster",
    "book: inactive roster",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: on, activeStudentId: 7 }),
    "already_holding",
    "book: own active booking is already_holding",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: on, activeStudentId: 8 }),
    "occupied",
    "book: another active booking is occupied",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: null, activeStudentId: null }),
    "settings_missing",
    "book: missing settings",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: off, activeStudentId: null }),
    "booking_disabled",
    "book: disabled",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: on, activeStudentId: null }),
    "state_changed",
    "book: nothing explains it gives state_changed",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: false, settings: on, activeStudentId: 8 }),
    "inactive_roster",
    "book order: inactive roster beats an active booking",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: off, activeStudentId: 8 }),
    "occupied",
    "book order: occupied beats disabled",
  );
  assertEqual(
    explainBookRefusal({ studentId: 7, studentActive: true, settings: off, activeStudentId: 7 }),
    "already_holding",
    "book order: already_holding beats disabled",
  );

  // End: 4 branches
  assertEqual(explainEndRefusal({ studentId: 7, booking: null }), "not_found", "end: not found");
  assertEqual(
    explainEndRefusal({ studentId: 7, booking: { studentId: 8, status: "active" } }),
    "not_owner",
    "end: another student's booking",
  );
  assertEqual(
    explainEndRefusal({ studentId: 7, booking: { studentId: 7, status: "ended" } }),
    "already_ended",
    "end: already ended",
  );
  assertEqual(
    explainEndRefusal({ studentId: 7, booking: { studentId: 7, status: "active" } }),
    "state_changed",
    "end: still active gives state_changed",
  );
  assertEqual(
    explainEndRefusal({ studentId: 7, booking: { studentId: 8, status: "ended" } }),
    "not_owner",
    "end order: not_owner beats already_ended",
  );

  // Close: 4 branches + ordering
  assertEqual(
    explainCloseRefusal({ actorActive: false, booking: { status: "active" } }),
    "inactive_account",
    "close: inactive actor",
  );
  assertEqual(explainCloseRefusal({ actorActive: true, booking: null }), "not_found", "close: not found");
  assertEqual(
    explainCloseRefusal({ actorActive: true, booking: { status: "ended" } }),
    "already_ended",
    "close: already ended",
  );
  assertEqual(
    explainCloseRefusal({ actorActive: true, booking: { status: "active" } }),
    "state_changed",
    "close: still active gives state_changed",
  );
  assertEqual(
    explainCloseRefusal({ actorActive: false, booking: { status: "ended" } }),
    "inactive_account",
    "close order: inactive actor beats already ended",
  );

  // Availability: 6 branches
  assertEqual(
    explainAvailabilityRefusal({ action: "disable", actorActive: false, settings: on }),
    "inactive_account",
    "availability: inactive actor",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "enable", actorActive: true, settings: null }),
    "settings_missing",
    "availability: missing settings",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "disable", actorActive: true, settings: off }),
    "already_disabled",
    "availability: disable when disabled",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "enable", actorActive: true, settings: on }),
    "already_enabled",
    "availability: enable when enabled",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "enable", actorActive: true, settings: off }),
    "state_changed",
    "availability: enable when disabled gives state_changed",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "disable", actorActive: true, settings: on }),
    "state_changed",
    "availability: disable when enabled gives state_changed",
  );
  assertEqual(
    explainAvailabilityRefusal({ action: "disable", actorActive: false, settings: null }),
    "inactive_account",
    "availability order: inactive actor beats missing settings",
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n9. Purity");
{
  const hasImportLine = (text: string) => text.split(/\r?\n/).some((line) => /^import\b/.test(line));
  const hasEmptyNewDate = (text: string) => /new\s+Date\s*\(\s*\)/.test(text);
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "lib", "pantry-rules.ts"), "utf8");
  assert(src.length > 0, "pantry-rules.ts was read");
  assert(!hasImportLine(src), "pantry-rules.ts has no import line");
  assert(!hasEmptyNewDate(src), "pantry-rules.ts never calls new Date() with no argument");
  assert(hasImportLine("import x from 'y';"), "negative sample: an import line is flagged");
  assert(hasEmptyNewDate("const t = new Date();"), "negative sample: new Date() is flagged");
  assert(!/[—–]/.test(src.replace(/\/\/ ─+/g, "")), "pantry-rules.ts has no em or en dash");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
