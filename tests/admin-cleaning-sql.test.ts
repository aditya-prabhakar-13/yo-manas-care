/**
 * Unit tests for admin-cleaning-sql.ts (REQ-54, REQ-55, NFR-10, NFR-11)
 * Run: npx tsx tests/admin-cleaning-sql.test.ts
 *
 * The schedule upsert is rendered with PgDialect.sqlToQuery and the read
 * conditions with QueryBuilder (no DB). Expected values are literals, never
 * computed with the function under test.
 */
import type { SQL } from "drizzle-orm";
import { PgDialect, QueryBuilder } from "drizzle-orm/pg-core";
import { auditLog, cleaningRequests } from "../src/db/schema";
import {
  adminAuditWhere,
  adminBookingWhere,
  buildScheduleUpsertSql,
} from "../src/lib/admin-cleaning-sql";
import {
  CLEANING_AUDIT_ACTIONS,
  EMPTY_BOOKING_FILTERS,
  type AdminBookingFilters,
  type AdminStatusFilter,
} from "../src/lib/admin-cleaning";
import type { CleaningSchedule } from "../src/lib/cleaning-rules";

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

function assertThrows(fn: () => unknown, message: string) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert(threw, message);
}

function allPlaceholdersCast(text: string): boolean {
  return !/\$\d+(?!\d)(?!::)/.test(text);
}

function noServerClock(text: string): boolean {
  return !/now\(\)/i.test(text) && !/CURRENT_TIMESTAMP/i.test(text);
}

const dialect = new PgDialect();
const render = (q: SQL) => dialect.sqlToQuery(q);
const qb = new QueryBuilder();
const renderReq = (cond: SQL | undefined) =>
  qb.select({ id: cleaningRequests.id }).from(cleaningRequests).where(cond).toSQL();
const renderAudit = (cond: SQL | undefined) =>
  qb.select({ id: auditLog.id }).from(auditLog).where(cond).toSQL();
const count = (params: readonly unknown[], v: unknown) => params.filter((p) => p === v).length;
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

