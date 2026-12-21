/**
 * Unit tests for cleaner-todo.ts (REQ-47, REQ-48, REQ-49, NFR-11, NFR-12)
 * Run: npx tsx tests/cleaner-todo.test.ts
 *
 * Fixed instants only, never the real clock. Expected values are literals.
 * 2026-12-21 is a Monday; IST = UTC + 5:30. NOW = 9:30 AM IST, 21 Dec.
 */
import {
  CLEANER_PATHS,
  CLEANER_NAV_LINKS,
  CLEANER_FIELDS,
  CLEANER_OK_CODES,
  CLEANER_ERROR_CODES,
  CLEANER_OK_MESSAGES,
  CLEANER_ERROR_MESSAGES,
  parseCleanerDate,
  dayTabs,
  cleanerHref,
  parseCleanerNotice,
  parseOpenId,
  parseDenyReason,
  parseAlsoClose,
  cleanerActionsFor,
  callTargets,
  statusTagClass,
  itemDetail,
  slotRows,
  explainCleanerRefusal,
  explainSlotRefusal,
} from "../src/lib/cleaner-todo";
import { DEFAULT_CLEANING_SCHEDULE } from "../src/lib/cleaning-rules";
import { DENY_REASON_MAX } from "../src/lib/cleaning-sql";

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
const NOW = D("2026-12-21T04:00:00.000Z"); // 9:30 AM IST Mon 21 Dec
const SLOT_1100_TODAY = D("2026-12-21T05:30:00.000Z");
const SLOT_1120_TODAY = D("2026-12-21T05:50:00.000Z");
const SLOT_1140_TODAY = D("2026-12-21T06:10:00.000Z");
const END_TODAY = D("2026-12-21T12:00:00.000Z"); // 5:30 PM IST
const SLOT_1100_TOMORROW = D("2026-12-22T05:30:00.000Z");
const END_TOMORROW = D("2026-12-22T12:00:00.000Z");
const NOTHING = { activate: false, deny: false, done: false };

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 Constants");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertDeepEqual(
    CLEANER_PATHS,
    { todo: "/cleaner", slots: "/cleaner/slots", notifications: "/cleaner/notifications" },
    "paths"
  );
  assertDeepEqual(
    CLEANER_NAV_LINKS,
    [
      { href: "/cleaner", label: "To-do" },
      { href: "/cleaner/slots", label: "Slots" },
      { href: "/cleaner/notifications", label: "Notifications", bell: true },
    ],
    "nav links (the notifications entry renders as the bell)"
  );
  assertDeepEqual(
    CLEANER_FIELDS,
    { requestId: "requestId", date: "d", reason: "reason", alsoClose: "alsoClose", slot: "slot" },
    "form fields"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 parseCleanerDate");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertEqual(parseCleanerDate("2026-12-23", NOW, S), "2026-12-23", "last horizon day kept");
  assertEqual(parseCleanerDate("2026-12-21", NOW, S), "2026-12-21", "today kept");
  assertEqual(parseCleanerDate("2026-12-24", NOW, S), "2026-12-21", "outside horizon gives today");
  assertEqual(parseCleanerDate("2026-12-20", NOW, S), "2026-12-21", "yesterday gives today");
  assertEqual(parseCleanerDate("2026-02-30", NOW, S), "2026-12-21", "impossible date gives today");
  assertEqual(parseCleanerDate("21-12-2026", NOW, S), "2026-12-21", "wrong format gives today");
  assertEqual(parseCleanerDate(["2026-12-22"], NOW, S), "2026-12-21", "array gives today");
  assertEqual(parseCleanerDate(undefined, NOW, S), "2026-12-21", "undefined gives today");
  assertEqual(parseCleanerDate(" 2026-12-22", NOW, S), "2026-12-21", "padded value gives today");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 dayTabs");
// ─────────────────────────────────────────────────────────────────────────────
{
  const tabs = dayTabs(NOW, S, "2026-12-22", "todo");
  assertDeepEqual(
    tabs.map((t) => t.label),
    ["Today, Mon 21 Dec", "Tomorrow, Tue 22 Dec", "Wed 23 Dec"],
    "three labelled tabs"
  );
  assertDeepEqual(
    tabs.map((t) => t.href),
    ["/cleaner?d=2026-12-21", "/cleaner?d=2026-12-22", "/cleaner?d=2026-12-23"],
    "todo hrefs"
  );
  assertDeepEqual(tabs.map((t) => t.current), [false, true, false], "exactly one current");
  assertDeepEqual(
    tabs.map((t) => t.date),
    ["2026-12-21", "2026-12-22", "2026-12-23"],
    "dates"
  );
  const slotTabs = dayTabs(NOW, S, "2026-12-21", "slots");
  assert(
    slotTabs.every((t) => t.href.startsWith("/cleaner/slots?d=")),
    "slots hrefs start /cleaner/slots?d="
  );
  assertEqual(slotTabs.filter((t) => t.current).length, 1, "slots: exactly one current");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 cleanerHref");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertEqual(
    cleanerHref("todo", { date: "2026-12-22", open: 5, ok: "activated" }),
    "/cleaner?d=2026-12-22&open=5&ok=activated",
    "date, open, ok"
  );
  assertEqual(cleanerHref("todo", {}), "/cleaner", "empty gives bare path");
  assertEqual(cleanerHref("slots", {}), "/cleaner/slots", "empty slots path");
  assertEqual(
    cleanerHref("todo", { error: "stale", ok: "done", deny: 9, open: 3, date: "2026-12-21" }),
    "/cleaner?d=2026-12-21&open=3&deny=9&ok=done&error=stale",
    "fixed param order regardless of input order"
  );
  assertEqual(
    cleanerHref("slots", { date: "2026-12-23", error: "slot_booked" }),
    "/cleaner/slots?d=2026-12-23&error=slot_booked",
    "slots with error"
  );
  const all = [
    cleanerHref("todo", {}),
    cleanerHref("todo", { date: "2026-12-22", open: 5, deny: 5, ok: "denied", error: "failed" }),
    ...CLEANER_OK_CODES.map((ok) => cleanerHref("slots", { ok })),
  ];
  assert(all.every((h) => !h.includes("#")), "no # fragment ever");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 parseCleanerNotice");
// ─────────────────────────────────────────────────────────────────────────────
{
  for (const ok of CLEANER_OK_CODES) {
    assertDeepEqual(
      parseCleanerNotice({ ok }),
      { tone: "success", text: CLEANER_OK_MESSAGES[ok] },
      `ok=${ok} success`
    );
  }
  for (const error of CLEANER_ERROR_CODES) {
    assertDeepEqual(
      parseCleanerNotice({ error }),
      { tone: "error", text: CLEANER_ERROR_MESSAGES[error] },
      `error=${error} error tone`
    );
  }
  assertEqual(
    parseCleanerNotice({ ok: "activated" })?.text,
    "Marked Active. Tap Mark as done when the room is clean.",
    "activated literal text"
  );
  assertEqual(
    parseCleanerNotice({ error: "not_today" })?.text,
    "Only today's bookings can be marked Active.",
    "not_today literal text"
  );
  assertEqual(parseCleanerNotice({ ok: "done", error: "stale" })?.tone, "success", "ok wins over error");
  for (const bad of ["drop_table", "__proto__", "constructor", "toString", ""]) {
    assertEqual(parseCleanerNotice({ ok: bad }), null, `ok=${JSON.stringify(bad)} null`);
    assertEqual(parseCleanerNotice({ error: bad }), null, `error=${JSON.stringify(bad)} null`);
  }
  assertEqual(parseCleanerNotice({ ok: ["activated"] }), null, "ok array null");
  assertEqual(parseCleanerNotice({ error: ["stale", "failed"] }), null, "error array null");
  assertEqual(parseCleanerNotice({}), null, "empty null");
  const texts = [...Object.values(CLEANER_OK_MESSAGES), ...Object.values(CLEANER_ERROR_MESSAGES)];
  assert(texts.every((t) => !/[—–]/.test(t)), "no dashes in messages");
  assert(texts.every((t) => /^[A-Z]/.test(t) && t.endsWith(".")), "sentence case, full stop");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 parseOpenId");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertEqual(parseOpenId("42"), 42, "digits parse");
  assertEqual(parseOpenId("0"), null, "zero null");
  assertEqual(parseOpenId("-1"), null, "negative null");
  assertEqual(parseOpenId("1e3"), null, "exponent null");
  assertEqual(parseOpenId("2147483648"), null, "above int4 null");
  assertEqual(parseOpenId(["42"]), null, "array null");
  assertEqual(parseOpenId(42), null, "number null");
  assertEqual(parseOpenId(undefined), null, "undefined null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 parseDenyReason / parseAlsoClose");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertEqual(DENY_REASON_MAX, 200, "DENY_REASON_MAX is 200");
  assertDeepEqual(parseDenyReason(undefined), { ok: true, reason: null }, "undefined null reason");
  assertDeepEqual(parseDenyReason(null), { ok: true, reason: null }, "null null reason");
  assertDeepEqual(parseDenyReason("  "), { ok: true, reason: null }, "blank null reason");
  assertDeepEqual(parseDenyReason(""), { ok: true, reason: null }, "empty null reason");
  assertDeepEqual(
    parseDenyReason("  Room   locked \n"),
    { ok: true, reason: "Room locked" },
    "whitespace collapsed and trimmed"
  );
  const r200 = "a".repeat(200);
  assertDeepEqual(parseDenyReason(r200), { ok: true, reason: r200 }, "200 chars ok");
  assertDeepEqual(parseDenyReason("a".repeat(201)), { ok: false }, "201 chars refused");
  assertDeepEqual(
    parseDenyReason(`  ${"a".repeat(200)}   `),
    { ok: true, reason: r200 },
    "length counted after trimming"
  );
  assertDeepEqual(parseDenyReason(5), { ok: true, reason: null }, "number null reason");
  assertDeepEqual(parseDenyReason(["x"]), { ok: true, reason: null }, "array null reason");

  assertEqual(parseAlsoClose("1"), true, "'1' true");
  for (const v of ["on", "true", "", "0", " 1", undefined, null, 1, true]) {
    assertEqual(parseAlsoClose(v), false, `${JSON.stringify(v)} false`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 cleanerActionsFor");
// ─────────────────────────────────────────────────────────────────────────────
{
  const today = { slotStart: SLOT_1100_TODAY, expiresAt: END_TODAY, now: NOW };
  assertDeepEqual(
    cleanerActionsFor({ status: "booked", ...today }),
    { activate: true, deny: true, done: false },
    "booked today before expiry: activate + deny"
  );
  assertDeepEqual(
    cleanerActionsFor({
      status: "booked",
      slotStart: SLOT_1100_TOMORROW,
      expiresAt: END_TOMORROW,
      now: NOW,
    }),
    { activate: false, deny: true, done: false },
    "booked tomorrow: deny only"
  );
  assertDeepEqual(
    cleanerActionsFor({ status: "booked", slotStart: SLOT_1100_TODAY, expiresAt: END_TODAY, now: END_TODAY }),
    NOTHING,
    "booked at now = expiresAt: nothing"
  );
  assertDeepEqual(
    cleanerActionsFor({
      status: "booked",
      slotStart: SLOT_1100_TODAY,
      expiresAt: END_TODAY,
      now: new Date(END_TODAY.getTime() - 1),
    }),
    { activate: true, deny: true, done: false },
    "booked 1 ms before expiry: still activate + deny"
  );
  assertDeepEqual(
    cleanerActionsFor({ status: "active", ...today }),
    { activate: false, deny: false, done: true },
    "active: done only"
  );
  assertDeepEqual(
    cleanerActionsFor({ status: "active", slotStart: SLOT_1100_TODAY, expiresAt: END_TODAY, now: D("2026-12-21T12:30:00.000Z") }),
    NOTHING,
    "active after expiry: nothing"
  );
  for (const st of [
    "pending_approval",
    "completed",
    "cancelled_by_boarder",
    "denied_by_cleaner",
    "expired",
    "cancelled_by_smc",
    "bogus",
    "",
  ]) {
    assertDeepEqual(cleanerActionsFor({ status: st, ...today }), NOTHING, `${st || "empty"}: nothing`);
  }
  // Delayed: booked, slot started, same IST day
  assertDeepEqual(
    cleanerActionsFor({
      status: "booked",
      slotStart: SLOT_1100_TODAY,
      expiresAt: END_TODAY,
      now: D("2026-12-21T06:00:00.000Z"), // 11:30 AM IST
    }),
    { activate: true, deny: true, done: false },
    "Delayed still offers activate + deny"
  );
  // IST day boundary: 23:59 IST on 20 Dec vs slot on 21 Dec
  assertDeepEqual(
    cleanerActionsFor({
      status: "booked",
      slotStart: SLOT_1100_TODAY,
      expiresAt: END_TODAY,
      now: D("2026-12-20T18:29:00.000Z"), // 11:59 PM IST 20 Dec
    }),
    { activate: false, deny: true, done: false },
    "the evening before (IST): no activate"
  );
  assertDeepEqual(
    cleanerActionsFor({
      status: "booked",
      slotStart: SLOT_1100_TODAY,
      expiresAt: END_TODAY,
      now: D("2026-12-20T18:30:00.000Z"), // 12:00 AM IST 21 Dec
    }),
    { activate: true, deny: true, done: false },
    "IST midnight of the slot day: activate"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 callTargets");
// ─────────────────────────────────────────────────────────────────────────────
{
  const occupants = [
    { id: 1, name: "Ravi", phone: "9000000001" },
    { id: 2, name: "Asha", phone: null },
    { id: 3, name: "Meena", phone: "9000000003" },
  ];
  const t = callTargets(occupants, { bookedByStudentId: 1, phone: "9876543210" });
  assertDeepEqual(
    t,
    [
      { name: "Ravi", label: "Call Ravi", tel: "tel:+919876543210" },
      { name: "Asha", label: "Call Asha", tel: null },
      { name: "Meena", label: "Call Meena", tel: "tel:+919000000003" },
    ],
    "booker uses booking phone; roommate without phone still listed; order kept"
  );
  assert(
    t.every((x) => JSON.stringify(Object.keys(x)) === JSON.stringify(["name", "label", "tel"])),
    "output keys are exactly name, label, tel"
  );
  assertDeepEqual(
    callTargets(occupants, { bookedByStudentId: 2, phone: "9123456789" })[1],
    { name: "Asha", label: "Call Asha", tel: "tel:+919123456789" },
    "booker with null saved phone uses booking phone"
  );
  assertDeepEqual(
    callTargets(occupants, { bookedByStudentId: 1, phone: null })[0],
    { name: "Ravi", label: "Call Ravi", tel: "tel:+919000000001" },
    "booking phone null falls back to saved phone"
  );
  assertDeepEqual(
    callTargets([{ id: 9, name: "X", phone: "12345" }], { bookedByStudentId: 1, phone: null }),
    [{ name: "X", label: "Call X", tel: null }],
    "invalid phone gives tel null"
  );
  const withRoll = [{ id: 1, name: "Ravi", phone: null, rollNumber: "22CS001" }];
  const out = JSON.stringify(callTargets(withRoll, { bookedByStudentId: 1, phone: null }));
  assert(!out.includes("22CS001") && !out.includes("roll"), "extra roll number never leaks");
  assertDeepEqual(callTargets([], { bookedByStudentId: 1, phone: "9876543210" }), [], "no occupants");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 statusTagClass / itemDetail");
// ─────────────────────────────────────────────────────────────────────────────
{
  assertEqual(statusTagClass("Booked"), "tag tag-pink", "Booked");
  assertEqual(statusTagClass("Delayed"), "tag tag-error", "Delayed");
  assertEqual(statusTagClass("Active"), "tag tag-ink", "Active");
  assertEqual(statusTagClass("Awaiting approval"), "tag tag-lime", "Awaiting approval");
  assertEqual(statusTagClass("Completed"), "tag", "Completed");
  assertEqual(statusTagClass("Cancelled"), "tag", "Cancelled");
  assertEqual(statusTagClass("Expired"), "tag", "Expired");

  const base = { denyReason: null, assignedName: "Ravi Kumar", doneByName: "Asha Devi" };
  assertEqual(itemDetail({ status: "booked", ...base }), null, "booked null");
  assertEqual(itemDetail({ status: "active", ...base }), "Started by Ravi Kumar.", "active");
  assertEqual(
    itemDetail({ status: "active", ...base, assignedName: null }),
    "Started by a cleaner.",
    "active without name"
  );
  assertEqual(
    itemDetail({ status: "pending_approval", ...base }),
    "Marked done by Asha Devi. Waiting for the room to approve.",
    "pending_approval"
  );
  assertEqual(
    itemDetail({ status: "pending_approval", ...base, doneByName: null }),
    "Marked done. Waiting for the room to approve.",
    "pending_approval without name"
  );
  assertEqual(
    itemDetail({ status: "denied_by_cleaner", ...base, denyReason: "Room locked" }),
    "Cancelled by a cleaner. Reason: Room locked",
    "denied with reason"
  );
  assertEqual(
    itemDetail({ status: "denied_by_cleaner", ...base }),
    "Cancelled by a cleaner.",
    "denied without reason"
  );
  assertEqual(itemDetail({ status: "cancelled_by_boarder", ...base }), "Cancelled by the room.", "boarder cancel");
  assertEqual(itemDetail({ status: "expired", ...base }), "Not finished before the day ended.", "expired");
  assertEqual(itemDetail({ status: "completed", ...base }), "Approved.", "completed");
  assertEqual(itemDetail({ status: "cancelled_by_smc", ...base }), "Cancelled by SMC.", "smc cancel");
  assertEqual(itemDetail({ status: "bogus", ...base }), null, "unknown null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 slotRows");
// ─────────────────────────────────────────────────────────────────────────────
{
  const held = new Map([[SLOT_1120_TODAY.getTime(), { requestId: 77, roomKey: "A-101", status: "booked" }]]);
  const disabled = new Map([[SLOT_1140_TODAY.getTime(), { byName: "Ravi Kumar" }]]);
  const rows = slotRows({ date: "2026-12-21", schedule: S, now: NOW, held, disabled });
  assertEqual(rows.length, 19, "19 rows");
  assertDeepEqual(
    rows[0],
    { iso: "2026-12-21T05:30:00.000Z", label: "11:00 AM to 11:20 AM", state: "open", action: "disable" },
    "11:00 open, action disable"
  );
  assertDeepEqual(
    rows[1],
    {
      iso: "2026-12-21T05:50:00.000Z",
      label: "11:20 AM to 11:40 AM",
      state: "booked",
      action: null,
      roomKey: "A-101",
      requestId: 77,
    },
    "11:20 booked with room and id, action null"
  );
  assertDeepEqual(
    rows[2],
    {
      iso: "2026-12-21T06:10:00.000Z",
      label: "11:40 AM to 12:00 PM",
      state: "disabled",
      action: "enable",
      disabledBy: "Ravi Kumar",
    },
    "11:40 disabled, action enable"
  );
  assertEqual(rows[18].label, "5:00 PM to 5:20 PM", "last slot 5:00 PM");

  const bothHeldAndDisabled = slotRows({
    date: "2026-12-21",
    schedule: S,
    now: NOW,
    held,
    disabled: new Map([[SLOT_1120_TODAY.getTime(), { byName: "X" }]]),
  });
  assertEqual(bothHeldAndDisabled[1].state, "booked", "booked wins over disabled");
  assertEqual(bothHeldAndDisabled[1].action, null, "booked and disabled: no action");

  const later = D("2026-12-21T05:35:00.000Z"); // 11:05 AM IST
  const pastDisabled = new Map([[SLOT_1100_TODAY.getTime(), { byName: "Ravi Kumar" }]]);
  const rowsLater = slotRows({ date: "2026-12-21", schedule: S, now: later, held: new Map(), disabled: new Map() });
  assertEqual(rowsLater[0].state, "past", "11:00 past at 11:05");
  assertEqual(rowsLater[0].action, null, "past action null");
  assertEqual(rowsLater[1].action, "disable", "11:20 still disable at 11:05");
  const rowsPastDisabled = slotRows({
    date: "2026-12-21",
    schedule: S,
    now: later,
    held: new Map(),
    disabled: pastDisabled,
  });
  assertEqual(rowsPastDisabled[0].state, "disabled", "past disabled slot stays disabled");
  assertEqual(rowsPastDisabled[0].action, null, "past disabled slot: no enable");
  const rowsPastHeld = slotRows({ date: "2026-12-21", schedule: S, now: later, held: new Map([[SLOT_1100_TODAY.getTime(), { requestId: 5, roomKey: "B-2", status: "active" }]]), disabled: new Map() });
  assertEqual(rowsPastHeld[0].state, "booked", "past held slot stays booked");
  assertEqual(rowsPastHeld[0].action, null, "past held slot: no action");

  const atStart = slotRows({ date: "2026-12-21", schedule: S, now: SLOT_1100_TODAY, held: new Map(), disabled: new Map() });
  assertEqual(atStart[0].state, "past", "slot start = now is past");
  assertEqual(atStart[0].action, null, "slot start = now: no action");

  const noMonday = { ...S, workingDaysMask: 127 & ~(1 << 1) };
  assertDeepEqual(
    slotRows({ date: "2026-12-21", schedule: noMonday, now: NOW, held, disabled }),
    [],
    "non-working day gives []"
  );
  assert(
    rows.every((r) => !JSON.stringify(r).includes("roll")),
    "slot rows carry no roll field"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n📋 explainCleanerRefusal / explainSlotRefusal");
// ─────────────────────────────────────────────────────────────────────────────
{
  const bookedToday = { status: "booked", slotStart: SLOT_1100_TODAY, expiresAt: END_TODAY };
  const bookedTomorrow = { status: "booked", slotStart: SLOT_1100_TOMORROW, expiresAt: END_TOMORROW };
  for (const a of ["activate", "done", "deny"] as const) {
    assertEqual(explainCleanerRefusal(a, null, NOW), "invalid", `${a}: null snap invalid`);
    assertEqual(explainCleanerRefusal(a, bookedToday, END_TODAY), "day_over", `${a}: exact day end day_over`);
    assertEqual(
      explainCleanerRefusal(a, { ...bookedToday, status: "active" }, D("2026-12-21T13:00:00.000Z")),
      "day_over",
      `${a}: after day end day_over`
    );
  }
  assertEqual(explainCleanerRefusal("activate", bookedTomorrow, NOW), "not_today", "activate tomorrow not_today");
  assertEqual(explainCleanerRefusal("activate", bookedToday, NOW), "stale", "activate booked today stale (race)");
  assertEqual(
    explainCleanerRefusal("activate", { ...bookedTomorrow, status: "cancelled_by_boarder" }, NOW),
    "stale",
    "activate on cancelled tomorrow: stale"
  );
  assertEqual(explainCleanerRefusal("deny", bookedTomorrow, NOW), "stale", "deny tomorrow stale");
  assertEqual(
    explainCleanerRefusal("done", { ...bookedToday, status: "pending_approval" }, NOW),
    "stale",
    "done on pending_approval stale"
  );
  assertEqual(
    explainCleanerRefusal("deny", bookedToday, new Date(END_TODAY.getTime() - 1)),
    "stale",
    "1 ms before day end not day_over"
  );

  const future = SLOT_1100_TODAY;
  assertEqual(explainSlotRefusal("disable", { held: false, disabled: false }, SLOT_1100_TODAY, SLOT_1100_TODAY), "slot_past", "disable at slot start: slot_past");
  assertEqual(explainSlotRefusal("enable", { held: false, disabled: true }, SLOT_1100_TODAY, D("2026-12-21T06:00:00.000Z")), "slot_past", "enable after start: slot_past");
  assertEqual(explainSlotRefusal("disable", { held: true, disabled: false }, future, NOW), "slot_booked", "disable held: slot_booked");
  assertEqual(explainSlotRefusal("disable", { held: true, disabled: true }, future, NOW), "slot_booked", "disable held and disabled: slot_booked");
  assertEqual(explainSlotRefusal("disable", { held: false, disabled: true }, future, NOW), "slot_closed", "disable disabled: slot_closed");
  assertEqual(explainSlotRefusal("disable", { held: false, disabled: false }, future, NOW), "failed", "disable open: failed");
  assertEqual(explainSlotRefusal("enable", { held: false, disabled: false }, future, NOW), "slot_open", "enable open: slot_open");
  assertEqual(explainSlotRefusal("enable", { held: true, disabled: false }, future, NOW), "slot_open", "enable held not disabled: slot_open");
  assertEqual(explainSlotRefusal("enable", { held: false, disabled: true }, future, NOW), "failed", "enable disabled: failed");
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
