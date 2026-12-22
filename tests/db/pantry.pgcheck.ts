/**
 * Local PostgreSQL proof of the v4.0 Pantry Booking SQL builders (Phase 1,
 * Plan 1.6; SPEC v4.0 Concurrency; ADR-v4-04): constraints, the booking
 * lifecycle (book, owner end, staff close), Disable/Enable, the derived
 * availability, all 5 races from the brief (two bookers; Disable vs Book in
 * both orders plus the EvalPlanQual window "case 8" with a no-lock control;
 * owner End vs staff Close in both orders; Book vs Close; two Disables / two
 * Enables), and the mark-read scoping between cleaning and pantry rows.
 * Every refusal is explained by the pure explainers in pantry-rules.ts fed
 * with fresh reads, and the code and its message are both asserted.
 *
 * Phase 4 (Plan 4.3) adds the read conditions of src/lib/pantry-history-sql.ts:
 * h. the staff history filters (IST day bounds, LIKE escaping, block versus
 * room, status and closed-by alone and combined), n. the boarder notice join
 * and WHERE (the IDOR boundary), u. the pantry audit action filter. Each
 * carries a control that shows the guarded part matters.
 *
 * NOT part of `npm test`. Needs a THROWAWAY local PostgreSQL 17 database with
 * drizzle/0000 to 0005 applied. It TRUNCATEs the pantry, cleaning,
 * notification, student, smc, admin and audit tables, rewrites the
 * pantry_settings row, and creates one helper function
 * (pgcheck_sleep_true) in that database for the case 8 window.
 *
 * Run with:
 *   PGCHECK_PORT=55451 PGCHECK_DB=v4p npx tsx tests/db/pantry.pgcheck.ts
 *
 * Safety: DATABASE_URL is deleted before anything else, the host is hard-coded
 * to 127.0.0.1, and nothing here imports `@/db`, src/db/index.ts, any
 * `*-db.ts` module or the pantry runner module. It does import src/db/schema
 * (table objects only, no DB client), directly and through
 * pantry-history-sql.ts. Statements are rendered from the real builders in
 * src/lib/pantry-sql.ts, src/lib/cleaning-sql.ts and
 * src/lib/pantry-history-sql.ts (through drizzle's QueryBuilder) and sent
 * through psql.exe (override with PSQL env).
 */
delete process.env.DATABASE_URL;

const PG_PORT = process.env.PGCHECK_PORT;
const PG_DB = process.env.PGCHECK_DB;
if (!PG_PORT || !PG_DB) {
  console.error("Refusing to run: set PGCHECK_PORT and PGCHECK_DB (throwaway local database only).");
  process.exit(2);
}
if (!/^\d{2,5}$/.test(PG_PORT) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(PG_DB)) {
  console.error("Refusing to run: PGCHECK_PORT must be a port number and PGCHECK_DB a plain database name.");
  process.exit(2);
}
const PG_HOST = "127.0.0.1";
const PSQL_BIN = process.env.PSQL || "C:/Program Files/PostgreSQL/17/bin/psql.exe";

import { spawn } from "node:child_process";
import type { SQL } from "drizzle-orm";

type PantrySqlMod = typeof import("../../src/lib/pantry-sql");
type PantryRulesMod = typeof import("../../src/lib/pantry-rules");
type CleaningSqlMod = typeof import("../../src/lib/cleaning-sql");
type StaffActor = import("../../src/lib/pantry-sql").PantryStaffActorRef;
type ErrorCode = import("../../src/lib/pantry-rules").PantryErrorCode;
type PantryHistorySqlMod = typeof import("../../src/lib/pantry-history-sql");
type PantryHistoryMod = typeof import("../../src/lib/pantry-history");
type SchemaMod = typeof import("../../src/db/schema");
type DrizzleMod = typeof import("drizzle-orm");
type PgCoreMod = typeof import("drizzle-orm/pg-core");
let PS!: PantrySqlMod;
let PR!: PantryRulesMod;
let CS!: CleaningSqlMod;
let PH!: PantryHistorySqlMod;
let PHV!: PantryHistoryMod;
let DB!: SchemaMod;
let D!: DrizzleMod;
let QueryBuilder!: PgCoreMod["QueryBuilder"];
let dialect!: { sqlToQuery(q: SQL): { sql: string; params: unknown[] } };

// ─────────────────────────────────────────────────────────────────────────────
// psql plumbing
// ─────────────────────────────────────────────────────────────────────────────
function literal(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`Non-finite param ${v}`);
    return String(v);
  }
  if (typeof v === "string") return `'${v.replace(/'/g, "''")}'`;
  throw new Error(`Unsupported param type: ${typeof v}`);
}

/** Inline every `$n` as a SQL literal (every placeholder carries its own cast). */
function toPsql(q: SQL): string {
  const { sql: text, params } = dialect.sqlToQuery(q);
  return text.replace(/\$(\d+)/g, (_m, n: string) => {
    const i = Number(n) - 1;
    if (i < 0 || i >= params.length) throw new Error(`Placeholder $${n} has no param`);
    return literal(params[i]);
  });
}

interface PsqlResult {
  code: number;
  out: string;
  err: string;
  ms: number;
}

/** Child env without any libpq PG* variable or DATABASE_URL: only the explicit flags connect. */
function psqlEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^PG/i.test(k) || /DATABASE_URL/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

/** Runs one psql process; `ms` is its wall time from spawn to exit. */
function psql(body: string, timeZone = "UTC"): Promise<PsqlResult> {
  const script = `\\set VERBOSITY verbose\nSET TimeZone = '${timeZone}';\n${body}\n`;
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const child = spawn(
      PSQL_BIN,
      ["-h", PG_HOST, "-p", PG_PORT!, "-U", "postgres", "-d", PG_DB!, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      { env: psqlEnv(), windowsHide: true }
    );
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (out += d));
    child.stderr.on("data", (d: string) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, out, err, ms: Date.now() - t0 }));
    child.stdin.end(script);
  });
}

/** Non-empty output lines split on `|` (void results such as pg_sleep print empty lines). */
function rowsOfOut(out: string): string[][] {
  return out
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => l.split("|"));
}

/** Run a script that must succeed; return its rows. */
async function q(body: string, timeZone?: string): Promise<string[][]> {
  const r = await psql(body, timeZone);
  if (r.code !== 0) throw new Error(`psql exited ${r.code}: ${r.err.trim()}\n--- script ---\n${body}`);
  return rowsOfOut(r.out);
}

async function one(body: string): Promise<string> {
  const rows = await q(body);
  return rows.length === 0 ? "" : rows[0].join("|");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two psql processes started ~300 ms apart and awaited together. */
async function race(a: string, b: string): Promise<[PsqlResult, PsqlResult]> {
  const pa = psql(a);
  await sleep(300);
  const pb = psql(b);
  return Promise.all([pa, pb]);
}

/** Postgres error fields parsed from psql's verbose stderr, shaped like a driver error. */
function pgErrFromStderr(err: string): { code?: string; constraint?: string } {
  const code = /ERROR:\s+([0-9A-Z]{5}):/.exec(err)?.[1];
  const constraint =
    /CONSTRAINT NAME:\s+(\S+)/.exec(err)?.[1] ?? /unique constraint "([^"]+)"/.exec(err)?.[1];
  return { code, constraint };
}

// ─────────────────────────────────────────────────────────────────────────────
// check
// ─────────────────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail: unknown = ""): void {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
}

/** SPEC v4.0 wording, kept here on purpose so a drifted message in pantry-rules.ts is caught. */
const SPEC_MSG: Partial<Record<ErrorCode, string>> = {
  pantry_taken: "Someone just booked the pantry.",
  booking_disabled: "Pantry booking was just disabled.",
  occupied: "The pantry is currently occupied. Please check again later.",
  already_holding: "You already have an active pantry booking.",
  inactive_roster: "Your roster entry is not active, so you cannot book the pantry.",
  already_ended: "This booking has already ended.",
  not_owner: "You can only end your own booking.",
  already_disabled: "Booking is already disabled.",
  already_enabled: "Booking is already enabled.",
  inactive_account: "Your account is not active.",
  state_changed: "The pantry status just changed. Please refresh and try again.",
};

