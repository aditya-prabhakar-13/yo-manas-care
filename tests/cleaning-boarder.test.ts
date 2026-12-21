/**
 * Unit tests for cleaning-boarder.ts (REQ-44, REQ-45, REQ-46, NFR-11)
 * Run: npx tsx tests/cleaning-boarder.test.ts
 *
 * Fixed instants only, never the real clock. Expected values are literals.
 * 2026-12-20 is a Sunday; IST = UTC + 5:30.
 */
import {
  CLEANING_PATH,
  CLEANING_FIELDS,
  PHONE_CHOICE,
  CLEANING_ERROR_CODES,
  CLEANING_ERROR_MESSAGES,
  cleaningErrorMessage,
  cleaningRedirect,
  parseRequestId,
  horizonWindow,
  validateSlotChoice,
  parseBookingForm,
  formatIstDayMonth,
  formatIstDayLabel,
  formatSlotRange,
  formatPhone,
  bookableDays,
  eligibilityView,
  canBoarderCancel,
  explainBookingRefusal,
  conflictToError,
  explainApproval,
  historyDetail,
} from "../src/lib/cleaning-boarder";
import { DEFAULT_CLEANING_SCHEDULE, parseSlotParam } from "../src/lib/cleaning-rules";
import { PHONE_INVALID_MESSAGE } from "../src/lib/canteen-orders-shared";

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

const S = DEFAULT_CLEANING_SCHEDULE;
const D = (iso: string) => new Date(iso);
const EMPTY: ReadonlySet<number> = new Set<number>();

