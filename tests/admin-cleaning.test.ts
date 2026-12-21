/**
 * Unit tests for admin-cleaning.ts (REQ-54, REQ-55, NFR-11)
 * Run: npx tsx tests/admin-cleaning.test.ts
 *
 * Fixed instants only, never the real clock. Expected values are literals.
 */
import {
  ADMIN_CLEANING_PATH,
  ADMIN_CLEANING_TABS,
  SCHEDULE_AUDIT_ACTION,
  SCHEDULE_AUDIT_TARGET,
  SCHEDULE_FIELDS,
  SCHEDULE_ERRORS,
  WEEKDAY_OPTIONS,
  parseTimeInput,
  minuteToTimeInput,
  formatMinute,
  parseScheduleForm,
  sameSchedule,
  describeSchedule,
  ADMIN_STATUS_LABELS,
  adminStatusLabel,
  ADMIN_BOOKINGS_PATH,
  ADMIN_STATUS_FILTERS,
  EMPTY_BOOKING_FILTERS,
  BOOKING_FILTER_FIELDS,
  normalizeRoomFilter,
  parseBookingFilters,
  adminBookingsHref,
  hasBookingFilters,
  slotOverview,
  CLEANING_AUDIT_ACTIONS,
  CLEANING_AUDIT_LABELS,
  ADMIN_AUDIT_PATH,
  parseAuditActionFilter,
  adminAuditHref,
  eventChangeLabel,
  eventActorLabel,
  type AdminBookingFilters,
} from "../src/lib/admin-cleaning";
import {
  DEFAULT_CLEANING_SCHEDULE,
  formatIstTime,
  istInstant,
  type CleaningSchedule,
} from "../src/lib/cleaning-rules";
import { CLEANER_AUDIT_ACTIONS } from "../src/lib/cleaner-accounts";
import { SMC_AUDIT_ACTIONS } from "../src/lib/cleaning-sql";
import { readFileSync } from "fs";
import path from "path";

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
  try {
    fn();
  } catch {
    assert(true, message);
    return;
  }
  assert(false, message);
}

const DASH = /[–—]/;
const ALL_DAYS = ["0", "1", "2", "3", "4", "5", "6"];

