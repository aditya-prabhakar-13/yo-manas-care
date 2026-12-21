/**
 * Unit tests for cleaning-rules.ts (REQ-41, NFR-13)
 * Run: npx tsx tests/cleaning-rules.test.ts
 *
 * Fixed instants only: every expected value is a literal, never computed with
 * the function under test.
 */
import {
  SLOT_MINUTES,
  COOLDOWN_DAYS,
  IST_OFFSET_MINUTES,
  CLEANING_STATUSES,
  CLEANING_ACTORS,
  OPEN_STATUSES,
  SLOT_RELEASING_STATUSES,
  TERMINAL_STATUSES,
  DEFAULT_CLEANING_SCHEDULE,
  isCleaningStatus,
  isValidSchedule,
  resolveCleaningSchedule,
  istDateOf,
  isIstDateString,
  addDaysIST,
  istInstant,
  istWeekday,
  isWorkingDay,
  formatIstTime,
  generateSlots,
  horizonDates,
  isGeneratedSlot,
  parseSlotParam,
  dayEndInstant,
  expiresAtFor,
  isBookableSlot,
  roomKey,
  eligibleDate,
  isEligibleOn,
  canTransition,
  allowedFromStates,
  isDelayed,
  displayStatus,
  STUDENT_NOTIFICATION_KINDS,
  CLEANER_NOTIFICATION_KINDS,
  CLEANING_NOTE_MAX,
  isStudentNotificationKind,
  isCleanerNotificationKind,
  notificationsFor,
  type CleaningActor,
  type CleaningStatus,
  type CleaningSchedule,
} from "../src/lib/cleaning-rules";
import { formatISTDate } from "../src/lib/date-utils";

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

const D = (iso: string) => new Date(iso);
const DEF: CleaningSchedule = { firstSlotMinute: 660, dayEndMinute: 1050, workingDaysMask: 127, horizonDays: 2 };
const MON_FRI: CleaningSchedule = { ...DEF, workingDaysMask: 62 };

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 0. Constants ────────────────────────────────────────────────");
assertEqual(SLOT_MINUTES, 20, "SLOT_MINUTES is 20");
assertEqual(COOLDOWN_DAYS, 14, "COOLDOWN_DAYS is 14");
assertEqual(IST_OFFSET_MINUTES, 330, "IST_OFFSET_MINUTES is 330");
assertDeepEqual(DEFAULT_CLEANING_SCHEDULE, DEF, "DEFAULT_CLEANING_SCHEDULE is {660,1050,127,2}");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 1. IST calendar ─────────────────────────────────────────────");
assertEqual(istDateOf(D("2026-12-20T18:29:59.999Z")), "2026-12-20", "18:29:59.999Z is still 20 Dec IST");
assertEqual(istDateOf(D("2026-12-20T18:30:00.000Z")), "2026-12-21", "18:30:00.000Z is 21 Dec IST (IST midnight)");

{
  let checked = 0;
  let mismatches = 0;
  const startMs = Date.UTC(2026, 11, 30);
  const endMs = Date.UTC(2027, 0, 2);
  for (let ms = startMs; ms < endMs; ms += 15 * 60_000) {
    const x = new Date(ms);
    checked++;
    if (istDateOf(x) !== formatISTDate(x)) mismatches++;
  }
  assert(checked === 288 && mismatches === 0, `istDateOf matches formatISTDate across year rollover (${checked} instants, ${mismatches} mismatches)`);
}

