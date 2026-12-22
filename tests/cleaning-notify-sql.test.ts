/**
 * Unit tests for the notification fan-out chained into the cleaning SQL
 * builders (REQ-52, NFR-10, ADR-v3-01).
 * Run: npx tsx tests/cleaning-notify-sql.test.ts
 *
 * Builders are rendered with PgDialect.sqlToQuery (no DB). Expected values are
 * literals, never computed with the function under test.
 */
import fs from "node:fs";
import path from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  approvalClientMeta,
  buildBoarderApproveSql,
  buildBoarderCancelSql,
  buildBookingInsertSql,
  buildCleanerActivateSql,
  buildCleanerDenySql,
  buildCleanerDoneSql,
  buildExpirySweepSql,
  buildMarkNotificationsReadSql,
  buildSmcResolveSql,
  type SmcDecision,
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
const NOTIFY_INSERT = `INSERT INTO "notifications"`;
const countInserts = (text: string) => text.split(NOTIFY_INSERT).length - 1;

interface NotifySegment {
  text: string;
  recipient: unknown;
  kind: unknown;
  /** Student fan-out only. */
  detail?: unknown;
  /** Bound exclusion id, student fan-out only. */
  exclude?: unknown;
}

/**
 * Each notifications INSERT body (up to the CTE's closing paren) and its bound
 * values, read by placeholder position: student = recipient, kind, detail, now
 * [, exclude]; cleaner = recipient, kind, now.
 */
function segments(q: { sql: string; params: unknown[] }): NotifySegment[] {
  const out: NotifySegment[] = [];
  let from = q.sql.indexOf(NOTIFY_INSERT);
  while (from !== -1) {
    const end = q.sql.indexOf("\n)", from);
    const text = q.sql.slice(from, end === -1 ? undefined : end);
    const vals = [...text.matchAll(/\$(\d+)::/g)].map((m) => q.params[Number(m[1]) - 1]);
    const isStudent = text.includes(`"student_id"`);
    const seg: NotifySegment = { text, recipient: vals[0], kind: vals[1] };
    if (isStudent) {
      seg.detail = vals[2];
      const ex = text.match(/s\."id" <> \$(\d+)::integer/);
      seg.exclude = ex ? q.params[Number(ex[1]) - 1] : undefined;
    }
    out.push(seg);
    from = q.sql.indexOf(NOTIFY_INSERT, from + NOTIFY_INSERT.length);
  }
  return out;
}

// Fixtures (as in cleaner-sql.test.ts)
const STUDENT = 11;
const CLEANER = 7;
const REQUEST = 42;
const NOW_ISO = "2026-12-21T04:00:00.000Z";
const SLOT_ISO = "2026-12-21T05:30:00.000Z";
const now = D(NOW_ISO);
const slot = D(SLOT_ISO);
const req = { cleanerId: CLEANER, requestId: REQUEST, now };
const bookingInput = {
  studentId: STUDENT,
  phone: "9876543210",
  slotStart: slot,
  expiresAt: D("2026-12-21T12:00:00.000Z"),
  horizonEnd: D("2026-12-23T18:30:00.000Z"),
  now,
};

