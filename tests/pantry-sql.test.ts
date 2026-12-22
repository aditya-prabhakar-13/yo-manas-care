/**
 * Unit tests for pantry-sql.ts (v4.0 Pantry Booking: Book, owner end, staff
 * close, Disable, Enable, pantry mark-read and the lost-race conflict mapping).
 * Run: npx tsx tests/pantry-sql.test.ts
 *
 * Builders are rendered with PgDialect.sqlToQuery (no DB). Expected values are
 * literals, never computed with the function under test.
 */
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  buildMarkPantryNotificationsReadSql,
  buildPantryBookSql,
  buildPantryDisableSql,
  buildPantryEnableSql,
  buildPantryOwnerEndSql,
  buildPantryStaffCloseSql,
  pantryConflictOf,
  type PantryStaffActorRef,
} from "../src/lib/pantry-sql";
import { PANTRY_ONE_ACTIVE_INDEX } from "../src/lib/pantry-rules";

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

const ROOT = path.join(__dirname, "..");
const dialect = new PgDialect();
const rendered: { label: string; sql: string; params: unknown[] }[] = [];
const render = (label: string, q: SQL) => {
  const r = dialect.sqlToQuery(q);
  rendered.push({ label, sql: r.sql, params: r.params });
  return r;
};

/** Every $n placeholder must be followed by an explicit cast. */
function allPlaceholdersCast(text: string): boolean {
  return !/\$\d+(?!\d)(?!::)/.test(text);
}