const ADMIN_ID = 4;
const NOW = new Date("2026-12-21T06:00:00.000Z");
const NOW_ISO = "2026-12-21T06:00:00.000Z";
const SCHEDULE: CleaningSchedule = {
  firstSlotMinute: 600,
  dayEndMinute: 1020,
  workingDaysMask: 62,
  horizonDays: 3,
};
const F = (over: Partial<AdminBookingFilters>): AdminBookingFilters => ({
  ...EMPTY_BOOKING_FILTERS,
  ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. Schedule upsert: text and params");
{
  const q = render(buildScheduleUpsertSql({ adminId: ADMIN_ID, schedule: SCHEDULE, now: NOW }));
  const t = q.sql;
  const params = q.params as unknown[];
  assert(t.includes(`"admins" a WHERE a."id" = $`), "admin is looked up by a bound id");
  assert(t.includes(`a."is_active" = true`), "admin must be active");
  assert(t.includes(`ON CONFLICT ("id") DO UPDATE`), "upsert of the settings row");
  assert(t.includes(`INSERT INTO "audit_log"`), "audit row is chained");
  assert(t.includes("json_build_object("), "audit details are built with json_build_object");
  assert(t.includes("FROM up CROSS JOIN adm"), "audit row exists only when the upsert wrote");
  assert(t.trimEnd().endsWith(`SELECT "id" FROM up`), `statement ends with SELECT "id" FROM up`);
  assert(t.includes(`FROM "cleaning_settings" s WHERE s."id" = $`), "prev reads the old row");
  assert(t.includes(`"updated_by" = EXCLUDED."updated_by"`), "updated_by is updated from the insert row");
  assert(t.includes(`adm."username" FROM adm`), "updated_by comes from the fresh admins row");
  assert(!t.includes("cleaning_requests"), "negative: never touches cleaning_requests");
  assert(!t.includes(`"updated_by" = $`), "negative: username is never a param");
  for (const v of [
    4,
    600,
    1020,
    62,
    3,
    NOW_ISO,
    "admin",
    "update_cleaning_schedule",
    "cleaning_settings",
    "before",
    "after",
    "firstSlotMinute",
    "dayEndMinute",
    "workingDaysMask",
    "horizonDays",
  ]) {
    assert(params.includes(v), `params include ${JSON.stringify(v)}`);
  }
  assert(params.includes(1), "params include the settings row id 1");
  assert(!params.some((p) => p instanceof Date), "no param is a Date");
  assert(allPlaceholdersCast(t), "every placeholder is cast");
  assert(noServerClock(t), "never uses the server clock");
  assert(!params.some((p) => typeof p === "string" && /admin_user|username/i.test(p)), "no username param");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. Schedule upsert: throws");
{
  const ok = { adminId: ADMIN_ID, schedule: SCHEDULE, now: NOW };
  for (const id of [0, -1, 1.5, 2147483648]) {
    assertThrows(() => buildScheduleUpsertSql({ ...ok, adminId: id }), `adminId ${id} throws`);
  }
  assertThrows(() => buildScheduleUpsertSql({ ...ok, now: new Date(Number.NaN) }), "invalid now throws");
  assertThrows(
    () => buildScheduleUpsertSql({ ...ok, schedule: { ...SCHEDULE, dayEndMinute: 610 } }),
    "day end 10 minutes after the first slot throws"
  );
  assertThrows(
    () => buildScheduleUpsertSql({ ...ok, schedule: { ...SCHEDULE, workingDaysMask: 0 } }),
    "mask 0 throws"
  );
  assertThrows(
    () => buildScheduleUpsertSql({ ...ok, schedule: { ...SCHEDULE, workingDaysMask: 128 } }),
    "mask 128 throws"
  );
  assertThrows(
    () => buildScheduleUpsertSql({ ...ok, schedule: { ...SCHEDULE, horizonDays: 14 } }),
    "horizon 14 throws"
  );
  assertThrows(
    () => buildScheduleUpsertSql({ ...ok, schedule: { ...SCHEDULE, firstSlotMinute: -20 } }),
    "firstSlotMinute -20 throws"
  );
  let threw = false;
  try {
    buildScheduleUpsertSql(ok);
  } catch {
    threw = true;
  }
  assert(!threw, "negative: the valid fixture does not throw");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. adminBookingWhere");
{
  assertEqual(adminBookingWhere(EMPTY_BOOKING_FILTERS, NOW), undefined, "empty filters give undefined");

  const from = renderReq(adminBookingWhere(F({ from: "2026-12-21" }), NOW));
  assert(from.sql.includes(`"cleaning_requests"."slot_start" >= $`), "from: slot_start >= param");
  assert(from.params.includes("2026-12-20T18:30:00.000Z"), "from: 00:00 IST is 18:30Z the day before");
  assert(!from.sql.includes("room_key"), "negative: from only has no room_key");
  assert(!from.sql.includes(`"status"`), "negative: from only has no status");
  assert(!from.sql.includes("assigned_cleaner_id"), "negative: from only has no assigned_cleaner_id");
  assert(!from.sql.includes(" < $"), "negative: from only has no upper bound");

  const to = renderReq(adminBookingWhere(F({ to: "2026-12-21" }), NOW));
  assert(to.sql.includes(`"cleaning_requests"."slot_start" < $`), "to: slot_start < param");
  assert(to.params.includes("2026-12-21T18:30:00.000Z"), "to: inclusive, up to the next IST midnight");
  assert(!to.params.includes("2026-12-20T18:30:00.000Z"), "negative: to is not exclusive of its own day");
  assert(!to.sql.includes(">="), "negative: to only has no lower bound");

  const room = renderReq(adminBookingWhere(F({ room: "B-223" }), NOW));
  assert(room.sql.includes(`"cleaning_requests"."room_key" = $`), "room: room_key = param");
  assert(room.params.includes("B-223"), "room: param is B-223");

  const cl = renderReq(adminBookingWhere(F({ cleanerId: 7 }), NOW));
  assert(cl.sql.includes(`"assigned_cleaner_id" = $`), "cleaner: assigned cleaner");
  assert(cl.sql.includes(`"done_by_cleaner_id" = $`), "cleaner: marked done");
  assert(cl.sql.includes(`exists (select 1 from "cleaning_request_events"`), "cleaner: status event branch");
  assert(cl.sql.includes(`"actor_type" = $`), "cleaner: event actor type bound");
  assert(
    cl.sql.includes(`"cleaning_request_events"."request_id" = "cleaning_requests"."id"`),
    "cleaner: event correlated to the request"
  );
  assertEqual(count(cl.params, 7), 3, "cleaner: param 7 appears three times");
  assert(cl.params.includes("cleaner"), "cleaner: actor type param is cleaner");
  assert(cl.sql.includes(" or "), "cleaner: branches are or-ed");

  const done = renderReq(adminBookingWhere(F({ status: "completed" }), NOW));
  assert(done.sql.includes(`"cleaning_requests"."status" = $`), "status completed: status = param");
  assert(done.params.includes("completed"), "status completed: param");
  assert(!done.sql.includes("<="), "negative: status completed has no <=");
  assert(!done.params.includes(NOW_ISO), "negative: status completed does not bind now");

  const delayed = renderReq(adminBookingWhere(F({ status: "delayed" }), NOW));
  assert(delayed.params.includes("booked"), "delayed: status booked");
  assert(delayed.params.includes(NOW_ISO), "delayed: binds now as ISO");
  assert(delayed.sql.includes(`"cleaning_requests"."slot_start" <= $`), "delayed: slot started");
  assert(!delayed.params.includes("delayed"), "negative: delayed is never a status param");

  const all = renderReq(
    adminBookingWhere(
      F({ from: "2026-12-21", to: "2026-12-22", room: "B-223", cleanerId: 7, status: "completed" }),
      NOW
    )
  );
  // 4 top-level joins of 5 conditions, plus the 2 inside the event exists.
  assertEqual(occurrences(all.sql, " and "), 6, "all filters: five conditions joined by and");
  for (const frag of [
    `"slot_start" >= $`,
    `"slot_start" < $`,
    `"room_key" = $`,
    `"assigned_cleaner_id" = $`,
    `"status" = $`,
  ]) {
    assert(all.sql.includes(frag), `all filters include ${frag}`);
  }
  assert(all.params.includes("2026-12-22T18:30:00.000Z"), "all filters: to 2026-12-22 is inclusive");
  assert(!all.params.some((p) => p instanceof Date), "no condition param is a Date");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. adminBookingWhere throws");
{
  assertThrows(() => adminBookingWhere(F({ from: "2026-02-30" }), NOW), "from 2026-02-30 throws");
  assertThrows(() => adminBookingWhere(F({ to: "21-12-2026" }), NOW), "to 21-12-2026 throws");
  assertThrows(() => adminBookingWhere(F({ room: "b-223" }), NOW), "room not normalised throws");
  assertThrows(() => adminBookingWhere(F({ room: "B-22;3" }), NOW), "room B-22;3 throws");
  assertThrows(() => adminBookingWhere(F({ cleanerId: 0 }), NOW), "cleanerId 0 throws");
  assertThrows(() => adminBookingWhere(F({ cleanerId: 1.5 }), NOW), "cleanerId 1.5 throws");
  assertThrows(
    () => adminBookingWhere(F({ status: "deleted" as AdminStatusFilter }), NOW),
    "status deleted throws"
  );
  assertThrows(() => adminBookingWhere(EMPTY_BOOKING_FILTERS, new Date(Number.NaN)), "invalid now throws");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. adminAuditWhere");
{
  const all = renderAudit(adminAuditWhere(null));
  assert(all.sql.includes(`"audit_log"."action" in (`), "null: action in a list");
  assertEqual(all.params.length, 7, "null: 7 params");
  assertEqual(
    JSON.stringify([...all.params].sort()),
    JSON.stringify([
      "activate_cleaner_user",
      "cleaning_smc_cancelled",
      "cleaning_smc_cleaned",
      "create_cleaner_user",
      "deactivate_cleaner_user",
      "reset_cleaner_password",
      "update_cleaning_schedule",
    ]),
    "null: params are exactly the cleaning actions"
  );
  assertEqual(
    JSON.stringify([...all.params].sort()),
    JSON.stringify([...CLEANING_AUDIT_ACTIONS].sort()),
    "null: params match CLEANING_AUDIT_ACTIONS"
  );
  assert(!all.sql.includes(`"audit_log"."action" = $`), "negative: null has no = condition");

  const one = renderAudit(adminAuditWhere("cleaning_smc_cleaned"));
  assert(one.sql.includes(`"audit_log"."action" in (`), "one action: still limited to the list");
  assert(one.sql.includes(`"audit_log"."action" = $`), "one action: adds an = condition");
  assertEqual(count(one.params, "cleaning_smc_cleaned"), 2, "one action: bound in the list and the =");

  assertThrows(() => adminAuditWhere("delete_complaint"), "delete_complaint throws");
  assertThrows(() => adminAuditWhere(""), "empty action throws");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