assertEqual(addDaysIST("2026-12-31", 1), "2027-01-01", "31 Dec + 1 = 1 Jan (year rollover)");
assertEqual(addDaysIST("2026-12-31", 2), "2027-01-02", "31 Dec + 2 = 2 Jan");
assertEqual(addDaysIST("2028-02-28", 1), "2028-02-29", "2028 leap day");
assertEqual(addDaysIST("2027-02-28", 1), "2027-03-01", "2027 is not a leap year");
assertEqual(addDaysIST("2026-03-01", -1), "2026-02-28", "negative days cross month back");
assertEqual(istInstant("2026-12-21", 660).toISOString(), "2026-12-21T05:30:00.000Z", "11:00 IST on 21 Dec = 05:30Z");
assertEqual(istWeekday("2026-12-20"), 0, "20 Dec 2026 is Sunday (0)");
assertEqual(istWeekday("2026-12-26"), 6, "26 Dec 2026 is Saturday (6)");
assertEqual(isWorkingDay("2026-12-20", 62), false, "Sunday is not a working day under Mon-Fri mask");
assertEqual(isWorkingDay("2026-12-21", 62), true, "Monday is a working day under Mon-Fri mask");
assertEqual(isIstDateString("2026-02-30"), false, "2026-02-30 is not a real date");
assertEqual(isIstDateString("2026-1-01"), false, "unpadded month rejected");
assertEqual(isIstDateString(""), false, "empty string rejected");
assertEqual(isIstDateString(5), false, "number rejected");
assertEqual(isIstDateString("2026-12-21"), true, "2026-12-21 accepted");
assertEqual(formatIstTime(D("2026-12-21T11:30:00.000Z")), "5:00 PM", "11:30Z = 5:00 PM IST");
assertEqual(formatIstTime(D("2026-12-21T05:30:00.000Z")), "11:00 AM", "05:30Z = 11:00 AM IST");
assertEqual(formatIstTime(D("2026-12-21T06:30:00.000Z")), "12:00 PM", "06:30Z = 12:00 PM IST (noon)");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 2. Schedule ─────────────────────────────────────────────────");
assertDeepEqual(resolveCleaningSchedule(null), DEF, "null gives defaults");
assertDeepEqual(resolveCleaningSchedule(undefined), DEF, "undefined gives defaults");
assertDeepEqual(
  resolveCleaningSchedule({ firstSlotMinute: 600 }),
  { firstSlotMinute: 600, dayEndMinute: 1050, workingDaysMask: 127, horizonDays: 2 },
  "partial row merges over defaults"
);
assertDeepEqual(resolveCleaningSchedule({ horizonDays: 20 }), DEF, "horizonDays 20 is invalid, gives defaults");
assertDeepEqual(
  resolveCleaningSchedule({ firstSlotMinute: 1031, dayEndMinute: 1050 }),
  DEF,
  "window shorter than one slot gives defaults"
);
assertDeepEqual(resolveCleaningSchedule({ workingDaysMask: 0 }), DEF, "mask 0 gives defaults");
assertDeepEqual(resolveCleaningSchedule({ firstSlotMinute: 660.5 }), DEF, "non-integer minute gives defaults");
assertEqual(
  isValidSchedule({ firstSlotMinute: 1030, dayEndMinute: 1050, workingDaysMask: 1, horizonDays: 0 }),
  true,
  "lower edges valid"
);
assertEqual(
  isValidSchedule({ firstSlotMinute: 0, dayEndMinute: 1440, workingDaysMask: 127, horizonDays: 13 }),
  true,
  "upper edges valid"
);
assertEqual(
  isValidSchedule({ firstSlotMinute: 0, dayEndMinute: 1441, workingDaysMask: 127, horizonDays: 2 }),
  false,
  "dayEnd past midnight invalid"
);
assertEqual(
  isValidSchedule({ firstSlotMinute: -1, dayEndMinute: 1050, workingDaysMask: 127, horizonDays: 2 }),
  false,
  "negative first slot invalid"
);
assertEqual(
  isValidSchedule({ firstSlotMinute: 660, dayEndMinute: 1050, workingDaysMask: 128, horizonDays: 2 }),
  false,
  "mask 128 invalid"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 3. Slots ────────────────────────────────────────────────────");
{
  const slots = generateSlots("2026-12-21", DEF);
  assertEqual(slots.length, 19, "defaults give 19 slots");
  assertEqual(slots[0].start.toISOString(), "2026-12-21T05:30:00.000Z", "first slot starts 11:00 IST");
  assertEqual(slots[18].start.toISOString(), "2026-12-21T11:30:00.000Z", "last slot starts 5:00 PM IST");
  assertEqual(slots[18].end.toISOString(), "2026-12-21T11:50:00.000Z", "last slot ends 5:20 PM IST");
  assert(slots.every((x) => x.end.getTime() - x.start.getTime() === 1_200_000), "every slot is 20 minutes");
  assert(
    slots.every((x, i) => i === 0 || x.start.getTime() > slots[i - 1].start.getTime()),
    "slot starts strictly ascending"
  );
}
assertEqual(generateSlots("2026-12-21", { ...DEF, firstSlotMinute: 1030, dayEndMinute: 1050 }).length, 1, "first = dayEnd - 20 gives 1 slot");
assertEqual(generateSlots("2026-12-21", { ...DEF, firstSlotMinute: 660, dayEndMinute: 700 }).length, 2, "40-minute window rounds down to 2 slots");
assertDeepEqual(generateSlots("2026-12-20", MON_FRI), [], "Sunday under Mon-Fri gives []");
assertEqual(generateSlots("2026-12-21", MON_FRI).length, 19, "Monday under Mon-Fri gives 19");
assertDeepEqual(generateSlots("2026-12-26", MON_FRI), [], "Saturday under Mon-Fri gives []");
assertEqual(isGeneratedSlot(D("2026-12-21T05:30:00.000Z"), DEF), true, "05:30Z on 21 Dec is a slot");
assertEqual(isGeneratedSlot(D("2026-12-21T05:31:00.000Z"), DEF), false, "05:31Z is not a slot");
assertEqual(isGeneratedSlot(D("2026-12-21T05:30:00.001Z"), DEF), false, "sub-minute offset is not a slot");
assertEqual(isGeneratedSlot(D("2026-12-21T11:50:00.000Z"), DEF), false, "5:20 PM IST start is not a slot");
assertEqual(isGeneratedSlot(D("2026-12-20T05:30:00.000Z"), MON_FRI), false, "Sunday slot under Mon-Fri is not a slot");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 4. Horizon ──────────────────────────────────────────────────");
assertDeepEqual(
  horizonDates(D("2026-12-20T18:29:59.999Z"), DEF),
  ["2026-12-20", "2026-12-21", "2026-12-22"],
  "1 ms before IST midnight: today is 20 Dec"
);
assertDeepEqual(
  horizonDates(D("2026-12-20T18:30:00.000Z"), DEF),
  ["2026-12-21", "2026-12-22", "2026-12-23"],
  "at IST midnight: today is 21 Dec"
);
assertDeepEqual(
  horizonDates(D("2026-12-31T06:00:00.000Z"), DEF),
  ["2026-12-31", "2027-01-01", "2027-01-02"],
  "horizon crosses year boundary"
);
assertDeepEqual(horizonDates(D("2026-12-21T06:00:00.000Z"), { ...DEF, horizonDays: 0 }), ["2026-12-21"], "horizonDays 0 gives one date");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 5. parseSlotParam ───────────────────────────────────────────");
assertEqual(parseSlotParam("2026-12-21T05:30:00.000Z")?.getTime(), Date.UTC(2026, 11, 21, 5, 30), "canonical ISO parses");
assertEqual(parseSlotParam("2026-12-21T05:30:00Z"), null, "missing millis rejected");
assertEqual(parseSlotParam("2026-12-21T05:30:00.000+05:30"), null, "offset form rejected");
assertEqual(parseSlotParam("2026-12-21T05:30:30.000Z"), null, "non-zero seconds rejected");
assertEqual(parseSlotParam("2026-02-30T05:30:00.000Z"), null, "impossible date rejected (no round trip)");
assertEqual(parseSlotParam(123), null, "number rejected");
assertEqual(parseSlotParam(""), null, "empty string rejected");
assertEqual(parseSlotParam(undefined), null, "undefined rejected");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 6. Expiry ───────────────────────────────────────────────────");
assertEqual(dayEndInstant("2026-12-21", DEF).toISOString(), "2026-12-21T12:00:00.000Z", "day end 5:30 PM IST = 12:00Z");
assertEqual(expiresAtFor(D("2026-12-21T05:30:00.000Z"), DEF).toISOString(), "2026-12-21T12:00:00.000Z", "slot expires at its day end");
assertEqual(
  dayEndInstant("2026-12-21", { ...DEF, dayEndMinute: 1440 }).toISOString(),
  "2026-12-21T18:30:00.000Z",
  "dayEnd 1440 = next IST midnight"
);
assert(
  expiresAtFor(D("2026-12-21T05:30:00.000Z"), DEF).toISOString() !== "2026-12-22T12:00:00.000Z",
  "expiry is not the next day's cutoff"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 7. isBookableSlot ───────────────────────────────────────────");
{
  const now = D("2026-12-21T05:00:00.000Z");
  const start = D("2026-12-21T05:30:00.000Z");
  const empty = new Set<number>();
  assertEqual(isBookableSlot({ start, now, schedule: DEF, disabled: empty, held: empty }), true, "future generated slot is bookable");
  assertEqual(
    isBookableSlot({ start, now, schedule: DEF, disabled: new Set([start.getTime()]), held: empty }),
    false,
    "disabled slot not bookable"
  );
  assertEqual(
    isBookableSlot({ start, now, schedule: DEF, disabled: empty, held: new Set([start.getTime()]) }),
    false,
    "held slot not bookable"
  );
  assertEqual(
    isBookableSlot({ start, now: D("2026-12-21T05:30:00.000Z"), schedule: DEF, disabled: empty, held: empty }),
    false,
    "slot starting now is not bookable (strictly after now)"
  );
  assertEqual(
    isBookableSlot({ start: D("2026-12-24T05:30:00.000Z"), now, schedule: DEF, disabled: empty, held: empty }),
    false,
    "slot outside horizon not bookable"
  );
  assertEqual(
    isBookableSlot({ start: D("2026-12-21T05:40:00.000Z"), now, schedule: DEF, disabled: empty, held: empty }),
    false,
    "non-generated start not bookable"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 8. Room key ─────────────────────────────────────────────────");
assertEqual(roomKey(" b ", "223a"), "B-223A", "trims spaces and uppercases");
assert(roomKey("B", "223") !== roomKey("C", "223"), "different blocks give different keys");
// SQL trim() strips spaces only, so a tab must survive to keep JS/SQL parity.
assertEqual(roomKey("\tB", "1"), "\tB-1", "tabs are not trimmed (SQL trim parity)");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 9. Eligibility ──────────────────────────────────────────────");
assertEqual(eligibleDate(D("2026-12-19T05:45:00.000Z")), "2027-01-02", "Done 11:15 IST 19 Dec gives 2 Jan");
assertEqual(eligibleDate(D("2026-12-19T18:20:00.000Z")), "2027-01-02", "Done 23:50 IST 19 Dec still gives 2 Jan");
assertEqual(eligibleDate(D("2026-12-19T18:40:00.000Z")), "2027-01-03", "Done 00:10 IST 20 Dec gives 3 Jan");
assertEqual(eligibleDate(null), null, "never cleaned gives null");
assertEqual(isEligibleOn("2027-01-01", "2027-01-02"), false, "day before eligible date is not eligible");
assertEqual(isEligibleOn("2027-01-02", "2027-01-02"), true, "eligible date itself is eligible");
assertEqual(isEligibleOn("2026-12-21", null), true, "null eligibility is always eligible");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 10. Transitions ─────────────────────────────────────────────");
const ALLOWED: [string, string, CleaningActor][] = [
  ["booked", "active", "cleaner"],
  ["booked", "cancelled_by_boarder", "boarder"],
  ["booked", "denied_by_cleaner", "cleaner"],
  ["active", "pending_approval", "cleaner"],
  ["booked", "expired", "system"],
  ["active", "expired", "system"],
  ["pending_approval", "completed", "boarder"],
  ["pending_approval", "completed", "smc"],
  ["pending_approval", "cancelled_by_smc", "smc"],
];
for (const [f, t, a] of ALLOWED) assertEqual(canTransition(f, t, a), true, `${f} > ${t} by ${a} allowed`);
{
  let count = 0;
  for (const f of CLEANING_STATUSES)
    for (const t of CLEANING_STATUSES) for (const a of CLEANING_ACTORS) if (canTransition(f, t, a)) count++;
  assertEqual(count, 9, "exactly 9 allowed (from, to, actor) triples");
}
assertEqual(canTransition("active", "cancelled_by_boarder", "boarder"), false, "boarder cannot cancel Active");
assertEqual(canTransition("active", "denied_by_cleaner", "cleaner"), false, "cleaner cannot deny Active");
assertEqual(canTransition("booked", "active", "boarder"), false, "boarder cannot activate");
assertEqual(canTransition("pending_approval", "completed", "cleaner"), false, "cleaner cannot approve own work");
assertEqual(canTransition("booked", "expired", "cleaner"), false, "cleaner cannot expire");
assertEqual(canTransition("booked", "completed", "smc"), false, "SMC cannot complete a booked request");
{
  let any = false;
  for (const t of CLEANING_STATUSES) for (const a of CLEANING_ACTORS) if (canTransition("completed", t, a)) any = true;
  assertEqual(any, false, "completed is terminal for every actor");
}
assertEqual(canTransition("__proto__", "x", "system"), false, "__proto__ key rejected");
assertEqual(canTransition("constructor", "x", "boarder"), false, "constructor key rejected");
assertEqual(canTransition("toString", "x", "smc"), false, "toString key rejected");
assertEqual(canTransition("active", "done", "cleaner"), false, "unknown status 'done' rejected");
assertDeepEqual(allowedFromStates("expired", "system"), ["booked", "active"], "system expires booked and active");
assertDeepEqual(allowedFromStates("completed", "boarder"), ["pending_approval"], "boarder completes from pending_approval");
assertDeepEqual(allowedFromStates("completed", "smc"), ["pending_approval"], "SMC completes from pending_approval");
assertDeepEqual(allowedFromStates("pending_approval", "cleaner"), ["active"], "cleaner marks Done from active");
assertDeepEqual(allowedFromStates("active", "boarder"), [], "boarder cannot activate from anything");
// Any-cleaner decision (2026-12-20): no cleaner-identity argument exists.
assertEqual(canTransition("active", "pending_approval", "cleaner"), true, "any cleaner may mark Done");
assertEqual(canTransition.length, 3, "canTransition takes no cleaner-identity argument");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 11. Status sets ─────────────────────────────────────────────");
assert(!OPEN_STATUSES.some((s) => SLOT_RELEASING_STATUSES.includes(s)), "OPEN and SLOT_RELEASING are disjoint");
assert(OPEN_STATUSES.every(isCleaningStatus), "OPEN_STATUSES subset of CLEANING_STATUSES");
assert(SLOT_RELEASING_STATUSES.every(isCleaningStatus), "SLOT_RELEASING_STATUSES subset of CLEANING_STATUSES");
{
  const union = new Set<string>([...TERMINAL_STATUSES, ...OPEN_STATUSES]);
  assert(union.size === 8 && CLEANING_STATUSES.every((s) => union.has(s)), "TERMINAL union OPEN equals all 8 statuses");
  assert(!TERMINAL_STATUSES.some((s) => OPEN_STATUSES.includes(s)), "TERMINAL and OPEN are disjoint");
}
assertEqual(isCleaningStatus("done"), false, "isCleaningStatus rejects unknown");
assertEqual(isCleaningStatus(null), false, "isCleaningStatus rejects null");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 12. Derived ─────────────────────────────────────────────────");
{
  const t = D("2026-12-21T05:30:00.000Z");
  const before = D("2026-12-21T05:29:59.999Z");
  const hourLater = D("2026-12-21T06:30:00.000Z");
  assertEqual(isDelayed("booked", t, t), true, "booked at slot start is Delayed (inclusive)");
  assertEqual(isDelayed("booked", t, before), false, "booked 1 ms before slot start is not Delayed");
  assertEqual(isDelayed("active", t, hourLater), false, "active is never Delayed");
  assertEqual(displayStatus("booked", t, before), "Booked", "booked before start shows Booked");
  assertEqual(displayStatus("booked", t, t), "Delayed", "booked at start shows Delayed");
  assertEqual(displayStatus("active", t, hourLater), "Active", "active shows Active");
  assertEqual(displayStatus("pending_approval", t, hourLater), "Awaiting approval", "pending_approval shows Awaiting approval");
  assertEqual(displayStatus("completed", t, hourLater), "Completed", "completed shows Completed");
  assertEqual(displayStatus("cancelled_by_boarder", t, hourLater), "Cancelled", "cancelled_by_boarder shows Cancelled");
  assertEqual(displayStatus("denied_by_cleaner", t, hourLater), "Cancelled", "denied_by_cleaner shows Cancelled");
  assertEqual(displayStatus("cancelled_by_smc", t, hourLater), "Cancelled", "cancelled_by_smc shows Cancelled");
  assertEqual(displayStatus("expired", t, hourLater), "Expired", "expired shows Expired");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 13. Notifications ───────────────────────────────────────────");
{
  type Row = [CleaningStatus | null, CleaningStatus, CleaningActor, string | null, string | null, boolean];
  const ROWS: Row[] = [
    [null, "booked", "boarder", "booking_created", "booking_created", true],
    ["booked", "active", "cleaner", null, null, false],
    ["booked", "cancelled_by_boarder", "boarder", "roommate_cancelled", "boarder_cancelled", true],
    ["booked", "denied_by_cleaner", "cleaner", "denied", null, false],
    ["active", "pending_approval", "cleaner", "marked_done", null, false],
    ["booked", "expired", "system", "expired", null, false],
    ["active", "expired", "system", "expired", null, false],
    ["pending_approval", "completed", "boarder", "completed", "approved", true],
    ["pending_approval", "completed", "smc", "smc_completed", "smc_completed", false],
    ["pending_approval", "cancelled_by_smc", "smc", "smc_cancelled", null, false],
  ];
  for (const [f, t, a, student, cleaner, excludeActor] of ROWS) {
    const n = notificationsFor(f, t, a);
    const label = `${f ?? "(create)"} > ${t} by ${a}`;
    assert(n !== null, `${label} notifies`);
    if (n !== null) {
      assertEqual(n.student, student, `${label}: student ${student}`);
      assertEqual(n.cleaner, cleaner, `${label}: cleaner ${cleaner}`);
      assertEqual(n.excludeActor, excludeActor, `${label}: excludeActor ${excludeActor}`);
    }
  }

  assertEqual(notificationsFor("completed", "booked", "boarder"), null, "completed > booked is null");
  assertEqual(notificationsFor("booked", "completed", "boarder"), null, "booked > completed is null");
  assertEqual(notificationsFor("pending_approval", "completed", "cleaner"), null, "cleaner approval is null");
  assertEqual(notificationsFor(null, "active", "cleaner"), null, "creation into active is null");
  assertEqual(notificationsFor(null, "booked", "cleaner"), null, "creation by a cleaner is null");
  assertEqual(notificationsFor(null, "booked", "smc"), null, "creation by SMC is null");
  assertEqual(notificationsFor("__proto__" as CleaningStatus, "booked", "boarder"), null, "__proto__ from is null");

  // Consistency sweep: notifies exactly when the transition is allowed.
  let mismatches = 0;
  let nonNull = 0;
  const froms: (CleaningStatus | null)[] = [null, ...CLEANING_STATUSES];
  for (const f of froms)
    for (const t of CLEANING_STATUSES)
      for (const a of CLEANING_ACTORS) {
        const allowed = f === null ? t === "booked" && a === "boarder" : canTransition(f, t, a);
        const n = notificationsFor(f, t, a);
        if ((n !== null) !== allowed) mismatches++;
        if (n !== null) nonNull++;
      }
  assertEqual(mismatches, 0, "notificationsFor is non-null exactly for allowed transitions and creation");
  assertEqual(nonNull, 10, "exactly 10 notifying entries (9 transitions + creation)");

  // No orphan kinds; no kind outside its list.
  const producedStudent = new Set<string>();
  const producedCleaner = new Set<string>();
  for (const f of froms)
    for (const t of CLEANING_STATUSES)
      for (const a of CLEANING_ACTORS) {
        const n = notificationsFor(f, t, a);
        if (n === null) continue;
        if (n.student !== null) producedStudent.add(n.student);
        if (n.cleaner !== null) producedCleaner.add(n.cleaner);
      }
  assertDeepEqual(
    [...STUDENT_NOTIFICATION_KINDS],
    ["booking_created", "denied", "roommate_cancelled", "marked_done", "completed", "smc_completed", "expired", "smc_cancelled"],
    "student kinds literal"
  );
  assertDeepEqual(
    [...CLEANER_NOTIFICATION_KINDS],
    ["booking_created", "boarder_cancelled", "approved", "smc_completed"],
    "cleaner kinds literal"
  );
  for (const k of STUDENT_NOTIFICATION_KINDS) assert(producedStudent.has(k), `student kind ${k} is produced`);
  for (const k of CLEANER_NOTIFICATION_KINDS) assert(producedCleaner.has(k), `cleaner kind ${k} is produced`);
  for (const k of producedStudent) assert(isStudentNotificationKind(k), `produced student kind ${k} is in the list`);
  for (const k of producedCleaner) assert(isCleanerNotificationKind(k), `produced cleaner kind ${k} is in the list`);

  assertEqual(isStudentNotificationKind("approved"), false, "approved is not a student kind");
  assertEqual(isCleanerNotificationKind("marked_done"), false, "marked_done is not a cleaner kind");
  assertEqual(isStudentNotificationKind(5), false, "number is not a kind");
  assertEqual(CLEANING_NOTE_MAX, 200, "CLEANING_NOTE_MAX is 200");

  // Returned objects are copies; mutating one must not change the table.
  const first = notificationsFor("booked", "active", "cleaner");
  if (first !== null) (first as { student: string | null }).student = "denied";
  assertEqual(notificationsFor("booked", "active", "cleaner")?.student, null, "returned entry is a copy");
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