function noServerClock(text: string): boolean {
  return !/now\(\)/i.test(text) && !/CURRENT_TIMESTAMP/i.test(text);
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

const NOW = new Date("2026-12-21T14:30:00.000Z");
const NOW_ISO = "2026-12-21T14:30:00.000Z";
const BAD_IDS = [0, -1, 1.5, 2147483648, NaN];

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 1. Book ────────────────────────────────────────────────────");
{
  const q = render("book", buildPantryBookSql({ studentId: 42, now: NOW }));
  const t = q.sql;
  assert(q.params.includes(42), "Book binds the student id");
  assert(q.params.includes(1), "Book binds the settings row id 1");
  assert(q.params.includes("active"), 'Book binds "active"');
  assert(q.params.includes(NOW_ISO), "Book binds now as an ISO string");
  assert(!q.params.some((p) => p instanceof Date), "Book binds no Date object");
  assertEqual(count(t, "FOR SHARE"), 1, "FOR SHARE appears exactly once");
  const cfgStart = t.indexOf("cfg AS (");
  const meStart = t.indexOf("), me AS (");
  const lockAt = t.indexOf("FOR SHARE");
  assert(cfgStart >= 0 && meStart > cfgStart, "cfg CTE comes before the me CTE");
  assert(lockAt > cfgStart && lockAt < meStart, "FOR SHARE sits inside the cfg CTE");
  assert(!t.includes("KEY SHARE"), "No KEY SHARE lock");
  assert(!t.includes("FOR UPDATE"), "No FOR UPDATE lock");
  assert(!t.includes("pg_advisory"), "No advisory lock");
  assert(t.includes("FROM me CROSS JOIN cfg"), "The INSERT reads FROM me CROSS JOIN cfg (cfg is referenced)");
  const cfgBody = t.slice(cfgStart, meStart);
  assert(cfgBody.includes('FROM "pantry_settings" ps'), "cfg reads pantry_settings");
  assert(cfgBody.includes('ps."booking_enabled" = true'), "cfg requires booking_enabled = true");
  assert(/ps\."id" = \$\d+::integer/.test(cfgBody), "cfg binds the settings id as ::integer");
  const meBody = t.slice(meStart, t.indexOf("), ins AS ("));
  assert(meBody.includes('FROM "students" s'), "me reads students");
  assert(meBody.includes('s."is_active" = true'), "me requires an active roster row");
  assert(
    meBody.includes(`upper(trim(s."block")) || '-' || upper(trim(s."room_number"))`),
    "me derives block-room from the fresh roster row"
  );
  assert(
    t.includes('INSERT INTO "pantry_bookings" ("student_id", "name_snapshot", "roll_number_snapshot", "block_room_snapshot", "status", "started_at", "created_at", "updated_at")'),
    "Book INSERT column list is exact"
  );
  assert(t.includes('WHERE NOT EXISTS (SELECT 1 FROM "pantry_bookings" b WHERE b."status" = $'), "Book refuses when a booking is active");
  assert(t.includes('RETURNING "id"'), "Book returns the id");
  assert(t.trimEnd().endsWith('SELECT "id" FROM ins'), 'Book ends with SELECT "id" FROM ins');
  assert(!t.includes("request_id"), "Book never mentions request_id");
  for (const bad of BAD_IDS) {
    assertThrows(() => buildPantryBookSql({ studentId: bad, now: NOW }), `Book throws for studentId ${bad}`);
  }
  assertThrows(() => buildPantryBookSql({ studentId: 42, now: new Date("nope") }), "Book throws for an invalid Date");
  assertThrows(
    () => buildPantryBookSql({ studentId: 42, now: "2026-12-21" as unknown as Date }),
    "Book throws for a string instead of a Date"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 2. Owner end ───────────────────────────────────────────────");
{
  const q = render("owner end", buildPantryOwnerEndSql({ studentId: 42, bookingId: 7, now: NOW }));
  const t = q.sql;
  const where = t.slice(t.indexOf("WHERE"));
  assert(where.includes('b."id" = $'), "WHERE pins the booking id");
  assert(where.includes('b."student_id" = $'), "WHERE pins the session student id");
  assert(where.includes('b."status" = $'), "WHERE requires the active status");
  assert(q.params.includes(7), "Owner end binds the booking id");
  assert(q.params.includes(42), "Owner end binds the student id");
  assert(q.params.includes("ended"), 'Owner end binds "ended"');
  assert(q.params.includes("active"), 'Owner end binds "active"');
  assert(q.params.includes("boarder"), 'Owner end binds "boarder"');
  assert(q.params.includes(NOW_ISO), "Owner end binds now as an ISO string");
  assert(t.includes('"closed_by_id" = b."student_id"'), "closed_by_id is the booking's own student");
  assert(/GREATEST\(\$\d+::timestamp, b\."started_at"\)/.test(t), "ended_at = GREATEST(now, started_at)");
  assert(!t.includes('"close_reason"'), "Owner end never sets close_reason");
  assert(t.trimEnd().endsWith('RETURNING b."id"'), 'Owner end returns b."id"');
  assert(!t.includes("is_active"), "Owner end does not require an active roster row");
  assert(!t.includes("request_id"), "Owner end never mentions request_id");
  assertThrows(() => buildPantryOwnerEndSql({ studentId: 42, bookingId: 0, now: NOW }), "Owner end throws for bookingId 0");
  assertThrows(() => buildPantryOwnerEndSql({ studentId: -1, bookingId: 7, now: NOW }), "Owner end throws for studentId -1");
  assertThrows(
    () => buildPantryOwnerEndSql({ studentId: 42, bookingId: 2147483648, now: NOW }),
    "Owner end throws for bookingId 2147483648"
  );
  assertThrows(
    () => buildPantryOwnerEndSql({ studentId: 42, bookingId: 7, now: new Date(NaN) }),
    "Owner end throws for an invalid Date"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 3. Staff close ─────────────────────────────────────────────");
{
  const smc = render(
    "staff close smc",
    buildPantryStaffCloseSql({ actor: { type: "smc", id: 5 }, bookingId: 7, reason: "Left the stove on", now: NOW })
  );
  const adm = render(
    "staff close admin",
    buildPantryStaffCloseSql({ actor: { type: "admin", id: 3 }, bookingId: 7, reason: "Left the stove on", now: NOW })
  );

  assert(smc.sql.includes('FROM "smc_users" u'), "SMC close reads smc_users");
  assert(smc.sql.includes('u."is_active" = true'), "SMC close requires an active SMC account");
  assert(smc.params.includes("smc:"), 'SMC close binds the "smc:" label prefix');
  assert(smc.sql.includes(`|| u."roll_number" AS "label"`), "SMC audit label is smc:<roll>");
  assert(smc.params.includes(5), "SMC close binds the SMC id");
  assert(smc.params.includes("smc"), 'SMC close binds actor type "smc"');
  assert(!smc.sql.includes('"admins"'), "SMC close never mentions admins");

  assert(adm.sql.includes('FROM "admins" a'), "Admin close reads admins");
  assert(adm.sql.includes('a."is_active" = true'), "Admin close requires an active admin account");
  assert(adm.sql.includes('a."username"'), "Admin audit label is the username");
  assert(adm.params.includes(3), "Admin close binds the admin id");
  assert(adm.params.includes("admin"), 'Admin close binds actor type "admin"');
  assert(!adm.sql.includes('"smc_users"'), "Admin close never mentions smc_users");
  assert(!adm.params.includes("smc:"), 'Admin close never binds "smc:"');

  for (const [name, q] of [
    ["SMC", smc],
    ["Admin", adm],
  ] as const) {
    const t = q.sql;
    assert(t.includes('FROM actor WHERE b."id" = $'), `${name}: the UPDATE joins actor and pins the booking id`);
    assert(t.includes('b."status" = $'), `${name}: the UPDATE requires the active status`);
    assert(t.includes('"closed_by_id" = actor."id"'), `${name}: closed_by_id is the fresh actor id`);
    assert(/GREATEST\(\$\d+::timestamp, b\."started_at"\)/.test(t), `${name}: ended_at = GREATEST(now, started_at)`);
    assert(t.includes('"close_reason" = $'), `${name}: close_reason is bound`);
    assert(
      t.includes('INSERT INTO "notifications" ("recipient_type", "student_id", "pantry_booking_id", "kind", "detail", "created_at")'),
      `${name}: notification column list is exact`
    );
    assert(!t.includes("request_id"), `${name}: request_id appears nowhere`);
    assert(t.includes('upd."student_id", upd."id"'), `${name}: the notification goes to the booking's boarder`);
    assert(q.params.includes("pantry_closed"), `${name}: binds kind pantry_closed`);
    assert(q.params.includes("pantry_booking_closed"), `${name}: binds audit action pantry_booking_closed`);
    assert(q.params.includes("pantry_booking"), `${name}: binds audit target pantry_booking`);
    assert(q.params.includes("student"), `${name}: binds recipient student`);
    assert(q.params.includes("ended"), `${name}: binds "ended"`);
    assert(q.params.includes("active"), `${name}: binds "active"`);
    assert(q.params.includes(7), `${name}: binds the booking id`);
    assert(q.params.includes("Left the stove on"), `${name}: binds the reason`);
    assert(t.includes('INSERT INTO "audit_log"'), `${name}: chains an audit row`);
    assert(t.includes("FROM upd CROSS JOIN actor"), `${name}: the audit row reads FROM upd CROSS JOIN actor`);
    assert(t.includes('actor."label"'), `${name}: the audit actor id is the fresh label`);
    assert(t.trimEnd().endsWith('SELECT "id" FROM upd'), `${name}: ends with SELECT "id" FROM upd`);
    assert(!/"(name|roll_number|block_room)_snapshot"/.test(t), `${name}: never touches the snapshots`);
    assert(!t.includes('"started_at" ='), `${name}: never sets started_at`);
  }

  const nullReason = render(
    "staff close null reason",
    buildPantryStaffCloseSql({ actor: { type: "smc", id: 5 }, bookingId: 7, reason: null, now: NOW })
  );
  assert(nullReason.params.includes(null), "A null reason binds a null param");

  const ok = (reason: string | null) => () =>
    buildPantryStaffCloseSql({ actor: { type: "admin", id: 3 }, bookingId: 7, reason, now: NOW });
  assertThrows(ok(""), 'Staff close throws for reason ""');
  assertThrows(ok("  x"), 'Staff close throws for reason "  x" (not trimmed)');
  assertThrows(ok("x  "), 'Staff close throws for reason "x  " (not trimmed)');
  assertThrows(ok("a".repeat(201)), "Staff close throws for a 201 character reason");
  assertThrows(ok("a\u0000b"), "Staff close throws for a reason with a NUL character");
  assertNoThrow(ok("a".repeat(200)), "Staff close accepts a 200 character reason");
  assertNoThrow(ok(null), "Staff close accepts a null reason");

  const withActor = (actor: PantryStaffActorRef) => () =>
    buildPantryStaffCloseSql({ actor, bookingId: 7, reason: null, now: NOW });
  assertThrows(withActor({ type: "boarder", id: 3 } as unknown as PantryStaffActorRef), 'Staff close throws for actor type "boarder"');
  assertThrows(withActor({ type: "__proto__", id: 3 } as unknown as PantryStaffActorRef), 'Staff close throws for actor type "__proto__"');
  assertThrows(withActor({ type: "system", id: 3 } as unknown as PantryStaffActorRef), 'Staff close throws for actor type "system"');
  assertThrows(withActor({ type: "admin", id: 0 }), "Staff close throws for actor id 0");
  assertThrows(withActor(null as unknown as PantryStaffActorRef), "Staff close throws for a null actor");
  assertThrows(
    () => buildPantryStaffCloseSql({ actor: { type: "smc", id: 5 }, bookingId: 2147483648, reason: null, now: NOW }),
    "Staff close throws for bookingId 2147483648"
  );
  assertThrows(
    () => buildPantryStaffCloseSql({ actor: { type: "smc", id: 5 }, bookingId: 7, reason: null, now: new Date("x") }),
    "Staff close throws for an invalid Date"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 4. Disable ─────────────────────────────────────────────────");
{
  const REASON = "Deep cleaning today";
  const smc = render("disable smc", buildPantryDisableSql({ actor: { type: "smc", id: 5 }, reason: REASON, now: NOW }));
  const adm = render("disable admin", buildPantryDisableSql({ actor: { type: "admin", id: 3 }, reason: REASON, now: NOW }));

  assert(smc.sql.includes('FROM "smc_users" u') && smc.sql.includes('u."is_active" = true'), "SMC Disable reads an active smc_users row");
  assert(!smc.sql.includes('"admins"'), "SMC Disable never mentions admins");
  assert(smc.params.includes(5) && smc.params.includes("smc"), "SMC Disable binds the SMC id and type");
  assert(adm.sql.includes('FROM "admins" a') && adm.sql.includes('a."is_active" = true'), "Admin Disable reads an active admins row");
  assert(!adm.sql.includes('"smc_users"'), "Admin Disable never mentions smc_users");
  assert(adm.params.includes(3) && adm.params.includes("admin"), "Admin Disable binds the admin id and type");

  for (const [name, q] of [
    ["SMC", smc],
    ["Admin", adm],
  ] as const) {
    const t = q.sql;
    const updStart = t.indexOf("upd AS (");
    const evStart = t.indexOf("), ev AS (");
    const auStart = t.indexOf("), au AS (");
    assert(updStart >= 0 && evStart > updStart && auStart > evStart, `${name}: CTEs in order upd, ev, au`);
    const upd = t.slice(updStart, evStart);
    const where = upd.slice(upd.indexOf("WHERE"));
    assert(upd.includes('UPDATE "pantry_settings" ps SET'), `${name}: the UPDATE targets pantry_settings`);
    assert(where.includes('ps."id" = $'), `${name}: WHERE pins the settings id`);
    assert(where.includes('ps."booking_enabled" = true'), `${name}: WHERE requires booking_enabled = true (a second Disable writes nothing)`);
    assert(upd.includes('"booking_enabled" = false'), `${name}: SET booking_enabled = false`);
    assert(upd.includes('"disabled_reason" = $'), `${name}: SET disabled_reason is bound`);
    assert(upd.includes('"disabled_by_type" = $'), `${name}: SET disabled_by_type is bound`);
    assert(upd.includes('"disabled_by_id" = actor."id"'), `${name}: SET disabled_by_id is the fresh actor id`);
    assert(upd.includes('"disabled_at" = $'), `${name}: SET disabled_at is bound`);
    assert(upd.includes('"updated_at" = $'), `${name}: SET updated_at is bound`);
    assert(upd.includes('"updated_by" = actor."label"'), `${name}: SET updated_by is the fresh actor label`);
    assert(upd.includes("FROM actor WHERE"), `${name}: the UPDATE joins actor`);
    const ev = t.slice(evStart, auStart);
    assert(
      ev.includes('INSERT INTO "pantry_availability_events" ("action", "reason", "actor_type", "actor_id", "created_at")'),
      `${name}: the events INSERT column list is exact`
    );
    assert(ev.includes("FROM upd CROSS JOIN actor"), `${name}: the events INSERT reads FROM upd CROSS JOIN actor`);
    const au = t.slice(auStart);
    assert(au.includes('INSERT INTO "audit_log"'), `${name}: chains an audit row`);
    assert(au.includes("FROM upd CROSS JOIN actor"), `${name}: the audit INSERT reads FROM upd CROSS JOIN actor`);
    assert(au.includes('actor."label"'), `${name}: the audit actor id is the fresh label`);
    assert(q.params.includes("disabled"), `${name}: binds event action "disabled"`);
    assert(q.params.includes("pantry_booking_disabled"), `${name}: binds audit action pantry_booking_disabled`);
    assert(q.params.includes("pantry_settings"), `${name}: binds audit target pantry_settings`);
    assert(q.params.includes("reason"), `${name}: binds the "reason" audit key`);
    assert(q.params.includes(REASON), `${name}: binds the reason`);
    assert(q.params.includes(1), `${name}: binds the settings row id 1`);
    assert(q.params.includes(NOW_ISO), `${name}: binds now as an ISO string`);
    assert(!t.includes("pantry_bookings"), `${name}: never touches pantry_bookings`);
    assert(!t.includes("request_id"), `${name}: never mentions request_id`);
    assert(t.trimEnd().endsWith('SELECT "id" FROM upd'), `${name}: ends with SELECT "id" FROM upd`);
  }

  const dis = (reason: unknown) => () =>
    buildPantryDisableSql({ actor: { type: "admin", id: 3 }, reason: reason as string, now: NOW });
  assertThrows(dis(null), "Disable throws for reason null (required)");
  assertThrows(dis(""), 'Disable throws for reason ""');
  assertThrows(dis("   "), 'Disable throws for reason "   "');
  assertThrows(dis(" padded "), 'Disable throws for reason " padded " (not trimmed)');
  assertThrows(dis("a".repeat(201)), "Disable throws for a 201 character reason");
  assertNoThrow(dis("a".repeat(200)), "Disable accepts a 200 character reason");
  const disActor = (actor: PantryStaffActorRef) => () => buildPantryDisableSql({ actor, reason: REASON, now: NOW });
  assertThrows(disActor({ type: "boarder", id: 3 } as unknown as PantryStaffActorRef), 'Disable throws for actor type "boarder"');
  assertThrows(disActor({ type: "smc", id: 0 }), "Disable throws for actor id 0");
  assertThrows(
    () => buildPantryDisableSql({ actor: { type: "smc", id: 5 }, reason: REASON, now: new Date("x") }),
    "Disable throws for an invalid Date"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 5. Enable ──────────────────────────────────────────────────");
{
  const smc = render("enable smc", buildPantryEnableSql({ actor: { type: "smc", id: 5 }, now: NOW }));
  const adm = render("enable admin", buildPantryEnableSql({ actor: { type: "admin", id: 3 }, now: NOW }));

  assert(smc.sql.includes('FROM "smc_users" u') && smc.sql.includes('u."is_active" = true'), "SMC Enable reads an active smc_users row");
  assert(!smc.sql.includes('"admins"'), "SMC Enable never mentions admins");
  assert(smc.params.includes(5) && smc.params.includes("smc"), "SMC Enable binds the SMC id and type");
  assert(adm.sql.includes('FROM "admins" a') && adm.sql.includes('a."is_active" = true'), "Admin Enable reads an active admins row");
  assert(!adm.sql.includes('"smc_users"'), "Admin Enable never mentions smc_users");
  assert(adm.params.includes(3) && adm.params.includes("admin"), "Admin Enable binds the admin id and type");

  for (const [name, q] of [
    ["SMC", smc],
    ["Admin", adm],
  ] as const) {
    const t = q.sql;
    const prevStart = t.indexOf("prev AS (");
    const updStart = t.indexOf("), upd AS (");
    const evStart = t.indexOf("), ev AS (");
    const auStart = t.indexOf("), au AS (");
    assert(prevStart >= 0 && updStart > prevStart && evStart > updStart && auStart > evStart, `${name}: CTEs in order prev, upd, ev, au`);
    const prev = t.slice(prevStart, updStart);
    assert(prev.includes('SELECT ps."disabled_reason" FROM "pantry_settings" ps'), `${name}: prev reads the previous reason`);
    const upd = t.slice(updStart, evStart);
    const where = upd.slice(upd.indexOf("WHERE"));
    assert(where.includes('ps."id" = $'), `${name}: WHERE pins the settings id`);
    assert(where.includes('ps."booking_enabled" = false'), `${name}: WHERE requires booking_enabled = false (a second Enable writes nothing)`);
    assert(upd.includes('"booking_enabled" = true'), `${name}: SET booking_enabled = true`);
    for (const col of ["disabled_reason", "disabled_by_type", "disabled_by_id", "disabled_at"]) {
      assert(upd.includes(`"${col}" = NULL`), `${name}: SET "${col}" = NULL`);
    }
    assert(upd.includes('"updated_at" = $'), `${name}: SET updated_at is bound`);
    assert(upd.includes('"updated_by" = actor."label"'), `${name}: SET updated_by is the fresh actor label`);
    const ev = t.slice(evStart, auStart);
    assert(
      ev.includes('INSERT INTO "pantry_availability_events" ("action", "reason", "actor_type", "actor_id", "created_at")'),
      `${name}: the events INSERT column list is exact`
    );
    assert(ev.includes("FROM upd CROSS JOIN actor"), `${name}: the events INSERT reads FROM upd CROSS JOIN actor`);
    const au = t.slice(auStart);
    assert(au.includes('INSERT INTO "audit_log"'), `${name}: chains an audit row`);
    assert(au.includes("FROM upd CROSS JOIN actor"), `${name}: the audit INSERT reads FROM upd CROSS JOIN actor`);
    assert(au.includes('(SELECT p."disabled_reason" FROM prev p)'), `${name}: the audit detail reads the previous reason from prev`);
    assert(q.params.includes("previousReason"), `${name}: binds the "previousReason" audit key`);
    assert(q.params.includes("enabled"), `${name}: binds event action "enabled"`);
    assert(q.params.includes("pantry_booking_enabled"), `${name}: binds audit action pantry_booking_enabled`);
    assert(q.params.includes("pantry_settings"), `${name}: binds audit target pantry_settings`);
    assert(q.params.includes(1), `${name}: binds the settings row id 1`);
    assert(!t.includes("pantry_bookings"), `${name}: never touches pantry_bookings`);
    assert(!t.includes("request_id"), `${name}: never mentions request_id`);
    assert(t.trimEnd().endsWith('SELECT "id" FROM upd'), `${name}: ends with SELECT "id" FROM upd`);
  }

  const en = (actor: PantryStaffActorRef) => () => buildPantryEnableSql({ actor, now: NOW });
  assertThrows(en({ type: "boarder", id: 3 } as unknown as PantryStaffActorRef), 'Enable throws for actor type "boarder"');
  assertThrows(en({ type: "admin", id: 0 }), "Enable throws for actor id 0");
  assertThrows(() => buildPantryEnableSql({ actor: { type: "smc", id: 5 }, now: new Date(NaN) }), "Enable throws for an invalid Date");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 6. Pantry mark-read ────────────────────────────────────────");
{
  const q = render("pantry mark read", buildMarkPantryNotificationsReadSql({ studentId: 42, upToId: 99, now: NOW }));
  const t = q.sql;
  assert(t.includes('UPDATE "notifications" n SET "read_at" = $'), "Marks notifications read with a bound now");
  assert(t.includes('n."pantry_booking_id" IS NOT NULL'), "Scoped to pantry rows");
  assert(t.includes('n."student_id" = $'), "Pins the session student");
  assert(t.includes('"read_at" IS NULL'), "Only unread rows");
  assert(t.includes('n."id" <= $'), "Bounded by upToId");
  assert(t.trimEnd().endsWith('RETURNING n."id"'), "Returns the ids marked");
  assert(!t.includes("request_id"), "Never mentions request_id");
  assert(!t.includes("cleaner_id"), "Never mentions cleaner_id");
  assert(q.params.includes("student"), 'Binds recipient "student"');
  assert(q.params.includes(42), "Binds the student id");
  assert(q.params.includes(99), "Binds upToId");
  assert(q.params.includes(NOW_ISO), "Binds now as an ISO string");
  const base = { studentId: 42, upToId: 99, now: NOW };
  assertThrows(() => buildMarkPantryNotificationsReadSql({ ...base, upToId: 0 }), "Pantry mark-read throws for upToId 0");
  assertThrows(() => buildMarkPantryNotificationsReadSql({ ...base, studentId: -1 }), "Pantry mark-read throws for studentId -1");
  assertThrows(() => buildMarkPantryNotificationsReadSql({ ...base, now: new Date("x") }), "Pantry mark-read throws for an invalid Date");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 7. Lock-step with migration 0005 ──────────────────────────");
{
  const migration = fs.readFileSync(path.join(ROOT, "drizzle", "0005_pantry_v4.sql"), "utf8");
  const statements = migration.split("--> statement-breakpoint").map((s) => s.trim());
  const idx = statements.find((s) => s.startsWith(`CREATE UNIQUE INDEX "${PANTRY_ONE_ACTIVE_INDEX}"`));
  assert(idx !== undefined, `0005 creates the unique index ${PANTRY_ONE_ACTIVE_INDEX}`);
  assertEqual(PANTRY_ONE_ACTIVE_INDEX, "pantry_bookings_one_active_uq", "The index name constant is pantry_bookings_one_active_uq");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 8. Error mapping ───────────────────────────────────────────");
{
  assertEqual(
    pantryConflictOf({ code: "23505", constraint: PANTRY_ONE_ACTIVE_INDEX }),
    "pantry_taken",
    "Raw 23505 on the one-active index gives pantry_taken"
  );
  assertEqual(
    pantryConflictOf({ message: "Failed query", cause: { code: "23505", constraint: "pantry_bookings_one_active_uq" } }),
    "pantry_taken",
    "Wrapped (.cause) 23505 on the one-active index gives pantry_taken"
  );
  assertEqual(
    pantryConflictOf({ code: "23505", constraint: "cleaning_requests_slot_held_uq" }),
    null,
    "23505 on a cleaning index gives null"
  );
  assertEqual(
    pantryConflictOf({ message: "x", cause: { code: "23505", constraint: "cleaning_requests_slot_held_uq" } }),
    null,
    "Wrapped 23505 on a cleaning index gives null"
  );
  assertEqual(
    pantryConflictOf({ code: "23514", constraint: "pantry_bookings_one_active_uq" }),
    null,
    "23514 on the pantry index gives null"
  );
  assertEqual(pantryConflictOf(new Error("boom")), null, "A plain Error gives null");
  assertEqual(pantryConflictOf(null), null, "null gives null");
  assertEqual(pantryConflictOf(undefined), null, "undefined gives null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 9. Invariants over every rendered builder ─────────────────");
{
  assert(rendered.length >= 10, `Collected ${rendered.length} rendered statements`);
  for (const r of rendered) {
    assert(allPlaceholdersCast(r.sql), `${r.label}: every placeholder has an explicit cast`);
    assert(noServerClock(r.sql), `${r.label}: no server clock`);
    assert(!r.params.some((p) => p instanceof Date), `${r.label}: no Date params`);
  }
  assert(!allPlaceholdersCast("SELECT $1"), "Negative check: an uncast placeholder is flagged");
  assert(!noServerClock("SELECT now()"), "Negative check: now() is flagged");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 10. Source checks on src/lib/pantry-sql.ts ────────────────");
{
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const src = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-sql.ts"), "utf8"));
  const dbImport = /from\s+["']@\/db/;
  const statusLiteral = /["'](active|ended)["']/;
  assert(!dbImport.test(src), "No @/db import");
  assert(!src.includes("@/db"), "No @/db reference at all");
  assert(!statusLiteral.test(src), 'No "active" or "ended" literal (statuses come from pantry-rules)');
  assert(!src.includes("sql.raw("), "No sql.raw(");
  assert(!src.includes("db.batch"), "No db.batch");
  assert(statusLiteral.test('const s = "active";'), 'Negative check: `const s = "active";` is flagged');
  assert(statusLiteral.test("const s = 'ended';"), "Negative check: `const s = 'ended';` is flagged");
  assert(dbImport.test('import { db } from "@/db";'), "Negative check: an @/db import is flagged");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