/** Asserts the explained code and the message the user would see. */
function refusal(name: string, got: ErrorCode, want: ErrorCode): void {
  const msg = PR.pantryErrorMessage(got);
  check(`${name}: ${want}, "${SPEC_MSG[want]}"`, got === want && msg === SPEC_MSG[want], { got, msg });
}

/** Expects a failing statement with the given SQLSTATE and constraint name. */
async function expectViolation(name: string, body: string, code: string, constraint: string): Promise<void> {
  const r = await psql(body);
  const e = pgErrFromStderr(r.err);
  check(`${name}: ${code} ${constraint}`, r.code !== 0 && e.code === code && e.constraint === constraint, {
    exit: r.code,
    ...e,
    err: r.err.trim().split(/\r?\n/)[0],
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// fixtures
// ─────────────────────────────────────────────────────────────────────────────
const S1 = 1; // Asha, 'b' ' 223 ' (B-223 after normalisation), active
const S2 = 2; // Bina, C 101, active
const S3 = 3; // Dev, B 224, inactive
const M1: StaffActor = { type: "smc", id: 1 }; // SMC M1, active
const M2: StaffActor = { type: "smc", id: 2 }; // SMC M2, inactive
const A1: StaffActor = { type: "admin", id: 1 }; // admin 'warden', active
const A2: StaffActor = { type: "admin", id: 2 }; // admin 'old_admin', inactive

const NOW = new Date("2026-12-21T14:30:00.000Z"); // 8:00 PM IST Monday 21 Dec
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
const iso = (d: Date) => d.toISOString();
const ts = (d: Date) => `'${iso(d)}'::timestamp`;
/** to_char of a timestamp column in a session-time-zone independent form. */
const TS_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

async function reset(): Promise<void> {
  const rows = await q(`TRUNCATE pantry_availability_events, notifications, pantry_bookings, cleaning_request_events, cleaning_requests, students, smc_users, admins, audit_log RESTART IDENTITY CASCADE;
UPDATE pantry_settings SET booking_enabled = true, disabled_reason = NULL, disabled_by_type = NULL, disabled_by_id = NULL, disabled_at = NULL, updated_by = NULL WHERE id = 1 RETURNING id;
INSERT INTO students (roll_number, name, block, room_number, course, year_of_joining, is_active) VALUES
  ('R001', 'Asha', 'b', ' 223 ', 'BSc', 2024, true),
  ('R002', 'Bina', 'C', '101', 'BSc', 2024, true),
  ('R003', 'Dev', 'B', '224', 'BCom', 2025, false);
INSERT INTO smc_users (id, roll_number, password_hash, is_active) VALUES
  (1, 'M1', 'x', true),
  (2, 'M2', 'x', false);
INSERT INTO admins (id, username, password_hash, is_super_admin, is_active) VALUES
  (1, 'warden', 'x', false, true),
  (2, 'old_admin', 'x', false, false);`);
  if (rows.length !== 1 || rows[0][0] !== "1") {
    throw new Error("reset: the pantry_settings row (id 1) is missing; apply drizzle/0005 with its seed first");
  }
}

// Builders, rendered for psql.
const bookSql = (sid: number, now: Date = NOW) => toPsql(PS.buildPantryBookSql({ studentId: sid, now })) + ";";
const endSql = (sid: number, bid: number, now: Date) =>
  toPsql(PS.buildPantryOwnerEndSql({ studentId: sid, bookingId: bid, now })) + ";";
const closeSql = (actor: StaffActor, bid: number, reason: string | null, now: Date) =>
  toPsql(PS.buildPantryStaffCloseSql({ actor, bookingId: bid, reason, now })) + ";";
const disableSql = (actor: StaffActor, reason: string, now: Date = NOW) =>
  toPsql(PS.buildPantryDisableSql({ actor, reason, now })) + ";";
const enableSql = (actor: StaffActor, now: Date = NOW) => toPsql(PS.buildPantryEnableSql({ actor, now })) + ";";
const pantryReadSql = (sid: number, upTo: number, now: Date) =>
  toPsql(PS.buildMarkPantryNotificationsReadSql({ studentId: sid, upToId: upTo, now })) + ";";
const cleaningReadSql = (sid: number, upTo: number, now: Date) =>
  toPsql(CS.buildMarkNotificationsReadSql({ recipient: "student", recipientId: sid, upToId: upTo, now })) + ";";

/** Book and require exactly one id back. */
async function bookOk(sid: number, now: Date = NOW): Promise<number> {
  const r = await q(bookSql(sid, now));
  if (r.length !== 1) throw new Error(`bookOk: booking refused for student ${sid}`);
  return Number(r[0][0]);
}

async function count(table: string, where = "true"): Promise<number> {
  return Number(await one(`SELECT count(*) FROM ${table} WHERE ${where};`));
}
const activeCount = () => count("pantry_bookings", "status = 'active'");
const settingsEnabled = async () => (await one("SELECT booking_enabled FROM pantry_settings WHERE id = 1;")) === "t";
const actorTable = (a: StaffActor) => (a.type === "smc" ? "smc_users" : "admins");

/** Seed one booked cleaning request (every NOT NULL column of 0004) for a student. Returns its id. */
async function seedCleaningReq(student: number, room: string): Promise<number> {
  return Number(
    await one(`INSERT INTO cleaning_requests (room_key, booked_by_student_id, booker_name_snapshot, phone, slot_start, slot_end, expires_at, status, created_at, updated_at)
VALUES (${literal(room)}, ${student}, 'Seed', '9876543210', '2026-12-22 05:30:00', '2026-12-22 05:50:00', '2026-12-22 12:00:00', 'booked', ${ts(NOW)}, ${ts(NOW)}) RETURNING id;`)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// fresh reads -> explainer inputs (one psql call each)
// ─────────────────────────────────────────────────────────────────────────────
type BookFacts = Parameters<PantryRulesMod["explainBookRefusal"]>[0];
type EndFacts = Parameters<PantryRulesMod["explainEndRefusal"]>[0];
type CloseFacts = Parameters<PantryRulesMod["explainCloseRefusal"]>[0];
type AvailFacts = Parameters<PantryRulesMod["explainAvailabilityRefusal"]>[0];

async function factsBook(studentId: number): Promise<BookFacts> {
  const [active, enabled, holder] = (
    await one(`SELECT coalesce((SELECT is_active::text FROM students WHERE id = ${studentId}), 'false'),
  coalesce((SELECT booking_enabled::text FROM pantry_settings WHERE id = 1), 'missing'),
  coalesce((SELECT student_id::text FROM pantry_bookings WHERE status = 'active'), 'none');`)
  ).split("|");
  return {
    studentId,
    studentActive: active === "true",
    settings: enabled === "missing" ? null : { bookingEnabled: enabled === "true" },
    activeStudentId: holder === "none" ? null : Number(holder),
  };
}

async function factsEnd(studentId: number, bookingId: number): Promise<EndFacts> {
  const row = await one(`SELECT coalesce((SELECT student_id::text || '|' || status FROM pantry_bookings WHERE id = ${bookingId}), 'none');`);
  if (row === "none") return { studentId, booking: null };
  const [sid, status] = row.split("|");
  return { studentId, booking: { studentId: Number(sid), status } };
}

async function factsClose(actor: StaffActor, bookingId: number): Promise<CloseFacts> {
  const [active, status] = (
    await one(`SELECT coalesce((SELECT is_active::text FROM ${actorTable(actor)} WHERE id = ${actor.id}), 'false'),
  coalesce((SELECT status FROM pantry_bookings WHERE id = ${bookingId}), 'none');`)
  ).split("|");
  return { actorActive: active === "true", booking: status === "none" ? null : { status } };
}

async function factsAvail(action: "disable" | "enable", actor: StaffActor): Promise<AvailFacts> {
  const [active, enabled] = (
    await one(`SELECT coalesce((SELECT is_active::text FROM ${actorTable(actor)} WHERE id = ${actor.id}), 'false'),
  coalesce((SELECT booking_enabled::text FROM pantry_settings WHERE id = 1), 'missing');`)
  ).split("|");
  return {
    action,
    actorActive: active === "true",
    settings: enabled === "missing" ? null : { bookingEnabled: enabled === "true" },
  };
}

/** Derived availability from a fresh read of the settings row and the active booking. */
async function availability(): Promise<{ state: string; note: boolean }> {
  const [enabled, occupied] = (
    await one(`SELECT (SELECT booking_enabled::text FROM pantry_settings WHERE id = 1), EXISTS (SELECT 1 FROM pantry_bookings WHERE status = 'active')::text;`)
  ).split("|");
  const input = { bookingEnabled: enabled === "true", hasActiveBooking: occupied === "true" };
  return { state: PR.deriveAvailability(input), note: PR.disabledWhileOccupied(input) };
}

const bookRefusal = async (sid: number) => PR.explainBookRefusal(await factsBook(sid));
const endRefusal = async (sid: number, bid: number) => PR.explainEndRefusal(await factsEnd(sid, bid));
const closeRefusal = async (a: StaffActor, bid: number) => PR.explainCloseRefusal(await factsClose(a, bid));
const availRefusal = async (action: "disable" | "enable", a: StaffActor) =>
  PR.explainAvailabilityRefusal(await factsAvail(action, a));

/** Replace exactly one occurrence of `from`; throws otherwise. */
function replaceOnce(text: string, from: string, to: string): string {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`replaceOnce: expected 1 occurrence of ${JSON.stringify(from)}, found ${n}`);
  return text.replace(from, to);
}

type PgTableT = import("drizzle-orm/pg-core").PgTable;
type PgColumnT = import("drizzle-orm/pg-core").PgColumn;

/** Ids matched by a read condition, rendered through QueryBuilder, ascending and comma-joined. */
async function idsWhere(table: PgTableT, idCol: PgColumnT, cond: SQL | undefined): Promise<string> {
  const qb = new QueryBuilder().select({ id: idCol }).from(table).where(cond).orderBy(D.asc(idCol));
  return (await q(toPsql(qb.getSQL()) + ";")).map((r) => r[0]).join(",");
}

// ─────────────────────────────────────────────────────────────────────────────
// a. Book and snapshots
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioA(): Promise<void> {
  await reset();
  const r = await q(bookSql(S1));
  check("a. S1 books: one id", r.length === 1, r);
  const id = Number(r[0]?.[0]);
  const row = await one(
    `SELECT student_id, name_snapshot, roll_number_snapshot, block_room_snapshot, status, to_char(started_at, ${TS_FMT}), ended_at IS NULL, closed_by_type IS NULL FROM pantry_bookings WHERE id = ${id};`
  );
  check(
    "a. row: S1, snapshots Asha / R001 / B-223, active, started_at = NOW, not ended",
    row === `1|Asha|R001|B-223|active|${iso(NOW)}|t|t`,
    row
  );

  const r2 = await q(bookSql(S2, plusMin(NOW, 1)));
  check("a. S2 books while S1 holds it: 0 rows", r2.length === 0, r2);
  refusal("a. S2 refused", await bookRefusal(S2), "occupied");

  const r3 = await q(bookSql(S1, plusMin(NOW, 2)));
  check("a. S1 books again: 0 rows", r3.length === 0, r3);
  refusal("a. S1 refused", await bookRefusal(S1), "already_holding");

  const r4 = await q(bookSql(S3, plusMin(NOW, 3)));
  check("a. inactive S3 books: 0 rows", r4.length === 0, r4);
  refusal("a. S3 refused", await bookRefusal(S3), "inactive_roster");
  check("a. still exactly one booking", (await count("pantry_bookings")) === 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// b. Owner end
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioB(): Promise<void> {
  await reset();
  const id = await bookOk(S1);

  const r = await q(endSql(S2, id, plusMin(NOW, 10)));
  check("b. S2 ends S1's booking: 0 rows", r.length === 0, r);
  refusal("b. S2 refused", await endRefusal(S2, id), "not_owner");
  check("b. booking still active", (await one(`SELECT status FROM pantry_bookings WHERE id = ${id};`)) === "active");

  const e = await q(endSql(S1, id, plusMin(NOW, 30)));
  check("b. S1 ends own booking: one id", e.length === 1 && Number(e[0][0]) === id, e);
  const row = await one(
    `SELECT status, closed_by_type, closed_by_id, close_reason IS NULL, to_char(ended_at, ${TS_FMT}), ended_at >= started_at FROM pantry_bookings WHERE id = ${id};`
  );
  check(
    "b. row: ended, closed_by boarder S1, no reason, ended_at = NOW+30 >= started_at",
    row === `ended|boarder|1|t|${iso(plusMin(NOW, 30))}|t`,
    row
  );
  check("b. owner end writes no notification", (await count("notifications")) === 0);
  check("b. owner end writes no audit row", (await count("audit_log")) === 0);

  const again = await q(endSql(S1, id, plusMin(NOW, 31)));
  check("b. S1 ends again: 0 rows", again.length === 0, again);
  refusal("b. second end refused", await endRefusal(S1, id), "already_ended");

  const id2 = await bookOk(S1, plusMin(NOW, 60));
  const g = await q(endSql(S1, id2, plusMin(NOW, 59)));
  check("b. end with now 1 min before started_at: one id", g.length === 1, g);
  const clamp = await one(`SELECT to_char(ended_at, ${TS_FMT}) = to_char(started_at, ${TS_FMT}), to_char(ended_at, ${TS_FMT}) FROM pantry_bookings WHERE id = ${id2};`);
  check("b. GREATEST: ended_at = started_at (NOW+60)", clamp === `t|${iso(plusMin(NOW, 60))}`, clamp);
}

// ─────────────────────────────────────────────────────────────────────────────
// c. Staff close
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioC(): Promise<void> {
  await reset();
  const id = await bookOk(S1);
  const reason = "Keys not returned";

  const r = await q(closeSql(M1, id, reason, plusMin(NOW, 45)));
  check("c. M1 closes with a reason: one id", r.length === 1 && Number(r[0][0]) === id, r);
  const row = await one(
    `SELECT status, closed_by_type, closed_by_id, close_reason, name_snapshot, roll_number_snapshot, block_room_snapshot, to_char(started_at, ${TS_FMT}), to_char(ended_at, ${TS_FMT}) FROM pantry_bookings WHERE id = ${id};`
  );
  check(
    "c. row: ended, closed_by smc M1, reason kept, snapshots and started_at unchanged",
    row === `ended|smc|1|${reason}|Asha|R001|B-223|${iso(NOW)}|${iso(plusMin(NOW, 45))}`,
    row
  );
  const notes = await q(
    `SELECT recipient_type, student_id, coalesce(cleaner_id::text, 'null'), pantry_booking_id, coalesce(request_id::text, 'null'), kind, coalesce(detail, 'null'), read_at IS NULL FROM notifications;`
  );
  check(
    "c. exactly 1 notification: student S1, pantry_booking_id, request_id NULL, pantry_closed, detail = reason, unread",
    notes.length === 1 && notes[0].join("|") === `student|1|null|${id}|null|pantry_closed|${reason}|t`,
    notes
  );
  const audit = await q(`SELECT actor_type, actor_id, action, target_type, target_id FROM audit_log;`);
  check(
    "c. exactly 1 audit row: smc, smc:M1, pantry_booking_closed, pantry_booking, id",
    audit.length === 1 && audit[0].join("|") === `smc|smc:M1|pantry_booking_closed|pantry_booking|${id}`,
    audit
  );

  const id2 = await bookOk(S2, plusMin(NOW, 50));
  const ra = await q(closeSql(A1, id2, null, plusMin(NOW, 55)));
  check("c. A1 closes with no reason: one id", ra.length === 1 && Number(ra[0][0]) === id2, ra);
  const row2 = await one(`SELECT status, closed_by_type, closed_by_id, close_reason IS NULL FROM pantry_bookings WHERE id = ${id2};`);
  check("c. row: ended, closed_by admin A1, reason NULL", row2 === "ended|admin|1|t", row2);
  const note2 = await one(`SELECT student_id, kind, detail IS NULL FROM notifications WHERE pantry_booking_id = ${id2};`);
  check("c. admin close notification: S2, pantry_closed, detail NULL", note2 === "2|pantry_closed|t", note2);
  const audit2 = await one(`SELECT actor_type, actor_id, action, target_id FROM audit_log WHERE target_id = '${id2}';`);
  check("c. admin close audit actor 'warden'", audit2 === `admin|warden|pantry_booking_closed|${id2}`, audit2);

  const id3 = await bookOk(S1, plusMin(NOW, 60));
  for (const [label, actor] of [
    ["M2", M2],
    ["A2", A2],
  ] as const) {
    const before = `${await count("notifications")}|${await count("audit_log")}`;
    const rr = await q(closeSql(actor, id3, "Inactive try", plusMin(NOW, 61)));
    const after = `${await count("notifications")}|${await count("audit_log")}`;
    check(`c. inactive ${label} closes: 0 rows, nothing written`, rr.length === 0 && before === after && before === "2|2", { rr, before, after });
    refusal(`c. inactive ${label} refused`, await closeRefusal(actor, id3), "inactive_account");
  }
  check("c. booking still active after inactive closers", (await one(`SELECT status FROM pantry_bookings WHERE id = ${id3};`)) === "active");

  const re = await q(closeSql(M1, id, "Again", plusMin(NOW, 62)));
  check("c. closing an ended booking: 0 rows", re.length === 0, re);
  refusal("c. close of ended booking refused", await closeRefusal(M1, id), "already_ended");
  check("c. no extra notification or audit row", (await count("notifications")) === 2 && (await count("audit_log")) === 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// d. Disable / Enable
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioD(): Promise<void> {
  await reset();
  const r = await q(disableSql(M1, "Deep cleaning"));
  check("d. M1 disables: one row", r.length === 1, r);
  const s = await one(
    `SELECT booking_enabled, disabled_reason, disabled_by_type, disabled_by_id, to_char(disabled_at, ${TS_FMT}), updated_by FROM pantry_settings WHERE id = 1;`
  );
  check("d. settings: disabled, reason, by smc M1, disabled_at = NOW, updated_by smc:M1", s === `f|Deep cleaning|smc|1|${iso(NOW)}|smc:M1`, s);
  const ev = await q(`SELECT action, reason, actor_type, actor_id FROM pantry_availability_events ORDER BY id;`);
  check("d. 1 'disabled' event with the reason", ev.length === 1 && ev[0].join("|") === "disabled|Deep cleaning|smc|1", ev);
  const au = await q(`SELECT actor_type, actor_id, action, target_type, target_id FROM audit_log;`);
  check(
    "d. 1 audit row: smc:M1 pantry_booking_disabled pantry_settings 1",
    au.length === 1 && au[0].join("|") === "smc|smc:M1|pantry_booking_disabled|pantry_settings|1",
    au
  );

  const b = await q(bookSql(S1, plusMin(NOW, 1)));
  check("d. S1 books while disabled: 0 rows", b.length === 0, b);
  refusal("d. book refused", await bookRefusal(S1), "booking_disabled");

  const r2 = await q(disableSql(M1, "Again", plusMin(NOW, 2)));
  check("d. M1 disables again: 0 rows", r2.length === 0, r2);
  refusal("d. second disable refused", await availRefusal("disable", M1), "already_disabled");
  check("d. still 1 event and 1 audit row", (await count("pantry_availability_events")) === 1 && (await count("audit_log")) === 1);

  const en = await q(enableSql(A1, plusMin(NOW, 10)));
  check("d. A1 enables: one row", en.length === 1, en);
  const s2 = await one(
    `SELECT booking_enabled, disabled_reason IS NULL, disabled_by_type IS NULL, disabled_by_id IS NULL, disabled_at IS NULL, updated_by FROM pantry_settings WHERE id = 1;`
  );
  check("d. settings: enabled, every disabled_* NULL, updated_by warden", s2 === "t|t|t|t|t|warden", s2);
  const ev2 = await q(`SELECT action, coalesce(reason, 'null'), actor_type, actor_id FROM pantry_availability_events WHERE action = 'enabled';`);
  check("d. 1 'enabled' event (reason NULL, admin A1)", ev2.length === 1 && ev2[0].join("|") === "enabled|null|admin|1", ev2);
  const det = await one(`SELECT details FROM audit_log WHERE action = 'pantry_booking_enabled';`);
  let prev: unknown = undefined;
  try {
    prev = (JSON.parse(det) as { previousReason?: unknown }).previousReason;
  } catch {
    prev = `unparseable: ${det}`;
  }
  check("d. enable audit details previousReason = 'Deep cleaning'", prev === "Deep cleaning", det);
  check(
    "d. the 'disabled' event still holds 'Deep cleaning'",
    (await one(`SELECT reason FROM pantry_availability_events WHERE action = 'disabled';`)) === "Deep cleaning"
  );

  const en2 = await q(enableSql(A1, plusMin(NOW, 11)));
  check("d. enable again: 0 rows", en2.length === 0, en2);
  refusal("d. second enable refused", await availRefusal("enable", A1), "already_enabled");

  const d2 = await q(disableSql(M2, "Inactive try", plusMin(NOW, 12)));
  check("d. inactive M2 disables: 0 rows", d2.length === 0, d2);
  refusal("d. inactive M2 refused", await availRefusal("disable", M2), "inactive_account");
  check("d. still enabled, 2 events, 2 audit rows", (await settingsEnabled()) && (await count("pantry_availability_events")) === 2 && (await count("audit_log")) === 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// e. Acceptance 14 / 15 / 16
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioE(): Promise<void> {
  await reset();
  const id = await bookOk(S1);
  const d = await q(disableSql(M1, "Deep cleaning", plusMin(NOW, 5)));
  check("e. disable while occupied: one row", d.length === 1, d);
  check("e. (14) the active booking is not ended by Disable", (await one(`SELECT status FROM pantry_bookings WHERE id = ${id};`)) === "active");
  const a1 = await availability();
  check("e. (14) derived OCCUPIED with disabledWhileOccupied", a1.state === "OCCUPIED" && a1.note === true, a1);

  const e = await q(endSql(S1, id, plusMin(NOW, 20)));
  check("e. S1 ends while disabled: one id", e.length === 1, e);
  check("e. (15) settings still disabled after the end", (await settingsEnabled()) === false);
  const a2 = await availability();
  check("e. (15) derived TEMPORARILY_UNAVAILABLE", a2.state === "TEMPORARILY_UNAVAILABLE" && a2.note === false, a2);

  const en = await q(enableSql(A1, plusMin(NOW, 30)));
  check("e. A1 enables: one row", en.length === 1, en);
  const a3 = await availability();
  check("e. (16) derived AVAILABLE", a3.state === "AVAILABLE" && a3.note === false, a3);

  await bookOk(S2, plusMin(NOW, 40));
  await q(disableSql(M1, "Plumbing", plusMin(NOW, 41)));
  const en2 = await q(enableSql(A1, plusMin(NOW, 42)));
  check("e. enable while a booking is active: one row", en2.length === 1, en2);
  const a4 = await availability();
  check("e. enable while occupied gives OCCUPIED (no disabled note)", a4.state === "OCCUPIED" && a4.note === false, a4);
}

// ─────────────────────────────────────────────────────────────────────────────
// f. Constraints
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioF(): Promise<void> {
  await reset();
  const id = await bookOk(S1);
  const n = ts(NOW);
  const cols = `student_id, name_snapshot, roll_number_snapshot, block_room_snapshot, status, started_at`;

  await expectViolation(
    "f. a second active row",
    `INSERT INTO pantry_bookings (${cols}) VALUES (2, 'Bina', 'R002', 'C-101', 'active', ${n});`,
    "23505",
    "pantry_bookings_one_active_uq"
  );
  // End S1's booking so the remaining row-level cases are not also second active rows.
  await q(endSql(S1, id, plusMin(NOW, 5)));

  // Any status outside the list also fails pantry_bookings_lifecycle, which
  // Postgres reports first (CHECKs run in name order). Drop lifecycle inside a
  // transaction that the error rolls back, so status_valid is proven alone.
  await expectViolation(
    "f. status 'cancelled' (lifecycle dropped in a rolled-back transaction)",
    `BEGIN; ALTER TABLE pantry_bookings DROP CONSTRAINT pantry_bookings_lifecycle;
INSERT INTO pantry_bookings (${cols}) VALUES (1, 'Asha', 'R001', 'B-223', 'cancelled', ${n}); COMMIT;`,
    "23514",
    "pantry_bookings_status_valid"
  );
  check(
    "f. pantry_bookings_lifecycle still present after the rolled-back transaction",
    (await count("pg_constraint", "conname = 'pantry_bookings_lifecycle'")) === 1
  );
  await expectViolation(
    "f. status 'cancelled' as is",
    `INSERT INTO pantry_bookings (${cols}) VALUES (1, 'Asha', 'R001', 'B-223', 'cancelled', ${n});`,
    "23514",
    "pantry_bookings_lifecycle"
  );
  await expectViolation(
    "f. ended without ended_at",
    `INSERT INTO pantry_bookings (${cols}, closed_by_type, closed_by_id) VALUES (1, 'Asha', 'R001', 'B-223', 'ended', ${n}, 'smc', 1);`,
    "23514",
    "pantry_bookings_lifecycle"
  );
  await expectViolation(
    "f. active with a close_reason",
    `INSERT INTO pantry_bookings (${cols}, close_reason) VALUES (1, 'Asha', 'R001', 'B-223', 'active', ${n}, 'x');`,
    "23514",
    "pantry_bookings_lifecycle"
  );
  await expectViolation(
    "f. ended_at before started_at",
    `INSERT INTO pantry_bookings (${cols}, ended_at, closed_by_type, closed_by_id) VALUES (1, 'Asha', 'R001', 'B-223', 'ended', ${n}, ${ts(plusMin(NOW, -1))}, 'smc', 1);`,
    "23514",
    "pantry_bookings_end_after_start"
  );
  await expectViolation(
    "f. boarder close by someone else",
    `INSERT INTO pantry_bookings (${cols}, ended_at, closed_by_type, closed_by_id) VALUES (1, 'Asha', 'R001', 'B-223', 'ended', ${n}, ${ts(plusMin(NOW, 1))}, 'boarder', 2);`,
    "23514",
    "pantry_bookings_boarder_close"
  );
  await expectViolation(
    "f. pantry_settings id 2",
    `INSERT INTO pantry_settings (id, booking_enabled) VALUES (2, true);`,
    "23514",
    "pantry_settings_singleton"
  );
  const dis = (reason: string, byType: string) =>
    `UPDATE pantry_settings SET booking_enabled = false, disabled_reason = ${reason}, disabled_by_type = '${byType}', disabled_by_id = 1, disabled_at = ${n} WHERE id = 1;`;
  await expectViolation("f. disabled with a NULL reason", dis("NULL", "smc"), "23514", "pantry_settings_disabled_fields");
  await expectViolation("f. disabled with a blank reason", dis("'   '", "smc"), "23514", "pantry_settings_disabled_fields");
  await expectViolation("f. disabled by a boarder", dis("'x'", "boarder"), "23514", "pantry_settings_disabled_fields");
  await expectViolation(
    "f. enabled with a leftover disabled_reason",
    `UPDATE pantry_settings SET disabled_reason = 'x' WHERE id = 1;`,
    "23514",
    "pantry_settings_disabled_fields"
  );
  await expectViolation(
    "f. 'disabled' event without a reason",
    `INSERT INTO pantry_availability_events (action, reason, actor_type, actor_id) VALUES ('disabled', NULL, 'smc', 1);`,
    "23514",
    "pantry_availability_events_reason"
  );
  const req = await seedCleaningReq(S1, "B-223");
  await expectViolation(
    "f. notification with neither subject",
    `INSERT INTO notifications (recipient_type, student_id, kind) VALUES ('student', 1, 'x');`,
    "23514",
    "notifications_subject"
  );
  await expectViolation(
    "f. notification with both subjects",
    `INSERT INTO notifications (recipient_type, student_id, request_id, pantry_booking_id, kind) VALUES ('student', 1, ${req}, ${id}, 'x');`,
    "23514",
    "notifications_subject"
  );
  await expectViolation(
    "f. pantry notification for a cleaner",
    `INSERT INTO notifications (recipient_type, cleaner_id, pantry_booking_id, kind) VALUES ('cleaner', 1, ${id}, 'pantry_closed');`,
    "23514",
    "notifications_pantry_recipient"
  );
  check("f. settings row unchanged by the failed writes", (await one("SELECT count(*), bool_and(booking_enabled) FROM pantry_settings;")) === "1|t");
}

// ─────────────────────────────────────────────────────────────────────────────
// r1. Two boarders book at once
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioR1(): Promise<void> {
  await reset();
  const [ra, rb] = await race(`BEGIN; ${bookSql(S1)} SELECT pg_sleep(1.5); COMMIT;`, `BEGIN; ${bookSql(S2)} COMMIT;`);
  const e = pgErrFromStderr(rb.err);
  check("r1. A exits 0 with one id", ra.code === 0 && rowsOfOut(ra.out).length === 1, ra);
  check(
    "r1. B fails with 23505 on pantry_bookings_one_active_uq",
    rb.code !== 0 && e.code === "23505" && e.constraint === "pantry_bookings_one_active_uq",
    rb.err
  );
  const conflict = PS.pantryConflictOf(e);
  check(
    `r1. pantryConflictOf gives pantry_taken, "${SPEC_MSG.pantry_taken}"`,
    conflict === "pantry_taken" && PR.pantryErrorMessage(conflict) === SPEC_MSG.pantry_taken,
    { conflict, e }
  );
  check("r1. exactly 1 active row (S1's)", (await one("SELECT string_agg(student_id::text, ',') FROM pantry_bookings WHERE status = 'active';")) === "1");
}

// ─────────────────────────────────────────────────────────────────────────────
// r2. Disable vs Book
// ─────────────────────────────────────────────────────────────────────────────
const timings: string[] = [];

async function scenarioR2(): Promise<void> {
  // r2a. Disable in flight, then Book.
  await reset();
  const [da, db] = await race(`BEGIN; ${disableSql(M1, "Deep cleaning")} SELECT pg_sleep(1.5); COMMIT;`, bookSql(S1));
  check("r2a. A (disable) exits 0 with one row", da.code === 0 && rowsOfOut(da.out).length === 1, da);
  check("r2a. B (book) waited and printed 0 rows", db.code === 0 && rowsOfOut(db.out).length === 0, db);
  check("r2a. final: disabled and 0 bookings", !(await settingsEnabled()) && (await count("pantry_bookings")) === 0);
  refusal("r2a. book refused", await bookRefusal(S1), "booking_disabled");

  // r2b. Book in flight, then Disable.
  await reset();
  const [ba, bb] = await race(`BEGIN; ${bookSql(S1)} SELECT pg_sleep(1.5); COMMIT;`, disableSql(M1, "Deep cleaning"));
  timings.push(`r2b: disable waited ${bb.ms} ms (book held FOR SHARE)`);
  check("r2b. A (book) exits 0 with one id", ba.code === 0 && rowsOfOut(ba.out).length === 1, ba);
  check("r2b. B (disable) succeeds", bb.code === 0 && rowsOfOut(bb.out).length === 1, bb);
  check(`r2b. B took >= 900 ms (waited for the share lock; took ${bb.ms} ms)`, bb.ms >= 900, bb.ms);
  check("r2b. final: 1 active booking AND disabled", (await activeCount()) === 1 && !(await settingsEnabled()));
  check(
    "r2b. exactly 1 availability event and 1 audit row",
    (await count("pantry_availability_events")) === 1 && (await count("audit_log")) === 1
  );

  // r2c. Case 8: Book's snapshot is taken, the Disable commits, then Book reaches the lock.
  const sleepFn = `CREATE OR REPLACE FUNCTION pgcheck_sleep_true(s float8) RETURNS boolean LANGUAGE plpgsql VOLATILE AS $f$ BEGIN PERFORM pg_sleep(s); RETURN true; END $f$;`;
  const slowBook = replaceOnce(bookSql(S1), `ps."booking_enabled" = true`, `ps."booking_enabled" = true AND pgcheck_sleep_true(1.5)`);
  check("r2c. the slowed book text still takes FOR SHARE", slowBook.includes("FOR SHARE"), slowBook);

  await reset();
  await q(sleepFn);
  const [ca, cb] = await race(slowBook, disableSql(M1, "Deep cleaning"));
  timings.push(`r2c: book ${ca.ms} ms, disable ${cb.ms} ms (no wait)`);
  check("r2c. B (disable) exits 0 with one row", cb.code === 0 && rowsOfOut(cb.out).length === 1, cb);
  check(`r2c. B finished in < 1000 ms (no lock held by A yet; took ${cb.ms} ms)`, cb.ms < 1000, cb.ms);
  check("r2c. A (book, autocommit) printed 0 rows: EPQ saw the committed Disable", ca.code === 0 && rowsOfOut(ca.out).length === 0, ca);
  check("r2c. final: disabled and 0 bookings", !(await settingsEnabled()) && (await count("pantry_bookings")) === 0);
  refusal("r2c. book refused", await bookRefusal(S1), "booking_disabled");

  // Control: the same window with the row lock removed from A's text.
  const lockClauses = slowBook.match(/ FOR (?:KEY )?SHARE/g) ?? [];
  if (lockClauses.length !== 1) throw new Error(`r2c control: expected 1 locking clause, found ${lockClauses.length}`);
  const noLockBook = slowBook.replace(lockClauses[0], "");
  await reset();
  await q(sleepFn);
  const [xa, xb] = await race(noLockBook, disableSql(M1, "Deep cleaning"));
  timings.push(`r2c control: book ${xa.ms} ms, disable ${xb.ms} ms`);
  check(
    "r2c control: without FOR SHARE a booking commits after Disable",
    xb.code === 0 &&
      rowsOfOut(xb.out).length === 1 &&
      xa.code === 0 &&
      rowsOfOut(xa.out).length === 1 &&
      (await activeCount()) === 1 &&
      !(await settingsEnabled()),
    { xa, xb }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// r3. Owner End vs staff Close
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioR3(): Promise<void> {
  const reason = "Keys not returned";

  // r3a. End in flight vs SMC close.
  await reset();
  const id = await bookOk(S1);
  const [ea, eb] = await race(
    `BEGIN; ${endSql(S1, id, plusMin(NOW, 30))} SELECT pg_sleep(1.5); COMMIT;`,
    closeSql(M1, id, reason, plusMin(NOW, 31))
  );
  check("r3a. A (end) exits 0 with one id", ea.code === 0 && rowsOfOut(ea.out).length === 1, ea);
  check("r3a. B (close) printed 0 rows", eb.code === 0 && rowsOfOut(eb.out).length === 0, eb);
  const row = await one(`SELECT status, closed_by_type, close_reason IS NULL FROM pantry_bookings WHERE id = ${id};`);
  check("r3a. final: closed_by_boarder, no reason", row === "ended|boarder|t" && PR.closureMethodOf("boarder") === "closed_by_boarder", row);
  check("r3a. 0 pantry notifications", (await count("notifications", "pantry_booking_id IS NOT NULL")) === 0);
  check("r3a. 0 pantry_booking_closed audit rows", (await count("audit_log", "action = 'pantry_booking_closed'")) === 0);
  refusal("r3a. close refused", await closeRefusal(M1, id), "already_ended");

  // r3b. Staff close in flight vs End (SMC, then admin).
  for (const [label, actor, closer] of [
    ["SMC", M1, "smc"],
    ["admin", A1, "admin"],
  ] as const) {
    await reset();
    const bid = await bookOk(S1);
    const [ca, cb] = await race(
      `BEGIN; ${closeSql(actor, bid, reason, plusMin(NOW, 30))} SELECT pg_sleep(1.5); COMMIT;`,
      endSql(S1, bid, plusMin(NOW, 31))
    );
    check(`r3b (${label}). A (close) exits 0 with one id`, ca.code === 0 && rowsOfOut(ca.out).length === 1, ca);
    check(`r3b (${label}). B (end) printed 0 rows`, cb.code === 0 && rowsOfOut(cb.out).length === 0, cb);
    const r = await one(`SELECT status, closed_by_type, close_reason FROM pantry_bookings WHERE id = ${bid};`);
    check(`r3b (${label}). final: closed_by_${closer} with the reason`, r === `ended|${closer}|${reason}` && PR.closureMethodOf(closer) === `closed_by_${closer}`, r);
    check(`r3b (${label}). 1 notification`, (await count("notifications", `pantry_booking_id = ${bid}`)) === 1);
    check(`r3b (${label}). 1 audit row`, (await count("audit_log", "action = 'pantry_booking_closed'")) === 1);
    refusal(`r3b (${label}). end refused`, await endRefusal(S1, bid), "already_ended");
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// r4. Book vs Close
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioR4(): Promise<void> {
  await reset();
  const id = await bookOk(S1);
  const [ca, cb] = await race(
    `BEGIN; ${closeSql(M1, id, "Time up", plusMin(NOW, 30))} SELECT pg_sleep(1.5); COMMIT;`,
    bookSql(S2, plusMin(NOW, 31))
  );
  check("r4. A (close) exits 0 with one id", ca.code === 0 && rowsOfOut(ca.out).length === 1, ca);
  check("r4. B (book) printed 0 rows (its snapshot still saw the active booking)", cb.code === 0 && rowsOfOut(cb.out).length === 0, cb);
  check("r4. never 2 active (0 after the close)", (await activeCount()) === 0);
  refusal("r4. book refused after the close committed", await bookRefusal(S2), "state_changed");
  const after = await q(bookSql(S2, plusMin(NOW, 32)));
  check("r4. after the race S2 books successfully", after.length === 1 && (await activeCount()) === 1, after);
}

// ─────────────────────────────────────────────────────────────────────────────
// r5. Two Disables / two Enables
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioR5(): Promise<void> {
  await reset();
  const [da, db] = await race(`BEGIN; ${disableSql(M1, "A")} SELECT pg_sleep(1.5); COMMIT;`, disableSql(A1, "B"));
  check("r5. A (disable) exits 0 with one row", da.code === 0 && rowsOfOut(da.out).length === 1, da);
  check("r5. B (disable) printed 0 rows", db.code === 0 && rowsOfOut(db.out).length === 0, db);
  const ev = await q(`SELECT reason FROM pantry_availability_events WHERE action = 'disabled';`);
  check("r5. exactly 1 'disabled' event, reason A", ev.length === 1 && ev[0][0] === "A", ev);
  check("r5. exactly 1 pantry_booking_disabled audit row", (await count("audit_log", "action = 'pantry_booking_disabled'")) === 1);
  check("r5. settings reason A by smc", (await one("SELECT disabled_reason, disabled_by_type FROM pantry_settings WHERE id = 1;")) === "A|smc");
  refusal("r5. second disable refused", await availRefusal("disable", A1), "already_disabled");

  const [ea, eb] = await race(`BEGIN; ${enableSql(M1, plusMin(NOW, 10))} SELECT pg_sleep(1.5); COMMIT;`, enableSql(A1, plusMin(NOW, 11)));
  check("r5. A (enable) exits 0 with one row", ea.code === 0 && rowsOfOut(ea.out).length === 1, ea);
  check("r5. B (enable) printed 0 rows", eb.code === 0 && rowsOfOut(eb.out).length === 0, eb);
  check("r5. exactly 1 'enabled' event", (await count("pantry_availability_events", "action = 'enabled'")) === 1);
  check("r5. exactly 1 pantry_booking_enabled audit row", (await count("audit_log", "action = 'pantry_booking_enabled'")) === 1);
  refusal("r5. second enable refused", await availRefusal("enable", A1), "already_enabled");
}

// ─────────────────────────────────────────────────────────────────────────────
// m. Mark-read scoping
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioM(): Promise<void> {
  await reset();
  const req = await seedCleaningReq(S1, "B-223");
  const cleaningNote = Number(
    await one(`INSERT INTO notifications (recipient_type, student_id, request_id, kind, created_at) VALUES ('student', ${S1}, ${req}, 'booked', ${ts(NOW)}) RETURNING id;`)
  );
  const bid = await bookOk(S1, plusMin(NOW, 1));
  await q(closeSql(M1, bid, "Time up", plusMin(NOW, 20)));
  const pantryNote = Number(await one(`SELECT id FROM notifications WHERE pantry_booking_id = ${bid};`));
  const maxId = Number(await one("SELECT max(id) FROM notifications;"));
  check("m. setup: one cleaning and one pantry notification for S1", cleaningNote > 0 && pantryNote > 0 && maxId === Math.max(cleaningNote, pantryNote) && (await count("notifications")) === 2);

  const unread = (id: number) => one(`SELECT read_at IS NULL FROM notifications WHERE id = ${id};`);
  const clearRead = () => q("UPDATE notifications SET read_at = NULL;");
  const readAt = plusMin(NOW, 30);

  const c = await q(cleaningReadSql(S1, maxId, readAt));
  check("m. cleaning mark-read marks only the cleaning row", c.length === 1 && Number(c[0][0]) === cleaningNote, c);
  check("m. pantry row left unread by the cleaning mark-read", (await unread(pantryNote)) === "t");

  await clearRead();
  const p = await q(pantryReadSql(S1, maxId, readAt));
  check("m. pantry mark-read marks only the pantry row", p.length === 1 && Number(p[0][0]) === pantryNote, p);
  check("m. cleaning row left unread by the pantry mark-read", (await unread(cleaningNote)) === "t");

  await clearRead();
  const unscoped = replaceOnce(cleaningReadSql(S1, maxId, readAt), ` AND n."request_id" IS NOT NULL`, "");
  const u = await q(unscoped);
  check(
    "m. control: the cleaning SQL without its request_id scope marks the pantry row too",
    u.length === 2 && (await unread(pantryNote)) === "f",
    u
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// h. Staff history filters (pantryHistoryWhere)
// ─────────────────────────────────────────────────────────────────────────────
type HistoryFilters = import("../../src/lib/pantry-history").PantryHistoryFilters;

async function scenarioH(): Promise<void> {
  await reset();
  // A time on 22 Dec IST for the active row h5, so the 22 Dec day bound has
  // two rows (NOW is 8:00 PM IST on 21 Dec).
  const H5_START = "2026-12-22T05:00:00.000Z"; // 10:30 AM IST, 22 Dec
  const ids = await q(`INSERT INTO pantry_bookings (student_id, name_snapshot, roll_number_snapshot, block_room_snapshot, status, started_at, ended_at, closed_by_type, closed_by_id, close_reason) VALUES
  (${S1}, 'Asha', 'R001', 'B-223', 'ended', '2026-12-21T18:20:00.000Z', '2026-12-21T18:50:00.000Z', 'boarder', ${S1}, NULL),
  (${S2}, 'Bina', 'R002', 'C-101', 'ended', '2026-12-21T18:40:00.000Z', '2026-12-21T18:55:00.000Z', 'smc', ${M1.id}, 'Keys at desk'),
  (${S3}, 'Ab_c', 'R003', 'B-224', 'ended', '2026-12-20T06:00:00.000Z', '2026-12-20T06:30:00.000Z', 'admin', ${A1.id}, NULL),
  (${S1}, 'Abxc', 'X9', 'B-223', 'ended', '2026-12-19T06:00:00.000Z', '2026-12-19T06:30:00.000Z', 'boarder', ${S1}, NULL),
  (${S2}, 'Bina', 'R002', 'C-101', 'active', '${H5_START}', NULL, NULL, NULL, NULL)
RETURNING id;`);
  check("h. setup: h1 to h5 are ids 1 to 5", ids.map((r) => r[0]).join(",") === "1,2,3,4,5", ids);

  const B = DB.pantryBookings;
  const hist = (over: Partial<HistoryFilters>) =>
    idsWhere(B, B.id, PH.pantryHistoryWhere({ ...PHV.EMPTY_PANTRY_HISTORY_FILTERS, ...over }));
  const cases: Array<[string, Partial<HistoryFilters>, string]> = [
    ["no filters: all 5", {}, "1,2,3,4,5"],
    ["from = to = 2026-12-22: h2 and h5, not h1 (11:50 PM IST on 21 Dec)", { from: "2026-12-22", to: "2026-12-22" }, "2,5"],
    ["from = to = 2026-12-21: h1 only", { from: "2026-12-21", to: "2026-12-21" }, "1"],
    ["to = 2026-12-21: h1, h3, h4 (the to-date runs to the next IST midnight)", { to: "2026-12-21" }, "1,3,4"],
    ["who b_c: h3 only (the _ is escaped)", { who: "b_c" }, "3"],
    ["who r00: h1, h2, h3, h5 (case-insensitive, roll matched)", { who: "r00" }, "1,2,3,5"],
    ["room B: h1, h3, h4 (whole block)", { room: "B" }, "1,3,4"],
    ["room B-223: h1 and h4 (exact room)", { room: "B-223" }, "1,4"],
    ["room C-101: h2 and h5", { room: "C-101" }, "2,5"],
    ["status active: h5", { status: "active" }, "5"],
    ["status ended: h1 to h4", { status: "ended" }, "1,2,3,4"],
    ["closedBy smc: h2", { closedBy: "smc" }, "2"],
    ["closedBy boarder: h1 and h4", { closedBy: "boarder" }, "1,4"],
    ["closedBy admin: h3", { closedBy: "admin" }, "3"],
    ["status active + closedBy smc: none", { status: "active", closedBy: "smc" }, ""],
    ["room B + closedBy boarder + from 2026-12-19: h1 and h4", { room: "B", closedBy: "boarder", from: "2026-12-19" }, "1,4"],
  ];
  for (const [label, over, want] of cases) {
    const got = await hist(over);
    check(`h. ${label}`, got === want, got);
  }
  check(
    "h. the condition is undefined with no filter",
    PH.pantryHistoryWhere(PHV.EMPTY_PANTRY_HISTORY_FILTERS) === undefined
  );

  // Controls: the guarded parts matter.
  const unescaped = await idsWhere(B, B.id, D.ilike(B.nameSnapshot, "%b_c%"));
  check("h. control: the unescaped pattern %b_c% also matches h4 (Abxc)", unescaped === "3,4", unescaped);
  const sameDay = await idsWhere(B, B.id, D.lt(B.startedAt, new Date("2026-12-20T18:30:00.000Z")));
  check("h. control: a to-bound at the to-date's own IST midnight misses h1", sameDay === "3,4", sameDay);
  const utcDay = await idsWhere(
    B,
    B.id,
    D.and(D.gte(B.startedAt, new Date("2026-12-22T00:00:00.000Z")), D.lt(B.startedAt, new Date("2026-12-23T00:00:00.000Z")))
  );
  check("h. control: a UTC day for 22 Dec misses h2 (12:10 AM IST, 22 Dec)", utcDay === "5", utcDay);
  const exactB = await idsWhere(B, B.id, D.eq(B.blockRoomSnapshot, "B"));
  check("h. control: room B as an exact room matches nothing, so the block branch is what lists h1, h3, h4", exactB === "", exactB);
}

// ─────────────────────────────────────────────────────────────────────────────
// n. Boarder closure notices (pantryNoticeJoinOn + pantryNoticesWhere)
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioN(): Promise<void> {
  await reset();
  const N = DB.notifications;
  const B = DB.pantryBookings;
  const since = plusMin(NOW, -7 * 24 * 60);
  const old = plusMin(NOW, -10 * 24 * 60);

  const b1 = await bookOk(S1, plusMin(NOW, 1));
  await q(closeSql(M1, b1, "Time up", plusMin(NOW, 20)));
  const n1 = Number(await one(`SELECT id FROM notifications WHERE pantry_booking_id = ${b1};`));
  const b2 = await bookOk(S2, plusMin(NOW, 30));
  await q(closeSql(A1, b2, null, plusMin(NOW, 40)));
  const n2 = Number(await one(`SELECT id FROM notifications WHERE pantry_booking_id = ${b2};`));
  const insertNote = async (studentId: number, bookingId: number, created: Date, read: Date | null) =>
    Number(
      await one(
        `INSERT INTO notifications (recipient_type, student_id, pantry_booking_id, kind, created_at, read_at) VALUES ('student', ${studentId}, ${bookingId}, 'pantry_closed', ${ts(created)}, ${read === null ? "NULL" : ts(read)}) RETURNING id;`
      )
    );
  const n3 = await insertNote(S1, b1, old, plusMin(old, 5)); // read, outside the window
  const n4 = await insertNote(S1, b1, old, null); // unread, outside the window
  const req = await seedCleaningReq(S1, "B-223");
  const nc = Number(
    await one(`INSERT INTO notifications (recipient_type, student_id, request_id, kind, created_at) VALUES ('student', ${S1}, ${req}, 'booked', ${ts(NOW)}) RETURNING id;`)
  );
  const n5 = await insertNote(S1, b2, plusMin(NOW, 41), null); // forged: S1's row naming S2's booking
  check(
    "n. setup: n1 (S1, unread), n2 (S2), n3 (old read), n4 (old unread), cleaning row, n5 (forged)",
    [n1, n2, n3, n4, nc, n5].join(",") === "1,2,3,4,5,6" && (await one(`SELECT student_id FROM notifications WHERE id = ${n2};`)) === String(S2),
    [n1, n2, n3, n4, nc, n5]
  );

  const noticeIds = async (joinOn: SQL, where: SQL | undefined) => {
    const qb = new QueryBuilder()
      .select({ id: N.id })
      .from(N)
      .innerJoin(B, joinOn)
      .where(where)
      .orderBy(D.asc(N.id));
    return (await q(toPsql(qb.getSQL()) + ";")).map((r) => r[0]).join(",");
  };
  const realWhere = PH.pantryNoticesWhere({ studentId: S1, since });
  const got = await noticeIds(PH.pantryNoticeJoinOn, realWhere);
  check(
    "n. S1's notices: exactly n1 and n4 (no n2, no read n3 outside the window, no forged n5, no cleaning row)",
    got === `${n1},${n4}`,
    got
  );
  const s2 = await noticeIds(PH.pantryNoticeJoinOn, PH.pantryNoticesWhere({ studentId: S2, since }));
  check("n. S2's notices: exactly n2", s2 === `${n2}`, s2);
  const wide = await noticeIds(PH.pantryNoticeJoinOn, PH.pantryNoticesWhere({ studentId: S1, since: old }));
  check("n. a window reaching back 10 days also lists the read n3", wide === `${n1},${n3},${n4}`, wide);

  // Controls.
  const windowRead = D.or(D.gte(N.createdAt, since), D.isNull(N.readAt));
  const noStudent = await noticeIds(
    PH.pantryNoticeJoinOn,
    D.and(D.eq(N.recipientType, "student"), D.isNotNull(N.pantryBookingId), D.eq(N.kind, PR.PANTRY_NOTIFICATION_KIND), windowRead)
  );
  check("n. control: the where without the student condition includes n2", noStudent === `${n1},${n2},${n4}`, noStudent);
  const idOnly = await noticeIds(D.eq(B.id, N.pantryBookingId), realWhere);
  check("n. control: the join on the booking id only includes the forged n5", idOnly === `${n1},${n4},${n5}`, idOnly);
  const noWindow = await noticeIds(
    PH.pantryNoticeJoinOn,
    D.and(D.eq(N.recipientType, "student"), D.eq(N.studentId, S1), D.isNotNull(N.pantryBookingId), D.eq(N.kind, PR.PANTRY_NOTIFICATION_KIND))
  );
  check("n. control: the where without the read window includes n3", noWindow === `${n1},${n3},${n4}`, noWindow);
  const leftJoin = await (async () => {
    const qb = new QueryBuilder()
      .select({ id: N.id })
      .from(N)
      .leftJoin(B, PH.pantryNoticeJoinOn)
      .where(D.and(D.eq(N.recipientType, "student"), D.eq(N.studentId, S1), D.or(D.gte(N.createdAt, since), D.isNull(N.readAt))))
      .orderBy(D.asc(N.id));
    return (await q(toPsql(qb.getSQL()) + ";")).map((r) => r[0]).join(",");
  })();
  check(
    "n. control: without the pantry scope and the inner join, the cleaning row and n5 come back",
    leftJoin === `${n1},${n4},${nc},${n5}`,
    leftJoin
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// u. Pantry audit filter (pantryAuditWhere)
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioU(): Promise<void> {
  await reset();
  const L = DB.auditLog;
  const bid = await bookOk(S1);
  await q(closeSql(M1, bid, "Time up", plusMin(NOW, 10)));
  await q(
    `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, details, created_at) VALUES ('admin', 'warden', 'update_cleaning_schedule', 'cleaning_settings', '1', NULL, ${ts(plusMin(NOW, 11))});`
  );
  await q(disableSql(M1, "Deep cleaning", plusMin(NOW, 12)));
  await q(enableSql(A1, plusMin(NOW, 13)));
  const actions = (await q("SELECT id, action FROM audit_log ORDER BY id;")).map((r) => r.join(":")).join(",");
  check(
    "u. setup: close, cleaning, disable, enable are audit ids 1 to 4",
    actions === "1:pantry_booking_closed,2:update_cleaning_schedule,3:pantry_booking_disabled,4:pantry_booking_enabled",
    actions
  );

  const all = await idsWhere(L, L.id, PH.pantryAuditWhere(null));
  check("u. pantryAuditWhere(null): exactly the 3 pantry rows", all === "1,3,4", all);
  const dis = await idsWhere(L, L.id, PH.pantryAuditWhere("pantry_booking_disabled"));
  check("u. pantryAuditWhere(pantry_booking_disabled): 1 row", dis === "3", dis);
  const closed = await idsWhere(L, L.id, PH.pantryAuditWhere("pantry_booking_closed"));
  check("u. pantryAuditWhere(pantry_booking_closed): 1 row", closed === "1", closed);
  let threw = false;
  try {
    PH.pantryAuditWhere("update_cleaning_schedule");
  } catch {
    threw = true;
  }
  check("u. a cleaning action is refused before any SQL", threw);
  const control = await idsWhere(L, L.id, undefined);
  check("u. control: without the pantry condition the cleaning row is listed too", control === "1,2,3,4", control);
}

// ─────────────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  PS = await import("../../src/lib/pantry-sql");
  PR = await import("../../src/lib/pantry-rules");
  CS = await import("../../src/lib/cleaning-sql");
  PH = await import("../../src/lib/pantry-history-sql");
  PHV = await import("../../src/lib/pantry-history");
  DB = await import("../../src/db/schema");
  D = await import("drizzle-orm");
  const pgCore = await import("drizzle-orm/pg-core");
  dialect = new pgCore.PgDialect();
  QueryBuilder = pgCore.QueryBuilder;

  const ver = await one("SELECT current_setting('server_version_num');");
  console.log(`Connected to ${PG_HOST}:${PG_PORT}/${PG_DB} (server_version_num ${ver})`);

  await scenarioA();
  await scenarioB();
  await scenarioC();
  await scenarioD();
  await scenarioE();
  await scenarioF();
  await scenarioR1();
  await scenarioR2();
  await scenarioR3();
  await scenarioR4();
  await scenarioR5();
  await scenarioM();
  await scenarioH();
  await scenarioN();
  await scenarioU();

  // z. Final invariant.
  const active = await activeCount();
  check(`z. at most 1 active booking at the end (${active})`, active <= 1, active);

  for (const t of timings) console.log(`timing ${t}`);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
