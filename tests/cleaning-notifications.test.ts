/**
 * Unit tests for cleaning-notifications.ts (REQ-51, REQ-52, NFR-11)
 * Run: npx tsx tests/cleaning-notifications.test.ts
 *
 * Fixed instants only, never the real clock. Expected sentences are literals,
 * never built with the label helpers under test.
 * 2026-12-21 is a Monday; IST = UTC + 5:30. SLOT = 11:00 AM IST, 21 Dec.
 */
import {
  NOTIFICATION_PATHS,
  NOTIFICATION_LIST_LIMIT,
  APPROVAL_PROMPT,
  unreadBadge,
  bellLabel,
  bellCount,
  notificationText,
  notificationTime,
  latestId,
  hasUnread,
  type NotificationView,
} from "../src/lib/cleaning-notifications";
import { STUDENT_NOTIFICATION_KINDS, CLEANER_NOTIFICATION_KINDS } from "../src/lib/cleaning-rules";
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

const TODAY = "2026-12-21";
const SLOT = new Date("2026-12-21T05:30:00.000Z");
const DONE = new Date("2026-12-21T05:45:00.000Z");
const CREATED = new Date("2026-12-21T05:35:00.000Z");

function view(kind: string, over: Partial<NotificationView> = {}): NotificationView {
  return {
    kind,
    roomKey: "B-223",
    slotStart: SLOT,
    bookerName: "Asha",
    detail: null,
    doneAt: DONE,
    createdAt: CREATED,
    readAt: null,
    ...over,
  };
}