const builders: Array<[string, () => SQL, number]> = [
  ["booking", () => buildBookingInsertSql(bookingInput), 2],
  ["boarder cancel", () => buildBoarderCancelSql({ studentId: STUDENT, requestId: REQUEST, now }), 2],
  ["sweep", () => buildExpirySweepSql(now), 1],
  ["done", () => buildCleanerDoneSql(req), 1],
  ["deny", () => buildCleanerDenySql({ ...req, reason: "Room locked" }), 1],
  ["activate", () => buildCleanerActivateSql(req), 0],
];

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n0. Notification INSERT count per builder");
for (const [name, build, expected] of builders) {
  assertEqual(countInserts(render(build()).sql), expected, `${name}: ${expected} notifications INSERT(s)`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. Booking");
{
  const q = render(buildBookingInsertSql(bookingInput));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  assert(p.includes("student") && p.includes("cleaner"), "recipient types are bound params");
  assertEqual(count(p, "booking_created"), 2, "booking_created bound twice (occupants and cleaners)");
  assertEqual(segs.length, 2, "two fan-out INSERTs");
  assertEqual(segs[0]?.recipient, "student", "first fan-out goes to students");
  assertEqual(segs[0]?.kind, "booking_created", "students get booking_created");
  assertEqual(segs[0]?.detail, null, "booking detail is null");
  assert(t.includes(`s."id" <> $`), "the booking student is excluded");
  assertEqual(segs[0]?.exclude, STUDENT, "exclusion binds the booking student id 11");
  assertEqual(segs[1]?.recipient, "cleaner", "second fan-out goes to cleaners");
  assertEqual(segs[1]?.kind, "booking_created", "cleaners get booking_created");
  assert(t.includes(`"cleaner_users" c WHERE c."is_active" = true`), "every active cleaner");
  assert(t.includes(`s."is_active" = true`), "active occupants only");
  assert(t.includes(`= src."room_key"`), "occupants matched on the source room key");
  assert(segs.every((s) => s.text.includes("FROM ins src")), "fan-out reads the ins CTE");
  assert(t.trimEnd().endsWith(`SELECT "id", "room_key" FROM ins`), `final statement is SELECT "id", "room_key" FROM ins`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. Boarder cancel");
{
  const q = render(buildBoarderCancelSql({ studentId: STUDENT, requestId: REQUEST, now }));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  assertEqual(segs.length, 2, "two fan-out INSERTs");
  assertEqual(segs[0]?.recipient, "student", "occupant fan-out first");
  assertEqual(segs[0]?.kind, "roommate_cancelled", "roommates get roommate_cancelled");
  assertEqual(segs[0]?.exclude, STUDENT, "the cancelling student is excluded");
  assertEqual(segs[1]?.recipient, "cleaner", "cleaner fan-out second");
  assertEqual(segs[1]?.kind, "boarder_cancelled", "cleaners get boarder_cancelled");
  assert(!p.includes("booking_created"), "no booking_created in a cancel");
  assert(t.includes(`RETURNING r."id", r."room_key"`), "upd returns the room key");
  assert(segs.every((s) => s.text.includes("FROM upd src")), "fan-out reads the upd CTE");
  assert(t.trimEnd().endsWith(`SELECT "id" FROM upd`), `final statement is SELECT "id" FROM upd`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. Expiry sweep");
{
  const q = render(buildExpirySweepSql(now));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  assertEqual(segs.length, 1, "one fan-out INSERT");
  assertEqual(segs[0]?.recipient, "student", "occupants only");
  assertEqual(segs[0]?.kind, "expired", "kind expired");
  assertEqual(segs[0]?.detail, null, "detail is null");
  assert(!t.includes(`<> $`), "no exclusion (system actor)");
  assert(!p.includes("cleaner"), "no cleaner recipient param");
  assert(!t.includes(`"cleaner_users"`), "no cleaner fan-out");
  assert(t.includes(`RETURNING r."id", cand.old_status, r."room_key"`), "RETURNING includes r.room_key");
  assert(t.trimEnd().endsWith(`SELECT "id", old_status FROM upd`), `final statement is SELECT "id", old_status FROM upd`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. Mark as done");
{
  const q = render(buildCleanerDoneSql(req));
  const t = q.sql;
  const segs = segments(q);
  assertEqual(segs.length, 1, "one fan-out INSERT");
  assertEqual(segs[0]?.recipient, "student", "occupants only");
  assertEqual(segs[0]?.kind, "marked_done", "kind marked_done");
  assertEqual(segs[0]?.exclude, undefined, "no exclusion");
  assert(!t.includes(`<> $`), "no exclusion clause");
  assert(!t.includes(`CROSS JOIN "cleaner_users"`), "no cleaner fan-out");
  assert(!segs.some((s) => s.recipient === "cleaner"), "no cleaner recipient");
  assert(t.includes(`RETURNING r."id", r."room_key"`), "upd returns the room key");
  assert(t.trimEnd().endsWith(`SELECT "id" FROM upd`), `final statement is SELECT "id" FROM upd`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. Cancel booking (deny)");
{
  const q = render(buildCleanerDenySql({ ...req, reason: "Room locked" }));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  assertEqual(segs.length, 1, "one fan-out INSERT");
  assertEqual(segs[0]?.recipient, "student", "occupants only");
  assertEqual(segs[0]?.kind, "denied", "kind denied");
  assertEqual(segs[0]?.detail, "Room locked", "detail is the reason");
  assertEqual(count(p, "Room locked"), 3, "reason bound three times (row, event, notification detail)");
  assert(!t.includes(`<> $`), "no exclusion");
  assert(!t.includes(`CROSS JOIN "cleaner_users"`), "no cleaner fan-out");
  assert(t.trimEnd().endsWith(`SELECT "id" FROM upd`), `final statement is SELECT "id" FROM upd`);

  const n = render(buildCleanerDenySql({ ...req, reason: null }));
  const np = n.params as unknown[];
  const nsegs = segments(n);
  assertEqual(nsegs[0]?.detail, null, "null reason: notification detail is a null param");
  assert(np.includes(null), "null reason: a null param is bound");
  assert(!np.includes(""), "null reason: no empty-string param");

  const s = render(buildCleanerDenySql({ ...req, reason: null, slotStart: slot }));
  assertEqual(countInserts(s.sql), 1, "deny-and-close variant still notifies once");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n6. Mark Active");
{
  const q = render(buildCleanerActivateSql(req));
  assert(!q.sql.includes(`"notifications"`), "activate never touches notifications");
  assert(!(q.params as unknown[]).includes("student"), "no student recipient param");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n7. Invariants over all six builders");
{
  const quotedLiteral =
    /'(student|cleaner|booking_created|denied|roommate_cancelled|marked_done|completed|expired|smc_completed|smc_cancelled|boarder_cancelled|approved)'/;
  for (const [name, build] of builders) {
    const q = render(build());
    const p = q.params as unknown[];
    assert(allPlaceholdersCast(q.sql), `${name}: every placeholder is cast`);
    assert(!quotedLiteral.test(q.sql), `${name}: no quoted recipient or kind literal`);
    assert(noServerClock(q.sql), `${name}: no now() / CURRENT_TIMESTAMP`);
    assert(!p.some((v) => v instanceof Date), `${name}: no Date param`);
    assert(
      segments(q).every((s) => !s.text.includes(`"cleaning_requests"`)),
      `${name}: fan-out never reads "cleaning_requests" directly`
    );
  }
  // The checks above must catch a bad statement.
  assert(quotedLiteral.test(`SELECT 'student'::varchar`), "negative: a quoted 'student' literal is flagged");
  assert(!allPlaceholdersCast(`SELECT $1, $2::varchar`), "negative: an uncast placeholder is flagged");
  const bad = segments({
    sql: `WITH nb AS (\n  INSERT INTO "notifications" ("x") SELECT $1::varchar FROM "cleaning_requests" r\n)\nSELECT 1`,
    params: ["student"],
  });
  assert(bad.some((s) => s.text.includes(`"cleaning_requests"`)), "negative: a fan-out reading cleaning_requests is flagged");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n8. notificationsFor is the only kind source");
{
  const KINDS = [
    "booking_created",
    "denied",
    "roommate_cancelled",
    "marked_done",
    "smc_completed",
    "smc_cancelled",
    "boarder_cancelled",
    "approved",
  ];
  const hasKindLiteral = (src: string) =>
    KINDS.some((k) => src.includes(`"${k}"`) || src.includes(`'${k}'`) || src.includes(`\`${k}\``));
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "lib", "cleaning-sql.ts"), "utf8");
  assert(!hasKindLiteral(src), "cleaning-sql.ts has no notification kind string literal");
  assert(src.includes("notificationsFor"), "cleaning-sql.ts uses notificationsFor");
  assert(hasKindLiteral(`const k = "marked_done";`), "negative: a hardcoded kind literal is flagged");
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 4 fixtures (Plan 4.4)
const SMC = 3;
const P4_NOW = D("2026-12-22T06:00:00.000Z");
const IP = "203.0.113.7";
const UA = "Mozilla/5.0 test";
const approveInput = { studentId: STUDENT, requestId: REQUEST, now: P4_NOW, ip: IP, userAgent: UA };
const cleanedInput = {
  smcUserId: SMC,
  requestId: REQUEST,
  decision: "cleaned" as SmcDecision,
  note: null,
  now: P4_NOW,
};
const NOTE = "Not cleaned, per O'Brien";
const cancelInput = { ...cleanedInput, decision: "cancel" as SmcDecision, note: NOTE as string | null };

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n9. Boarder approval");
{
  const q = render(buildBoarderApproveSql(approveInput));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  for (const v of ["completed", "pending_approval", "boarder", STUDENT, REQUEST, IP, UA]) {
    assert(p.includes(v), `param ${JSON.stringify(v)} is bound`);
  }
  assert(t.includes(`"approved_by_student_id"`), `sets "approved_by_student_id"`);
  assert(
    t.includes(`FROM "students" s WHERE s."id" = $`) && t.includes(`s."is_active" = true)`),
    "room key from the fresh, active roster row"
  );
  assert(t.includes(`r."room_key" = (SELECT upper(trim(s."block"))`), "guarded by the approver's room");
  assert(t.includes(`r."status" IN ($`), "guarded by status");
  assert(t.includes(`"ip_address"`) && t.includes(`"user_agent"`), "event records ip and user agent");
  assertEqual(countInserts(t), 2, "two notifications INSERTs");
  assertEqual(segs[0]?.recipient, "student", "occupants first");
  assertEqual(segs[0]?.kind, "completed", "occupants get completed");
  assertEqual(segs[0]?.exclude, STUDENT, "the approving student (11) is excluded");
  assertEqual(segs[1]?.recipient, "cleaner", "cleaners second");
  assertEqual(segs[1]?.kind, "approved", "cleaners get approved");
  assert(t.includes(`<> $`), "exclusion clause present");
  assert(t.trimEnd().endsWith(`SELECT "id" FROM upd`), `final statement is SELECT "id" FROM upd`);
  assert(!t.includes(`"done_at"`), `never touches "done_at"`);
  assert(!t.includes(`"approved_by_smc_id"`), `no "approved_by_smc_id"`);
  assert(!t.includes(`"booked_by_student_id"`), `not filtered on "booked_by_student_id"`);

  const n = render(buildBoarderApproveSql({ ...approveInput, ip: null, userAgent: null }));
  const np = n.params as unknown[];
  assertEqual(count(np, null), 3, "null ip and ua bound as null params (plus the null notification detail)");
  assert(!np.includes(IP) && !np.includes(UA), "null meta: no ip or ua value bound");

  assert(throws(() => buildBoarderApproveSql({ ...approveInput, ip: "1".repeat(46) })), "throws: ip of 46 chars");
  assert(!throws(() => buildBoarderApproveSql({ ...approveInput, ip: "1".repeat(45) })), "accepts: ip of 45 chars");
  assert(throws(() => buildBoarderApproveSql({ ...approveInput, userAgent: "u".repeat(513) })), "throws: ua of 513 chars");
  assert(!throws(() => buildBoarderApproveSql({ ...approveInput, userAgent: "u".repeat(512) })), "accepts: ua of 512 chars");
  assert(throws(() => buildBoarderApproveSql({ ...approveInput, studentId: 0 })), "throws: studentId 0");
  for (const id of [-1, 1.5, 2147483648]) {
    assert(throws(() => buildBoarderApproveSql({ ...approveInput, requestId: id })), `throws: requestId ${id}`);
  }
  assert(throws(() => buildBoarderApproveSql({ ...approveInput, now: D("not a date") })), "throws: invalid now");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n10. approvalClientMeta");
{
  const a = approvalClientMeta("  203.0.113.7 ", "UA");
  assertEqual(a.ip, "203.0.113.7", "ip trimmed");
  assertEqual(a.userAgent, "UA", "ua kept");
  const b = approvalClientMeta("unknown", "");
  assertEqual(b.ip, null, `"unknown" ip gives null`);
  assertEqual(b.userAgent, null, "empty ua gives null");
  const c = approvalClientMeta(undefined, 5);
  assertEqual(c.ip, null, "undefined ip gives null");
  assertEqual(c.userAgent, null, "non-string ua gives null");
  assertEqual(approvalClientMeta("9".repeat(60), null).ip?.length, 45, "60-char ip truncated to 45");
  assertEqual(approvalClientMeta(null, "x".repeat(600)).userAgent?.length, 512, "600-char ua truncated to 512");
  assertEqual(approvalClientMeta("   ", "  ").ip, null, "whitespace-only ip gives null");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n11. SMC Cleaned");
{
  const q = render(buildSmcResolveSql(cleanedInput));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  for (const v of [
    "completed",
    "smc",
    SMC,
    "smc:",
    "cleaning_smc_cleaned",
    "cleaning_request",
    "roomKey",
    "decision",
    "cleaned",
  ]) {
    assert(p.includes(v), `param ${JSON.stringify(v)} is bound`);
  }
  assert(t.includes(`"approved_by_smc_id"`), `sets "approved_by_smc_id"`);
  assert(t.includes(`"approved_at"`), `sets "approved_at"`);
  assert(t.includes(`"smc_users" u WHERE u."id" = $`) && t.includes(`u."is_active" = true`), "SMC account active check");
  assert(t.includes(`INSERT INTO "audit_log"`), "audit_log row chained");
  assert(t.includes(`json_build_object(`), "audit details via json_build_object");
  assert(t.includes(`FROM upd JOIN "smc_users" u`), "audit reads the upd CTE and the fresh SMC row");
  assertEqual(countInserts(t), 2, "two notifications INSERTs");
  assert(segs.every((s) => s.kind === "smc_completed"), "both kinds smc_completed");
  assertEqual(segs[0]?.recipient, "student", "occupants");
  assertEqual(segs[1]?.recipient, "cleaner", "cleaners");
  assert(!t.includes(`<> $`), "no exclusion");
  assert(!t.includes(`"approved_by_student_id"`), `no "approved_by_student_id"`);
  assert(!t.includes(`"smc_note"`), `no "smc_note"`);
  assert(!t.includes(`"done_at"`), `never touches "done_at"`);
  assert(t.trimEnd().endsWith(`SELECT "id" FROM upd`), `final statement is SELECT "id" FROM upd`);
  assert(throws(() => buildSmcResolveSql({ ...cleanedInput, note: "x" as unknown as null })), "throws: cleaned with a note");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n12. SMC Cancel cleaning");
{
  const q = render(buildSmcResolveSql(cancelInput));
  const t = q.sql;
  const p = q.params as unknown[];
  const segs = segments(q);
  assert(p.includes("cancelled_by_smc"), "param cancelled_by_smc");
  assert(p.includes("cleaning_smc_cancelled"), "param cleaning_smc_cancelled");
  assert(p.includes("cancel"), "param decision cancel");
  assertEqual(count(p, NOTE), 4, "note bound 4 times (smc_note, event reason, audit details, notification detail)");
  assert(t.includes(`"smc_note"`) && t.includes(`"ended_at"`), `sets "smc_note" and "ended_at"`);
  assertEqual(countInserts(t), 1, "one notifications INSERT");
  assertEqual(segs[0]?.recipient, "student", "occupants only");
  assertEqual(segs[0]?.kind, "smc_cancelled", "kind smc_cancelled");
  assertEqual(segs[0]?.detail, NOTE, "detail is the note");
  assert(!t.includes(`"approved_at"`), `no "approved_at"`);
  assert(!t.includes(`"done_at"`), `never touches "done_at"`);
  assert(t.includes(`INSERT INTO "audit_log"`), "audit_log row chained");

  const n = render(buildSmcResolveSql({ ...cancelInput, note: null }));
  assert((n.params as unknown[]).includes(null), "null note: a null param is bound");

  for (const bad of ["", "   ", "a".repeat(201)]) {
    assert(throws(() => buildSmcResolveSql({ ...cancelInput, note: bad })), `throws: note ${JSON.stringify(bad.slice(0, 8))} (len ${bad.length})`);
  }
  assert(!throws(() => buildSmcResolveSql({ ...cancelInput, note: "a".repeat(200) })), "accepts: note of 200 chars");
  assert(throws(() => buildSmcResolveSql({ ...cancelInput, decision: "approve" as SmcDecision })), "throws: decision approve");
  assert(throws(() => buildSmcResolveSql({ ...cancelInput, smcUserId: 0 })), "throws: smcUserId 0");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n13. Mark notifications read");
{
  const s = render(buildMarkNotificationsReadSql({ recipient: "student", recipientId: STUDENT, upToId: 99, now: P4_NOW }));
  const c = render(buildMarkNotificationsReadSql({ recipient: "cleaner", recipientId: CLEANER, upToId: 99, now: P4_NOW }));
  assert(s.sql.includes(`n."student_id"`) && !s.sql.includes("cleaner_id"), "student variant uses student_id only");
  assert(c.sql.includes(`n."cleaner_id"`) && !c.sql.includes("student_id"), "cleaner variant uses cleaner_id only");
  for (const [name, q] of [["student", s], ["cleaner", c]] as const) {
    assert(q.sql.includes(`"read_at" IS NULL`), `${name}: only unread rows`);
    assert(q.sql.includes(`n."id" <= $`), `${name}: bounded by upToId`);
    assert(q.sql.includes(`RETURNING n."id"`), `${name}: returns ids`);
    assert((q.params as unknown[]).includes(99), `${name}: upToId bound`);
    assert(q.sql.includes('n."request_id" IS NOT NULL'), `${name}: scoped to cleaning rows (request_id IS NOT NULL)`);
    assert(!q.sql.includes("pantry_booking_id"), `${name}: never mentions pantry_booking_id`);
  }
  const unscoped = s.sql.replace(' AND n."request_id" IS NOT NULL', "");
  assert(unscoped !== s.sql && !unscoped.includes('n."request_id" IS NOT NULL'), "negative check: SQL without the scope is reported missing");
  assert((s.params as unknown[]).includes("student") && (s.params as unknown[]).includes(STUDENT), "student params");
  assert((c.params as unknown[]).includes("cleaner") && (c.params as unknown[]).includes(CLEANER), "cleaner params");
  const base = { recipient: "student" as const, recipientId: STUDENT, upToId: 99, now: P4_NOW };
  assert(throws(() => buildMarkNotificationsReadSql({ ...base, recipient: "admin" as "student" })), "throws: recipient admin");
  assert(throws(() => buildMarkNotificationsReadSql({ ...base, upToId: 0 })), "throws: upToId 0");
  assert(throws(() => buildMarkNotificationsReadSql({ ...base, recipientId: -1 })), "throws: recipientId -1");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n14. Invariants over the Phase 4 builders");
{
  const stray = { status: "booked", roomKey: "Z-999" };
  const p4: Array<[string, () => SQL]> = [
    ["approve", () => buildBoarderApproveSql({ ...approveInput, ...stray } as typeof approveInput)],
    ["smc cleaned", () => buildSmcResolveSql({ ...cleanedInput, ...stray } as typeof cleanedInput)],
    ["smc cancel", () => buildSmcResolveSql({ ...cancelInput, ...stray } as typeof cancelInput)],
    [
      "mark read",
      () =>
        buildMarkNotificationsReadSql({
          recipient: "student",
          recipientId: STUDENT,
          upToId: 99,
          now: P4_NOW,
          ...stray,
        } as Parameters<typeof buildMarkNotificationsReadSql>[0]),
    ],
  ];
  for (const [name, build] of p4) {
    const q = render(build());
    const p = q.params as unknown[];
    assert(allPlaceholdersCast(q.sql), `${name}: every placeholder is cast`);
    assert(noServerClock(q.sql), `${name}: no now() / CURRENT_TIMESTAMP`);
    assert(!p.some((v) => v instanceof Date), `${name}: no Date param`);
    assert(!p.includes("booked") && !p.includes("Z-999"), `${name}: stray status/roomKey never reach the params`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error("❌ TESTS FAILED");
  process.exit(1);
}
console.log("✅ ALL TESTS PASSED");
