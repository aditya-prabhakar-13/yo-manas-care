/**
 * Unit tests for pantry-history.ts and pantry-history-sql.ts (v4.0 pantry
 * history filters, hrefs, pager, view models, copy and the read conditions).
 * Run: npx tsx tests/pantry-history.test.ts
 *
 * Both modules are pure, so they are imported directly. The conditions are
 * rendered with QueryBuilder (no DB), as in tests/admin-cleaning-sql.test.ts.
 * Instants are fixed: NOW = 2026-12-22T11:50Z (5:20 PM IST, Tue 22 Dec).
 * Expected values are literals, never recomputed with the code under test.
 */
import fs from "node:fs";
import path from "node:path";
import { deepStrictEqual } from "node:assert";
import type { SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { auditLog, notifications, pantryBookings } from "../src/db/schema";
import {
  EMPTY_PANTRY_HISTORY_FILTERS,
  PANTRY_ADMIN_TABS,
  PANTRY_AUDIT_ACTION_LIST,
  PANTRY_AUDIT_LABELS,
  PANTRY_AUDIT_PAGE_SIZE,
  PANTRY_AUDIT_PATH,
  PANTRY_AVAILABILITY_PATH,
  PANTRY_EVENTS_PAGE_SIZE,
  PANTRY_HISTORY_COPY,
  PANTRY_HISTORY_FIELDS,
  PANTRY_HISTORY_PAGE_SIZE,
  PANTRY_MAX_PAGE,
  PANTRY_ROOM_INPUT_MAX,
  PANTRY_WHO_MAX,
  closerLabel,
  foundLine,
  hasPantryHistoryFilters,
  normalizePantryRoom,
  normalizeWho,
  pagerOf,
  pantryAuditHref,
  pantryAuditRows,
  pantryEventRows,
  pantryEventsHref,
  pantryHistoryHref,
  pantryStaffHistoryRows,
  parsePageParam,
  parsePantryAuditAction,
  parsePantryHistoryFilters,
  type PantryAuditDbRow,
  type PantryEventDbRow,
  type PantryHistoryDbRow,
  type PantryHistoryFilters,
} from "../src/lib/pantry-history";
import {
  escapeLikePattern,
  pantryAuditWhere,
  pantryHistoryWhere,
  pantryNoticeJoinOn,
  pantryNoticesWhere,
} from "../src/lib/pantry-history-sql";
import { PANTRY_STAFF_COPY, PANTRY_STAFF_HISTORY_PATHS } from "../src/lib/pantry-staff";

const ROOT = path.join(__dirname, "..");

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
  if (actual === expected) {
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
  try {
    deepStrictEqual(actual, expected);
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } catch {
    console.error(`  ❌ FAIL: ${message}`);
    console.error(`         Expected: ${JSON.stringify(expected)}`);
    console.error(`         Actual:   ${JSON.stringify(actual)}`);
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

const NOW = new Date("2026-12-22T11:50:00.000Z");

const qb = new QueryBuilder();
const renderBk = (cond: SQL | undefined) =>
  qb.select({ id: pantryBookings.id }).from(pantryBookings).where(cond).toSQL();
const renderNotice = (cond: SQL | undefined) =>
  qb.select({ id: notifications.id }).from(notifications).where(cond).toSQL();
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

/** The balanced `open`…`close` span starting at the first `open` at or after `from`. */
function balanced(s: string, from: number, open: string, close: string): { start: number; end: number } | null {
  const start = s.indexOf(open, from);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) {
      depth--;
      if (depth === 0) return { start, end: i };
    }
  }
  return null;
}

/**
 * The body of `export async function name(...)`, sliced by balanced braces.
 * The `{` of a return type such as `Promise<{ rows; total }>` sits inside
 * angle brackets, so the body is the first `{` outside them.
 */
function functionBody(src: string, name: string): string | null {
  const m = new RegExp(`export\\s+async\\s+function\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  const params = balanced(src, m.index + m[0].length - 1, "(", ")");
  if (!params) return null;
  let angle = 0;
  let open = -1;
  for (let i = params.end + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "<") angle++;
    else if (c === ">" && src[i - 1] !== "=") angle--;
    else if (c === "{" && angle === 0) {
      open = i;
      break;
    }
  }
  if (open < 0) return null;
  const body = balanced(src, open, "{", "}");
  return body ? src.slice(body.start + 1, body.end) : null;
}

/** The whitespace-free text of the statement that starts with `head` (up to its `;`), or null. */
function statementOf(body: string | null, head: string): string | null {
  if (body === null) return null;
  const flat = body.replace(/\s+/g, "");
  const at = flat.indexOf(head.replace(/\s+/g, ""));
  if (at < 0) return null;
  const end = flat.indexOf(";", at);
  return end < 0 ? null : flat.slice(at, end);
}

/** The whitespace-free argument text of every `.leftJoin(...)` call in `flat`. */
function leftJoinsOf(flat: string): string[] {
  const out: string[] = [];
  for (const m of flat.matchAll(/\.leftJoin\(/g)) {
    const r = balanced(flat, m.index! + m[0].length - 1, "(", ")");
    if (r) out.push(flat.slice(r.start + 1, r.end));
  }
  return out;
}

/** The keys of the first `.select({...})` in `flat`, sorted. */
function selectKeysOf(flat: string | null): string[] | null {
  if (flat === null) return null;
  const at = flat.indexOf(".select(");
  if (at < 0) return null;
  const r = balanced(flat, at, "{", "}");
  if (!r) return null;
  return flat
    .slice(r.start + 1, r.end)
    .split(",")
    .filter((p) => p !== "")
    .map((p) => p.split(":")[0])
    .sort();
}

const F = (over: Partial<PantryHistoryFilters>): PantryHistoryFilters => ({
  ...EMPTY_PANTRY_HISTORY_FILTERS,
  ...over,
});

const ALL_FILTERS: PantryHistoryFilters = {
  from: "2026-12-01",
  to: "2026-12-22",
  who: "Asha K",
  room: "B-223",
  status: "ended",
  closedBy: "smc",
};

function runTests() {
  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n1. Constants and copy");
  {
    assertDeepEqual(
      PANTRY_STAFF_HISTORY_PATHS,
      { smc: "/smc/pantry/history", admin: "/admin/pantry/history" },
      "PANTRY_STAFF_HISTORY_PATHS"
    );
    assertDeepEqual(
      PANTRY_ADMIN_TABS,
      [
        { href: "/admin/pantry", label: "Status" },
        { href: "/admin/pantry/history", label: "Bookings" },
        { href: "/admin/pantry/availability", label: "Availability" },
        { href: "/admin/pantry/audit", label: "Audit log" },
      ],
      "PANTRY_ADMIN_TABS"
    );
    assertEqual(PANTRY_AVAILABILITY_PATH, "/admin/pantry/availability", "Availability path");
    assertEqual(PANTRY_AUDIT_PATH, "/admin/pantry/audit", "Audit path");
    assertEqual(PANTRY_HISTORY_PAGE_SIZE, 25, "History page size 25");
    assertEqual(PANTRY_EVENTS_PAGE_SIZE, 50, "Events page size 50");
    assertEqual(PANTRY_AUDIT_PAGE_SIZE, 50, "Audit page size 50");
    assertEqual(PANTRY_MAX_PAGE, 1000, "Max page 1000");
    assertEqual(PANTRY_WHO_MAX, 50, "Who max 50");
    assertEqual(PANTRY_ROOM_INPUT_MAX, 24, "Room input max 24");
    assertDeepEqual(
      PANTRY_HISTORY_FIELDS,
      { from: "from", to: "to", who: "who", room: "room", status: "status", closedBy: "closedBy", page: "page" },
      "PANTRY_HISTORY_FIELDS"
    );
    assertEqual(PANTRY_STAFF_COPY.historyLink, "Booking history", "PANTRY_STAFF_COPY.historyLink");
    assertEqual(PANTRY_HISTORY_COPY.smcTitle, "Pantry history", "smcTitle");
    assertEqual(PANTRY_HISTORY_COPY.intro, "Every pantry booking, newest first. Times are in IST.", "intro");
    assertEqual(PANTRY_HISTORY_COPY.roomPlaceholder, "B or B-223", "roomPlaceholder");
    assertEqual(PANTRY_HISTORY_COPY.emptyFiltered, "No bookings match these filters.", "emptyFiltered");
    assertEqual(PANTRY_HISTORY_COPY.loadErrorTitle, "History unavailable", "loadErrorTitle");

    const texts: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") texts.push(v);
      else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(PANTRY_HISTORY_COPY);
    assert(texts.length >= 50, `Walked every nested copy value (${texts.length})`);
    const hasDash = (t: string) => /[\u2013\u2014]/.test(t);
    // "SMC" is the role's proper acronym (closer option label), not shouting.
    const ACRONYMS = ["SMC"];
    const isAllCaps = (t: string) => /[A-Z]/.test(t) && t === t.toUpperCase() && !ACRONYMS.includes(t);
    assert(texts.every((t) => !hasDash(t)), "No copy value contains an en or em dash");
    assert(texts.every((t) => !isAllCaps(t)), "No copy value is ALL CAPS");
    assert(hasDash("a \u2014 b") && hasDash("a \u2013 b"), "Negative check: en and em dashes are flagged");
    assert(isAllCaps("APPLY FILTERS"), "Negative check: an ALL CAPS value is flagged");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n2. normalizeWho and normalizePantryRoom");
  {
    assertEqual(normalizeWho("  Asha   K "), "Asha K", "Who is trimmed and whitespace collapsed");
    assertEqual(normalizeWho("a".repeat(50)), "a".repeat(50), "50 characters are accepted");
    assertEqual(normalizeWho("a".repeat(51)), null, "51 characters give null");
    assertEqual(normalizeWho("a\u0001"), null, "A C0 control gives null");
    assertEqual(normalizeWho("a\u007F"), null, "DEL gives null");
    assertEqual(normalizeWho(""), null, "Empty gives null");
    assertEqual(normalizeWho("   "), null, "Whitespace gives null");
    assertEqual(normalizeWho(5), null, "A number gives null");
    assertEqual(normalizeWho(["a"]), null, "An array gives null");

    assertEqual(normalizePantryRoom("b"), "B", "A block letter alone");
    assertEqual(normalizePantryRoom("b 223"), "B-223", "b 223");
    assertEqual(normalizePantryRoom(" B - 223 "), "B-223", " B - 223 ");
    assertEqual(normalizePantryRoom("b223"), "B-223", "b223");
    assertEqual(normalizePantryRoom("BB"), "B-B", "BB is block B room B (the snapshot shape allows it)");
    assertEqual(normalizePantryRoom("B-"), null, "B- gives null");
    assertEqual(normalizePantryRoom("1-223"), null, "1-223 gives null");
    assertEqual(normalizePantryRoom("B-22@"), null, "B-22@ gives null");
    assertEqual(normalizePantryRoom("??"), null, "?? gives null");
    assertEqual(normalizePantryRoom(12), null, "A number gives null");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n3. parsePantryHistoryFilters");
  {
    const ok = parsePantryHistoryFilters({
      from: "2026-12-01",
      to: "2026-12-22",
      who: "  Asha   K ",
      room: "b 223",
      status: "ended",
      closedBy: "smc",
      page: "3",
    });
    assertDeepEqual(ok.filters, ALL_FILTERS, "All-valid query gives the literal filters");
    assertEqual(ok.page, 3, "All-valid query keeps page 3");
    assertDeepEqual(ok.ignored, [], "All-valid query ignores nothing");

    const bad = parsePantryHistoryFilters({
      from: "2026-13-01",
      who: "x".repeat(51),
      room: "??",
      status: "open",
      closedBy: "guard",
    });
    assertDeepEqual(bad.filters, EMPTY_PANTRY_HISTORY_FILTERS, "Invalid values are dropped");
    assertDeepEqual(bad.ignored, ["from", "who", "room", "status", "closedBy"], "Each invalid field is listed by name");
    assertDeepEqual(parsePantryHistoryFilters({ to: "x" }).ignored, ["to"], "An invalid to date is listed");

    const arr = parsePantryHistoryFilters({ who: ["a", "b"], status: ["active"], page: ["2"] });
    assertDeepEqual(arr.filters, EMPTY_PANTRY_HISTORY_FILTERS, "Array values are dropped");
    assertDeepEqual(arr.ignored, ["who", "status", "page"], "Array values are listed");
    assertEqual(arr.page, 1, "An array page gives page 1");

    const rev = parsePantryHistoryFilters({ from: "2026-12-22", to: "2026-12-01" });
    assertEqual(rev.filters.from, null, "Reversed range drops from");
    assertEqual(rev.filters.to, null, "Reversed range drops to");
    assertDeepEqual(rev.ignored, ["date range"], "Reversed range is listed as date range");

    const same = parsePantryHistoryFilters({ from: "2026-12-21", to: "2026-12-21" });
    assertEqual(same.filters.from, "2026-12-21", "from equal to to keeps from");
    assertEqual(same.filters.to, "2026-12-21", "from equal to to keeps to");
    assertDeepEqual(same.ignored, [], "from equal to to ignores nothing");

    for (const p of ["0", "1001", "1e3", "-1", "2.5"]) {
      const r = parsePantryHistoryFilters({ page: p });
      assertEqual(r.page, 1, `page ${JSON.stringify(p)} gives page 1`);
      assertDeepEqual(r.ignored, ["page"], `page ${JSON.stringify(p)} is listed`);
    }
    const max = parsePantryHistoryFilters({ page: "1000" });
    assertEqual(max.page, 1000, "page 1000 is accepted");
    assertDeepEqual(max.ignored, [], "page 1000 is not listed");

    const empty = parsePantryHistoryFilters({});
    assertDeepEqual(empty.filters, EMPTY_PANTRY_HISTORY_FILTERS, "Empty query gives EMPTY filters");
    assertEqual(empty.page, 1, "Empty query gives page 1");
    assertDeepEqual(empty.ignored, [], "Empty query ignores nothing");

    const blank = parsePantryHistoryFilters({ who: "   ", room: "", status: " " });
    assertDeepEqual(blank.filters, EMPTY_PANTRY_HISTORY_FILTERS, "Blank values are unset");
    assertDeepEqual(blank.ignored, [], "Blank values are not listed");

    assertEqual(parsePantryHistoryFilters({ room: "c" }).filters.room, "C", "A block filter is kept");
    assertEqual(hasPantryHistoryFilters(EMPTY_PANTRY_HISTORY_FILTERS), false, "Empty filters: none set");
    assertEqual(hasPantryHistoryFilters(F({ closedBy: "admin" })), true, "closedBy alone counts as set");
    assertEqual(hasPantryHistoryFilters(F({ who: "a" })), true, "who alone counts as set");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n4. Hrefs, page param and audit action");
  {
    assertEqual(
      pantryHistoryHref("smc", ALL_FILTERS, 3),
      "/smc/pantry/history?from=2026-12-01&to=2026-12-22&who=Asha+K&room=B-223&status=ended&closedBy=smc&page=3",
      "SMC history href with every filter, fixed order"
    );
    assertEqual(
      pantryHistoryHref("admin", F({ status: "active" }), 1),
      "/admin/pantry/history?status=active",
      "Page 1 is omitted"
    );
    assertEqual(pantryHistoryHref("admin", EMPTY_PANTRY_HISTORY_FILTERS), "/admin/pantry/history", "Empty filters give the bare path");
    const href = pantryHistoryHref("smc", ALL_FILTERS, 3);
    const back = parsePantryHistoryFilters(
      Object.fromEntries(new URL(href, "http://localhost").searchParams.entries())
    );
    assertDeepEqual(back.filters, ALL_FILTERS, "Round trip: parsed href gives the same filters");
    assertEqual(back.page, 3, "Round trip: same page");
    assertDeepEqual(back.ignored, [], "Round trip: nothing ignored");
    assertThrows(() => pantryHistoryHref("guard" as never, ALL_FILTERS), "Unknown role throws");
    assertThrows(() => pantryHistoryHref("toString" as never, ALL_FILTERS), "Prototype key role throws");

    assertDeepEqual(parsePageParam(undefined), { page: 1, ignored: false }, "Absent page: 1, not ignored");
    assertDeepEqual(parsePageParam("2"), { page: 2, ignored: false }, "page 2");
    assertDeepEqual(parsePageParam("0"), { page: 1, ignored: true }, "page 0 ignored");
    assertDeepEqual(parsePageParam("1001"), { page: 1, ignored: true }, "page 1001 ignored");
    assertDeepEqual(parsePageParam(["2"]), { page: 1, ignored: true }, "Array page ignored");

    assertEqual(pantryAuditHref(null), "/admin/pantry/audit", "Audit href bare");
    assertEqual(
      pantryAuditHref("pantry_booking_closed", 2),
      "/admin/pantry/audit?action=pantry_booking_closed&page=2",
      "Audit href with action and page, fixed order"
    );
    assertEqual(pantryAuditHref(null, 4), "/admin/pantry/audit?page=4", "Audit href page only");
    assertEqual(pantryEventsHref(), "/admin/pantry/availability", "Events href bare");
    assertEqual(pantryEventsHref(1), "/admin/pantry/availability", "Events href page 1 omitted");
    assertEqual(pantryEventsHref(3), "/admin/pantry/availability?page=3", "Events href page 3");

    assertDeepEqual(
      PANTRY_AUDIT_ACTION_LIST,
      ["pantry_booking_closed", "pantry_booking_disabled", "pantry_booking_enabled"],
      "PANTRY_AUDIT_ACTION_LIST"
    );
    assertDeepEqual(
      PANTRY_AUDIT_LABELS,
      {
        pantry_booking_closed: "Booking closed",
        pantry_booking_disabled: "Booking disabled",
        pantry_booking_enabled: "Booking enabled",
      },
      "PANTRY_AUDIT_LABELS"
    );
    for (const a of ["pantry_booking_closed", "pantry_booking_disabled", "pantry_booking_enabled"]) {
      assertEqual(parsePantryAuditAction(a), a, `parsePantryAuditAction(${a})`);
    }
    assertEqual(parsePantryAuditAction("update_cleaning_schedule"), null, "A cleaning action gives null");
    assertEqual(parsePantryAuditAction("__proto__"), null, "__proto__ gives null");
    assertEqual(parsePantryAuditAction("toString"), null, "toString gives null");
    assertEqual(parsePantryAuditAction(["pantry_booking_closed"]), null, "An array gives null");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n5. pagerOf and foundLine");
  {
    assertDeepEqual(
      pagerOf({ page: 1, total: 0, size: 25 }),
      { page: 1, totalPages: 1, prevPage: null, nextPage: null, pastEnd: false },
      "Total 0: one page, no prev or next"
    );
    assertDeepEqual(
      pagerOf({ page: 1, total: 26, size: 25 }),
      { page: 1, totalPages: 2, prevPage: null, nextPage: 2, pastEnd: false },
      "Total 26, page 1: next 2"
    );
    assertDeepEqual(
      pagerOf({ page: 2, total: 26, size: 25 }),
      { page: 2, totalPages: 2, prevPage: 1, nextPage: null, pastEnd: false },
      "Total 26, page 2: prev 1, no next"
    );
    assertDeepEqual(
      pagerOf({ page: 5, total: 26, size: 25 }),
      { page: 5, totalPages: 2, prevPage: 2, nextPage: null, pastEnd: true },
      "Total 26, page 5: past the end, prev 2"
    );
    assertDeepEqual(
      pagerOf({ page: 1, total: 25, size: 25 }),
      { page: 1, totalPages: 1, prevPage: null, nextPage: null, pastEnd: false },
      "Total 25: exactly one page"
    );
    assertEqual(foundLine(1, 1, 1), "1 booking found. Page 1 of 1.", "foundLine singular");
    assertEqual(foundLine(0, 1, 1), "0 bookings found. Page 1 of 1.", "foundLine zero");
    assertEqual(foundLine(26, 2, 2), "26 bookings found. Page 2 of 2.", "foundLine plural");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n6. View models");
  {
    const base: PantryHistoryDbRow = {
      id: 7,
      nameSnapshot: "Asha K",
      rollNumberSnapshot: "21CS001",
      blockRoomSnapshot: "B-223",
      status: "ended",
      startedAt: new Date("2026-12-21T18:20:00.000Z"),
      endedAt: new Date("2026-12-21T18:50:00.000Z"),
      closedByType: "boarder",
      closeReason: null,
      closerSmcRoll: null,
      closerAdminName: null,
    };
    const [cross] = pantryStaffHistoryRows([base], NOW);
    assertDeepEqual(
      cross,
      {
        id: 7,
        ref: "P-7",
        name: "Asha K",
        rollNumber: "21CS001",
        room: "B-223",
        dateLabel: "Mon 21 Dec",
        startTime: "11:50 PM",
        endLabel: "Today, Tue 22 Dec, 12:20 AM",
        duration: "30 min",
        statusLabel: "Ended",
        statusClass: "tag",
        closedBy: "Boarder",
        reason: null,
      },
      "Cross-midnight ended row: end label has the day prefix"
    );

    const [same] = pantryStaffHistoryRows(
      [
        {
          ...base,
          id: 8,
          startedAt: new Date("2026-12-22T04:30:00.000Z"),
          endedAt: new Date("2026-12-22T05:15:00.000Z"),
          closedByType: "smc",
          closerSmcRoll: "22ME010",
          closeReason: "  Keys returned late  ",
        },
      ],
      NOW
    );
    assertEqual(same.dateLabel, "Today, Tue 22 Dec", "Same-day row: date label today");
    assertEqual(same.startTime, "10:00 AM", "Same-day row: start time");
    assertEqual(same.endLabel, "10:45 AM", "Same-day row: bare end time");
    assertEqual(same.duration, "45 min", "Same-day row: duration");
    assertEqual(same.closedBy, "SMC 22ME010", "SMC closer with roll");
    assertEqual(same.reason, "Keys returned late", "Reason is trimmed");

    const [active] = pantryStaffHistoryRows(
      [
        {
          ...base,
          id: 9,
          status: "active",
          startedAt: new Date("2026-12-22T10:45:00.000Z"),
          endedAt: null,
          closedByType: null,
        },
      ],
      NOW
    );
    assertEqual(active.endLabel, "Still active", "Active row: Still active");
    assertEqual(active.duration, "1 h 5 min", "Active row: running duration to NOW");
    assertEqual(active.statusLabel, "Active", "Active row: status label");
    assertEqual(active.statusClass, "tag tag-lime", "Active row: lime tag");
    assertEqual(active.closedBy, null, "Active row: no closer");
    assertEqual(active.reason, null, "Active row: no reason");

    const [adminNamed] = pantryStaffHistoryRows([{ ...base, closedByType: "admin", closerAdminName: "warden" }], NOW);
    assertEqual(adminNamed.closedBy, "Admin warden", "Admin closer with username");
    const [smcNull] = pantryStaffHistoryRows([{ ...base, closedByType: "smc", closerSmcRoll: null }], NOW);
    assertEqual(smcNull.closedBy, "SMC", "SMC closer with a null join");
    const [adminNull] = pantryStaffHistoryRows([{ ...base, closedByType: "admin", closerAdminName: null }], NOW);
    assertEqual(adminNull.closedBy, "Admin", "Admin closer with a null join");
    const [unknown] = pantryStaffHistoryRows([{ ...base, closedByType: "guard" }], NOW);
    assertEqual(unknown.closedBy, null, "Unknown closer type gives null");
    const [blankReason] = pantryStaffHistoryRows([{ ...base, closeReason: "   " }], NOW);
    assertEqual(blankReason.reason, null, "A blank reason gives null");
    assertEqual(closerLabel("smc", "", null), "SMC", "closerLabel: empty roll gives SMC");
    assertEqual(closerLabel(null, null, null), null, "closerLabel: null type gives null");

    const ev = (over: Partial<PantryEventDbRow>): PantryEventDbRow => ({
      id: 1,
      action: "disabled",
      reason: "Maintenance",
      actorType: "smc",
      createdAt: new Date("2026-12-22T09:00:00.000Z"),
      smcRoll: "21CS001",
      adminName: null,
      ...over,
    });
    const events = pantryEventRows(
      [
        ev({}),
        ev({ id: 2, action: "enabled", reason: null, actorType: "admin", smcRoll: null, adminName: null }),
        ev({ id: 3, action: "paused", actorType: "system", createdAt: new Date("2026-12-20T09:00:00.000Z") }),
      ],
      NOW
    );
    assertDeepEqual(
      events[0],
      {
        id: 1,
        when: "Today, Tue 22 Dec, 2:30 PM",
        actionLabel: "Booking disabled",
        tagClass: "tag tag-ink",
        reason: "Maintenance",
        by: "SMC 21CS001",
      },
      "Disabled event row"
    );
    assertEqual(events[1].actionLabel, "Booking enabled", "Enabled event label");
    assertEqual(events[1].tagClass, "tag tag-lime", "Enabled event tag");
    assertEqual(events[1].reason, null, "Enabled event without reason");
    assertEqual(events[1].by, "Admin", "Admin event with a null join");
    assertEqual(events[2].actionLabel, "paused", "Unknown action stays raw");
    assertEqual(events[2].by, null, "Unknown actor type gives null");
    assertEqual(events[2].when, "Sun 20 Dec, 2:30 PM", "Event when on another day");

    const au = (over: Partial<PantryAuditDbRow>): PantryAuditDbRow => ({
      id: 1,
      createdAt: new Date("2026-12-22T09:00:00.000Z"),
      actorType: "smc",
      actorId: "smc:21CS001",
      action: "pantry_booking_closed",
      targetType: "pantry_booking",
      targetId: "12",
      details: JSON.stringify({ studentId: 5, reason: "Keys returned late" }),
      ...over,
    });
    const audits = pantryAuditRows(
      [
        au({}),
        au({
          id: 2,
          actorType: "admin",
          actorId: "warden",
          action: "pantry_booking_enabled",
          targetType: "pantry_settings",
          targetId: "1",
          details: JSON.stringify({ previousReason: "Maintenance" }),
        }),
        au({ id: 3, details: JSON.stringify({ studentId: 5, reason: null }) }),
        au({ id: 4, details: "{not json" }),
        au({ id: 5, details: "[1,2]" }),
        au({ id: 6, details: JSON.stringify({ reason: 5 }) }),
        au({ id: 7, targetId: "0", details: null }),
        au({ id: 8, action: "something_else", targetType: null, targetId: null, details: "\"text\"" }),
      ],
      NOW
    );
    assertDeepEqual(
      audits[0],
      {
        id: 1,
        when: "Today, Tue 22 Dec, 2:30 PM",
        actionLabel: "Booking closed",
        by: "SMC 21CS001",
        target: "P-12",
        detail: "Reason: Keys returned late",
      },
      "Close audit row"
    );
    assertEqual(audits[1].actionLabel, "Booking enabled", "Enable audit label");
    assertEqual(audits[1].by, "Admin warden", "Admin actor label");
    assertEqual(audits[1].target, "Pantry settings", "Settings target");
    assertEqual(audits[1].detail, "Previous reason: Maintenance", "Enable details previousReason");
    assertEqual(audits[2].detail, "No reason given", "Null reason gives No reason given");
    assertEqual(audits[3].detail, "", "Malformed JSON gives empty detail");
    assertEqual(audits[4].detail, "", "An array gives empty detail");
    assertEqual(audits[5].detail, "", "A non-string reason gives empty detail");
    assertEqual(audits[6].target, "0", "Target 0 stays raw");
    assertEqual(audits[6].detail, "", "Null details give empty detail");
    assertEqual(audits[7].actionLabel, "something_else", "Unknown audit action stays raw");
    assertEqual(audits[7].target, "", "No target gives empty");
    assertEqual(audits[7].detail, "", "A JSON string gives empty detail");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n7. SQL conditions");
  {
    assertEqual(escapeLikePattern("a\\b%c_d"), "a\\\\b\\%c\\_d", "escapeLikePattern escapes \\, % and _");
    assertEqual(pantryHistoryWhere(EMPTY_PANTRY_HISTORY_FILTERS), undefined, "No filters give undefined");

    const who = renderBk(pantryHistoryWhere(F({ who: "b_c%" })));
    assertDeepEqual(who.params, ["%b\\_c\\%%", "%b\\_c\\%%"], "who binds the escaped pattern twice");
    assertEqual(occurrences(who.sql, " ilike "), 2, "who uses two ilike");
    assert(who.sql.includes(`"name_snapshot" ilike $`), "who matches name_snapshot");
    assert(who.sql.includes(`"roll_number_snapshot" ilike $`), "who matches roll_number_snapshot");
    assert(who.sql.includes(" or "), "who ORs name and roll");

    const block = renderBk(pantryHistoryWhere(F({ room: "B" })));
    assertDeepEqual(block.params, ["B-%"], "Block binds B-%");
    assert(block.sql.includes(`"block_room_snapshot" like $`), "Block uses like");
    const room = renderBk(pantryHistoryWhere(F({ room: "B-223" })));
    assertDeepEqual(room.params, ["B-223"], "Room binds B-223");
    assert(room.sql.includes(`"block_room_snapshot" = $`), "Room uses =");

    const dates = renderBk(pantryHistoryWhere(F({ from: "2026-12-21", to: "2026-12-21" })));
    assertDeepEqual(
      dates.params,
      ["2026-12-20T18:30:00.000Z", "2026-12-21T18:30:00.000Z"],
      "from and to bind IST midnights (to inclusive)"
    );
    assert(dates.sql.includes(`"started_at" >= $`), "from uses >= on started_at");
    assert(dates.sql.includes(`"started_at" < $`), "to uses < on started_at");

    const sc = renderBk(pantryHistoryWhere(F({ status: "ended", closedBy: "admin" })));
    assertDeepEqual(sc.params, ["ended", "admin"], "status and closedBy bind their values");
    assert(sc.sql.includes(`"status" = $`) && sc.sql.includes(`"closed_by_type" = $`), "status and closedBy use =");

    const all = renderBk(
      pantryHistoryWhere({ from: "2026-12-01", to: "2026-12-22", who: "Zed_9", room: "Q-77", status: "ended", closedBy: "admin" })
    );
    assertEqual(all.params.length, 7, "All filters bind 7 params");
    for (const v of ["2026-", "Zed", "Q-77", "ended", "admin", "'"]) {
      assert(!all.sql.includes(v), `No user value in the SQL text (${v})`);
    }
    assert(!all.sql.includes("now()"), "No server clock in the history condition");

    assertThrows(() => pantryHistoryWhere(F({ room: "b-223" })), "Unnormalized room throws");
    assertThrows(() => pantryHistoryWhere(F({ status: "open" as never })), "Invalid status throws");
    assertThrows(() => pantryHistoryWhere(F({ closedBy: "guard" as never })), "Invalid closedBy throws");
    assertThrows(() => pantryHistoryWhere(F({ who: " a" })), "Unnormalized who throws");
    assertThrows(() => pantryHistoryWhere(F({ from: "x" })), "Invalid from throws");
    assertThrows(() => pantryHistoryWhere(F({ to: "2026-02-30" })), "Invalid to throws");

    const audit0 = qb.select({ id: auditLog.id }).from(auditLog).where(pantryAuditWhere(null)).toSQL();
    assertEqual(audit0.params.length, 3, "pantryAuditWhere(null) binds the 3 pantry actions");
    assertDeepEqual(
      audit0.params,
      ["pantry_booking_closed", "pantry_booking_disabled", "pantry_booking_enabled"],
      "pantryAuditWhere(null) params"
    );
    assert(audit0.sql.includes(`"audit_log"."action" in (`), "pantryAuditWhere uses IN on audit_log.action");
    const audit1 = qb.select({ id: auditLog.id }).from(auditLog).where(pantryAuditWhere("pantry_booking_disabled")).toSQL();
    assertEqual(audit1.params.length, 4, "A valid action adds a fourth param");
    assertEqual(audit1.params[3], "pantry_booking_disabled", "The fourth param is the action");
    assertThrows(() => pantryAuditWhere("update_cleaning_schedule"), "A cleaning action throws");
    assertThrows(() => pantryAuditWhere("__proto__"), "__proto__ throws");

    const SINCE = new Date("2026-12-15T11:50:00.000Z");
    const notice = renderNotice(pantryNoticesWhere({ studentId: 42, since: SINCE }));
    assert(notice.params.includes(42), "Notices bind the student id");
    assert(notice.params.includes("student"), "Notices bind recipient student");
    assert(notice.params.includes("pantry_closed"), "Notices bind kind pantry_closed");
    assert(notice.params.includes("2026-12-15T11:50:00.000Z"), "Notices bind since as ISO");
    assert(notice.sql.includes(`"notifications"."student_id" = $`), "Notices scope to the student");
    assert(notice.sql.includes(`"read_at" is null`), "Notices always include unread rows");
    assert(notice.sql.includes(`"pantry_booking_id" is not null`), "Notices only pantry rows");
    assert(notice.sql.includes(`"created_at" >= $`), "Read rows only inside the window");
    assert(!notice.sql.includes("42"), "Student id is never in the SQL text");
    for (const id of [0, -1, 1.5, 2147483648]) {
      assertThrows(() => pantryNoticesWhere({ studentId: id, since: SINCE }), `studentId ${id} throws`);
    }
    assertThrows(() => pantryNoticesWhere({ studentId: 1, since: new Date("x") }), "Invalid since throws");

    const join = qb
      .select({ id: notifications.id })
      .from(notifications)
      .innerJoin(pantryBookings, pantryNoticeJoinOn)
      .toSQL();
    assert(join.sql.includes(`"pantry_bookings"."id" = "notifications"."pantry_booking_id"`), "Join on pantry_booking_id");
    assert(join.sql.includes(`"pantry_bookings"."student_id" = "notifications"."student_id"`), "Join on student_id");
    assertEqual(join.params.length, 0, "Join binds no params");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n8. Source checks");
  {
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const hist = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-history.ts"), "utf8"));
    const histSql = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-history-sql.ts"), "utf8"));

    const forbiddenImport = /from\s+["'](?:@\/db(?:\/[^"']*)?|next\/[^"']*|\.\/pantry-db|\.\/pantry-sql)["']/;
    const clock = /Date\.now\(|new Date\(/;
    const dbIndexImport = /from\s+["']@\/db["']/;
    const schemaImport = /from\s+["']@\/db\/schema["']/;
    const rawSql = /sql\.raw\b|db\.execute\b|["']use server["']/;
    const ownImports = /from\s+["']\.\/pantry-(?:db|sql)["']/;

    assert(!forbiddenImport.test(hist), "pantry-history.ts imports no @/db, next/, ./pantry-db or ./pantry-sql");
    assert(!clock.test(hist), "pantry-history.ts never reads the clock");
    assert(schemaImport.test(histSql), "pantry-history-sql.ts imports @/db/schema");
    assert(!dbIndexImport.test(histSql), "pantry-history-sql.ts does not import @/db");
    assert(!rawSql.test(histSql), "pantry-history-sql.ts has no sql.raw, db.execute or use server");
    assert(!ownImports.test(histSql), "pantry-history-sql.ts imports no ./pantry-db or ./pantry-sql");

    assert(forbiddenImport.test(`import { db } from "@/db";`), "Negative check: an @/db import is flagged");
    assert(forbiddenImport.test(`import { x } from "@/db/schema";`), "Negative check: an @/db/schema import is flagged");
    assert(forbiddenImport.test(`import { redirect } from "next/navigation";`), "Negative check: a next/ import is flagged");
    assert(forbiddenImport.test(`import { x } from "./pantry-sql";`), "Negative check: a ./pantry-sql import is flagged");
    assert(clock.test("const t = new Date();") && clock.test("Date.now()"), "Negative check: clock reads are flagged");
    assert(dbIndexImport.test(`import { db } from "@/db";`), "Negative check: the @/db index import is flagged");
    assert(!dbIndexImport.test(`import { auditLog } from "@/db/schema";`), "Negative check: @/db/schema is not the index");
    assert(rawSql.test("sql.raw(x)") && rawSql.test("db.execute(q)") && rawSql.test(`"use server";`), "Negative check: raw SQL markers are flagged");
    assert(ownImports.test(`import { x } from "./pantry-db";`), "Negative check: a ./pantry-db import is flagged");
    assert(stripComments("/* new Date( */ const a = 1;").indexOf("new Date(") === -1, "Negative check: comments are stripped");
  }

  // ───────────────────────────────────────────────────────────────────────────
  console.log("\n9. Readers (pantry-history-db.ts)");
  {
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const readerSrc = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-history-db.ts"), "utf8"));

    const EXPECTED_EXPORTS = ["listPantryAudit", "listPantryAvailabilityEvents", "listPantryBookingHistory"];
    const FORBIDDEN: Array<[string, RegExp]> = [
      ["db.execute", /\bdb\.execute\b/],
      ["sql.raw", /\bsql\.raw\b/],
      ["db.batch", /\bdb\.batch\b/],
      ["db.transaction", /\bdb\.transaction\b/],
      ["use server", /["']use server["']/],
      ["phone", /phone/i],
      ["passwordHash", /passwordHash|password_hash/],
      ["students", /\bstudents\b/],
    ];
    const SMC_GATE = `.leftJoin(smcUsers,and(eq(pantryBookings.closedByType,"smc"),eq(smcUsers.id,pantryBookings.closedById)))`;
    const ADMIN_GATE = `.leftJoin(admins,and(eq(pantryBookings.closedByType,"admin"),eq(admins.id,pantryBookings.closedById)))`;
    const EV_SMC_GATE = `.leftJoin(smcUsers,and(eq(pantryAvailabilityEvents.actorType,"smc"),eq(smcUsers.id,pantryAvailabilityEvents.actorId)))`;
    const EV_ADMIN_GATE = `.leftJoin(admins,and(eq(pantryAvailabilityEvents.actorType,"admin"),eq(admins.id,pantryAvailabilityEvents.actorId)))`;
    const joinArgs = (j: string) => j.slice(".leftJoin(".length, -1);

    const exportsOf = (src: string): string[] => {
      const names = [...src.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+(\w+)/gm)].map(
        (m) => m[1]
      );
      if (/\bexport\s*\{|\bexport\s+default\b|\bexport\s*\*/.test(src)) names.push("<re-export>");
      return names.sort();
    };
    /** Each join is one of the gated forms, and each gated form appears exactly once. */
    const joinsGated = (flat: string | null, gates: string[]) => {
      if (flat === null) return false;
      const joins = leftJoinsOf(flat);
      const want = gates.map(joinArgs);
      return joins.length === gates.length && want.every((g) => joins.filter((j) => j === g).length === 1);
    };

    const checks = (src: string): Record<string, boolean> => {
      const bk = functionBody(src, "listPantryBookingHistory");
      const ev = functionBody(src, "listPantryAvailabilityEvents");
      const au = functionBody(src, "listPantryAudit");
      const bkFlat = bk === null ? null : bk.replace(/\s+/g, "");
      const auFlat = au === null ? null : au.replace(/\s+/g, "");
      const bkCount = statementOf(bk, "const [countRow]");
      const bkRows = statementOf(bk, "const rows");
      const evCount = statementOf(ev, "const [countRow]");
      const evRows = statementOf(ev, "const rows");
      const auCount = statementOf(au, "const [countRow]");
      const auRows = statementOf(au, "const rows");
      const has = (s: string | null, needle: string) => s !== null && s.includes(needle);
      return {
        closedWorld: JSON.stringify(exportsOf(src)) === JSON.stringify(EXPECTED_EXPORTS),
        noForbidden: FORBIDDEN.every(([, re]) => !re.test(src)),
        bkWhere:
          has(bkFlat, "constwhere=pantryHistoryWhere(filters);") &&
          has(bkCount, ".from(pantryBookings).where(where)") &&
          has(bkCount, "count()") &&
          has(bkRows, ".where(where)") &&
          bkFlat !== null &&
          occurrences(bkFlat, ".where(") === 2,
        bkJoins: joinsGated(bkRows, [SMC_GATE, ADMIN_GATE]) && has(bkRows, SMC_GATE) && has(bkRows, ADMIN_GATE),
        bkSelect:
          JSON.stringify(selectKeysOf(bkRows)) ===
          JSON.stringify(
            [
              "id",
              "nameSnapshot",
              "rollNumberSnapshot",
              "blockRoomSnapshot",
              "status",
              "startedAt",
              "endedAt",
              "closedByType",
              "closeReason",
              "closerSmcRoll",
              "closerAdminName",
            ].sort()
          ) &&
          has(bkRows, "closerSmcRoll:smcUsers.rollNumber") &&
          has(bkRows, "closerAdminName:admins.username"),
        bkPage:
          has(bkRows, ".limit(PANTRY_HISTORY_PAGE_SIZE)") &&
          has(bkRows, ".offset(pageOffset(page,PANTRY_HISTORY_PAGE_SIZE))"),
        bkOrder: has(bkRows, ".orderBy(desc(pantryBookings.startedAt),desc(pantryBookings.id))"),
        evCount: has(evCount, "count()") && has(evCount, ".from(pantryAvailabilityEvents)"),
        evJoins: joinsGated(evRows, [EV_SMC_GATE, EV_ADMIN_GATE]),
        evPage:
          has(evRows, ".limit(PANTRY_EVENTS_PAGE_SIZE)") &&
          has(evRows, ".offset(pageOffset(page,PANTRY_EVENTS_PAGE_SIZE))"),
        evOrder: has(evRows, ".orderBy(desc(pantryAvailabilityEvents.createdAt),desc(pantryAvailabilityEvents.id))"),
        auWhere:
          has(auFlat, "constwhere=pantryAuditWhere(action);") &&
          has(auCount, ".from(auditLog).where(where)") &&
          has(auRows, ".where(where)") &&
          auFlat !== null &&
          occurrences(auFlat, ".where(") === 2,
        auPage:
          has(auRows, ".limit(PANTRY_AUDIT_PAGE_SIZE)") && has(auRows, ".offset(pageOffset(page,PANTRY_AUDIT_PAGE_SIZE))"),
        auOrder: has(auRows, ".orderBy(desc(auditLog.createdAt),desc(auditLog.id))"),
        auNoJoin: auRows !== null && !auRows.includes(".leftJoin(") && !auRows.includes(".innerJoin("),
      };
    };

    const real = checks(readerSrc);
    for (const [k, v] of Object.entries(real)) assert(v, `Readers: ${k} holds on the real source`);
    assertDeepEqual(exportsOf(readerSrc), EXPECTED_EXPORTS, "Readers export exactly the three readers");

    /** A negative sample: `from` must be in the source (a missing anchor fails), and `key` must turn false. */
    const negative = (label: string, key: string, from: string | RegExp, to: string) => {
      const anchored = typeof from === "string" ? readerSrc.includes(from) : from.test(readerSrc);
      const mutated = readerSrc.replace(from, to);
      assert(anchored && mutated !== readerSrc && checks(mutated)[key] === false, `Negative check: ${label} is flagged`);
    };

    const appended = `${readerSrc}\nexport async function sneaky() {}\n`;
    assert(checks(appended).closedWorld === false, "Negative check: an extra export is flagged");
    assert(checks(`${readerSrc}\nexport { pageOffset };\n`).closedWorld === false, "Negative check: a re-export is flagged");
    const FORBIDDEN_SAMPLES: Record<string, string> = {
      "db.execute": "await db.execute(q);",
      "sql.raw": "const s = sql.raw(x);",
      "db.batch": "await db.batch([a, b]);",
      "db.transaction": "await db.transaction(async () => {});",
      "use server": `"use server";`,
      phone: "const p = row.phoneNumber;",
      passwordHash: "const h = row.passwordHash;",
      students: "import { students } from x;",
    };
    for (const [name] of FORBIDDEN) {
      const sample = FORBIDDEN_SAMPLES[name];
      assert(
        sample !== undefined && checks(`${readerSrc}\n${sample}\n`).noForbidden === false,
        `Negative check: ${name} is flagged`
      );
    }
    assert(!/\bstudents\b/.test("const studentsCount = 1;"), "Negative check: the students matcher needs a whole word");
    negative(
      "the SMC closer join without its type gate",
      "bkJoins",
      `.leftJoin(smcUsers, and(eq(pantryBookings.closedByType, "smc"), eq(smcUsers.id, pantryBookings.closedById)))`,
      `.leftJoin(smcUsers, eq(smcUsers.id, pantryBookings.closedById))`
    );
    negative(
      "the admin closer join without its type gate",
      "bkJoins",
      `eq(pantryBookings.closedByType, "admin"), `,
      ""
    );
    negative(
      "an extra ungated join",
      "bkJoins",
      `.where(where)\n    .orderBy(desc(pantryBookings.startedAt)`,
      `.leftJoin(admins, eq(admins.id, pantryBookings.closedById))\n    .where(where)\n    .orderBy(desc(pantryBookings.startedAt)`
    );
    negative("history rows without the filter", "bkWhere", /\.where\(where\)(\s*\.orderBy\(desc\(pantryBookings)/, ".where(undefined)$1");
    negative(
      "the history count without the filter",
      "bkWhere",
      ".from(pantryBookings).where(where);",
      ".from(pantryBookings);"
    );
    negative("history built from other filters", "bkWhere", "pantryHistoryWhere(filters)", "pantryHistoryWhere(EMPTY)");
    negative("an extra selected field", "bkSelect", "closeReason: pantryBookings.closeReason,", "closeReason: pantryBookings.closeReason, studentId: pantryBookings.studentId,");
    negative("an unbounded history page", "bkPage", ".limit(PANTRY_HISTORY_PAGE_SIZE)", ".limit(1000)");
    negative(
      "a history page offset by another size",
      "bkPage",
      ".offset(pageOffset(page, PANTRY_HISTORY_PAGE_SIZE))",
      ".offset(pageOffset(page, 10))"
    );
    negative("history oldest first", "bkOrder", "desc(pantryBookings.startedAt)", "asc(pantryBookings.startedAt)");
    negative("history without the id tie-break", "bkOrder", ", desc(pantryBookings.id))", ")");
    negative(
      "the events SMC join without its type gate",
      "evJoins",
      `eq(pantryAvailabilityEvents.actorType, "smc"), `,
      ""
    );
    negative(
      "the events admin join gated on the wrong type",
      "evJoins",
      `eq(pantryAvailabilityEvents.actorType, "admin")`,
      `eq(pantryAvailabilityEvents.actorType, "smc")`
    );
    negative("an unbounded events page", "evPage", ".limit(PANTRY_EVENTS_PAGE_SIZE)", ".limit(1000)");
    negative("events oldest first", "evOrder", "desc(pantryAvailabilityEvents.createdAt)", "asc(pantryAvailabilityEvents.createdAt)");
    negative("events without the id tie-break", "evOrder", ", desc(pantryAvailabilityEvents.id))", ")");
    negative("audit without the action condition", "auWhere", "pantryAuditWhere(action)", "pantryAuditWhere(null)");
    negative("audit rows without the filter", "auWhere", /\.where\(where\)(\s*\.orderBy\(desc\(auditLog)/, ".where(undefined)$1");
    negative("an unbounded audit page", "auPage", ".limit(PANTRY_AUDIT_PAGE_SIZE)", ".limit(1000)");
    negative("audit oldest first", "auOrder", "desc(auditLog.createdAt)", "asc(auditLog.createdAt)");
    negative("audit without the id tie-break", "auOrder", ", desc(auditLog.id))", ")");
    assert(functionBody("const a = 1;", "listPantryAudit") === null, "Negative check: a missing reader has no body");
    assert(
      functionBody("export async function f(a: number): Promise<{ x: number }> { return { x: a }; }", "f") === " return { x: a }; ",
      "functionBody skips the return type's braces"
    );
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

try {
  runTests();
} catch (err) {
  console.error(err);
  process.exit(1);
}