function formOf(entries: Record<string, unknown>): { get(name: string): unknown } {
  const m = new Map<string, unknown>(Object.entries(entries));
  return { get: (name: string) => (m.has(name) ? m.get(name) : null) };
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 0: Constants");
{
  assertEqual(CLEANING_PATH, "/cleaning", "CLEANING_PATH");
  assertDeepEqual(
    CLEANING_FIELDS,
    { slot: "slot", phoneChoice: "phoneChoice", phone: "phone", requestId: "requestId" },
    "CLEANING_FIELDS"
  );
  assertDeepEqual(PHONE_CHOICE, { saved: "saved", other: "other" }, "PHONE_CHOICE");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 1: Error messages");
{
  assertDeepEqual(
    [...CLEANING_ERROR_CODES],
    [
      "account_inactive",
      "slot_invalid",
      "slot_past",
      "slot_unavailable",
      "slot_taken",
      "room_has_booking",
      "not_eligible",
      "phone_missing",
      "phone_invalid",
      "cancel_failed",
      "approve_failed",
      "failed",
    ],
    "the closed set of codes"
  );
  for (const code of CLEANING_ERROR_CODES) {
    const msg = CLEANING_ERROR_MESSAGES[code];
    assert(typeof msg === "string" && msg.length > 0, `${code} has a message`);
    assert(!/[—–]/.test(msg), `${code} message has no dashes`);
    assert(/^[A-Z]/.test(msg), `${code} message starts uppercase`);
    assertEqual(cleaningErrorMessage(code), msg, `cleaningErrorMessage(${code})`);
  }
  assertEqual(
    cleaningErrorMessage("slot_taken"),
    "That slot was just booked by another room. Choose another slot.",
    "slot_taken message"
  );
  assertEqual(CLEANING_ERROR_MESSAGES.phone_invalid, PHONE_INVALID_MESSAGE, "phone_invalid reuses canteen");
  assertEqual(
    CLEANING_ERROR_MESSAGES.account_inactive,
    "Your account is not active. Please contact the hostel office.",
    "account_inactive message"
  );
  assertEqual(
    CLEANING_ERROR_MESSAGES.approve_failed,
    "This cleaning can no longer be approved. The page shows its current status.",
    "approve_failed message"
  );
  assertEqual(
    cleaningErrorMessage("approve_failed"),
    "This cleaning can no longer be approved. The page shows its current status.",
    "cleaningErrorMessage(approve_failed)"
  );
  assertEqual(cleaningErrorMessage("__proto__"), null, "__proto__ gives null");
  assertEqual(cleaningErrorMessage("toString"), null, "toString gives null");
  assertEqual(cleaningErrorMessage("constructor"), null, "constructor gives null");
  assertEqual(cleaningErrorMessage("SLOT_TAKEN"), null, "uppercase gives null");
  assertEqual(cleaningErrorMessage(123), null, "number gives null");
  assertEqual(cleaningErrorMessage(["slot_taken"]), null, "array gives null");
  assertEqual(cleaningErrorMessage(undefined), null, "undefined gives null");
  assertEqual(cleaningErrorMessage(""), null, "empty gives null");
  assertEqual(conflictToError("slot_taken"), "slot_taken", "conflict slot_taken");
  assertEqual(conflictToError("room_has_booking"), "room_has_booking", "conflict room_has_booking");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 2: Redirects");
{
  const outs = [
    cleaningRedirect({ booked: true }),
    cleaningRedirect({ cancelled: true }),
    cleaningRedirect({ error: "phone_invalid" }),
    cleaningRedirect({ error: "slot_taken", slot: D("2026-12-21T05:30:00.000Z") }),
    cleaningRedirect({ approved: true }),
    cleaningRedirect({ error: "approve_failed" }),
  ];
  assertEqual(outs[0], "/cleaning?booked=1", "booked");
  assertEqual(outs[1], "/cleaning?cancelled=1", "cancelled");
  assertEqual(outs[2], "/cleaning?error=phone_invalid", "error");
  assertEqual(
    outs[3],
    "/cleaning?error=slot_taken&slot=2026-12-21T05%3A30%3A00.000Z",
    "error with slot"
  );
  assertEqual(outs[4], "/cleaning?approved=1", "approved");
  assertEqual(outs[5], "/cleaning?error=approve_failed", "approve_failed");
  for (const o of outs) assert(!/\d{10}/.test(o), `no 10-digit number in ${o}`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 3: parseRequestId");
{
  assertEqual(parseRequestId("7"), 7, '"7" gives 7');
  assertEqual(parseRequestId("2147483647"), 2147483647, "int4 max");
  assertEqual(parseRequestId("2147483648"), null, "int4 max + 1");
  for (const v of ["0", "-1", "1.5", "7a", " 7", "99999999999", "", 7, null, undefined]) {
    assertEqual(parseRequestId(v), null, `${JSON.stringify(v)} gives null`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 4: horizonWindow");
{
  const a = horizonWindow(D("2026-12-31T18:29:59.999Z"), S);
  assertEqual(a.from.toISOString(), "2026-12-30T18:30:00.000Z", "from at 23:59 IST 31 Dec");
  assertEqual(a.to.toISOString(), "2027-01-02T18:30:00.000Z", "to at 23:59 IST 31 Dec");
  const b = horizonWindow(D("2026-12-31T18:30:00.000Z"), S);
  assertEqual(b.from.toISOString(), "2026-12-31T18:30:00.000Z", "rolls at IST midnight (from)");
  assertEqual(b.to.toISOString(), "2027-01-03T18:30:00.000Z", "rolls at IST midnight (to)");
  const c = horizonWindow(D("2026-12-20T04:00:00.000Z"), { ...S, horizonDays: 0 });
  assertEqual(c.to.toISOString(), "2026-12-20T18:30:00.000Z", "horizonDays 0 ends tonight");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 5: validateSlotChoice");
{
  const now = D("2026-12-20T04:00:00.000Z");
  assertEqual(validateSlotChoice(D("2026-12-20T05:30:00.000Z"), now, S), null, "11:00 IST today ok");
  assertEqual(
    validateSlotChoice(D("2026-12-22T11:30:00.000Z"), now, S),
    null,
    "last slot on the last horizon day ok"
  );
  assertEqual(
    validateSlotChoice(D("2026-12-20T05:35:00.000Z"), now, S),
    "slot_invalid",
    "not a generated start"
  );
  assertEqual(
    validateSlotChoice(D("2026-12-20T12:00:00.000Z"), now, S),
    "slot_invalid",
    "17:30 IST is not a slot start"
  );
  assertEqual(
    validateSlotChoice(D("2026-12-23T05:30:00.000Z"), now, S),
    "slot_invalid",
    "day 4 is outside the horizon"
  );
  assertEqual(
    validateSlotChoice(D("2026-12-19T05:30:00.000Z"), now, S),
    "slot_invalid",
    "yesterday is outside the horizon"
  );
  const at = D("2026-12-20T05:30:00.000Z");
  assertEqual(validateSlotChoice(D("2026-12-20T05:30:00.000Z"), at, S), "slot_past", "slot at now is past");
  assertEqual(validateSlotChoice(D("2026-12-20T05:50:00.000Z"), at, S), null, "next slot ok");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 6: parseBookingForm");
{
  const slot = "2026-12-20T05:30:00.000Z";
  const saved = "9123456789";

  const r1 = parseBookingForm(formOf({ slot, phone: "9876543210" }), saved);
  assertDeepEqual(
    r1,
    { ok: true, slotStart: D(slot), phone: "9123456789", phoneIsNew: false },
    "saved phone + no choice uses the saved phone, ignoring a posted phone"
  );

  const r1b = parseBookingForm(formOf({ slot, phoneChoice: "saved", phone: "9876543210" }), saved);
  assertDeepEqual(
    r1b,
    { ok: true, slotStart: D(slot), phone: "9123456789", phoneIsNew: false },
    "choice saved uses the server value"
  );

  const r2 = parseBookingForm(formOf({ slot, phoneChoice: "other", phone: "+91 98765 43210" }), saved);
  assertDeepEqual(
    r2,
    { ok: true, slotStart: D(slot), phone: "9876543210", phoneIsNew: true },
    "choice other normalizes the typed phone"
  );

  const r2b = parseBookingForm(formOf({ slot, phoneChoice: "other", phone: "91234 56789" }), saved);
  assertDeepEqual(
    r2b,
    { ok: true, slotStart: D(slot), phone: "9123456789", phoneIsNew: false },
    "typing the saved number again is not new"
  );

  assertDeepEqual(
    parseBookingForm(formOf({ slot, phone: "   " }), null),
    { ok: false, error: "phone_missing" },
    "no saved phone + blank gives phone_missing"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot }), null),
    { ok: false, error: "phone_missing" },
    "no saved phone + missing field gives phone_missing"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot, phone: 9876543210 }), null),
    { ok: false, error: "phone_missing" },
    "non-string phone gives phone_missing"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot, phone: "12345" }), null),
    { ok: false, error: "phone_invalid" },
    "12345 gives phone_invalid"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot, phoneChoice: "other", phone: "" }), saved),
    { ok: false, error: "phone_missing" },
    "choice other + blank gives phone_missing"
  );
  const r3 = parseBookingForm(formOf({ slot, phone: "9876543210" }), null);
  assertDeepEqual(
    r3,
    { ok: true, slotStart: D(slot), phone: "9876543210", phoneIsNew: true },
    "first booking saves a new phone"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot, phoneChoice: "saved" }), null),
    { ok: false, error: "phone_missing" },
    "client-posted choice saved with no server phone still requires a typed phone"
  );
  assertDeepEqual(
    parseBookingForm(formOf({ slot, phoneChoice: "saved", phone: "12345" }), null),
    { ok: false, error: "phone_invalid" },
    "client-posted choice saved with no server phone validates the typed phone"
  );
  for (const bad of [undefined, "2026-12-20T05:30:00Z", "2026-12-20 05:30", "", 123]) {
    const f = bad === undefined ? formOf({ phone: "9876543210" }) : formOf({ slot: bad, phone: "9876543210" });
    assertDeepEqual(parseBookingForm(f, saved), { ok: false, error: "slot_invalid" }, `slot ${JSON.stringify(bad)} gives slot_invalid`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 7: Labels");
{
  const today = "2026-12-20";
  assertEqual(formatIstDayMonth("2027-01-02"), "2 Jan", "2 Jan");
  assertEqual(formatIstDayMonth("2026-12-20"), "20 Dec", "20 Dec");
  assertEqual(formatIstDayLabel("2026-12-20", today), "Today, Sun 20 Dec", "today");
  assertEqual(formatIstDayLabel("2026-12-21", today), "Tomorrow, Mon 21 Dec", "tomorrow");
  assertEqual(formatIstDayLabel("2026-12-22", today), "Tue 22 Dec", "day after");
  assertEqual(formatIstDayLabel("2027-01-01", "2026-12-31"), "Tomorrow, Fri 1 Jan", "year rollover");
  assertEqual(formatSlotRange(D("2026-12-20T05:30:00.000Z")), "11:00 AM to 11:20 AM", "first slot range");
  assertEqual(formatSlotRange(D("2026-12-20T11:30:00.000Z")), "5:00 PM to 5:20 PM", "last slot range");
  assertEqual(formatSlotRange(D("2026-12-20T06:30:00.000Z")), "12:00 PM to 12:20 PM", "noon slot range");
  assertEqual(formatPhone("9876543210"), "98765 43210", "formatPhone");
  for (const s of [
    formatIstDayLabel("2026-12-20", today),
    formatSlotRange(D("2026-12-20T05:30:00.000Z")),
  ]) {
    assert(!/[—–→]/.test(s), `no dash or arrow in "${s}"`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 8: bookableDays");
{
  const now = D("2026-12-20T05:40:00.000Z"); // 11:10 IST
  const base = { now, schedule: S, disabled: EMPTY, held: EMPTY, eligible: null };
  const all = bookableDays(base);
  assertDeepEqual(
    all.map((d) => d.date),
    ["2026-12-20", "2026-12-21", "2026-12-22"],
    "three days"
  );
  assertDeepEqual(
    all.map((d) => d.label),
    ["Today, Sun 20 Dec", "Tomorrow, Mon 21 Dec", "Tue 22 Dec"],
    "day labels"
  );
  assertEqual(all[0].slots.length, 18, "today drops the past 11:00 slot");
  assertEqual(all[0].slots[0].iso, "2026-12-20T05:50:00.000Z", "today starts at 11:20");
  assertEqual(all[0].slots[0].label, "11:20 AM", "first label 11:20 AM");
  assert(!all[0].slots.some((s) => s.iso === "2026-12-20T05:30:00.000Z"), "11:00 absent today");
  assertEqual(all[1].slots.length, 19, "tomorrow has 19 slots");
  assertEqual(all[1].slots[18].label, "5:00 PM", "last label 5:00 PM");

  const dis = D("2026-12-21T05:30:00.000Z").getTime();
  const hel = D("2026-12-21T06:30:00.000Z").getTime();
  const blocked = bookableDays({ ...base, disabled: new Set([dis]), held: new Set([hel]) });
  assertEqual(blocked[1].slots.length, 17, "disabled and held slots removed tomorrow");
  assert(
    !blocked[1].slots.some((s) => s.iso === "2026-12-21T05:30:00.000Z"),
    "disabled instant absent"
  );
  assert(!blocked[1].slots.some((s) => s.iso === "2026-12-21T06:30:00.000Z"), "held instant absent");

  const fromThe22nd = bookableDays({ ...base, eligible: "2026-12-22" });
  assertDeepEqual(fromThe22nd.map((d) => d.date), ["2026-12-22"], "eligible 22 Dec leaves only the 22nd");
  assertDeepEqual(bookableDays({ ...base, eligible: "2027-01-02" }), [], "eligible 2 Jan gives []");

  const noMonday = bookableDays({ ...base, schedule: { ...S, workingDaysMask: 127 & ~(1 << 1) } });
  assertDeepEqual(noMonday.map((d) => d.date), ["2026-12-20", "2026-12-22"], "no Monday drops the 21st");

  const late = bookableDays({ ...base, now: D("2026-12-20T11:30:00.000Z") });
  assertDeepEqual(late.map((d) => d.date), ["2026-12-21", "2026-12-22"], "today with no slots left is dropped");

  let roundTrips = true;
  for (const day of all) {
    for (const s of day.slots) {
      const p = parseSlotParam(s.iso);
      if (p === null || p.toISOString() !== s.iso) roundTrips = false;
    }
  }
  assert(roundTrips, "every iso round-trips through parseSlotParam");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 9: eligibilityView");
{
  const today = "2026-12-20";
  const now = { eligibleNow: true, text: "Eligible now" };
  assertDeepEqual(eligibilityView(null, today), now, "null is eligible now");
  assertDeepEqual(eligibilityView("2026-12-20", today), now, "today is eligible now");
  assertDeepEqual(eligibilityView("2026-12-01", today), now, "past date is eligible now");
  assertDeepEqual(
    eligibilityView("2027-01-02", today),
    { eligibleNow: false, text: "Eligible from 2 Jan" },
    "future date"
  );
  const busy = { eligibleNow: false, text: "In progress" };
  assertDeepEqual(eligibilityView(null, today, true), busy, "open request shows In progress");
  assertDeepEqual(eligibilityView("2026-12-01", today, true), busy, "open request wins over a past eligible date");
  assertDeepEqual(eligibilityView(null, today, false), now, "no open request keeps Eligible now");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 10: canBoarderCancel");
{
  const start = D("2026-12-21T05:30:00.000Z");
  assertEqual(canBoarderCancel("booked", start, D("2026-12-21T05:29:59.999Z")), true, "booked 1 ms before start");
  assertEqual(canBoarderCancel("booked", start, start), false, "booked at start");
  assertEqual(canBoarderCancel("booked", start, D("2026-12-21T06:00:00.000Z")), false, "booked after start");
  const before = D("2026-12-20T04:00:00.000Z");
  for (const st of ["active", "pending_approval", "completed", "expired", "cancelled_by_boarder", "nope"]) {
    assertEqual(canBoarderCancel(st, start, before), false, `${st} before start is false`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 11: explainBookingRefusal");
{
  const clean = {
    studentActive: true,
    now: D("2026-12-20T04:00:00.000Z"),
    slotStart: D("2026-12-21T05:30:00.000Z"),
    horizonEnd: D("2026-12-22T18:30:00.000Z"),
    slotDisabled: false,
    slotHeld: false,
    roomHasOpenRequest: false,
    eligible: null as string | null,
  };
  assertEqual(
    explainBookingRefusal({ ...clean, studentActive: false, slotStart: D("2026-12-19T05:30:00.000Z") }),
    "account_inactive",
    "inactive beats a past slot"
  );
  assertEqual(
    explainBookingRefusal({ ...clean, slotStart: clean.now, roomHasOpenRequest: true }),
    "slot_past",
    "past slot (at now) beats room_has_booking"
  );
  assertEqual(
    explainBookingRefusal({ ...clean, slotStart: clean.horizonEnd, roomHasOpenRequest: true }),
    "slot_invalid",
    "slot at horizon end gives slot_invalid"
  );
  assertEqual(
    explainBookingRefusal({ ...clean, slotHeld: true, roomHasOpenRequest: true, eligible: "2027-01-02" }),
    "room_has_booking",
    "held slot in a room with an open request gives room_has_booking"
  );
  assertEqual(
    explainBookingRefusal({ ...clean, eligible: "2026-12-22", slotDisabled: true, slotHeld: true }),
    "not_eligible",
    "pre-eligibility beats disabled and held"
  );
  assertEqual(
    explainBookingRefusal({ ...clean, eligible: "2026-12-21", slotDisabled: true, slotHeld: true }),
    "slot_unavailable",
    "disabled beats held (eligible on the slot date)"
  );
  assertEqual(explainBookingRefusal({ ...clean, slotHeld: true }), "slot_taken", "held gives slot_taken");
  assertEqual(explainBookingRefusal(clean), "slot_unavailable", "clean snapshot gives slot_unavailable");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 12: historyDetail");
{
  assertEqual(historyDetail("denied_by_cleaner", null), "Declined by the cleaner", "denied without reason");
  assertEqual(
    historyDetail("denied_by_cleaner", "Room locked"),
    "Declined by the cleaner. Reason: Room locked",
    "denied with reason"
  );
  assertEqual(historyDetail("cancelled_by_boarder", "x"), "Cancelled by your room", "boarder cancel ignores reason");
  assertEqual(historyDetail("cancelled_by_smc", null), "Cancelled by SMC", "smc cancel");
  assertEqual(historyDetail("expired", null), "Not cleaned before the day ended", "expired");
  assertEqual(historyDetail("booked", null), null, "booked gives null");
  assertEqual(historyDetail("completed", "x"), null, "completed gives null");
  for (const st of ["denied_by_cleaner", "cancelled_by_boarder", "cancelled_by_smc", "expired"]) {
    const t = historyDetail(st, "r") ?? "";
    assert(!/[—–→]/.test(t), `${st} detail has no dash or arrow`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Test 13: explainApproval");
{
  assertEqual(explainApproval("completed"), "approved", "already completed gives approved");
  assertEqual(explainApproval("pending_approval"), "approve_failed", "pending_approval gives approve_failed");
  assertEqual(explainApproval("cancelled_by_smc"), "approve_failed", "cancelled_by_smc gives approve_failed");
  assertEqual(explainApproval(null), "approve_failed", "not their room (null) gives approve_failed");
  assertEqual(explainApproval("active"), "approve_failed", "active gives approve_failed");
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
