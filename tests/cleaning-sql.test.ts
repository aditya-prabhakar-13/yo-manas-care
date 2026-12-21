/**
 * Unit tests for cleaning-sql.ts (REQ-45, REQ-46, NFR-10, NFR-11)
 * Run: npx tsx tests/cleaning-sql.test.ts
 *
 * Builders are rendered with PgDialect.sqlToQuery (no DB). Expected values are
 * literals, never computed with the function under test.
 */
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  CLEANING_LOCK_NAMESPACE,
  CLEANING_UNIQUE_CONSTRAINTS,
  slotLockKey,
  buildSlotLockSql,
  buildBookingInsertSql,
  buildBoarderCancelSql,
  buildExpirySweepSql,
  pgErrorOf,
  bookingConflictOf,
  rowsOf,
  type BookingInsertInput,
} from "../src/lib/cleaning-sql";
import { OPEN_STATUSES, SLOT_RELEASING_STATUSES } from "../src/lib/cleaning-rules";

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

const dialect = new PgDialect();
const render = (q: SQL) => dialect.sqlToQuery(q);
const D = (iso: string) => new Date(iso);

/** Every $n placeholder must be followed by an explicit cast. */
function allPlaceholdersCast(text: string): boolean {
  return !/\$\d+(?!\d)(?!::)/.test(text);
}