function scheduleError(input: {
  firstSlot: unknown;
  dayEnd: unknown;
  workingDays: unknown[];
  horizonDays: unknown;
}): string | null {
  const r = parseScheduleForm(input);
  return r.ok ? null : r.error;
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 1. Time ─────────────────────────────────────────────────────");
assertEqual(parseTimeInput("11:00"), 660, '"11:00" is 660');
assertEqual(parseTimeInput("00:00"), 0, '"00:00" is 0');
assertEqual(parseTimeInput("23:59"), 1439, '"23:59" is 1439');
assertEqual(parseTimeInput("17:30:00"), 1050, '"17:30:00" (seconds form) is 1050');
for (const bad of ["24:00", "7:5", "11:00:30", "11:60", "", " 11:00x", " 11:00", "11:00 "]) {
  assertEqual(parseTimeInput(bad), null, `negative: ${JSON.stringify(bad)} is null`);
}
assertEqual(parseTimeInput(660), null, "negative: a number is null");
assertEqual(parseTimeInput(null), null, "negative: null is null");
assertEqual(parseTimeInput(undefined), null, "negative: undefined is null");

assertEqual(minuteToTimeInput(660), "11:00", "660 gives 11:00");
assertEqual(minuteToTimeInput(1050), "17:30", "1050 gives 17:30");
assertEqual(minuteToTimeInput(0), "00:00", "0 gives 00:00");
assertEqual(minuteToTimeInput(1439), "23:59", "1439 gives 23:59");
assertEqual(minuteToTimeInput(1440), "23:59", "1440 clamps to 23:59");
assertThrows(() => minuteToTimeInput(-1), "negative: -1 throws");
assertThrows(() => minuteToTimeInput(1.5), "negative: 1.5 throws");

for (const m of [0, 660, 720, 1050, 1439]) {
  assertEqual(formatMinute(m), formatIstTime(istInstant("2026-12-21", m)), `formatMinute(${m}) matches formatIstTime`);
}
assertEqual(formatMinute(660), "11:00 AM", "660 is 11:00 AM");
assertEqual(formatMinute(1050), "5:30 PM", "1050 is 5:30 PM");
assertEqual(formatMinute(0), "12:00 AM", "0 is 12:00 AM");
assertEqual(formatMinute(720), "12:00 PM", "720 is 12:00 PM");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 2. parseScheduleForm ───────────────────────────────────────");
assertDeepEqual(
  parseScheduleForm({ firstSlot: "10:00", dayEnd: "17:00", workingDays: ["1", "2", "3", "4", "5"], horizonDays: "3" }),
  { ok: true, schedule: { firstSlotMinute: 600, dayEndMinute: 1020, workingDaysMask: 62, horizonDays: 3 } },
  "valid weekday schedule"
);
assertDeepEqual(
  parseScheduleForm({ firstSlot: "10:00", dayEnd: "17:00", workingDays: ["0", "0", "6"], horizonDays: "0" }),
  { ok: true, schedule: { firstSlotMinute: 600, dayEndMinute: 1020, workingDaysMask: 65, horizonDays: 0 } },
  "duplicate days are ignored (mask 65), horizon 0 is allowed"
);
assertEqual(
  scheduleError({ firstSlot: "25:00", dayEnd: "17:00", workingDays: ALL_DAYS, horizonDays: "2" }),
  "Enter a valid first slot time.",
  "bad first slot"
);
assertEqual(
  scheduleError({ firstSlot: "11:00", dayEnd: "x", workingDays: ALL_DAYS, horizonDays: "2" }),
  "Enter a valid day end time.",
  "bad day end"
);
assertEqual(
  scheduleError({ firstSlot: "25:00", dayEnd: "x", workingDays: [], horizonDays: "99" }),
  "Enter a valid first slot time.",
  "first failing rule wins (first slot before day end, days, horizon)"
);
assertEqual(
  scheduleError({ firstSlot: "11:00", dayEnd: "11:19", workingDays: ALL_DAYS, horizonDays: "2" }),
  "The day must end at least 20 minutes after the first slot starts.",
  "day end 19 minutes after the first slot is refused"
);
assertEqual(
  scheduleError({ firstSlot: "11:00", dayEnd: "10:00", workingDays: ALL_DAYS, horizonDays: "2" }),
  "The day must end at least 20 minutes after the first slot starts.",
  "day end before the first slot is refused"
);
const exact = parseScheduleForm({ firstSlot: "11:00", dayEnd: "11:20", workingDays: ALL_DAYS, horizonDays: "2" });
assert(exact.ok, "exactly 20 minutes is accepted");
if (exact.ok) assertEqual(describeSchedule(exact.schedule).slotsPerDay, 1, "exactly 20 minutes gives 1 slot");
for (const days of [[], ["7"], ["mon"], [1], ["1", "x"], ["-1"], [" 1"]] as unknown[][]) {
  assertEqual(
    scheduleError({ firstSlot: "11:00", dayEnd: "17:30", workingDays: days, horizonDays: "2" }),
    "Pick at least one working day.",
    `working days ${JSON.stringify(days)} refused`
  );
}
for (const h of ["14", "-1", "1.5", "", " 2", "2a", 2, null] as unknown[]) {
  assertEqual(
    scheduleError({ firstSlot: "11:00", dayEnd: "17:30", workingDays: ALL_DAYS, horizonDays: h }),
    "Booking horizon must be a whole number from 0 to 13 days.",
    `horizon ${JSON.stringify(h)} refused`
  );
}
assertDeepEqual(
  parseScheduleForm({ firstSlot: "11:00", dayEnd: "17:30", workingDays: ALL_DAYS, horizonDays: "13" }),
  { ok: true, schedule: { firstSlotMinute: 660, dayEndMinute: 1050, workingDaysMask: 127, horizonDays: 13 } },
  "horizon 13 is the top of the range"
);
assertDeepEqual(
  parseScheduleForm({
    firstSlot: minuteToTimeInput(660),
    dayEnd: minuteToTimeInput(1050),
    workingDays: ALL_DAYS,
    horizonDays: "2",
  }),
  { ok: true, schedule: DEFAULT_CLEANING_SCHEDULE },
  "defaults round-trip through the form"
);
assertDeepEqual(
  SCHEDULE_FIELDS,
  { firstSlot: "firstSlot", dayEnd: "dayEnd", workingDays: "workingDays", horizonDays: "horizonDays" },
  "schedule field names"
);
assertEqual(SCHEDULE_AUDIT_ACTION, "update_cleaning_schedule", "schedule audit action");
assertEqual(SCHEDULE_AUDIT_TARGET, "cleaning_settings", "schedule audit target");
assertDeepEqual(
  WEEKDAY_OPTIONS.map((d) => d.value),
  [1, 2, 3, 4, 5, 6, 0],
  "weekday options are Monday first with Sunday as bit 0"
);
assertDeepEqual(
  WEEKDAY_OPTIONS.map((d) => d.label),
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  "weekday option labels"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 3. describeSchedule & sameSchedule ─────────────────────────");
assertDeepEqual(
  describeSchedule(DEFAULT_CLEANING_SCHEDULE),
  {
    slotsPerDay: 19,
    firstSlot: "11:00 AM",
    lastSlot: "5:00 PM to 5:20 PM",
    dayEnd: "5:30 PM",
    days: "Every day",
    horizon: "Today plus 2 days",
  },
  "defaults summary"
);
const withMask = (mask: number): CleaningSchedule => ({ ...DEFAULT_CLEANING_SCHEDULE, workingDaysMask: mask });
const withHorizon = (h: number): CleaningSchedule => ({ ...DEFAULT_CLEANING_SCHEDULE, horizonDays: h });
assertEqual(describeSchedule(withMask(62)).days, "Mon, Tue, Wed, Thu, Fri", "mask 62 is weekdays");
assertEqual(describeSchedule(withMask(65)).days, "Sat, Sun", "mask 65 is Sat, Sun (Monday first order)");
assertEqual(describeSchedule(withHorizon(0)).horizon, "Today only", "horizon 0");
assertEqual(describeSchedule(withHorizon(1)).horizon, "Today plus 1 day", "horizon 1");
assertEqual(describeSchedule(withHorizon(13)).horizon, "Today plus 13 days", "horizon 13");

assert(sameSchedule(DEFAULT_CLEANING_SCHEDULE, { ...DEFAULT_CLEANING_SCHEDULE }), "equal copies are the same");
assert(!sameSchedule(DEFAULT_CLEANING_SCHEDULE, { ...DEFAULT_CLEANING_SCHEDULE, firstSlotMinute: 680 }), "first slot differs");
assert(!sameSchedule(DEFAULT_CLEANING_SCHEDULE, { ...DEFAULT_CLEANING_SCHEDULE, dayEndMinute: 1070 }), "day end differs");
assert(!sameSchedule(DEFAULT_CLEANING_SCHEDULE, withMask(62)), "working days differ");
assert(!sameSchedule(DEFAULT_CLEANING_SCHEDULE, withHorizon(3)), "horizon differs");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 4. Labels ───────────────────────────────────────────────────");
const SLOT = istInstant("2026-12-21", 780); // 1:00 PM IST
const BEFORE = istInstant("2026-12-21", 700);
const AFTER = istInstant("2026-12-21", 790);
assertEqual(adminStatusLabel("booked", SLOT, AFTER), "Delayed", "booked past its start is Delayed");
assertEqual(adminStatusLabel("booked", SLOT, SLOT), "Delayed", "booked exactly at its start is Delayed");
assertEqual(adminStatusLabel("booked", SLOT, BEFORE), "Booked", "booked in the future is Booked");
assertEqual(adminStatusLabel("active", SLOT, AFTER), "Active", "active past its start is not Delayed");
assertEqual(adminStatusLabel("denied_by_cleaner", SLOT, BEFORE), "Denied by cleaner", "denied label");
assertEqual(adminStatusLabel("weird", SLOT, BEFORE), "weird", "unknown status is raw");
assertDeepEqual(
  ADMIN_STATUS_LABELS,
  {
    booked: "Booked",
    active: "Active",
    pending_approval: "Awaiting approval",
    completed: "Completed",
    cancelled_by_boarder: "Cancelled by boarder",
    denied_by_cleaner: "Denied by cleaner",
    expired: "Expired",
    cancelled_by_smc: "Cancelled by SMC",
  },
  "admin status labels literal"
);
assertEqual(eventChangeLabel(null, "booked"), "Booked", "creation event");
assertEqual(eventChangeLabel("active", "pending_approval"), "Active to Awaiting approval", "transition label");
assertEqual(eventChangeLabel("odd", "booked"), "odd to Booked", "unknown from is raw");
assertEqual(eventActorLabel("boarder", "Asha"), "Boarder Asha", "boarder with name");
assertEqual(eventActorLabel("boarder", null), "Boarder", "boarder without name");
assertEqual(eventActorLabel("cleaner", "Ravi"), "Cleaner Ravi", "cleaner with name");
assertEqual(eventActorLabel("cleaner", null), "Cleaner", "cleaner without name");
assertEqual(eventActorLabel("smc", "Meera"), "SMC Meera", "smc with name");
assertEqual(eventActorLabel("smc", null), "SMC", "smc without name");
assertEqual(eventActorLabel("system", null), "System", "system");
assertEqual(eventActorLabel("system", "cron"), "System", "system ignores a name");
assertEqual(eventActorLabel("robot", "X"), "robot", "unknown actor type is raw");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 5. Booking filters ─────────────────────────────────────────");
for (const v of ["b-223", " B - 223 ", "B 223", "b223", "B-223"]) {
  assertEqual(normalizeRoomFilter(v), "B-223", `room ${JSON.stringify(v)} gives B-223`);
}
assertEqual(normalizeRoomFilter("a-12b"), "A-12B", "alphanumeric room number");
for (const v of ["", "223", "BB-223", "B-22#3", "B--223", "B-"] as unknown[]) {
  assertEqual(normalizeRoomFilter(v), null, `negative: room ${JSON.stringify(v)} is null`);
}
assertEqual(normalizeRoomFilter(223), null, "negative: a number is null");
assertEqual(normalizeRoomFilter(undefined), null, "negative: undefined is null");

assertEqual(ADMIN_BOOKINGS_PATH, "/admin/cleaning/bookings", "bookings path");
assertDeepEqual(
  BOOKING_FILTER_FIELDS,
  { from: "from", to: "to", room: "room", cleaner: "cleaner", status: "status", page: "page" },
  "filter field names"
);
assert(ADMIN_STATUS_FILTERS.includes("delayed") && ADMIN_STATUS_FILTERS.length === 9, "status filters are 8 statuses plus delayed");

const FULL: AdminBookingFilters = {
  from: "2026-12-20",
  to: "2026-12-22",
  room: "B-223",
  cleanerId: 7,
  status: "pending_approval",
};
assertDeepEqual(
  parseBookingFilters({ from: "2026-12-20", to: "2026-12-22", room: "b 223", cleaner: "7", status: "pending_approval", page: "2" }),
  { filters: FULL, page: 2, ignored: [] },
  "full valid input"
);
assertDeepEqual(parseBookingFilters({}), { filters: EMPTY_BOOKING_FILTERS, page: 1, ignored: [] }, "no input");
{
  const r = parseBookingFilters({ from: "2026-12-22", to: "2026-12-21" });
  assertEqual(r.filters.from, null, "reversed range drops from");
  assertEqual(r.filters.to, null, "reversed range drops to");
  assert(r.ignored.includes("date range"), "reversed range lists date range");
}
{
  const r = parseBookingFilters({ from: "2026-12-21", to: "2026-12-21" });
  assertDeepEqual([r.filters.from, r.filters.to, r.ignored], ["2026-12-21", "2026-12-21", []], "same-day range is kept");
}
{
  const r = parseBookingFilters({ from: "2026-02-30", to: "2026-12-21" });
  assertEqual(r.filters.from, null, "2026-02-30 is dropped");
  assertEqual(r.filters.to, "2026-12-21", "the valid to survives");
  assertDeepEqual(r.ignored, ["from"], "2026-02-30 listed as from");
}
assertEqual(parseBookingFilters({ status: "delayed" }).filters.status, "delayed", "status delayed accepted");
{
  const r = parseBookingFilters({ status: "deleted" });
  assertEqual(r.filters.status, null, "status deleted dropped");
  assertDeepEqual(r.ignored, ["status"], "status deleted listed");
}
for (const c of ["0", "abc", "-1", "1.5"]) {
  const r = parseBookingFilters({ cleaner: c });
  assertDeepEqual([r.filters.cleanerId, r.ignored], [null, ["cleaner"]], `cleaner ${JSON.stringify(c)} ignored`);
}
{
  const r = parseBookingFilters({ room: ["B-223", "C-1"] });
  assertDeepEqual([r.filters.room, r.ignored], [null, ["room"]], "array room ignored");
}
{
  const r = parseBookingFilters({ room: "BB-223" });
  assertDeepEqual([r.filters.room, r.ignored], [null, ["room"]], "invalid room ignored");
}
for (const p of ["0", "1001", "x", "-2"]) {
  const r = parseBookingFilters({ page: p });
  assertDeepEqual([r.page, r.ignored], [1, ["page"]], `page ${JSON.stringify(p)} gives 1 and is listed`);
}
assertEqual(parseBookingFilters({ page: "1000" }).page, 1000, "page 1000 is the top");
assertDeepEqual(
  parseBookingFilters({ from: "", to: "", room: "", cleaner: "", status: "", page: "" }),
  { filters: EMPTY_BOOKING_FILTERS, page: 1, ignored: [] },
  "empty strings are unset, not ignored"
);

assertEqual(adminBookingsHref(EMPTY_BOOKING_FILTERS), "/admin/cleaning/bookings", "no filters gives the bare path");
assertEqual(adminBookingsHref(EMPTY_BOOKING_FILTERS, 1), "/admin/cleaning/bookings", "page 1 omits page");
assertEqual(
  adminBookingsHref(FULL, 3),
  "/admin/cleaning/bookings?from=2026-12-20&to=2026-12-22&room=B-223&cleaner=7&status=pending_approval&page=3",
  "full filters on page 3 in fixed order"
);
assertEqual(
  adminBookingsHref({ ...EMPTY_BOOKING_FILTERS, status: "delayed" }, 2),
  "/admin/cleaning/bookings?status=delayed&page=2",
  "unset values omitted"
);
{
  const href = adminBookingsHref(FULL, 4);
  const qs = new URLSearchParams(href.split("?")[1] ?? "");
  const sp: Record<string, string> = {};
  qs.forEach((v, k) => {
    sp[k] = v;
  });
  assertDeepEqual(parseBookingFilters(sp), { filters: FULL, page: 4, ignored: [] }, "href round-trips through the parser");
}
assert(!hasBookingFilters(EMPTY_BOOKING_FILTERS), "empty filters have none");
assert(hasBookingFilters({ ...EMPTY_BOOKING_FILTERS, cleanerId: 1 }), "a cleaner filter counts");
assert(hasBookingFilters({ ...EMPTY_BOOKING_FILTERS, to: "2026-12-21" }), "a to date counts");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 6. slotOverview ────────────────────────────────────────────");
{
  const DATE = "2026-12-21"; // a Monday
  const NOW = istInstant(DATE, 730); // 12:10 PM IST
  const t = (m: number) => istInstant(DATE, m).getTime();
  const noHeld = new Map<number, { requestId: number; roomKey: string; status: string }>();
  const noDisabled = new Map<number, { byName: string }>();

  const base = slotOverview({ date: DATE, schedule: DEFAULT_CLEANING_SCHEDULE, held: noHeld, disabled: noDisabled, now: NOW });
  assertEqual(base.cells.length, 19, "19 cells for the defaults");
  const at = (cells: typeof base.cells, m: number) => cells.find((c) => c.start.getTime() === t(m));
  assertEqual(at(base.cells, 660)?.state, "past", "11:00 is past");
  assertEqual(at(base.cells, 720)?.state, "past", "12:00 is past");
  assertEqual(at(base.cells, 740)?.state, "free", "12:20 is free");
  assert(base.cells.every((c) => !c.outsideSchedule), "generated cells are inside the schedule");

  const held = new Map([[t(780), { requestId: 42, roomKey: "B-223", status: "booked" }]]);
  const disabled = new Map([[t(800), { byName: "Ravi" }]]);
  const o = slotOverview({ date: DATE, schedule: DEFAULT_CLEANING_SCHEDULE, held, disabled, now: NOW });
  const c13 = at(o.cells, 780);
  assertDeepEqual(
    [c13?.state, c13?.requestId, c13?.roomKey, c13?.status, c13?.disabledBy],
    ["booked", 42, "B-223", "booked", null],
    "held 1:00 PM is booked with request, room and status"
  );
  const c1320 = at(o.cells, 800);
  assertDeepEqual(
    [c1320?.state, c1320?.disabledBy, c1320?.requestId],
    ["disabled", "Ravi", null],
    "disabled 1:20 PM is disabled with disabledBy"
  );
  assertDeepEqual(o.counts, { free: 13, booked: 1, disabled: 1, past: 4 }, "counts per state (11:00 to 12:00 past)");
  assertEqual(o.counts.free + o.counts.booked + o.counts.disabled + o.counts.past, 19, "counts add up to 19");

  const outside = new Map([[t(600), { requestId: 9, roomKey: "C-101", status: "booked" }]]);
  const o2 = slotOverview({ date: DATE, schedule: DEFAULT_CLEANING_SCHEDULE, held: outside, disabled: noDisabled, now: NOW });
  assertEqual(o2.cells.length, 20, "a held start outside the schedule adds a 20th cell");
  assertEqual(o2.cells[0].start.getTime(), t(600), "the outside cell sorts first");
  assertEqual(o2.cells[0].outsideSchedule, true, "the outside cell is marked outsideSchedule");
  assertEqual(o2.cells[0].state, "booked", "the outside cell is booked");
  assert(o2.cells.slice(1).every((c) => !c.outsideSchedule), "only that cell is outside");
  assert(o2.cells.every((c, i) => i === 0 || o2.cells[i - 1].start.getTime() < c.start.getTime()), "cells sorted by start");

  const outsideDisabled = new Map([[t(1060), { byName: "Ravi" }]]);
  const o3 = slotOverview({ date: DATE, schedule: DEFAULT_CLEANING_SCHEDULE, held: noHeld, disabled: outsideDisabled, now: NOW });
  assertDeepEqual(
    [o3.cells.length, o3.cells[19].state, o3.cells[19].outsideSchedule],
    [20, "disabled", true],
    "a disabled start outside the schedule is kept, sorted last"
  );

  const mondayOff: CleaningSchedule = { ...DEFAULT_CLEANING_SCHEDULE, workingDaysMask: 125 };
  const off = slotOverview({ date: DATE, schedule: mondayOff, held: noHeld, disabled: noDisabled, now: NOW });
  assertEqual(off.cells.length, 0, "a non-working day with nothing held has no cells");
  assertDeepEqual(off.counts, { free: 0, booked: 0, disabled: 0, past: 0 }, "and zero counts");
  const offHeld = slotOverview({ date: DATE, schedule: mondayOff, held, disabled: noDisabled, now: NOW });
  assertDeepEqual(
    offHeld.cells.map((c) => [c.start.getTime(), c.state, c.outsideSchedule]),
    [[t(780), "booked", true]],
    "a non-working day with a held slot shows only that cell"
  );

  const both = slotOverview({
    date: DATE,
    schedule: DEFAULT_CLEANING_SCHEDULE,
    held,
    disabled: new Map([[t(780), { byName: "Ravi" }]]),
    now: NOW,
  });
  assertEqual(at(both.cells, 780)?.state, "booked", "negative: held and disabled on one start gives booked");
  assertEqual(both.cells.length, 19, "a shared start is one cell");
  const heldPast = slotOverview({
    date: DATE,
    schedule: DEFAULT_CLEANING_SCHEDULE,
    held: new Map([[t(660), { requestId: 1, roomKey: "A-1", status: "completed" }]]),
    disabled: new Map([[t(680), { byName: "Ravi" }]]),
    now: NOW,
  });
  assertEqual(at(heldPast.cells, 660)?.state, "booked", "a held past slot is booked, not past");
  assertEqual(at(heldPast.cells, 680)?.state, "disabled", "a disabled past slot is disabled, not past");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 7. Audit ────────────────────────────────────────────────────");
assertEqual(CLEANING_AUDIT_ACTIONS.length, 7, "7 audit actions");
assertEqual(new Set(CLEANING_AUDIT_ACTIONS).size, 7, "audit actions are unique");
for (const a of [...Object.values(CLEANER_AUDIT_ACTIONS), ...Object.values(SMC_AUDIT_ACTIONS), "update_cleaning_schedule"]) {
  assert(CLEANING_AUDIT_ACTIONS.includes(a), `includes ${a}`);
}
for (const a of CLEANING_AUDIT_ACTIONS) {
  assert(typeof CLEANING_AUDIT_LABELS[a] === "string" && CLEANING_AUDIT_LABELS[a] !== "", `${a} has a label`);
  assertEqual(parseAuditActionFilter(a), a, `parseAuditActionFilter accepts ${a}`);
}
assertDeepEqual(
  CLEANING_AUDIT_ACTIONS.map((a) => CLEANING_AUDIT_LABELS[a]),
  [
    "Cleaner account created",
    "Cleaner password reset",
    "Cleaner account activated",
    "Cleaner account deactivated",
    "SMC marked cleaned",
    "SMC cancelled cleaning",
    "Schedule changed",
  ],
  "audit labels literal"
);
assertEqual(parseAuditActionFilter("delete_complaint"), null, "negative: delete_complaint refused");
assertEqual(parseAuditActionFilter(""), null, "negative: empty refused");
assertEqual(parseAuditActionFilter(["update_cleaning_schedule"]), null, "negative: array refused");
assertEqual(parseAuditActionFilter("constructor"), null, "negative: prototype key refused");
assertEqual(ADMIN_AUDIT_PATH, "/admin/cleaning/audit", "audit path");
assertEqual(adminAuditHref(null), "/admin/cleaning/audit", "audit href bare");
assertEqual(adminAuditHref("update_cleaning_schedule", 2), "/admin/cleaning/audit?action=update_cleaning_schedule&page=2", "audit href with action and page");
assertEqual(adminAuditHref(null, 3), "/admin/cleaning/audit?page=3", "audit href page only");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 8. Tabs ─────────────────────────────────────────────────────");
assertEqual(ADMIN_CLEANING_PATH, "/admin/cleaning", "admin cleaning path");
assertDeepEqual(
  ADMIN_CLEANING_TABS.map((t) => t.href),
  [
    "/admin/cleaning",
    "/admin/cleaning/schedule",
    "/admin/cleaning/bookings",
    "/admin/cleaning/approvals",
    "/admin/cleaning/slots",
    "/admin/cleaning/audit",
  ],
  "tab hrefs in order"
);
assertDeepEqual(
  ADMIN_CLEANING_TABS.map((t) => t.label),
  ["Accounts", "Schedule", "Bookings", "Pending approvals", "Slots", "Audit log"],
  "tab labels in order"
);
assert(ADMIN_CLEANING_TABS.every((t) => t.href.startsWith("/admin/cleaning")), "all tabs under /admin/cleaning");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 9. Copy ─────────────────────────────────────────────────────");
{
  const copy: string[] = [
    ...Object.values(ADMIN_STATUS_LABELS),
    ...Object.values(CLEANING_AUDIT_LABELS),
    ...Object.values(SCHEDULE_ERRORS),
    ...WEEKDAY_OPTIONS.map((d) => d.label),
    ...ADMIN_CLEANING_TABS.map((t) => t.label),
    ...Object.values(describeSchedule(DEFAULT_CLEANING_SCHEDULE)).map(String),
    ...Object.values(describeSchedule(withMask(62))).map(String),
    eventChangeLabel("active", "pending_approval"),
    eventActorLabel("smc", "Meera"),
  ];
  const dashed = copy.filter((s) => DASH.test(s));
  assertDeepEqual(dashed, [], "no em or en dash in any exported copy");
  assert(["Fine", "Bad — copy"].filter((s) => DASH.test(s)).length === 1, "negative: a dashed string is flagged");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 10. Tabs component (source) ────────────────────────────────");
{
  const read = (p: string) => readFileSync(path.join(__dirname, "..", p), "utf8");
  const TABS_SRC = read("src/app/admin/cleaning/CleaningTabs.tsx");
  const PAGE_SRC = read("src/app/admin/cleaning/page.tsx");

  /** Problems with a tabs component source; empty means it passes. */
  const tabsProblems = (src: string): string[] => {
    const out: string[] = [];
    if (/["']use client["']/.test(src)) out.push("use client");
    if (!/ADMIN_CLEANING_TABS\.map\(/.test(src)) out.push("does not map ADMIN_CLEANING_TABS");
    if (!/aria-current=\{\s*isCurrent\s*\?\s*"page"\s*:\s*undefined\s*\}/.test(src)) {
      out.push("aria-current not set only on the current tab");
    }
    if (/btn-primary/.test(src)) out.push("btn-primary");
    if (/<button\b/.test(src)) out.push("button");
    // The only inline style allowed is the bottom margin, as a spacing token.
    const styles = src.match(/style=\{\{[^}]*\}\}/g) ?? [];
    const allowedStyle = /^style=\{\{ marginBottom: "var\(--space-[a-z0-9]+\)" \}\}$/;
    if (styles.some((s) => !allowedStyle.test(s)) || (src.match(/style=\{/g) ?? []).length !== styles.length) {
      out.push("inline style");
    }
    return out;
  };

  assertDeepEqual(tabsProblems(TABS_SRC), [], "CleaningTabs: server component, maps the tabs, aria-current on the current one only, no btn-primary");
  assert(/className=\{isCurrent \? "btn btn-sm btn-ink" : "btn btn-sm"\}/.test(TABS_SRC), "current tab is btn-ink, others plain btn-sm");
  assert(TABS_SRC.includes('aria-label="Cleaning sections"'), "nav is labelled Cleaning sections");
  assert(PAGE_SRC.includes('<CleaningTabs current="/admin/cleaning" />'), "accounts page renders the tabs");
  assert(
    tabsProblems(TABS_SRC.replace(/\s*aria-current=\{[^}]*\}/, "")).includes("aria-current not set only on the current tab"),
    "negative: a source without aria-current is flagged"
  );
  assert(
    tabsProblems(TABS_SRC.replace(/aria-current=\{[^}]*\}/, 'aria-current="page"')).length > 0,
    "negative: aria-current on every tab is flagged"
  );
  assert(tabsProblems(`"use client";\n${TABS_SRC}`).includes("use client"), 'negative: "use client" is flagged');
  assert(tabsProblems(TABS_SRC.replace("btn btn-sm btn-ink", "btn btn-sm btn-primary")).includes("btn-primary"), "negative: btn-primary is flagged");
  assert(/style=\{\{ marginBottom: "var\(--space-lg\)" \}\}/.test(TABS_SRC), "tabs keep a --space-lg gap before the page content");
  assert(
    tabsProblems(TABS_SRC.replace('marginBottom: "var(--space-lg)"', 'marginBottom: "24px"')).includes("inline style"),
    "negative: a literal pixel margin is flagged"
  );
  assert(
    tabsProblems(TABS_SRC.replace('marginBottom: "var(--space-lg)"', 'marginBottom: "var(--space-lg)", color: "red"')).includes("inline style"),
    "negative: any other inline style is flagged"
  );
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