const DASH = /[\u2013\u2014]/;
const ALL_OUTPUTS: string[] = [];
function text(n: NotificationView, r: "student" | "cleaner", today = TODAY): string {
  const out = notificationText(n, r, today);
  ALL_OUTPUTS.push(out);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 1. Constants ────────────────────────────────────────────────");
assertDeepEqual(
  NOTIFICATION_PATHS,
  { student: "/cleaning/notifications", cleaner: "/cleaner/notifications" },
  "notification paths"
);
assertEqual(NOTIFICATION_LIST_LIMIT, 50, "list limit is 50");
assertEqual(
  APPROVAL_PROMPT,
  "Your room cleaning has been marked as completed. Please confirm that your room has been cleaned.",
  "approval prompt is the SPEC literal"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 2. Student copy ─────────────────────────────────────────────");
assertEqual(
  text(view("booking_created"), "student"),
  "Asha booked a cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "booking_created names the booker"
);
assertEqual(
  text(view("booking_created", { bookerName: null }), "student"),
  "A roommate booked a cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "booking_created without a booker name says A roommate"
);
assertEqual(
  text(view("denied"), "student"),
  "The cleaner cancelled your booking for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "denied with null detail has no Reason"
);
assertEqual(
  text(view("denied", { detail: "" }), "student"),
  "The cleaner cancelled your booking for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "denied with empty detail has no Reason"
);
assertEqual(
  text(view("denied", { detail: "Door locked, O'Brien's" }), "student"),
  "The cleaner cancelled your booking for Today, Mon 21 Dec, 11:00 AM to 11:20 AM. Reason: Door locked, O'Brien's",
  "denied keeps the reason verbatim"
);
assertEqual(
  text(view("roommate_cancelled"), "student"),
  "Your roommate cancelled the cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "roommate_cancelled"
);
assertEqual(
  text(view("marked_done"), "student"),
  "The cleaner marked your room cleaning as done. Please approve it on Room cleaning.",
  "marked_done"
);
assertEqual(
  text(view("completed"), "student"),
  "Your roommate approved the cleaning. Your room can book again from 4 Jan.",
  "completed with doneAt gives the book-again date"
);
assertEqual(
  text(view("completed", { doneAt: null }), "student"),
  "Your roommate approved the cleaning.",
  "completed without doneAt has no second sentence"
);
assertEqual(
  text(view("completed", { doneAt: new Date("2026-12-21T18:29:00.000Z") }), "student"),
  "Your roommate approved the cleaning. Your room can book again from 4 Jan.",
  "done at 11:59 PM IST 21 Dec still gives 4 Jan"
);
assertEqual(
  text(view("completed", { doneAt: new Date("2026-12-21T18:30:00.000Z") }), "student"),
  "Your roommate approved the cleaning. Your room can book again from 5 Jan.",
  "done at 12:00 AM IST 22 Dec gives 5 Jan"
);
assertEqual(
  text(view("smc_completed"), "student"),
  "SMC marked your room cleaning as completed. Your room can book again from 4 Jan.",
  "smc_completed with doneAt"
);
assertEqual(
  text(view("smc_completed", { doneAt: null }), "student"),
  "SMC marked your room cleaning as completed.",
  "smc_completed without doneAt"
);
assertEqual(
  text(view("expired"), "student"),
  "The cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM was not finished in time and has expired. You can book again.",
  "expired"
);
assertEqual(
  text(view("smc_cancelled"), "student"),
  "SMC cancelled the cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "smc_cancelled without a note"
);
assertEqual(
  text(view("smc_cancelled", { detail: "Room was locked" }), "student"),
  "SMC cancelled the cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM. Note: Room was locked",
  "smc_cancelled with a note"
);
assertEqual(
  text(view("expired"), "student", "2026-12-20"),
  "The cleaning for Tomorrow, Mon 21 Dec, 11:00 AM to 11:20 AM was not finished in time and has expired. You can book again.",
  "day label is relative to today (Tomorrow)"
);
assertEqual(
  text(view("expired"), "student", "2026-12-23"),
  "The cleaning for Mon 21 Dec, 11:00 AM to 11:20 AM was not finished in time and has expired. You can book again.",
  "day label for a past day has no prefix"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 3. Cleaner copy ─────────────────────────────────────────────");
assertEqual(
  text(view("booking_created"), "cleaner"),
  "New booking: B-223, Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "cleaner booking_created"
);
assertEqual(
  text(view("boarder_cancelled"), "cleaner"),
  "B-223 cancelled the booking for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "cleaner boarder_cancelled"
);
assertEqual(
  text(view("approved"), "cleaner"),
  "B-223 approved the cleaning for Today, Mon 21 Dec, 11:00 AM to 11:20 AM.",
  "cleaner approved"
);
assertEqual(
  text(view("smc_completed"), "cleaner"),
  "SMC marked the cleaning of B-223 for Today, Mon 21 Dec, 11:00 AM to 11:20 AM as completed.",
  "cleaner smc_completed"
);
for (const k of CLEANER_NOTIFICATION_KINDS) {
  assert(!text(view(k, { detail: "x" }), "cleaner").includes("Asha"), `cleaner ${k} never shows the booker name`);
}
assertEqual(text(view("marked_done"), "cleaner"), "Room cleaning update for B-223.", "student-only kind for a cleaner gives the fallback");
assertEqual(text(view("approved"), "student"), "Room cleaning update for B-223.", "cleaner-only kind for a student gives the fallback");
assertEqual(text(view("mystery"), "student"), "Room cleaning update for B-223.", "unknown kind (student) gives the fallback");
assertEqual(text(view("mystery"), "cleaner"), "Room cleaning update for B-223.", "unknown kind (cleaner) gives the fallback");
assertEqual(text(view("__proto__"), "student"), "Room cleaning update for B-223.", "__proto__ kind gives the fallback");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 4. Copy hygiene ─────────────────────────────────────────────");
for (const k of STUDENT_NOTIFICATION_KINDS) text(view(k, { detail: "Note" }), "student");
for (const k of CLEANER_NOTIFICATION_KINDS) text(view(k, { detail: "Note" }), "cleaner");
assert(ALL_OUTPUTS.length > 30, "hygiene sweep covers every output produced above");
assertEqual(ALL_OUTPUTS.filter((s) => DASH.test(s)).length, 0, "no output contains an em or en dash");
assertEqual(ALL_OUTPUTS.filter((s) => /roll/i.test(s)).length, 0, "no output contains roll");
assertEqual(DASH.test(APPROVAL_PROMPT), false, "approval prompt has no em or en dash");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 5. Time label ───────────────────────────────────────────────");
assertEqual(notificationTime(CREATED, TODAY), "Today, Mon 21 Dec, 11:05 AM", "created today");
assertEqual(
  notificationTime(new Date("2026-12-20T18:29:00.000Z"), TODAY),
  "Sun 20 Dec, 11:59 PM",
  "created 11:59 PM IST the day before"
);
assertEqual(
  notificationTime(new Date("2026-12-20T18:30:00.000Z"), TODAY),
  "Today, Mon 21 Dec, 12:00 AM",
  "created at IST midnight is today"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 6. Unread labels and the bell ───────────────────────────────");
// [count, bell accessible name, bell badge, home tile badge]
const LABELS: [unknown, string, string | null, string | null][] = [
  [0, "Notifications", null, null],
  [1, "Notifications, 1 unread", "1", "1 new"],
  [7, "Notifications, 7 unread", "7", "7 new"],
  [12, "Notifications, 12 unread", "12", "12 new"],
  [99, "Notifications, 99 unread", "99", "99 new"],
  [100, "Notifications, 100 unread", "99+", "99+ new"],
  [-1, "Notifications", null, null],
  [2.5, "Notifications", null, null],
  ["3", "Notifications", null, null],
  [NaN, "Notifications", null, null],
  [undefined, "Notifications", null, null],
  [null, "Notifications", null, null],
];
for (const [c, label, bell, badge] of LABELS) {
  assertEqual(bellLabel(c), label, `bellLabel(${String(c)})`);
  assertEqual(bellCount(c), bell, `bellCount(${String(c)})`);
  assertEqual(unreadBadge(c), badge, `unreadBadge(${String(c)})`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 7. List helpers ─────────────────────────────────────────────");
assertEqual(latestId([]), null, "latestId of [] is null");
assertEqual(latestId([{ id: 3 }, { id: 9 }, { id: 4 }]), 9, "latestId is the largest id");
assertEqual(hasUnread([]), false, "no rows, nothing unread");
assertEqual(hasUnread([{ readAt: CREATED }, { readAt: CREATED }]), false, "all read");
assertEqual(hasUnread([{ readAt: CREATED }, { readAt: null }]), true, "one unread");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 8. notifications-db (source) ────────────────────────────────");
{
  const raw = readFileSync(path.join(__dirname, "..", "src/lib/notifications-db.ts"), "utf-8")
    .replace(/^﻿/, "")
    .replace(/\r\n/g, "\n");
  /** Source without block and line comments, so prose never trips a matcher. */
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const SRC = stripComments(raw);

  /** Source of function NAME, from its declaration to the first `}` alone on a line. */
  const functionBody = (src: string, name: string): string => {
    const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}\\s*\\(`).exec(src);
    if (!m) return "";
    const rest = src.slice(m.index);
    const end = rest.search(/\n\}(?=\n|$)/);
    return end === -1 ? rest : rest.slice(0, end + 2);
  };

  /** Source of `const NAME = …;` up to the first `;` outside brackets. */
  const constBody = (src: string, name: string): string => {
    const m = new RegExp(`(?:^|\\n)(?:export\\s+)?const ${name}\\b[^=]*=`).exec(src);
    if (!m) return "";
    let depth = 0;
    for (let i = m.index + m[0].length; i < src.length; i++) {
      const c = src[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      else if (c === ";" && depth === 0) return src.slice(m.index, i + 1);
    }
    return src.slice(m.index);
  };

  /** A function body plus the module-level consts and functions it references (one level). */
  const withLocalRefs = (src: string, name: string): string => {
    const body = functionBody(src, name);
    if (body === "") return "";
    const decls = new Set<string>();
    const re = /(?:^|\n)(?:export\s+)?(?:async\s+)?(?:function|const)\s+(\w+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) if (m[1] !== name) decls.add(m[1]);
    const parts = [body];
    for (const d of decls) {
      if (!new RegExp(`(?<![\\w$.])${d}\\b`).test(body)) continue;
      parts.push(functionBody(src, d) || constBody(src, d));
    }
    return parts.join("\n");
  };

  /** A student read: joins the fresh, active roster row on the request's room and filters to the student recipient. */
  const studentScopeOffenders = (text: string): string[] => {
    if (text === "") return ["function not found"];
    const out: string[] = [];
    if (!/\.innerJoin\(\s*students\b/.test(text)) out.push("no innerJoin(students");
    if (!/\bROOM_KEY_SQL\b/.test(text)) out.push("no ROOM_KEY_SQL join");
    if (!/eq\(\s*students\.isActive,\s*true\s*\)/.test(text)) out.push("no students.isActive = true");
    if (!/eq\(\s*students\.id,\s*notifications\.studentId\s*\)/.test(text)) out.push("roster row not joined on notifications.studentId");
    if (!/eq\(\s*notifications\.studentId,\s*studentId\s*\)/.test(text)) out.push("no notifications.studentId filter");
    if (!/eq\(\s*notifications\.recipientType,\s*"student"\s*\)/.test(text)) out.push(`no recipientType "student" filter`);
    if (!/\.innerJoin\(\s*cleaningRequests,\s*eq\(\s*cleaningRequests\.id,\s*notifications\.requestId\s*\)/.test(text)) {
      out.push("no innerJoin(cleaningRequests on requestId");
    }
    return out;
  };

  /** A cleaner read: cleaner recipient only, and never a booker name or a phone. */
  const cleanerPrivacyOffenders = (text: string): string[] => {
    if (text === "") return ["function not found"];
    const out: string[] = [];
    if (/bookerNameSnapshot/.test(text)) out.push("selects bookerNameSnapshot");
    if (/phone/i.test(text)) out.push("mentions a phone");
    if (/\bstudents\b/.test(text)) out.push("reads students");
    if (!/eq\(\s*notifications\.recipientType,\s*"cleaner"\s*\)/.test(text)) out.push(`no recipientType "cleaner" filter`);
    if (!/eq\(\s*notifications\.cleanerId,\s*cleanerId\s*\)/.test(text)) out.push("no notifications.cleanerId filter");
    return out;
  };

  const rollNumberOffenders = (src: string): string[] => (/rollNumber|roll_number/.test(src) ? ["mentions rollNumber"] : []);
  const markReadOffenders = (text: string): string[] =>
    /\bbuildMarkNotificationsReadSql\(/.test(text) && /\bdb\.execute\(/.test(text) ? [] : ["does not db.execute(buildMarkNotificationsReadSql("];
  const unsafeOffenders = (src: string): string[] =>
    [/db\.transaction/, /now\(\)/].filter((re) => re.test(src)).map((re) => `uses ${re.source}`);

  for (const fn of ["listStudentNotifications", "countStudentUnread"]) {
    const o = studentScopeOffenders(withLocalRefs(SRC, fn));
    assert(o.length === 0, `${fn}: current room via ROOM_KEY_SQL + students.isActive, student recipient only${o.length ? ` (${o.join(", ")})` : ""}`);
  }
  assert(/isNull\(\s*notifications\.readAt\s*\)/.test(withLocalRefs(SRC, "countStudentUnread")), "countStudentUnread counts unread rows only");
  assert(/isNull\(\s*notifications\.readAt\s*\)/.test(withLocalRefs(SRC, "countCleanerUnread")), "countCleanerUnread counts unread rows only");
  for (const fn of ["listCleanerNotifications", "countCleanerUnread"]) {
    const o = cleanerPrivacyOffenders(withLocalRefs(SRC, fn));
    assert(o.length === 0, `${fn}: cleaner recipient only, no booker name, no phone${o.length ? ` (${o.join(", ")})` : ""}`);
  }
  assert(/bookerName:\s*sql<null>`NULL`/.test(functionBody(SRC, "listCleanerNotifications")), "listCleanerNotifications returns bookerName: null");
  assert(rollNumberOffenders(raw).length === 0, "the module never mentions rollNumber");
  const mr = markReadOffenders(functionBody(SRC, "markNotificationsRead"));
  assert(mr.length === 0, `markNotificationsRead runs buildMarkNotificationsReadSql(${mr.length ? ` (${mr.join(", ")})` : ""}`);
  const unsafe = unsafeOffenders(SRC);
  assert(unsafe.length === 0, `no db.transaction and no now()${unsafe.length ? ` (${unsafe.join(", ")})` : ""}`);
  assert(!/^"use server"/m.test(raw), "notifications-db is not a server-action module");

  // Negative samples: each matcher must flag them.
  const noRoomJoin = `export async function listStudentNotifications(studentId: number) {
  return db.select({ id: notifications.id }).from(notifications)
    .innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))
    .where(and(eq(notifications.recipientType, "student"), eq(notifications.studentId, studentId)));
}`;
  assert(studentScopeOffenders(withLocalRefs(noRoomJoin, "listStudentNotifications")).length > 0, "negative: a student list filtered by student_id only (no roster join) is flagged");
  const noActive = `const join = and(eq(students.id, notifications.studentId), eq(cleaningRequests.roomKey, ROOM_KEY_SQL));
export async function countStudentUnread(studentId: number) {
  return db.select({ total: count() }).from(notifications)
    .innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))
    .innerJoin(students, join)
    .where(and(eq(notifications.recipientType, "student"), eq(notifications.studentId, studentId)));
}`;
  assert(studentScopeOffenders(withLocalRefs(noActive, "countStudentUnread")).length > 0, "negative: a roster join without students.isActive is flagged");
  const goodViaRef = noActive.replace("eq(students.id, notifications.studentId),", "eq(students.id, notifications.studentId), eq(students.isActive, true),");
  assert(goodViaRef !== noActive && studentScopeOffenders(withLocalRefs(goodViaRef, "countStudentUnread")).length === 0, "control: a complete join held in a module-level const is resolved and passes");
  const noRecipient = withLocalRefs(SRC, "listStudentNotifications").replace(/eq\(notifications\.recipientType, "student"\),?/, "");
  assert(studentScopeOffenders(noRecipient).length > 0, "negative: the real student list without the recipientType filter is flagged");
  // Mutation of the real source: drop the ROOM_KEY_SQL condition.
  const mutatedSrc = SRC.replace(/,\s*eq\(cleaningRequests\.roomKey, ROOM_KEY_SQL\)/, "");
  assert(
    mutatedSrc !== SRC && studentScopeOffenders(withLocalRefs(mutatedSrc, "listStudentNotifications")).length > 0,
    "mutation: the real module without the ROOM_KEY_SQL join condition is flagged"
  );
  const leaky = `export async function listCleanerNotifications(cleanerId: number) {
  return db.select({ id: notifications.id, bookerName: cleaningRequests.bookerNameSnapshot, phone: cleaningRequests.phone })
    .from(notifications).where(and(eq(notifications.recipientType, "cleaner"), eq(notifications.cleanerId, cleanerId)));
}`;
  const leakyO = cleanerPrivacyOffenders(withLocalRefs(leaky, "listCleanerNotifications"));
  assert(leakyO.includes("selects bookerNameSnapshot") && leakyO.includes("mentions a phone"), "negative: a cleaner list with a booker name and phone is flagged");
  assert(rollNumberOffenders("db.select({ roll: students.rollNumber })").length > 0, "negative: rollNumber is flagged");
  assert(markReadOffenders("export async function markNotificationsRead() { return db.update(notifications).set({ readAt: now }); }").length > 0, "negative: a mark-read without the builder is flagged");
  assert(unsafeOffenders("await db.transaction(async (tx) => {});").length > 0, "negative: db.transaction is flagged");
  assert(unsafeOffenders("sql`SET read_at = now()`").length > 0, "negative: now() is flagged");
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