function noServerClock(text: string): boolean {
  return !/now\(\)/i.test(text) && !/CURRENT_TIMESTAMP/i.test(text);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. Slot lock");
{
  const slot = D("2026-12-21T05:30:00.000Z");
  const expectedKey = Date.UTC(2026, 11, 21, 5, 30) / 60000;
  assertEqual(slotLockKey(slot), expectedKey, "slotLockKey is epoch minutes");
  assertThrows(() => slotLockKey(D("2026-12-21T05:30:30.000Z")), "slotLockKey throws for a 30-second instant");
  assertThrows(() => slotLockKey(new Date(Number.NaN)), "slotLockKey throws for an invalid Date");
  const q = render(buildSlotLockSql(slot));
  assert(q.sql.includes("pg_advisory_xact_lock("), "lock SQL calls pg_advisory_xact_lock(");
  assertDeepEqual(q.params, [7301, expectedKey], "lock params are [7301, key]");
  assertEqual(CLEANING_LOCK_NAMESPACE, 7301, "lock namespace is 7301");
  assert(allPlaceholdersCast(q.sql), "lock placeholders are cast");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. Booking builder");
const input: BookingInsertInput = {
  studentId: 12,
  phone: "9876543210",
  slotStart: D("2026-12-21T05:30:00.000Z"),
  expiresAt: D("2026-12-21T12:00:00.000Z"),
  horizonEnd: D("2026-12-22T18:30:00.000Z"),
  now: D("2026-12-20T04:00:00.000Z"),
};
{
  const q = render(buildBookingInsertSql(input));
  const t = q.sql;
  const p = q.params as unknown[];

  assert(t.includes(`"is_active" = true`), "fresh roster row must be active");
  assert(t.includes(`upper(trim(s."block"))`), "room key derived in SQL from students.block");
  assert(/"slot_start", "slot_end"/.test(t) && /::timestamp > \$\d+::timestamp/.test(t), "future-slot guard (slot > now)");
  assert(/::timestamp < \$\d+::timestamp/.test(t), "horizon guard (slot < horizonEnd)");
  assert(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_slot_blocks" b WHERE b\."slot_start" = \$\d+::timestamp AND b\."enabled_at" IS NULL\)/.test(t),
    "disabled-slot guard on cleaning_slot_blocks with enabled_at IS NULL"
  );
  assert(/r\."slot_start" = \$\d+::timestamp AND r\."status" NOT IN \(/.test(t), "slot-held guard uses NOT IN (releasing)");
  assert(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_requests" r WHERE r\."room_key" = me\.room_key AND r\."status" IN \(/.test(t),
    "open-room NOT EXISTS guard (approve-vs-book race) is present"
  );
  assert(t.includes(`AT TIME ZONE 'Asia/Kolkata'`), "cooldown compares the IST date of done_at");
  assert(/::date \+ \$\d+::integer > \$\d+::date/.test(t), "cooldown: done IST date + days > slot IST date");
  assert(t.includes(`INSERT INTO "cleaning_request_events"`), "chains an events row");
  assert(t.includes(`RETURNING "id", "room_key"`), "returns id and room_key");

  for (const v of [
    "2026-12-21T05:30:00.000Z",
    "2026-12-21T12:00:00.000Z",
    "2026-12-22T18:30:00.000Z",
    "2026-12-20T04:00:00.000Z",
    "2026-12-21",
    14,
    12,
    "9876543210",
    "booked",
    "boarder",
    "completed",
  ]) {
    assert(p.includes(v), `params include ${JSON.stringify(v)}`);
  }
  const isoParams = p.filter((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) as string[];
  assert(isoParams.length >= 4 && isoParams.every((v) => v.endsWith("Z")), "every ISO param ends in Z");
  assert(!p.some((v) => v instanceof Date), "no param is a Date instance");
  for (const s of OPEN_STATUSES) assert(p.includes(s), `open status ${s} is a bound param`);
  for (const s of SLOT_RELEASING_STATUSES) assert(p.includes(s), `releasing status ${s} is a bound param`);
  assert(noServerClock(t), "booking SQL never uses the server clock");
  assert(allPlaceholdersCast(t), "every booking placeholder is followed by ::");
  assert(!/'(booked|active|pending_approval|cancelled_by_boarder|denied_by_cleaner|completed)'/.test(t), "no hardcoded status literals");

  // IST date edge: 18:30Z on 20 Dec is 00:00 IST on 21 Dec.
  const edge = render(
    buildBookingInsertSql({
      ...input,
      slotStart: D("2026-12-20T18:30:00.000Z"),
      expiresAt: D("2026-12-21T12:00:00.000Z"),
    })
  );
  assert((edge.params as unknown[]).includes("2026-12-21"), "IST date edge: 18:30Z gives 2026-12-21");
  assert(!(edge.params as unknown[]).includes("2026-12-20"), "IST date edge: not the UTC date");

  // Room is never caller-supplied.
  const sneaky = render(buildBookingInsertSql({ ...input, roomKey: "Z-999" } as BookingInsertInput));
  assert(!(sneaky.params as unknown[]).includes("Z-999"), "a caller-supplied roomKey is ignored");
  assert(!sneaky.sql.includes("Z-999"), "a caller-supplied roomKey never reaches the SQL text");

  // Negative cases.
  for (const id of [0, -1, 1.5, 2147483648]) {
    assertThrows(() => buildBookingInsertSql({ ...input, studentId: id }), `throws for studentId ${id}`);
  }
  for (const phone of ["12345", "5876543210", "+919876543210"]) {
    assertThrows(() => buildBookingInsertSql({ ...input, phone }), `throws for phone ${phone}`);
  }
  assertThrows(
    () => buildBookingInsertSql({ ...input, slotStart: D("2026-12-21T05:30:30.000Z") }),
    "throws for a slot 30 s off the minute"
  );
  assertThrows(
    () => buildBookingInsertSql({ ...input, expiresAt: D("2026-12-21T05:45:00.000Z") }),
    "throws when expiresAt is before slot end"
  );
  assertThrows(() => buildBookingInsertSql({ ...input, horizonEnd: input.now }), "throws when horizonEnd equals now");
  assertThrows(
    () => buildBookingInsertSql({ ...input, horizonEnd: D("2026-12-19T00:00:00.000Z") }),
    "throws when horizonEnd is before now"
  );
  assertThrows(() => buildBookingInsertSql({ ...input, now: new Date(Number.NaN) }), "throws for an invalid now");
  assertThrows(() => buildBookingInsertSql({ ...input, slotStart: new Date(Number.NaN) }), "throws for an invalid slot");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. Boarder cancel builder");
{
  const now = D("2026-12-20T04:00:00.000Z");
  const q = render(buildBoarderCancelSql({ studentId: 12, requestId: 345, now }));
  const t = q.sql;
  const p = q.params as unknown[];
  const fromMatch = t.match(/r\."status" IN \((\$\d+)::varchar\)/);
  assert(fromMatch !== null, "from-state list is a single bound status");
  const fromParam = fromMatch ? p[Number(fromMatch[1].slice(1)) - 1] : undefined;
  assertEqual(fromParam, "booked", "from-state param is exactly booked");
  assert(/r\."slot_start" > \$\d+::timestamp/.test(t), "cancel only before slot start");
  assert(t.includes(`FROM "students" s WHERE s."id" = `) && t.includes(`s."is_active" = true`), "ownership via fresh active roster row");
  assert(t.includes(`RETURNING r."id"`), "returns r.id");
  assert(t.includes(`INSERT INTO "cleaning_request_events"`), "chains an events row");
  assert(p.includes("boarder"), "event actor is boarder");
  assert(p.includes("cancelled_by_boarder"), "to-status is cancelled_by_boarder");
  assert(p.includes(345) && p.includes(12), "params include requestId and studentId");
  assert(p.includes("2026-12-20T04:00:00.000Z"), "params include now ISO");
  assert(!p.some((v) => v instanceof Date), "no param is a Date instance");
  assert(noServerClock(t), "cancel SQL never uses the server clock");
  assert(allPlaceholdersCast(t), "every cancel placeholder is cast");
  for (const id of [0, -3, 1.5, Number.NaN]) {
    assertThrows(() => buildBoarderCancelSql({ studentId: 12, requestId: id, now }), `throws for requestId ${id}`);
  }
  assertThrows(() => buildBoarderCancelSql({ studentId: 0, requestId: 345, now }), "throws for studentId 0");
  assertThrows(
    () => buildBoarderCancelSql({ studentId: 12, requestId: 345, now: new Date(Number.NaN) }),
    "throws for an invalid now"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. Expiry sweep builder");
{
  const q = render(buildExpirySweepSql(D("2026-12-20T12:00:00.000Z")));
  const t = q.sql;
  const p = q.params as unknown[];
  for (const v of ["booked", "active", "expired", "system", "2026-12-20T12:00:00.000Z"]) {
    assert(p.includes(v), `params include ${v}`);
  }
  assert(t.includes("FOR UPDATE"), "candidates are locked FOR UPDATE");
  assert(/"expires_at" <= \$\d+::timestamp/.test(t), "expires_at <= now guard");
  assert(t.includes("old_status"), "captures old_status");
  assert(/INSERT INTO "cleaning_request_events"[\s\S]*::varchar, NULL, \$\d+::timestamp FROM upd/.test(t), "events row has NULL actor id");
  assert(!p.some((v) => v instanceof Date), "no param is a Date instance");
  assert(noServerClock(t), "sweep SQL never uses the server clock");
  assert(allPlaceholdersCast(t), "every sweep placeholder is cast");
  assertThrows(() => buildExpirySweepSql(new Date(Number.NaN)), "throws for an invalid now");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. Lock-step with the migration");
{
  const migration = fs.readFileSync(path.join(__dirname, "..", "drizzle", "0004_cleaning_v3.sql"), "utf8");
  const uniqueLines = migration.split("\n").filter((l) => l.includes("CREATE UNIQUE INDEX"));
  for (const name of Object.values(CLEANING_UNIQUE_CONSTRAINTS)) {
    assert(uniqueLines.some((l) => l.includes(`"${name}"`)), `${name} is a CREATE UNIQUE INDEX in 0004`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n6. Error mapping");
{
  assertDeepEqual(pgErrorOf({ code: "23505", constraint: "x" }), { code: "23505", constraint: "x" }, "pgErrorOf reads the error itself");
  assertDeepEqual(
    pgErrorOf({ message: "wrap", cause: { code: "23505", constraint: "y" } }),
    { code: "23505", constraint: "y" },
    "pgErrorOf reads .cause (DrizzleQueryError shape)"
  );
  for (const [v, label] of [
    [null, "null"],
    ["boom", "a string"],
    [{ code: 23505 }, "a numeric code"],
  ] as const) {
    const r = pgErrorOf(v);
    assert(r.code === undefined && r.constraint === undefined, `pgErrorOf(${label}) has no fields`);
  }

  const { slotHeld, roomOpen } = CLEANING_UNIQUE_CONSTRAINTS;
  assertEqual(bookingConflictOf({ code: "23505", constraint: slotHeld }), "slot_taken", "slotHeld direct gives slot_taken");
  assertEqual(bookingConflictOf({ code: "23505", constraint: roomOpen }), "room_has_booking", "roomOpen direct gives room_has_booking");
  assertEqual(
    bookingConflictOf({ message: "wrap", cause: { code: "23505", constraint: slotHeld } }),
    "slot_taken",
    "slotHeld via .cause gives slot_taken"
  );
  assertEqual(
    bookingConflictOf({ message: "wrap", cause: { code: "23505", constraint: roomOpen } }),
    "room_has_booking",
    "roomOpen via .cause gives room_has_booking"
  );
  assertEqual(bookingConflictOf({ code: "23505", constraint: "cleaner_users_username_unique" }), null, "23505 on another constraint is null");
  assertEqual(bookingConflictOf({ code: "23514", constraint: slotHeld }), null, "23514 on a cleaning constraint is null");
  assertEqual(bookingConflictOf(new Error("boom")), null, "a plain Error is null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n7. rowsOf");
{
  assertDeepEqual(rowsOf({ rows: [1] }), [1], "{ rows: [1] } gives [1]");
  assertDeepEqual(rowsOf([2]), [2], "[2] gives [2]");
  assertDeepEqual(rowsOf(null), [], "null gives []");
  assertDeepEqual(rowsOf({}), [], "{} gives []");
  assertDeepEqual(rowsOf({ rows: "x" }), [], "{ rows: 'x' } gives []");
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
