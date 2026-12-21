/**
 * Unit tests for the cleaner builders in cleaning-sql.ts (REQ-48, REQ-49, NFR-10, NFR-11)
 * Run: npx tsx tests/cleaner-sql.test.ts
 *
 * Builders are rendered with PgDialect.sqlToQuery (no DB). Expected values are
 * literals, never computed with the function under test.
 */
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  DENY_REASON_MAX,
  buildCleanerActivateSql,
  buildCleanerDoneSql,
  buildCleanerDenySql,
  buildDisableSlotSql,
  buildEnableSlotSql,
} from "../src/lib/cleaning-sql";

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

function assertNoThrow(fn: () => unknown, message: string) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  assert(!threw, message);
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

const count = (arr: unknown[], v: unknown) => arr.filter((x) => x === v).length;

// Fixtures
const CLEANER = 7;
const REQUEST = 42;
const NOW_ISO = "2026-12-21T04:00:00.000Z"; // 9:30 AM IST 21 Dec
const SLOT_ISO = "2026-12-21T05:30:00.000Z"; // 11:00 AM IST 21 Dec
const HORIZON_ISO = "2026-12-23T18:30:00.000Z";
const now = D(NOW_ISO);
const slot = D(SLOT_ISO);
const horizonEnd = D(HORIZON_ISO);
const req = { cleanerId: CLEANER, requestId: REQUEST, now };

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. Mark Active");
{
  const q = render(buildCleanerActivateSql(req));
  const t = q.sql;
  const p = q.params as unknown[];
  for (const v of ["active", "booked", "cleaner", CLEANER, REQUEST, NOW_ISO, "2026-12-20T18:30:00.000Z", "2026-12-21T18:30:00.000Z"]) {
    assert(p.includes(v), `activate params include ${JSON.stringify(v)}`);
  }
  assertEqual(count(p, "booked"), 2, "from-state 'booked' bound in the WHERE and the event row only");
  assert(t.includes(`"assigned_cleaner_id" = $`), "sets assigned_cleaner_id to the acting cleaner");
  assert(t.includes(`"activated_at" = $`), "sets activated_at");
  assert(/r\."expires_at" > \$\d+::timestamp/.test(t), "activate guard: expires_at > now");
  assert(/r\."slot_start" >= \$\d+::timestamp/.test(t), "activate guard: slot_start >= IST day start");
  assert(/r\."slot_start" < \$\d+::timestamp/.test(t), "activate guard: slot_start < next IST day start");
  assert(/r\."status" IN \(\$\d+::varchar\)/.test(t), "activate guard: status IN (from-state)");
  assert(
    /EXISTS \(SELECT 1 FROM "cleaner_users" c WHERE c\."id" = \$\d+::integer AND c\."is_active" = true\)/.test(t),
    "activate re-checks the cleaner is active"
  );
  assert(t.includes(`INSERT INTO "cleaning_request_events"`), "activate chains an events row");
  assert(t.includes(`RETURNING r."id"`), "activate returns r.id");

  const late = render(buildCleanerActivateSql({ ...req, now: D("2026-12-21T18:29:59.000Z") })).params as unknown[];
  assert(late.includes("2026-12-20T18:30:00.000Z"), "11:59:59 PM IST 21 Dec: dayStart is 2026-12-20T18:30Z");
  assert(late.includes("2026-12-21T18:30:00.000Z"), "11:59:59 PM IST 21 Dec: nextDayStart is 2026-12-21T18:30Z");
  const midnight = render(buildCleanerActivateSql({ ...req, now: D("2026-12-21T18:30:00.000Z") })).params as unknown[];
  assert(midnight.includes("2026-12-21T18:30:00.000Z"), "midnight IST 22 Dec: dayStart is 2026-12-21T18:30Z");
  assert(midnight.includes("2026-12-22T18:30:00.000Z"), "midnight IST 22 Dec: nextDayStart is 2026-12-22T18:30Z");
  assert(!midnight.includes("2026-12-20T18:30:00.000Z"), "midnight IST 22 Dec: previous day start not bound");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. Mark as done");
{
  const q = render(buildCleanerDoneSql(req));
  const t = q.sql;
  const p = q.params as unknown[];
  assertEqual(count(p, "active"), 2, "from-state 'active' bound in the WHERE and the event row");
  assert(p.includes("pending_approval"), "to-state is pending_approval");
  assert(!p.includes("booked"), "done does not accept 'booked'");
  assert(/r\."status" IN \(\$\d+::varchar\)/.test(t), "done guard: status IN exactly one from-state");
  assert(t.includes(`"done_by_cleaner_id" = $`), "records done_by_cleaner_id");
  assert(t.includes(`"done_at" = $`), "sets done_at");
  assert(!t.includes("assigned_cleaner_id"), "done never mentions assigned_cleaner_id (any active cleaner may mark Done)");
  assert(/r\."expires_at" > \$\d+::timestamp/.test(t), "done guard: expires_at > now");
  assert(t.includes(`"cleaner_users" c`) && t.includes(`c."is_active" = true`), "done re-checks the cleaner is active");
  assert(t.includes(`INSERT INTO "cleaning_request_events"`), "done chains an events row");
  assert(p.includes(CLEANER) && p.includes(REQUEST) && p.includes("cleaner"), "done binds cleaner id, request id, actor");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. Cancel booking (deny)");
{
  const q = render(buildCleanerDenySql({ ...req, reason: "Room locked" }));
  const t = q.sql;
  const p = q.params as unknown[];
  assertEqual(count(p, "Room locked"), 3, "reason bound three times (request row, event row, notification detail)");
  assert(p.includes("booked") && p.includes("denied_by_cleaner"), "booked to denied_by_cleaner");
  assert(t.includes(`"deny_reason" = $`), "sets deny_reason");
  assert(t.includes(`"ended_at" = $`), "sets ended_at");
  assert(/"actor_id", "reason", "created_at"/.test(t), "event row carries the reason column");
  assert(/r\."expires_at" > \$\d+::timestamp/.test(t), "deny guard: expires_at > now");
  assert(t.includes(`"cleaner_users" c`) && t.includes(`c."is_active" = true`), "deny re-checks the cleaner is active");
  assert(!t.includes(`"slot_start" = $`), "no slot guard without slotStart");
  assert(!p.includes(SLOT_ISO), "slot ISO not bound without slotStart");

  const n = render(buildCleanerDenySql({ ...req, reason: null })).params as unknown[];
  assertEqual(count(n, null), 3, "null reason bound as null three times (row, event, notification detail)");
  assert(!n.includes(""), "no empty-string param for a null reason");

  const s = render(buildCleanerDenySql({ ...req, reason: null, slotStart: slot }));
  assert(/r\."slot_start" = \$\d+::timestamp/.test(s.sql), "slot guard present with slotStart");
  assert((s.params as unknown[]).includes(SLOT_ISO), "slot ISO bound with slotStart");

  assertThrows(() => buildCleanerDenySql({ ...req, reason: "" }), "deny throws for empty reason");
  assertThrows(() => buildCleanerDenySql({ ...req, reason: "   " }), "deny throws for blank reason");
  assertThrows(() => buildCleanerDenySql({ ...req, reason: "a".repeat(201) }), "deny throws for a 201-char reason");
  assertNoThrow(() => buildCleanerDenySql({ ...req, reason: "a".repeat(200) }), "deny accepts a 200-char reason");
  assertEqual(DENY_REASON_MAX, 200, "DENY_REASON_MAX is 200");
  assertThrows(
    () => buildCleanerDenySql({ ...req, reason: null, slotStart: D("2026-12-21T05:30:30.000Z") }),
    "deny throws for a slotStart off the minute"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. Disable slot");
const disableInput = { cleanerId: CLEANER, slotStart: slot, now, horizonEnd };
{
  const q = render(buildDisableSlotSql(disableInput));
  const t = q.sql;
  const p = q.params as unknown[];
  assert(!t.includes("pg_advisory"), "disable does not take the lock itself (batched separately)");
  assert(t.includes(`ON CONFLICT ("slot_start") WHERE "enabled_at" IS NULL DO NOTHING`), "ON CONFLICT on the active-block partial index");
  assert(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_requests" r WHERE r\."slot_start" = \$\d+::timestamp AND r\."status" NOT IN \(/.test(t),
    "held-request NOT EXISTS (status NOT IN releasing)"
  );
  assert(
    /NOT EXISTS \(SELECT 1 FROM "cleaning_slot_blocks" b WHERE b\."slot_start" = \$\d+::timestamp AND b\."enabled_at" IS NULL\)/.test(t),
    "active-block NOT EXISTS"
  );
  assert(/\$\d+::timestamp > \$\d+::timestamp/.test(t), "future-slot guard (slot > now)");
  assert(/\$\d+::timestamp < \$\d+::timestamp/.test(t), "horizon guard (slot < horizonEnd)");
  assert(p.includes("cancelled_by_boarder") && p.includes("denied_by_cleaner"), "both releasing statuses bound");
  assert(t.includes(`c."is_active" = true`), "disable requires an active cleaner");
  assert(t.includes(`RETURNING "id"`), "disable returns id");
  for (const v of [SLOT_ISO, NOW_ISO, HORIZON_ISO, CLEANER]) {
    assert(p.includes(v), `disable params include ${JSON.stringify(v)}`);
  }

  assertThrows(() => buildDisableSlotSql({ ...disableInput, slotStart: D("2026-12-21T05:30:30.000Z") }), "disable throws for a slot 30 s off the minute");
  assertThrows(() => buildDisableSlotSql({ ...disableInput, horizonEnd: now }), "disable throws for horizonEnd == now");
  assertThrows(() => buildDisableSlotSql({ ...disableInput, horizonEnd: D("2026-12-20T04:00:00.000Z") }), "disable throws for horizonEnd < now");
  assertThrows(() => buildDisableSlotSql({ ...disableInput, cleanerId: 0 }), "disable throws for cleanerId 0");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. Re-enable slot");
const enableInput = { cleanerId: CLEANER, slotStart: slot, now };
{
  const q = render(buildEnableSlotSql(enableInput));
  const t = q.sql;
  assert(t.includes(`"enabled_at" IS NULL`), "only an active block is re-enabled");
  assert(/b\."slot_start" > \$\d+::timestamp/.test(t), "only a future slot is re-enabled");
  assert(t.includes(`"enabled_by_cleaner_id" = $`), "sets enabled_by_cleaner_id");
  assert(t.includes(`"enabled_at" = $`), "sets enabled_at");
  assert(t.includes(`"cleaner_users" c`) && t.includes(`c."is_active" = true`), "enable re-checks the cleaner is active");
  assertThrows(() => buildEnableSlotSql({ ...enableInput, slotStart: D("2026-12-21T05:30:30.000Z") }), "enable throws for a slot off the minute");
  assertThrows(() => buildEnableSlotSql({ ...enableInput, cleanerId: 0 }), "enable throws for cleanerId 0");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n6. All five builders");
{
  const stray = { status: "completed", roomKey: "Z-999", assignedCleanerId: 99 };
  const cases: Array<[string, () => SQL, () => SQL]> = [
    ["activate", () => buildCleanerActivateSql(req), () => buildCleanerActivateSql({ ...req, ...stray } as never)],
    ["done", () => buildCleanerDoneSql(req), () => buildCleanerDoneSql({ ...req, ...stray } as never)],
    ["deny", () => buildCleanerDenySql({ ...req, reason: "Room locked", slotStart: slot }), () => buildCleanerDenySql({ ...req, reason: "Room locked", ...stray } as never)],
    ["disable", () => buildDisableSlotSql(disableInput), () => buildDisableSlotSql({ ...disableInput, ...stray } as never)],
    ["enable", () => buildEnableSlotSql(enableInput), () => buildEnableSlotSql({ ...enableInput, ...stray } as never)],
  ];
  for (const [name, build, buildStray] of cases) {
    const q = render(build());
    const p = q.params as unknown[];
    assert(allPlaceholdersCast(q.sql), `${name}: every placeholder is cast`);
    assert(noServerClock(q.sql), `${name}: no now() / CURRENT_TIMESTAMP`);
    assert(!/\bDELETE\b/i.test(q.sql), `${name}: no DELETE`);
    assert(!p.some((v) => v instanceof Date), `${name}: no Date object is bound`);
    const isoParams = p.filter((v): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v));
    assert(isoParams.length > 0 && isoParams.every((v) => v.endsWith("Z")), `${name}: every ISO param ends in Z`);
    const sp = render(buildStray()).params as unknown[];
    assert(!sp.includes("completed") && !sp.includes("Z-999") && !sp.includes(99), `${name}: stray status/room/cleaner never reach the params`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n7. Invalid ids");
{
  const builders: Array<[string, (i: { cleanerId: number; requestId: number; now: Date }) => SQL]> = [
    ["activate", (i) => buildCleanerActivateSql(i)],
    ["done", (i) => buildCleanerDoneSql(i)],
    ["deny", (i) => buildCleanerDenySql({ ...i, reason: null })],
  ];
  for (const [name, build] of builders) {
    for (const bad of [0, -1, 1.5, 2147483648]) {
      assertThrows(() => build({ ...req, requestId: bad }), `${name}: requestId ${bad} throws`);
    }
    assertThrows(() => build({ ...req, cleanerId: 0 }), `${name}: cleanerId 0 throws`);
    assertThrows(() => build({ ...req, now: D("not a date") }), `${name}: invalid now throws`);
  }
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
