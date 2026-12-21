/**
 * Local PostgreSQL proof of the room-cleaning SQL builders (Plan 2.3), and of
 * the Phase 3 cleaner builders (Plan 3.3): Active, Mark as done, Cancel
 * booking (deny), deny-and-close, disable and re-enable of slots, and races.
 * Phase 4 (Plan 4.5): the notification fan-out on every transition, boarder
 * approval, SMC resolution (Cleaned / Cancel cleaning) with its audit_log row,
 * the cooldown after approval, mark-read scoping, and their races.
 * Phase 5 (Plan 5.3): the admin schedule upsert and the admin bookings and
 * audit filters.
 * Phase 6 (Plan 6.3): scenario y, the full DB transition matrix (8 seeded
 * statuses × 8 builder calls; exactly the 9 allowed cells change state).
 *
 * NOT part of `npm test`. Needs a THROWAWAY local PostgreSQL 17 database with
 * drizzle/0000 to 0004 applied. It TRUNCATEs the cleaning tables, students,
 * audit_log, smc_users, admins and cleaning_settings.
 *
 * Run with:
 *   PGCHECK_PORT=55434 PGCHECK_DB=v3p2 npx tsx tests/db/cleaning-booking.pgcheck.ts
 *
 * Safety: DATABASE_URL is deleted before anything else, the host is hard-coded
 * to 127.0.0.1, and nothing here imports `@/db`, `src/db/index.ts` or any
 * `*-db.ts` module. Statements are rendered from the real builders in
 * src/lib/cleaning-sql.ts and sent through psql.exe (override with PSQL env).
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

type SqlMod = typeof import("../../src/lib/cleaning-sql");
type RulesMod = typeof import("../../src/lib/cleaning-rules");
type AdminSqlMod = typeof import("../../src/lib/admin-cleaning-sql");
type AdminMod = typeof import("../../src/lib/admin-cleaning");
type SchemaMod = typeof import("../../src/db/schema");
type PgCoreMod = typeof import("drizzle-orm/pg-core");
type OrmMod = typeof import("drizzle-orm");
let S!: SqlMod;
let R!: RulesMod;
let A!: AdminSqlMod;
let AC!: AdminMod;
let DB!: SchemaMod;
let QueryBuilder!: PgCoreMod["QueryBuilder"];
let asc!: OrmMod["asc"];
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

function psql(body: string, timeZone = "UTC"): Promise<PsqlResult> {
  const script = `\\set VERBOSITY verbose\nSET TimeZone = '${timeZone}';\n${body}\n`;
  return new Promise((resolve, reject) => {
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
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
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

// ─────────────────────────────────────────────────────────────────────────────
// fixtures
// ─────────────────────────────────────────────────────────────────────────────
const S1 = 1; // Asha, B 223
const S2 = 2; // Bina, 'b' ' 223 ' (same room after normalisation)
const S3 = 3; // Chitra, C 223
const S4 = 4; // Dev, B 224, inactive
const S5 = 5; // Esha, B 225
const K1 = 1; // cleaner Ravi Kumar (active)
const K2 = 2; // cleaner Meena Devi (active)
const K3 = 3; // cleaner Old Account (inactive)
const M1 = 1; // SMC M1 (active)
const M2 = 2; // SMC M2 (inactive)
const PHONE = "9876543210";

const NOW = new Date("2026-12-20T04:00:00.000Z"); // 9:30 IST Sunday 20 Dec
const HORIZON_END = new Date("2026-12-22T18:30:00.000Z");
let T1!: Date; // 21 Dec 11:00 IST
let T2!: Date; // 21 Dec 11:20 IST
let T3!: Date; // 21 Dec 11:40 IST
let T4!: Date; // 21 Dec 12:00 IST
let T5!: Date; // 21 Dec 12:20 IST

const NOW21 = new Date("2026-12-21T04:00:00.000Z"); // 9:30 AM IST Monday 21 Dec
const END21 = new Date("2026-12-21T12:00:00.000Z"); // 5:30 PM IST: expires_at of 21 Dec slots
const H21 = new Date("2026-12-23T18:30:00.000Z"); // horizon end seen from 21 Dec
let D22!: Date; // 22 Dec 11:00 IST
/** A 21 Dec slot at the given IST minute of day. */
const slot21 = (minuteOfDay: number) => R.istInstant("2026-12-21", minuteOfDay);

const iso = (d: Date) => d.toISOString();
const ts = (d: Date) => `'${iso(d)}'::timestamp`;
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
/** to_char of a timestamp column in a session-time-zone independent form. */
const TS_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

async function reset(): Promise<void> {
  await q(`TRUNCATE cleaning_request_events, notifications, cleaning_requests, cleaning_slot_blocks, cleaner_users, students, audit_log, smc_users RESTART IDENTITY CASCADE;
INSERT INTO students (roll_number, name, block, room_number, course, year_of_joining, is_active) VALUES
  ('R001', 'Asha', 'B', '223', 'BSc', 2024, true),
  ('R002', 'Bina', 'b', ' 223 ', 'BSc', 2024, true),
  ('R003', 'Chitra', 'C', '223', 'BA', 2023, true),
  ('R004', 'Dev', 'B', '224', 'BCom', 2025, false),
  ('R005', 'Esha', 'B', '225', 'BA', 2025, true);
INSERT INTO cleaner_users (username, display_name, phone, password_hash, is_active) VALUES
  ('ravi', 'Ravi Kumar', NULL, 'x', true),
  ('meena', 'Meena Devi', NULL, 'x', true),
  ('old', 'Old Account', NULL, 'x', false);
INSERT INTO smc_users (id, roll_number, password_hash, is_active) VALUES
  (${M1}, 'M1', 'x', true),
  (${M2}, 'M2', 'x', false);`);
}

function bookSql(studentId: number, slot: Date, now: Date = NOW, horizonEnd: Date = HORIZON_END): string {
  return toPsql(
    S.buildBookingInsertSql({
      studentId,
      phone: PHONE,
      slotStart: slot,
      expiresAt: R.expiresAtFor(slot, R.DEFAULT_CLEANING_SCHEDULE),
      horizonEnd,
      now,
    })
  ) + ";";
}

const lockSql = (slot: Date) => toPsql(S.buildSlotLockSql(slot)) + ";";
const cancelSql = (studentId: number, requestId: number, now: Date = NOW) =>
  toPsql(S.buildBoarderCancelSql({ studentId, requestId, now })) + ";";
const sweepSql = (now: Date) => toPsql(S.buildExpirySweepSql(now)) + ";";

async function book(studentId: number, slot: Date, now?: Date, horizonEnd?: Date): Promise<string[][]> {
  return q(bookSql(studentId, slot, now, horizonEnd));
}

async function count(where: string, table = "cleaning_requests"): Promise<number> {
  return Number(await one(`SELECT count(*) FROM ${table} WHERE ${where};`));
}
const eventCount = () => count("true", "cleaning_request_events");

/** Insert a request directly (fixture), bypassing the builders. Returns its id. */
async function seedReq(o: {
  room: string;
  student: number;
  slot: Date;
  status: string;
  extra?: Record<string, string>;
}): Promise<number> {
  const cols: Record<string, string> = {
    room_key: literal(o.room),
    booked_by_student_id: String(o.student),
    booker_name_snapshot: literal("Seed"),
    phone: literal(PHONE),
    slot_start: ts(o.slot),
    slot_end: ts(plusMin(o.slot, 20)),
    expires_at: ts(R.expiresAtFor(o.slot, R.DEFAULT_CLEANING_SCHEDULE)),
    status: literal(o.status),
    created_at: ts(NOW),
    updated_at: ts(NOW),
    ...(o.extra ?? {}),
  };
  const id = await one(
    `INSERT INTO cleaning_requests (${Object.keys(cols).join(", ")}) VALUES (${Object.values(cols).join(", ")}) RETURNING id;`
  );
  return Number(id);
}

// Phase 3 cleaner builders, rendered for psql.
const activateSql = (k: number, id: number, now: Date) =>
  toPsql(S.buildCleanerActivateSql({ cleanerId: k, requestId: id, now })) + ";";
const doneSql = (k: number, id: number, now: Date) =>
  toPsql(S.buildCleanerDoneSql({ cleanerId: k, requestId: id, now })) + ";";
const denySql = (k: number, id: number, reason: string | null, now: Date, slot?: Date) =>
  toPsql(S.buildCleanerDenySql({ cleanerId: k, requestId: id, reason, now, ...(slot ? { slotStart: slot } : {}) })) + ";";
const realDisableSql = (k: number, slot: Date, now: Date, horizonEnd: Date) =>
  toPsql(S.buildDisableSlotSql({ cleanerId: k, slotStart: slot, now, horizonEnd })) + ";";
const enableSql = (k: number, slot: Date, now: Date) =>
  toPsql(S.buildEnableSlotSql({ cleanerId: k, slotStart: slot, now })) + ";";

/** Seed columns an active request needs (cleaning_requests_cleaner_when_worked). */
const activeExtra = (k: number, at: Date): Record<string, string> => ({
  assigned_cleaner_id: String(k),
  activated_at: ts(at),
});
/** Seed columns a pending_approval request needs (done pair + assigned cleaner). */
const pendingExtra = (k: number, at: Date): Record<string, string> => ({
  ...activeExtra(k, at),
  done_at: ts(plusMin(at, 15)),
  done_by_cleaner_id: String(k),
});

const statusOf = async (id: number) => one(`SELECT status FROM cleaning_requests WHERE id = ${id};`);
const activeBlocks = (slot: Date) => count(`slot_start = ${ts(slot)} AND enabled_at IS NULL`, "cleaning_slot_blocks");

// Phase 4 builders, rendered for psql.
const approveSql = (
  sid: number,
  id: number,
  now: Date,
  ip: string | null = "203.0.113.7",
  ua: string | null = "Mozilla/5.0 test"
) => toPsql(S.buildBoarderApproveSql({ studentId: sid, requestId: id, now, ip, userAgent: ua })) + ";";
const smcSql = (m: number, id: number, decision: "cleaned" | "cancel", note: string | null, now: Date) =>
  toPsql(S.buildSmcResolveSql({ smcUserId: m, requestId: id, decision, note, now })) + ";";
const readSql = (recipient: "student" | "cleaner", rid: number, upTo: number, now: Date) =>
  toPsql(S.buildMarkNotificationsReadSql({ recipient, recipientId: rid, upToId: upTo, now })) + ";";

const notes = (where = "true") => count(where, "notifications");
const auditCount = () => count("true", "audit_log");
/** events|notifications|audit_log counts, for "no side effects" checks. */
const sideEffects = () =>
  one(
    `SELECT (SELECT count(*) FROM cleaning_request_events) || '|' || (SELECT count(*) FROM notifications) || '|' || (SELECT count(*) FROM audit_log);`
  );
/** Notifications as sorted `type:recipient:kind` strings, comma-joined. */
const noteList = async (where: string) =>
  (
    await q(
      `SELECT recipient_type || ':' || coalesce(student_id, cleaner_id) || ':' || kind FROM notifications WHERE ${where} ORDER BY recipient_type, coalesce(student_id, cleaner_id), kind, id;`
    )
  )
    .map((r) => r.join("|"))
    .join(",");

/** Book (NOW21, H21), activate with K1 at NOW21, done with K2 at NOW21 + 30 min. Returns the id. */
async function pendingFor(student: number, slot: Date): Promise<number> {
  const b = await book(student, slot, NOW21, H21);
  if (b.length !== 1) throw new Error(`pendingFor: booking refused for ${student}`);
  const id = Number(b[0][0]);
  if ((await q(activateSql(K1, id, NOW21))).length !== 1) throw new Error("pendingFor: activate refused");
  if ((await q(doneSql(K2, id, plusMin(NOW21, 30)))).length !== 1) throw new Error("pendingFor: done refused");
  return id;
}

/** Postgres error fields parsed from psql's verbose stderr, shaped like a driver error. */
function pgErrFromStderr(err: string): { code?: string; constraint?: string } {
  const code = /ERROR:\s+([0-9A-Z]{5}):/.exec(err)?.[1];
  const constraint =
    /CONSTRAINT NAME:\s+(\S+)/.exec(err)?.[1] ?? /unique constraint "([^"]+)"/.exec(err)?.[1];
  return { code, constraint };
}

// ─────────────────────────────────────────────────────────────────────────────
// scenarios
// ─────────────────────────────────────────────────────────────────────────────
async function scenarioA_B_C(): Promise<void> {
  await reset();
  // a. S1 books T1
  const a = await book(S1, T1);
  check("a. S1 books T1 returns 1 row", a.length === 1 && a[0][1] === "B-223", a);
  const row = await one(
    `SELECT room_key, booked_by_student_id, booker_name_snapshot, phone, to_char(slot_start, ${TS_FMT}), to_char(slot_end, ${TS_FMT}), to_char(expires_at, ${TS_FMT}), status, to_char(created_at, ${TS_FMT}), to_char(updated_at, ${TS_FMT}) FROM cleaning_requests;`
  );
  const expected = [
    "B-223",
    String(S1),
    "Asha",
    PHONE,
    iso(T1),
    iso(plusMin(T1, 20)),
    "2026-12-21T12:00:00.000Z",
    "booked",
    iso(NOW),
    iso(NOW),
  ].join("|");
  check("a. stored row (room_key, booker, name, phone, slot_end, expires_at 12:00Z, booked, created_at)", row === expected, `${row} != ${expected}`);
  const ev = await q(
    `SELECT request_id, coalesce(from_status, '<null>'), to_status, actor_type, actor_id, to_char(created_at, ${TS_FMT}) FROM cleaning_request_events;`
  );
  check(
    "a. exactly one event (NULL to booked, boarder, S1)",
    ev.length === 1 && ev[0].join("|") === [a[0][0], "<null>", "booked", "boarder", String(S1), iso(NOW)].join("|"),
    ev
  );

  // b. Normalisation: S2 ('b', ' 223 ') is the same room
  const b = await book(S2, T2);
  check("b. roommate S2 (b / ' 223 ') books T2: 0 rows", b.length === 0, b);
  check("b. no new event", (await eventCount()) === 1);

  // c. C-223 is a different room
  const c = await book(S3, T2);
  check("c. S3 (C-223) books T2: 1 row", c.length === 1 && c[0][1] === "C-223", c);
  check(
    "c. B-223 and C-223 both open",
    (await one(`SELECT string_agg(room_key, ',' ORDER BY room_key) FROM cleaning_requests WHERE status = 'booked';`)) === "B-223,C-223"
  );
  check("c. two events", (await eventCount()) === 2);
}

async function scenarioD(): Promise<void> {
  await reset();
  let events = 0;
  const refused = async (name: string, rows: string[][]) => {
    check(`d. ${name}: 0 rows`, rows.length === 0, rows);
    check(`d. ${name}: no event`, (await eventCount()) === events);
  };
  const accepted = async (name: string, rows: string[][]) => {
    events++;
    check(`d. ${name}: 1 row`, rows.length === 1, rows);
    check(`d. ${name}: one event added`, (await eventCount()) === events);
  };

  await refused("slot already started (now = T1)", await book(S1, T1, T1));
  const atHorizon = HORIZON_END;
  await refused("slot = HORIZON_END (outside horizon)", await book(S1, atHorizon));
  await refused("inactive student S4", await book(S4, T1));

  await q(`INSERT INTO cleaning_slot_blocks (slot_start, disabled_by_cleaner_id, disabled_at) VALUES (${ts(T2)}, ${K1}, ${ts(NOW)});`);
  await refused("slot with an active block", await book(S1, T2));

  await seedReq({ room: "C-223", student: S3, slot: T3, status: "expired", extra: { ended_at: ts(NOW) } });
  await refused("slot held by another room's expired request", await book(S1, T3));

  check("d. nothing booked so far", (await count("true")) === 1 /* only the expired seed */);

  await q(`UPDATE cleaning_slot_blocks SET enabled_at = ${ts(NOW)}, enabled_by_cleaner_id = ${K1} WHERE slot_start = ${ts(T2)};`);
  await accepted("re-enabled slot (control)", await book(S1, T2));

  await seedReq({ room: "C-223", student: S3, slot: T4, status: "cancelled_by_boarder", extra: { ended_at: ts(NOW) } });
  await accepted("slot freed by cancelled_by_boarder (control)", await book(S5, T4));

  await seedReq({ room: "C-223", student: S3, slot: T5, status: "denied_by_cleaner", extra: { deny_reason: "'locked'", ended_at: ts(NOW) } });
  await accepted("slot freed by denied_by_cleaner (control)", await book(S3, T5));
}

async function scenarioE(): Promise<void> {
  const now = new Date("2026-12-31T04:00:00.000Z");
  const horizon = new Date("2027-01-02T18:30:00.000Z");
  const jan = (d: string) => R.istInstant(d, 660);
  const doneSlot = R.istInstant("2026-12-19", 660);
  const seedCompleted = (doneAt: string) =>
    seedReq({
      room: "B-223",
      student: S1,
      slot: doneSlot,
      status: "completed",
      extra: {
        assigned_cleaner_id: String(K1),
        activated_at: ts(doneSlot),
        done_at: `'${doneAt}'::timestamp`,
        done_by_cleaner_id: String(K1),
        approved_at: `'${doneAt}'::timestamp`,
        approved_by_student_id: String(S1),
        ended_at: `'${doneAt}'::timestamp`,
      },
    });

  await reset();
  await seedCompleted("2026-12-19T05:45:00.000Z"); // 11:15 IST 19 Dec, eligible from 2 Jan
  check("e. done 19 Dec 11:15 IST: 1 Jan refused", (await book(S1, jan("2027-01-01"), now, horizon)).length === 0);
  check("e. done 19 Dec 11:15 IST: 2 Jan booked", (await book(S1, jan("2027-01-02"), now, horizon)).length === 1);

  await reset();
  await seedCompleted("2026-12-19T18:20:00.000Z"); // 23:50 IST 19 Dec
  check("e. done 23:50 IST 19 Dec: 1 Jan still refused", (await book(S1, jan("2027-01-01"), now, horizon)).length === 0);
  check("e. done 23:50 IST 19 Dec: 2 Jan booked", (await book(S1, jan("2027-01-02"), now, horizon)).length === 1);

  await reset();
  await seedCompleted("2026-12-19T18:40:00.000Z"); // 00:10 IST 20 Dec
  const horizon3 = new Date("2027-01-03T18:30:00.000Z");
  check("e. done 00:10 IST 20 Dec: 2 Jan refused", (await book(S1, jan("2027-01-02"), now, horizon3)).length === 0);
  check("e. done 00:10 IST 20 Dec: 3 Jan booked", (await book(S1, jan("2027-01-03"), now, horizon3)).length === 1);

  await reset();
  await seedReq({
    room: "B-223",
    student: S1,
    slot: R.istInstant("2026-12-30", 660),
    status: "cancelled_by_smc",
    extra: {
      assigned_cleaner_id: String(K1),
      done_at: `'2026-12-30T05:45:00.000Z'::timestamp`,
      done_by_cleaner_id: String(K1),
      smc_note: "'disputed'",
      ended_at: ts(now),
    },
  });
  check("e. cancelled_by_smc with done_at starts no cooldown: 1 Jan booked", (await book(S1, jan("2027-01-01"), now, horizon)).length === 1);
}

async function scenarioF(): Promise<void> {
  await reset();
  const rows = await q(bookSql(S1, T1), "Asia/Kolkata");
  check("f. booking under TimeZone Asia/Kolkata returns 1 row", rows.length === 1, rows);
  const stored = await q(
    `SHOW TimeZone; SELECT to_char(slot_start, 'YYYY-MM-DD HH24:MI'), to_char(expires_at, 'YYYY-MM-DD HH24:MI'), to_char(created_at, 'YYYY-MM-DD HH24:MI') FROM cleaning_requests;`,
    "Asia/Kolkata"
  );
  check(
    "f. stored slot_start '2026-12-21 05:30' (expires 12:00, created 04:00) independent of session TimeZone",
    stored.length === 2 && stored[0][0] === "Asia/Kolkata" && stored[1].join("|") === "2026-12-21 05:30|2026-12-21 12:00|2026-12-20 04:00",
    stored
  );
}

async function scenarioG(): Promise<void> {
  await reset();
  const [ra, rb] = await race(
    `BEGIN; ${lockSql(T1)} ${bookSql(S1, T1)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${lockSql(T1)} ${bookSql(S3, T1)} COMMIT;`
  );
  check("g. locked slot race: A exits 0 with one id", ra.code === 0 && rowsOfOut(ra.out).length === 1, ra);
  check("g. locked slot race: B exits 0 and printed no id", rb.code === 0 && rowsOfOut(rb.out).length === 0, rb);
  check("g. locked slot race: exactly one request for T1 (A's room)", (await one(`SELECT string_agg(room_key, ',') FROM cleaning_requests WHERE slot_start = ${ts(T1)};`)) === "B-223");
  check("g. locked slot race: one event", (await eventCount()) === 1);

  await reset();
  const [ca, cb] = await race(
    `BEGIN; ${bookSql(S1, T1)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${bookSql(S3, T1)} COMMIT;`
  );
  const e = pgErrFromStderr(cb.err);
  check("g. control (no lock): A exits 0", ca.code === 0, ca);
  check(
    "g. control (no lock): B fails with 23505 cleaning_requests_slot_held_uq",
    cb.code !== 0 && cb.err.includes("23505") && cb.err.includes("cleaning_requests_slot_held_uq"),
    cb.err
  );
  check("g. control: bookingConflictOf maps it to slot_taken", S.bookingConflictOf(e) === "slot_taken", e);
  check("g. control: exactly one request for T1", (await count(`slot_start = ${ts(T1)}`)) === 1);
  check("g. control: one event (loser's CTE rolled back)", (await eventCount()) === 1);
}

async function scenarioH(): Promise<void> {
  await reset();
  const [ra, rb] = await race(
    `BEGIN; ${lockSql(T1)} ${bookSql(S1, T1)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${lockSql(T2)} ${bookSql(S2, T2)} COMMIT;`
  );
  const e = pgErrFromStderr(rb.err);
  check("h. roommate race: A exits 0 with one id", ra.code === 0 && rowsOfOut(ra.out).length === 1, ra);
  check(
    "h. roommate race: B fails with 23505 cleaning_requests_room_open_uq",
    rb.code !== 0 && rb.err.includes("23505") && rb.err.includes("cleaning_requests_room_open_uq"),
    rb.err
  );
  check("h. bookingConflictOf maps it to room_has_booking", S.bookingConflictOf(e) === "room_has_booking", e);
  check("h. exactly one open B-223 request", (await count(`room_key = 'B-223' AND status IN ('booked','active','pending_approval')`)) === 1);
  check("h. one event", (await eventCount()) === 1);
}

async function scenarioI(): Promise<void> {
  await reset();
  const [ra, rb] = await race(
    `BEGIN; ${lockSql(T1)} ${realDisableSql(K1, T1, NOW, HORIZON_END)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${lockSql(T1)} ${bookSql(S1, T1)} COMMIT;`
  );
  check("i. disable first: both sessions exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("i. disable first: one active block", (await count(`slot_start = ${ts(T1)} AND enabled_at IS NULL`, "cleaning_slot_blocks")) === 1);
  check("i. disable first: zero requests for T1", (await count(`slot_start = ${ts(T1)}`)) === 0);
  check("i. disable first: booker printed no id", rowsOfOut(rb.out).length === 0, rb.out);

  await reset();
  const [ba, bb] = await race(
    `BEGIN; ${lockSql(T1)} ${bookSql(S1, T1)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${lockSql(T1)} ${realDisableSql(K1, T1, NOW, HORIZON_END)} COMMIT;`
  );
  check("i. book first: both sessions exit 0", ba.code === 0 && bb.code === 0, { ba, bb });
  check("i. book first: one request for T1", (await count(`slot_start = ${ts(T1)}`)) === 1);
  check("i. book first: zero blocks", (await count("true", "cleaning_slot_blocks")) === 0);
  check("i. book first: disabler printed no id", rowsOfOut(bb.out).length === 0, bb.out);
}

async function scenarioJ(): Promise<void> {
  await reset();
  const id = Number((await book(S1, T1))[0][0]);
  check("j. setup: S1 booked T1", id > 0 && (await eventCount()) === 1);

  check("j. other room (S3, C-223) cancel: 0 rows", (await q(cancelSql(S3, id))).length === 0);
  check("j. no event after refused cancel", (await eventCount()) === 1);

  const ok = await q(cancelSql(S2, id));
  check("j. roommate S2 cancel at NOW: 1 row", ok.length === 1 && Number(ok[0][0]) === id, ok);
  const row = await one(`SELECT status, to_char(ended_at, ${TS_FMT}), to_char(updated_at, ${TS_FMT}) FROM cleaning_requests WHERE id = ${id};`);
  check("j. status cancelled_by_boarder, ended_at = NOW", row === `cancelled_by_boarder|${iso(NOW)}|${iso(NOW)}`, row);
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id, to_char(created_at, ${TS_FMT}) FROM cleaning_request_events WHERE request_id = ${id} ORDER BY id;`
  );
  check(
    "j. cancel event (booked to cancelled_by_boarder, boarder, S2)",
    ev.length === 2 && ev[1].join("|") === `booked|cancelled_by_boarder|boarder|${S2}|${iso(NOW)}`,
    ev
  );
  check("j. freed slot: S3 books T1", (await book(S3, T1)).length === 1);

  // Refusals
  await reset();
  const id2 = Number((await book(S1, T1))[0][0]);
  check("j. cancel at slot start (now = T1): 0 rows", (await q(cancelSql(S1, id2, T1))).length === 0);
  check("j. cancel of unknown id: 0 rows", (await q(cancelSql(S1, 999))).length === 0);
  await q(`UPDATE cleaning_requests SET status = 'active', assigned_cleaner_id = ${K1}, activated_at = ${ts(NOW)} WHERE id = ${id2};`);
  check("j. cancel of an active request: 0 rows", (await q(cancelSql(S1, id2))).length === 0);
  check("j. active request still active", (await one(`SELECT status FROM cleaning_requests WHERE id = ${id2};`)) === "active");
  await q(`UPDATE cleaning_requests SET status = 'booked', assigned_cleaner_id = NULL, activated_at = NULL WHERE id = ${id2};`);
  await q(`UPDATE students SET is_active = false WHERE id = ${S1};`);
  check("j. cancel by S1 after S1 is inactive: 0 rows", (await q(cancelSql(S1, id2))).length === 0);
  check("j. refusals added no events", (await eventCount()) === 1);
  check("j. request still booked", (await one(`SELECT status FROM cleaning_requests WHERE id = ${id2};`)) === "booked");
}

async function scenarioK(): Promise<void> {
  await reset();
  const sweepNow = new Date("2026-12-21T12:00:00.000Z"); // 5:30 PM IST 21 Dec
  const d22 = R.istInstant("2026-12-22", 660);
  const rBooked = await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  const rActive = await seedReq({
    room: "C-223",
    student: S3,
    slot: T2,
    status: "active",
    extra: { assigned_cleaner_id: String(K1), activated_at: ts(T2) },
  });
  const rTomorrow = await seedReq({ room: "B-225", student: S5, slot: d22, status: "booked" });
  const rPending = await seedReq({
    room: "B-224",
    student: S4,
    slot: T3,
    status: "pending_approval",
    extra: { assigned_cleaner_id: String(K1), activated_at: ts(T3), done_at: ts(plusMin(T3, 15)), done_by_cleaner_id: String(K1) },
  });

  const early = await q(sweepSql(new Date(sweepNow.getTime() - 1)));
  check("k. sweep at 11:59:59.999Z: 0 rows", early.length === 0, early);

  const swept = await q(sweepSql(sweepNow));
  const got = swept.map((r) => r.join("|")).sort();
  const want = [`${rBooked}|booked`, `${rActive}|active`].sort();
  check("k. sweep at 12:00Z returns booked and active", JSON.stringify(got) === JSON.stringify(want), got);
  const ended = await q(
    `SELECT id, status, to_char(ended_at, ${TS_FMT}) FROM cleaning_requests WHERE id IN (${rBooked}, ${rActive}) ORDER BY id;`
  );
  check(
    "k. both expired with ended_at = sweep time",
    ended.length === 2 && ended.every((r) => r[1] === "expired" && r[2] === iso(sweepNow)),
    ended
  );
  const ev = await q(
    `SELECT request_id, from_status, to_status, actor_type, coalesce(actor_id::text, '<null>') FROM cleaning_request_events ORDER BY request_id;`
  );
  check(
    "k. two system events with NULL actor_id",
    ev.length === 2 &&
      ev[0].join("|") === `${rBooked}|booked|expired|system|<null>` &&
      ev[1].join("|") === `${rActive}|active|expired|system|<null>`,
    ev
  );
  check("k. 22 Dec booking unchanged", (await one(`SELECT status FROM cleaning_requests WHERE id = ${rTomorrow};`)) === "booked");
  check("k. pending_approval unchanged", (await one(`SELECT status FROM cleaning_requests WHERE id = ${rPending};`)) === "pending_approval");

  const again = await q(sweepSql(sweepNow));
  check("k. second sweep: 0 rows", again.length === 0, again);
  check("k. no extra events", (await eventCount()) === 2);

  const rebook = await book(S1, plusMin(d22, 20), sweepNow, new Date("2026-12-23T18:30:00.000Z"));
  check("k. after the sweep B-223 books a 22 Dec slot (open-room index freed)", rebook.length === 1 && rebook[0][1] === "B-223", rebook);
}

async function scenarioL(): Promise<void> {
  await reset();
  const id = await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  const rCancelled = await seedReq({ room: "C-223", student: S3, slot: T2, status: "cancelled_by_boarder", extra: { ended_at: ts(NOW) } });
  const rDenied = await seedReq({ room: "D-101", student: S3, slot: T3, status: "denied_by_cleaner", extra: { ended_at: ts(NOW) } });
  const rExpired = await seedReq({ room: "D-102", student: S3, slot: T4, status: "expired", extra: { ended_at: ts(NOW) } });
  const rPending = await seedReq({ room: "D-103", student: S5, slot: T5, status: "pending_approval", extra: pendingExtra(K1, T5) });
  const rTomorrow = await seedReq({ room: "D-104", student: S5, slot: D22, status: "booked" });
  const ev0 = await eventCount();

  const refused = async (name: string, body: string) => {
    const rows = await q(body);
    check(`l. ${name}: 0 rows`, rows.length === 0, rows);
    check(`l. ${name}: no event`, (await eventCount()) === ev0);
  };
  await refused("inactive cleaner K3", activateSql(K3, id, NOW21));
  await refused("now = day end (END21)", activateSql(K1, id, END21));
  await refused("cancelled_by_boarder request", activateSql(K1, rCancelled, NOW21));
  await refused("denied_by_cleaner request", activateSql(K1, rDenied, NOW21));
  await refused("expired request", activateSql(K1, rExpired, NOW21));
  await refused("pending_approval request", activateSql(K1, rPending, NOW21));
  await refused("unknown id 999", activateSql(K1, 999, NOW21));
  await refused("tomorrow's booking (D22 at NOW21)", activateSql(K1, rTomorrow, NOW21));
  check(
    "l. refused requests keep their status",
    (await q(`SELECT status FROM cleaning_requests WHERE id IN (${id}, ${rCancelled}, ${rDenied}, ${rExpired}, ${rPending}, ${rTomorrow}) ORDER BY id;`))
      .map((r) => r[0])
      .join(",") === "booked,cancelled_by_boarder,denied_by_cleaner,expired,pending_approval,booked"
  );

  const ok = await q(activateSql(K1, id, NOW21));
  check("l. K1 activates T1 at NOW21: 1 row", ok.length === 1 && Number(ok[0][0]) === id, ok);
  const row = await one(
    `SELECT status, assigned_cleaner_id, to_char(activated_at, ${TS_FMT}), to_char(updated_at, ${TS_FMT}) FROM cleaning_requests WHERE id = ${id};`
  );
  check("l. row is active, assigned 1, activated_at and updated_at = NOW21", row === `active|${K1}|${iso(NOW21)}|${iso(NOW21)}`, row);
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id, coalesce(reason, '<null>'), to_char(created_at, ${TS_FMT}) FROM cleaning_request_events WHERE request_id = ${id};`
  );
  check(
    "l. exactly one new event (booked, active, cleaner, 1, reason NULL)",
    (await eventCount()) === ev0 + 1 && ev.length === 1 && ev[0].join("|") === `booked|active|cleaner|${K1}|<null>|${iso(NOW21)}`,
    ev
  );

  const again = await q(activateSql(K2, id, NOW21));
  check("l. K2 activates it again: 0 rows", again.length === 0, again);
  check("l. assigned stays 1", (await one(`SELECT assigned_cleaner_id FROM cleaning_requests WHERE id = ${id};`)) === String(K1));
  check("l. no event after second activate", (await eventCount()) === ev0 + 1);

  await reset();
  const delayed = await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  const d = await q(activateSql(K1, delayed, plusMin(T1, 5)));
  check("l. Delayed booking (now = T1 + 5 min) still activates (control)", d.length === 1 && Number(d[0][0]) === delayed, d);
  check("l. Delayed activation is active with one event", (await statusOf(delayed)) === "active" && (await eventCount()) === 1);
}

async function scenarioM(): Promise<void> {
  await reset();
  const r1 = await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  const r2 = await seedReq({ room: "C-223", student: S3, slot: T2, status: "booked" });
  check("m. setup: K1 activates T1", (await q(activateSql(K1, r1, NOW21))).length === 1);
  const ev0 = await eventCount();

  check("m. done on still-booked T2: 0 rows", (await q(doneSql(K1, r2, NOW21))).length === 0);
  check("m. T2 stays booked", (await statusOf(r2)) === "booked");
  check("m. done by inactive K3: 0 rows", (await q(doneSql(K3, r1, NOW21))).length === 0);
  check("m. refusals added no events", (await eventCount()) === ev0);

  const doneAt = plusMin(NOW21, 60);
  const ok = await q(doneSql(K2, r1, doneAt));
  check("m. K2 marks T1 done at NOW21 + 1 h: 1 row", ok.length === 1 && Number(ok[0][0]) === r1, ok);
  const row = await one(
    `SELECT status, to_char(done_at, ${TS_FMT}), done_by_cleaner_id, assigned_cleaner_id, to_char(updated_at, ${TS_FMT}) FROM cleaning_requests WHERE id = ${r1};`
  );
  check(
    "m. pending_approval, done_at set, done_by 2, assigned still 1",
    row === `pending_approval|${iso(doneAt)}|${K2}|${K1}|${iso(doneAt)}`,
    row
  );
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id FROM cleaning_request_events WHERE request_id = ${r1} ORDER BY id;`
  );
  check(
    "m. event (active, pending_approval, cleaner, 2)",
    (await eventCount()) === ev0 + 1 && ev.length === 2 && ev[1].join("|") === `active|pending_approval|cleaner|${K2}`,
    ev
  );
  check("m. done again: 0 rows", (await q(doneSql(K1, r1, plusMin(doneAt, 1)))).length === 0);
  check("m. no event after second done", (await eventCount()) === ev0 + 1);

  const rLate = await seedReq({ room: "D-101", student: S5, slot: T3, status: "active", extra: activeExtra(K1, T3) });
  check("m. done at now = END21 (day over): 0 rows", (await q(doneSql(K1, rLate, END21))).length === 0);
  check("m. late request still active, no event", (await statusOf(rLate)) === "active" && (await eventCount()) === ev0 + 1);
}

async function scenarioN(): Promise<void> {
  const REASON = "Door locked, O'Brien's note";
  await reset();
  const id = Number((await book(S1, T1, NOW21, H21))[0][0]);
  const ok = await q(denySql(K1, id, REASON, NOW21));
  check("n. K1 denies with a quoted reason: 1 row", ok.length === 1 && Number(ok[0][0]) === id, ok);
  const row = await q(
    `SELECT status, deny_reason, to_char(ended_at, ${TS_FMT}), to_char(updated_at, ${TS_FMT}) FROM cleaning_requests WHERE id = ${id};`
  );
  check(
    "n. denied_by_cleaner, deny_reason exact, ended_at NOW21",
    row.length === 1 && row[0].join("|") === `denied_by_cleaner|${REASON}|${iso(NOW21)}|${iso(NOW21)}`,
    row
  );
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id, reason FROM cleaning_request_events WHERE request_id = ${id} ORDER BY id;`
  );
  check(
    "n. deny event carries the same reason",
    ev.length === 2 && ev[1].join("|") === `booked|denied_by_cleaner|cleaner|${K1}|${REASON}`,
    ev
  );
  const rebook = await book(S3, T1, NOW21, H21);
  check("n. S3 (C-223) books T1 afterwards: 1 row (slot freed)", rebook.length === 1 && rebook[0][1] === "C-223", rebook);

  await reset();
  const id2 = Number((await book(S1, T1, NOW21, H21))[0][0]);
  check("n. deny with reason NULL: 1 row", (await q(denySql(K1, id2, null, NOW21))).length === 1);
  check(
    "n. deny_reason NULL and event reason NULL",
    (await one(`SELECT coalesce(deny_reason, '<null>') FROM cleaning_requests WHERE id = ${id2};`)) === "<null>" &&
      (await one(`SELECT coalesce(reason, '<null>') FROM cleaning_request_events WHERE request_id = ${id2} AND to_status = 'denied_by_cleaner';`)) === "<null>"
  );

  // Refusals
  await reset();
  const rBooked = Number((await book(S1, T1, NOW21, H21))[0][0]);
  const rActive = await seedReq({ room: "D-101", student: S5, slot: T2, status: "active", extra: activeExtra(K1, T2) });
  const rCancelled = Number((await book(S3, T3, NOW21, H21))[0][0]);
  check("n. setup: S3 cancels its T3 booking", (await q(cancelSql(S3, rCancelled, NOW21))).length === 1);
  const ev0 = await eventCount();
  const refused = async (name: string, body: string) => {
    const rows = await q(body);
    check(`n. ${name}: 0 rows`, rows.length === 0, rows);
    check(`n. ${name}: no event`, (await eventCount()) === ev0);
  };
  await refused("deny of an active request", denySql(K1, rActive, "x", NOW21));
  await refused("deny after a boarder cancel", denySql(K1, rCancelled, "x", NOW21));
  await refused("deny by inactive K3", denySql(K3, rBooked, "x", NOW21));
  await refused("deny at now = END21", denySql(K1, rBooked, "x", END21));
  await refused("deny with slot T2 when the request is on T1", denySql(K1, rBooked, "x", NOW21, T2));
  check(
    "n. refused requests keep their status",
    (await statusOf(rBooked)) === "booked" && (await statusOf(rActive)) === "active" && (await statusOf(rCancelled)) === "cancelled_by_boarder"
  );
}

async function scenarioP(): Promise<void> {
  await reset();
  const disable = (k: number, slot: Date, now: Date = NOW21, horizonEnd: Date = H21) =>
    q(lockSql(slot) + realDisableSql(k, slot, now, horizonEnd));

  // A booked slot cannot be disabled (bookings are never silently removed).
  const booked = Number((await book(S1, T2, NOW21, H21))[0][0]);
  const events = await eventCount();
  check("p. disable booked T2: 0 rows", (await disable(K1, T2)).length === 0);
  check("p. booked T2: no block, request still booked", (await count("true", "cleaning_slot_blocks")) === 0 && (await statusOf(booked)) === "booked");

  // Active and pending_approval slots cannot be disabled either.
  const rActive = await seedReq({ room: "D-101", student: S3, slot: T3, status: "active", extra: activeExtra(K1, T3) });
  const rPending = await seedReq({ room: "D-102", student: S5, slot: T4, status: "pending_approval", extra: pendingExtra(K1, T4) });
  check("p. disable active T3: 0 rows", (await disable(K1, T3)).length === 0);
  check("p. disable pending_approval T4: 0 rows", (await disable(K1, T4)).length === 0);
  check(
    "p. active and pending untouched, no block",
    (await statusOf(rActive)) === "active" && (await statusOf(rPending)) === "pending_approval" && (await count("true", "cleaning_slot_blocks")) === 0
  );

  // Free slot: disable, double disable, booking refused, enable, booking accepted.
  const d1 = await disable(K1, T5);
  check("p. disable free T5: 1 row", d1.length === 1, d1);
  check("p. T5 block disabled_by 1", (await one(`SELECT disabled_by_cleaner_id, to_char(disabled_at, ${TS_FMT}) FROM cleaning_slot_blocks WHERE slot_start = ${ts(T5)};`)) === `${K1}|${iso(NOW21)}`);
  const d2 = await psql(lockSql(T5) + realDisableSql(K1, T5, NOW21, H21));
  check("p. disable T5 again: psql exits 0 with 0 rows", d2.code === 0 && rowsOfOut(d2.out).length === 0, d2);
  check("p. still exactly 1 active block on T5", (await activeBlocks(T5)) === 1);
  check("p. booking T5 while disabled: 0 rows", (await book(S3, T5, NOW21, H21)).length === 0);

  const e1 = await q(enableSql(K2, T5, NOW21));
  check("p. K2 enables T5: 1 row", e1.length === 1, e1);
  check(
    "p. enabled_by 2, enabled_at NOW21",
    (await one(`SELECT enabled_by_cleaner_id, to_char(enabled_at, ${TS_FMT}) FROM cleaning_slot_blocks WHERE slot_start = ${ts(T5)};`)) === `${K2}|${iso(NOW21)}`
  );
  check("p. enable again: 0 rows", (await q(enableSql(K2, T5, NOW21))).length === 0);
  const b5 = await book(S3, T5, NOW21, H21);
  check("p. booking T5 after enable: 1 row", b5.length === 1 && b5[0][1] === "C-223", b5);

  // A slot released by a denied_by_cleaner request can be disabled.
  const T6 = slot21(760);
  await seedReq({ room: "D-103", student: S5, slot: T6, status: "denied_by_cleaner", extra: { ended_at: ts(NOW21) } });
  check("p. disable the slot of a denied_by_cleaner request: 1 row", (await disable(K1, T6)).length === 1);

  // Time, horizon and account guards.
  const T7 = slot21(780);
  check("p. disable with now = slot start: 0 rows", (await disable(K1, T7, T7)).length === 0);
  check("p. disable at H21 (slot = horizon end): 0 rows", (await disable(K1, H21)).length === 0);
  check("p. disable by inactive K3: 0 rows", (await disable(K3, T7)).length === 0);
  check("p. no block on T7 or H21", (await activeBlocks(T7)) === 0 && (await activeBlocks(H21)) === 0);

  const T8 = slot21(800);
  check("p. setup: disable T8", (await disable(K1, T8)).length === 1);
  check("p. enable a block whose slot has passed (now = T8 + 5 min): 0 rows", (await q(enableSql(K1, T8, plusMin(T8, 5)))).length === 0);
  check("p. passed block still active", (await activeBlocks(T8)) === 1);

  // History kept: disable, enable, disable leaves two rows.
  const T9 = slot21(820);
  check("p. history: disable T9", (await disable(K1, T9)).length === 1);
  check("p. history: enable T9", (await q(enableSql(K1, T9, NOW21))).length === 1);
  check("p. history: disable T9 again", (await disable(K2, T9)).length === 1);
  check(
    "p. T9 has 2 block rows (1 enabled, 1 active), none deleted",
    (await count(`slot_start = ${ts(T9)}`, "cleaning_slot_blocks")) === 2 && (await activeBlocks(T9)) === 1
  );
  check("p. availability writes added no request events", (await eventCount()) === events + 1 /* T5 booking */);
}

async function scenarioQ(): Promise<void> {
  await reset();
  const id = Number((await book(S1, T1, NOW21, H21))[0][0]);
  const out = await q(`BEGIN; ${lockSql(T1)} ${denySql(K1, id, "Lunch", NOW21, T1)} ${realDisableSql(K1, T1, NOW21, H21)} COMMIT;`);
  check("q. deny and close: deny id and block id printed", out.length === 2 && Number(out[0][0]) === id, out);
  check("q. request denied_by_cleaner", (await statusOf(id)) === "denied_by_cleaner");
  check("q. one active block on T1", (await activeBlocks(T1)) === 1);
  check("q. deny event with reason Lunch", (await one(`SELECT reason FROM cleaning_request_events WHERE request_id = ${id} AND to_status = 'denied_by_cleaner';`)) === "Lunch");
  check("q. S3 booking T1 afterwards: 0 rows (closed)", (await book(S3, T1, NOW21, H21)).length === 0);

  await reset();
  const id2 = Number((await book(S1, T1, NOW21, H21))[0][0]);
  check("q. control setup: K1 activates T1", (await q(activateSql(K1, id2, NOW21))).length === 1);
  const ev0 = await eventCount();
  const out2 = await q(`BEGIN; ${lockSql(T1)} ${denySql(K1, id2, "Lunch", NOW21, T1)} ${realDisableSql(K1, T1, NOW21, H21)} COMMIT;`);
  check("q. control (active): 0 rows from both statements", out2.length === 0, out2);
  check("q. control: request still active, no block, no event", (await statusOf(id2)) === "active" && (await count("true", "cleaning_slot_blocks")) === 0 && (await eventCount()) === ev0);
}

async function scenarioO(): Promise<void> {
  const idsOf = (r: PsqlResult) => rowsOfOut(r.out);
  const reqRow = (id: number) => one(`SELECT status, coalesce(assigned_cleaner_id::text, '<null>') FROM cleaning_requests WHERE id = ${id};`);

  // 1. Double activate
  await reset();
  let id = await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  let [ra, rb] = await race(
    `BEGIN; ${activateSql(K1, id, NOW21)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${activateSql(K2, id, NOW21)} COMMIT;`
  );
  check("o1. double activate: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("o1. A printed one id, B none", idsOf(ra).length === 1 && Number(idsOf(ra)[0][0]) === id && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
  check("o1. final active, assigned 1", (await reqRow(id)) === `active|${K1}`);
  check(
    "o1. exactly one booked-to-active event",
    (await eventCount()) === 1 && (await count(`from_status = 'booked' AND to_status = 'active' AND actor_id = ${K1}`, "cleaning_request_events")) === 1
  );

  // 2. Activate vs boarder cancel (activate first)
  await reset();
  id = Number((await book(S1, T1, NOW21, H21))[0][0]);
  [ra, rb] = await race(
    `BEGIN; ${activateSql(K1, id, NOW21)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${cancelSql(S2, id, NOW21)} COMMIT;`
  );
  check("o2. activate first: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("o2. activate first: final active, cancel printed none", (await reqRow(id)) === `active|${K1}` && idsOf(ra).length === 1 && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
  check("o2. activate first: one new event", (await eventCount()) === 2);

  // 2. Activate vs boarder cancel (cancel first)
  await reset();
  id = Number((await book(S1, T1, NOW21, H21))[0][0]);
  [ra, rb] = await race(
    `BEGIN; ${cancelSql(S2, id, NOW21)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${activateSql(K1, id, NOW21)} COMMIT;`
  );
  check("o2. cancel first: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check(
    "o2. cancel first: final cancelled_by_boarder, activate printed none",
    (await reqRow(id)) === "cancelled_by_boarder|<null>" && idsOf(ra).length === 1 && idsOf(rb).length === 0,
    { a: ra.out, b: rb.out }
  );
  check("o2. cancel first: one new event", (await eventCount()) === 2);

  // 3. Deny vs activate
  await reset();
  id = Number((await book(S1, T1, NOW21, H21))[0][0]);
  [ra, rb] = await race(
    `BEGIN; ${denySql(K1, id, "x", NOW21)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${activateSql(K2, id, NOW21)} COMMIT;`
  );
  check("o3. deny vs activate: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check(
    "o3. final denied_by_cleaner, assigned NULL, activate printed none",
    (await reqRow(id)) === "denied_by_cleaner|<null>" && idsOf(ra).length === 1 && idsOf(rb).length === 0,
    { a: ra.out, b: rb.out }
  );
  check("o3. one new event", (await eventCount()) === 2);

  // 4. Done vs expiry sweep (done first)
  const justBefore = new Date("2026-12-21T11:59:59.000Z");
  await reset();
  id = await seedReq({ room: "B-223", student: S1, slot: T1, status: "active", extra: activeExtra(K1, T1) });
  [ra, rb] = await race(
    `BEGIN; ${doneSql(K2, id, justBefore)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${sweepSql(END21)} COMMIT;`
  );
  check("o4. done first: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check(
    "o4. done first: final pending_approval, sweep printed none",
    (await statusOf(id)) === "pending_approval" && idsOf(ra).length === 1 && idsOf(rb).length === 0,
    { a: ra.out, b: rb.out }
  );
  check("o4. done first: exactly one event", (await eventCount()) === 1);

  // 4. Done vs expiry sweep (sweep first)
  await reset();
  id = await seedReq({ room: "B-223", student: S1, slot: T1, status: "active", extra: activeExtra(K1, T1) });
  [ra, rb] = await race(
    `BEGIN; ${sweepSql(END21)} SELECT pg_sleep(1.5); COMMIT;`,
    `BEGIN; ${doneSql(K2, id, justBefore)} COMMIT;`
  );
  check("o4. sweep first: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check(
    "o4. sweep first: final expired, done printed none",
    (await statusOf(id)) === "expired" && idsOf(ra).length === 1 && idsOf(rb).length === 0,
    { a: ra.out, b: rb.out }
  );
  check("o4. sweep first: exactly one event", (await eventCount()) === 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 4 scenarios
// ─────────────────────────────────────────────────────────────────────────────
const DENY_REASON = "Door locked, O'Brien's note";
const SMC_NOTE = "Room not cleaned, said O'Brien";
const APPROVE_AT = new Date("2026-12-23T06:00:00.000Z");
const jan11 = (d: string) => R.istInstant(d, 660);

async function scenarioR(): Promise<void> {
  // Booking: roommate + active cleaners, never the booker, the inactive S4 or K3.
  await reset();
  const id1 = Number((await book(S1, T1))[0][0]);
  check(
    "r. booking: S2 booking_created + K1, K2 booking_created",
    (await noteList(`request_id = ${id1}`)) === "cleaner:1:booking_created,cleaner:2:booking_created,student:2:booking_created",
    await noteList("true")
  );
  check("r. booking: 3 rows in total", (await notes()) === 3);
  check(
    "r. booking: no row for S1, S4 or K3",
    (await notes(`student_id IN (${S1}, ${S4}) OR cleaner_id = ${K3}`)) === 0
  );

  // Boarder cancel: roommate_cancelled for S1 only, boarder_cancelled for cleaners.
  check("r. S2 cancels: 1 row", (await q(cancelSql(S2, id1))).length === 1);
  check(
    "r. cancel: S1 roommate_cancelled + K1, K2 boarder_cancelled",
    (await noteList(`request_id = ${id1} AND kind IN ('roommate_cancelled', 'boarder_cancelled')`)) ===
      "cleaner:1:boarder_cancelled,cleaner:2:boarder_cancelled,student:1:roommate_cancelled",
    await noteList(`request_id = ${id1}`)
  );
  check("r. cancel: 3 new rows (6 in total)", (await notes()) === 6);

  // Activate notifies nobody; done notifies both occupants.
  const id2 = Number((await book(S1, T2))[0][0]);
  const n0 = await notes();
  check("r. K1 activates T2: 1 row", (await q(activateSql(K1, id2, NOW21))).length === 1);
  check("r. activate: no new notifications", (await notes()) === n0);
  check("r. K2 marks done: 1 row", (await q(doneSql(K2, id2, plusMin(NOW21, 30)))).length === 1);
  check(
    "r. done: marked_done for S1 and S2 only",
    (await noteList(`request_id = ${id2} AND kind = 'marked_done'`)) === "student:1:marked_done,student:2:marked_done" &&
      (await notes()) === n0 + 2,
    await noteList(`request_id = ${id2}`)
  );

  // Deny: both occupants, with the exact reason as detail.
  await reset();
  const id3 = Number((await book(S1, T1))[0][0]);
  check("r. K1 denies with a quoted reason: 1 row", (await q(denySql(K1, id3, DENY_REASON, NOW21))).length === 1);
  const denied = await q(`SELECT student_id, detail FROM notifications WHERE kind = 'denied' ORDER BY student_id;`);
  check(
    "r. deny: 2 denied rows (S1, S2) with the exact reason",
    denied.length === 2 &&
      denied[0][0] === String(S1) &&
      denied[1][0] === String(S2) &&
      denied.every((r) => r.slice(1).join("|") === DENY_REASON),
    denied
  );
  check("r. deny: no cleaner rows", (await notes(`request_id = ${id3} AND recipient_type = 'cleaner' AND kind <> 'booking_created'`)) === 0);

  // Sweep: expired for the occupants; an empty room gets nothing and no error.
  const t3 = await seedReq({ room: "B-225", student: S5, slot: T3, status: "booked" });
  const t4 = await seedReq({ room: "D-101", student: S1, slot: T4, status: "booked" });
  const n1 = await notes();
  const swept = await q(sweepSql(END21));
  check("r. sweep at END21: 2 rows", swept.length === 2, swept);
  check("r. sweep: B-225 gets 1 expired row (S5)", (await noteList(`request_id = ${t3}`)) === "student:5:expired", await noteList(`request_id = ${t3}`));
  check("r. sweep: D-101 gets 0 rows", (await notes(`request_id = ${t4}`)) === 0);
  check("r. sweep: 1 new row in total", (await notes()) === n1 + 1);

  // Room change: S2 is no longer an occupant of B-223.
  await q(`UPDATE students SET block = 'C', room_number = '101' WHERE id = ${S2};`);
  const id5 = Number((await book(S1, T5))[0][0]);
  check(
    "r. after S2 moves out: S1 books T5, only cleaner rows",
    (await noteList(`request_id = ${id5}`)) === "cleaner:1:booking_created,cleaner:2:booking_created",
    await noteList(`request_id = ${id5}`)
  );
  check("r. no booking_created for S2", (await notes(`student_id = ${S2} AND request_id = ${id5}`)) === 0);

  // Refused transitions notify nobody.
  await seedReq({
    room: "C-223",
    student: S3,
    slot: slot21(800),
    status: "completed",
    extra: {
      ...pendingExtra(K1, NOW21),
      approved_at: ts(plusMin(NOW21, 20)),
      approved_by_student_id: String(S3),
      ended_at: ts(plusMin(NOW21, 20)),
    },
  });
  const base = await sideEffects();
  const refused = async (name: string, rows: string[][]) => {
    check(`r. refused ${name}: 0 rows`, rows.length === 0, rows);
    check(`r. refused ${name}: no event, notification or audit row`, (await sideEffects()) === base);
  };
  await refused("cancel after slot start", await q(cancelSql(S1, id5, plusMin(T5, 1))));
  await refused("deny by inactive K3", await q(denySql(K3, id5, null, NOW21)));
  await refused("done on a booked request", await q(doneSql(K1, id5, NOW21)));
  await refused("cooldown-refused booking (C-223)", await book(S3, slot21(820), NOW21, H21));
  check("r. T5 still booked", (await statusOf(id5)) === "booked");
}

async function scenarioS(): Promise<void> {
  const reqRow = (id: number) =>
    one(
      `SELECT status, coalesce(approved_by_student_id::text, '<null>'), coalesce(approved_by_smc_id::text, '<null>'), coalesce(to_char(approved_at, ${TS_FMT}), '<null>'), to_char(done_at, ${TS_FMT}) FROM cleaning_requests WHERE id = ${id};`
    );

  // Booked and active requests of B-223 refuse approval by status alone.
  await reset();
  const idb = Number((await book(S1, T1, NOW21, H21))[0][0]);
  let base = await sideEffects();
  check("s. approve a booked request: 0 rows", (await q(approveSql(S1, idb, APPROVE_AT))).length === 0);
  check("s. booked: still booked, no side effects", (await statusOf(idb)) === "booked" && (await sideEffects()) === base);
  check("s. control: K1 activates", (await q(activateSql(K1, idb, NOW21))).length === 1);
  base = await sideEffects();
  check("s. approve an active request: 0 rows", (await q(approveSql(S1, idb, APPROVE_AT))).length === 0);
  check("s. active: still active, no side effects", (await statusOf(idb)) === "active" && (await sideEffects()) === base);

  // Pending request of B-223, plus non-pending fixtures.
  await reset();
  const id = await pendingFor(S1, T1);
  const doneIso = iso(plusMin(NOW21, 30));
  const other = await seedReq({ room: "C-223", student: S3, slot: T2, status: "pending_approval", extra: pendingExtra(K1, NOW21) });
  const completed = await seedReq({
    room: "B-223",
    student: S1,
    slot: T3,
    status: "completed",
    extra: {
      ...pendingExtra(K1, NOW21),
      approved_at: ts(plusMin(NOW21, 20)),
      approved_by_student_id: String(S1),
      ended_at: ts(plusMin(NOW21, 20)),
    },
  });
  const cancelled = await seedReq({
    room: "B-223",
    student: S1,
    slot: T4,
    status: "cancelled_by_smc",
    extra: { ...pendingExtra(K1, NOW21), smc_note: "'disputed'", ended_at: ts(plusMin(NOW21, 20)) },
  });
  const expired = await seedReq({ room: "B-223", student: S1, slot: T5, status: "expired", extra: { ended_at: ts(END21) } });

  base = await sideEffects();
  const refuse = async (name: string, sid: number, rid: number, status: string) => {
    const rows = await q(approveSql(sid, rid, APPROVE_AT));
    check(`s. ${name}: 0 rows`, rows.length === 0, rows);
    check(`s. ${name}: status still ${status}, no side effects`, (await statusOf(rid)) === status && (await sideEffects()) === base);
  };
  await refuse("S3 (other room) approves", S3, id, "pending_approval");
  await refuse("S4 (inactive) approves", S4, id, "pending_approval");
  const r999 = await q(approveSql(S1, 999, APPROVE_AT));
  check("s. unknown id 999: 0 rows, no side effects", r999.length === 0 && (await sideEffects()) === base, r999);
  check("s. unknown id 999: B-223 request still pending", (await statusOf(id)) === "pending_approval");
  await refuse("S1 approves C-223's pending request", S1, other, "pending_approval");
  await q(`UPDATE students SET block = 'C', room_number = '101' WHERE id = ${S2};`);
  await refuse("former occupant S2 (moved to C-101)", S2, id, "pending_approval");
  await q(`UPDATE students SET block = 'b', room_number = ' 223 ' WHERE id = ${S2};`);
  await refuse("S1 approves a completed request", S1, completed, "completed");
  await refuse("S1 approves a cancelled_by_smc request", S1, cancelled, "cancelled_by_smc");
  await refuse("S1 approves an expired request", S1, expired, "expired");

  // S2 (not the booker) approves.
  const ap = await q(approveSql(S2, id, APPROVE_AT));
  check("s. S2 approves: 1 row", ap.length === 1 && Number(ap[0][0]) === id, ap);
  check(
    "s. completed, approved_by_student_id 2, smc NULL, approved_at = instant, done_at unchanged",
    (await reqRow(id)) === ["completed", String(S2), "<null>", iso(APPROVE_AT), doneIso].join("|"),
    await reqRow(id)
  );
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id, coalesce(ip_address, '<null>'), coalesce(user_agent, '<null>'), to_char(created_at, ${TS_FMT}) FROM cleaning_request_events WHERE request_id = ${id} AND to_status = 'completed';`
  );
  check(
    "s. one event: pending_approval to completed, boarder, actor 2, ip, ua",
    ev.length === 1 &&
      ev[0].join("|") === ["pending_approval", "completed", "boarder", String(S2), "203.0.113.7", "Mozilla/5.0 test", iso(APPROVE_AT)].join("|"),
    ev
  );
  check(
    "s. notifications: S1 completed, K1 and K2 approved (none for S2)",
    (await noteList(`request_id = ${id} AND kind IN ('completed', 'approved')`)) === "cleaner:1:approved,cleaner:2:approved,student:1:completed",
    await noteList(`request_id = ${id}`)
  );
  const [evC, nC, aC] = base.split("|").map(Number);
  check("s. approval side effects: +1 event, +3 notifications, +0 audit", (await sideEffects()) === `${evC + 1}|${nC + 3}|${aC}`);

  base = await sideEffects();
  check("s. S1 approves again: 0 rows", (await q(approveSql(S1, id, APPROVE_AT))).length === 0);
  check("s. approve again: no side effects", (await sideEffects()) === base);

  // Cooldown counts from the IST Done date (21 Dec), so eligible from 4 Jan.
  check(
    "s. cooldown: 3 Jan refused",
    (await book(S1, jan11("2027-01-03"), new Date("2027-01-02T04:00:00.000Z"), new Date("2027-01-04T18:30:00.000Z"))).length === 0
  );
  check(
    "s. cooldown: 4 Jan booked (the 23 Dec approval did not move it)",
    (await book(S1, jan11("2027-01-04"), new Date("2027-01-03T04:00:00.000Z"), new Date("2027-01-05T18:30:00.000Z"))).length === 1
  );

  // Null ip and ua.
  await reset();
  const idn = await pendingFor(S1, T1);
  check("s. approve with null ip and ua: 1 row", (await q(approveSql(S2, idn, APPROVE_AT, null, null))).length === 1);
  check(
    "s. null ip and ua stored as NULL",
    (await count(`request_id = ${idn} AND to_status = 'completed' AND ip_address IS NULL AND user_agent IS NULL`, "cleaning_request_events")) === 1
  );
}

async function scenarioT(): Promise<void> {
  const smcRow = (id: number) =>
    one(
      `SELECT status, coalesce(approved_by_smc_id::text, '<null>'), coalesce(approved_by_student_id::text, '<null>'), coalesce(smc_note, '<null>'), (ended_at IS NOT NULL)::text FROM cleaning_requests WHERE id = ${id};`
    );
  const auditRows = () => q(`SELECT actor_type, actor_id, action, target_type, target_id, details FROM audit_log ORDER BY id;`);
  const SMC_AT = new Date("2026-12-22T06:00:00.000Z");

  // Cleaned.
  await reset();
  const id = await pendingFor(S1, T1);
  let base = await sideEffects();
  check("t. inactive M2 Cleaned: 0 rows", (await q(smcSql(M2, id, "cleaned", null, SMC_AT))).length === 0);
  check("t. inactive M2: still pending, no side effects", (await statusOf(id)) === "pending_approval" && (await sideEffects()) === base);

  const r1 = await q(smcSql(M1, id, "cleaned", null, SMC_AT));
  check("t. M1 Cleaned: 1 row", r1.length === 1 && Number(r1[0][0]) === id, r1);
  check("t. Cleaned: completed, approved_by_smc_id 1, student NULL", (await smcRow(id)) === `completed|${M1}|<null>|<null>|false`, await smcRow(id));
  const ev = await q(
    `SELECT from_status, to_status, actor_type, actor_id, coalesce(reason, '<null>') FROM cleaning_request_events WHERE request_id = ${id} AND to_status = 'completed';`
  );
  check("t. Cleaned event: smc, actor 1, reason NULL", ev.length === 1 && ev[0].join("|") === `pending_approval|completed|smc|${M1}|<null>`, ev);
  let au = await auditRows();
  let details: Record<string, unknown> = {};
  try {
    details = au.length === 1 ? JSON.parse(au[0].slice(5).join("|")) : {};
  } catch {
    details = {};
  }
  check(
    "t. Cleaned: exactly 1 audit row (smc, smc:M1, cleaning_smc_cleaned, cleaning_request, id)",
    au.length === 1 && au[0].slice(0, 5).join("|") === `smc|smc:M1|cleaning_smc_cleaned|cleaning_request|${id}`,
    au
  );
  check("t. Cleaned audit details: roomKey B-223, decision cleaned", details.roomKey === "B-223" && details.decision === "cleaned", details);
  check(
    "t. Cleaned notifications: smc_completed for S1, S2, K1, K2",
    (await noteList(`request_id = ${id} AND kind = 'smc_completed'`)) ===
      "cleaner:1:smc_completed,cleaner:2:smc_completed,student:1:smc_completed,student:2:smc_completed",
    await noteList(`request_id = ${id}`)
  );
  const [e0, n0, a0] = base.split("|").map(Number);
  check("t. Cleaned side effects: +1 event, +4 notifications, +1 audit", (await sideEffects()) === `${e0 + 1}|${n0 + 4}|${a0 + 1}`);

  base = await sideEffects();
  check("t. M1 Cleaned again: 0 rows", (await q(smcSql(M1, id, "cleaned", null, SMC_AT))).length === 0);
  check("t. Cleaned again: audit count still 1, no side effects", (await auditCount()) === 1 && (await sideEffects()) === base);
  check(
    "t. after Cleaned: booking before the eligible date (3 Jan) refused",
    (await book(S1, jan11("2027-01-03"), new Date("2027-01-02T04:00:00.000Z"), new Date("2027-01-04T18:30:00.000Z"))).length === 0
  );

  // Cancel cleaning.
  await reset();
  const idc = await pendingFor(S1, T1);
  base = await sideEffects();
  const rc = await q(smcSql(M1, idc, "cancel", SMC_NOTE, SMC_AT));
  check("t. M1 Cancel cleaning: 1 row", rc.length === 1 && Number(rc[0][0]) === idc, rc);
  check(
    "t. Cancel: cancelled_by_smc, smc_note, ended_at set",
    (await smcRow(idc)) === `cancelled_by_smc|<null>|<null>|${SMC_NOTE}|true`,
    await smcRow(idc)
  );
  check(
    "t. Cancel event reason is the note",
    (await one(`SELECT reason FROM cleaning_request_events WHERE request_id = ${idc} AND to_status = 'cancelled_by_smc' AND actor_type = 'smc' AND actor_id = ${M1};`)) === SMC_NOTE
  );
  au = await auditRows();
  try {
    details = au.length === 1 ? JSON.parse(au[0].slice(5).join("|")) : {};
  } catch {
    details = {};
  }
  check(
    "t. Cancel: exactly 1 audit row (cleaning_smc_cancelled) with the note in details",
    au.length === 1 &&
      au[0].slice(0, 5).join("|") === `smc|smc:M1|cleaning_smc_cancelled|cleaning_request|${idc}` &&
      details.note === SMC_NOTE &&
      details.decision === "cancel" &&
      details.roomKey === "B-223",
    au
  );
  const sc = await q(`SELECT recipient_type, student_id, detail FROM notifications WHERE request_id = ${idc} AND kind = 'smc_cancelled' ORDER BY student_id;`);
  check(
    "t. Cancel notifications: smc_cancelled for S1 and S2 with the note",
    sc.length === 2 &&
      sc[0].slice(0, 2).join("|") === `student|${S1}` &&
      sc[1].slice(0, 2).join("|") === `student|${S2}` &&
      sc.every((r) => r.slice(2).join("|") === SMC_NOTE),
    sc
  );
  const [e1, n1, a1] = base.split("|").map(Number);
  check("t. Cancel side effects: +1 event, +2 notifications (no cleaner rows), +1 audit", (await sideEffects()) === `${e1 + 1}|${n1 + 2}|${a1 + 1}`);
  check("t. no cooldown after Cancel: S1 books T5 21 Dec", (await book(S1, T5, NOW21, H21)).length === 1);

  // SMC on booked, active and completed requests.
  await reset();
  const ido = Number((await book(S1, T1, NOW21, H21))[0][0]);
  const smcRefused = async (name: string, status: string) => {
    const b = await sideEffects();
    const rows = [...(await q(smcSql(M1, ido, "cleaned", null, SMC_AT))), ...(await q(smcSql(M1, ido, "cancel", "x", SMC_AT)))];
    check(`t. SMC on a ${name} request: 0 rows`, rows.length === 0, rows);
    check(`t. SMC on a ${name} request: still ${status}, no side effects`, (await statusOf(ido)) === status && (await sideEffects()) === b);
  };
  await smcRefused("booked", "booked");
  await q(activateSql(K1, ido, NOW21));
  await smcRefused("active", "active");
  await q(doneSql(K2, ido, plusMin(NOW21, 30)));
  check("t. control: S2 approves", (await q(approveSql(S2, ido, APPROVE_AT))).length === 1);
  await smcRefused("completed", "completed");
}

async function scenarioV(): Promise<void> {
  const unreadOf = (who: string) => notes(`${who} AND read_at IS NULL`);
  const readState = async () => (await q(`SELECT id, (read_at IS NOT NULL)::text FROM notifications ORDER BY id;`)).map((r) => r.join(":"));
  const READ_AT = new Date("2026-12-21T06:00:00.000Z");

  await reset();
  const id1 = Number((await book(S1, T1))[0][0]); // S2, K1, K2
  await q(cancelSql(S2, id1)); // S1, K1, K2
  const upTo = Number(await one(`SELECT max(id) FROM notifications;`));
  const s1Ids = (await q(`SELECT id FROM notifications WHERE student_id = ${S1} ORDER BY id;`)).map((r) => r[0]).join(",");
  const marked = (await q(readSql("student", S1, upTo, READ_AT))).map((r) => r[0]).sort((a, b) => Number(a) - Number(b)).join(",");
  check("v. S1 marks read: returns exactly S1's ids", marked === s1Ids && s1Ids !== "", { marked, s1Ids });
  check("v. S1's rows have read_at", (await unreadOf(`student_id = ${S1}`)) === 0);
  check(
    "v. S2, K1, K2 stay unread",
    (await unreadOf(`student_id = ${S2}`)) === 1 && (await unreadOf(`cleaner_id = ${K1}`)) === 2 && (await unreadOf(`cleaner_id = ${K2}`)) === 2
  );

  // A newer notification for S1 (id above upTo) stays unread.
  await book(S2, T2); // booking_created for S1
  const newer = Number(await one(`SELECT max(id) FROM notifications WHERE student_id = ${S1};`));
  check("v. new S1 notification has an id above upTo", newer > upTo);
  check("v. S1 re-runs with the old upTo: 0 rows", (await q(readSql("student", S1, upTo, READ_AT))).length === 0);
  check("v. new S1 notification still unread", (await unreadOf(`id = ${newer}`)) === 1);

  // K1 marks read: only K1's rows change.
  const before = await readState();
  const max = Number(await one(`SELECT max(id) FROM notifications;`));
  const k1Ids = (await q(`SELECT id FROM notifications WHERE cleaner_id = ${K1} ORDER BY id;`)).map((r) => r[0]);
  const markedK1 = (await q(readSql("cleaner", K1, max, READ_AT))).map((r) => r[0]).sort((a, b) => Number(a) - Number(b));
  const after = await readState();
  const changed = after.filter((s, i) => s !== before[i]).map((s) => s.split(":")[0]);
  check("v. K1 marks read: returns K1's ids", markedK1.join(",") === k1Ids.join(",") && k1Ids.length === 3, { markedK1, k1Ids });
  check("v. K1: only K1's rows changed", changed.join(",") === k1Ids.join(","), { changed, k1Ids });
  check("v. K2 still all unread", (await unreadOf(`cleaner_id = ${K2}`)) === 3);

  // upTo below every id of the recipient, and a recipient with no rows.
  const minK2 = Number(await one(`SELECT min(id) FROM notifications WHERE cleaner_id = ${K2};`));
  check("v. K2's first id is above 1 (so upTo below it is valid)", minK2 > 1, minK2);
  if (minK2 > 1) {
    check("v. K2 with upTo below every id: 0 rows", (await q(readSql("cleaner", K2, minK2 - 1, READ_AT))).length === 0);
    check("v. K2 still all unread after it", (await unreadOf(`cleaner_id = ${K2}`)) === 3);
  }
  const b = await readState();
  check("v. S3 (no rows) marks read: 0 rows", (await q(readSql("student", S3, max, READ_AT))).length === 0);
  check("v. K3 (no rows) marks read: 0 rows", (await q(readSql("cleaner", K3, max, READ_AT))).length === 0);
  check("v. nothing changed", (await readState()).join(",") === b.join(","));
}

async function scenarioU(): Promise<void> {
  const idsOf = (r: PsqlResult) => rowsOfOut(r.out);
  const held = (stmt: string) => `BEGIN; ${stmt} SELECT pg_sleep(1.5); COMMIT;`;
  const plain = (stmt: string) => `BEGIN; ${stmt} COMMIT;`;
  const SMC_AT = new Date("2026-12-22T06:00:00.000Z");
  const approvalRow = (id: number) =>
    one(
      `SELECT status, coalesce(approved_by_student_id::text, '<null>'), coalesce(approved_by_smc_id::text, '<null>') FROM cleaning_requests WHERE id = ${id};`
    );
  const nonPendingEvents = (id: number) => count(`request_id = ${id} AND from_status = 'pending_approval'`, "cleaning_request_events");

  // 1. Two roommates approve at once.
  await reset();
  let id = await pendingFor(S1, T1);
  let [ra, rb] = await race(held(approveSql(S1, id, APPROVE_AT)), plain(approveSql(S2, id, APPROVE_AT)));
  check("u1. double approval: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("u1. A printed one id, B none", idsOf(ra).length === 1 && Number(idsOf(ra)[0][0]) === id && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
  check("u1. final completed by S1", (await approvalRow(id)) === `completed|${S1}|<null>`, await approvalRow(id));
  check("u1. exactly one completed event", (await nonPendingEvents(id)) === 1);
  check(
    "u1. notifications: 1 completed (S2), 2 approved (K1, K2), no approval row for S1",
    (await noteList(`request_id = ${id} AND kind IN ('completed', 'approved')`)) === "cleaner:1:approved,cleaner:2:approved,student:2:completed" &&
      (await notes(`request_id = ${id} AND student_id = ${S1} AND kind IN ('completed', 'approved')`)) === 0,
    await noteList(`request_id = ${id}`)
  );

  // 2. SMC Cleaned vs boarder approve, both orders.
  for (const smcFirst of [true, false]) {
    const tag = smcFirst ? "u2. SMC first" : "u2. approve first";
    await reset();
    id = await pendingFor(S1, T1);
    const ev0 = await eventCount();
    const smc = smcSql(M1, id, "cleaned", null, SMC_AT);
    const appr = approveSql(S2, id, APPROVE_AT);
    [ra, rb] = smcFirst ? await race(held(smc), plain(appr)) : await race(held(appr), plain(smc));
    check(`${tag}: both exit 0`, ra.code === 0 && rb.code === 0, { ra, rb });
    check(`${tag}: A printed one id, B none`, idsOf(ra).length === 1 && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
    check(`${tag}: exactly one new event`, (await eventCount()) === ev0 + 1 && (await nonPendingEvents(id)) === 1);
    if (smcFirst) {
      check(`${tag}: approved_by_smc_id 1, student NULL`, (await approvalRow(id)) === `completed|<null>|${M1}`, await approvalRow(id));
      check(`${tag}: 1 audit row`, (await auditCount()) === 1);
      check(
        `${tag}: only smc_completed notifications (4)`,
        (await notes(`request_id = ${id} AND kind = 'smc_completed'`)) === 4 &&
          (await notes(`request_id = ${id} AND kind IN ('completed', 'approved')`)) === 0
      );
    } else {
      check(`${tag}: completed by S2`, (await approvalRow(id)) === `completed|${S2}|<null>`, await approvalRow(id));
      check(`${tag}: 0 audit rows`, (await auditCount()) === 0);
      check(
        `${tag}: only completed and approved notifications`,
        (await noteList(`request_id = ${id} AND kind IN ('completed', 'approved', 'smc_completed')`)) ===
          "cleaner:1:approved,cleaner:2:approved,student:1:completed"
      );
    }
  }

  // 3. SMC Cancel cleaning vs boarder approve, both orders.
  for (const smcFirst of [true, false]) {
    const tag = smcFirst ? "u3. cancel first" : "u3. approve first";
    await reset();
    id = await pendingFor(S1, T1);
    const ev0 = await eventCount();
    const cancel = smcSql(M1, id, "cancel", "Disputed", SMC_AT);
    const appr = approveSql(S2, id, APPROVE_AT);
    [ra, rb] = smcFirst ? await race(held(cancel), plain(appr)) : await race(held(appr), plain(cancel));
    check(`${tag}: both exit 0`, ra.code === 0 && rb.code === 0, { ra, rb });
    check(`${tag}: A printed one id, B none`, idsOf(ra).length === 1 && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
    check(`${tag}: exactly one new event`, (await eventCount()) === ev0 + 1 && (await nonPendingEvents(id)) === 1);
    const st = await statusOf(id);
    if (st === "cancelled_by_smc") {
      check(`${tag}: cancel won as expected`, smcFirst);
      check(`${tag}: 1 audit row`, (await auditCount()) === 1);
      check(
        `${tag}: 2 smc_cancelled rows, no completed or approved`,
        (await noteList(`request_id = ${id} AND kind IN ('smc_cancelled', 'completed', 'approved')`)) === "student:1:smc_cancelled,student:2:smc_cancelled"
      );
    } else {
      check(`${tag}: approve won as expected`, !smcFirst && st === "completed", st);
      check(`${tag}: completed by S2`, (await approvalRow(id)) === `completed|${S2}|<null>`, await approvalRow(id));
      check(`${tag}: 0 audit rows`, (await auditCount()) === 0);
      check(`${tag}: no smc_cancelled rows`, (await notes(`request_id = ${id} AND kind = 'smc_cancelled'`)) === 0);
    }
  }

  // 4. Double SMC Cleaned by M1 in two sessions.
  await reset();
  id = await pendingFor(S1, T1);
  [ra, rb] = await race(held(smcSql(M1, id, "cleaned", null, SMC_AT)), plain(smcSql(M1, id, "cleaned", null, SMC_AT)));
  check("u4. double SMC Cleaned: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("u4. one id in total", idsOf(ra).length + idsOf(rb).length === 1 && idsOf(ra).length === 1, { a: ra.out, b: rb.out });
  check("u4. exactly 1 audit row", (await auditCount()) === 1);
  check("u4. exactly 4 smc_completed rows", (await notes(`request_id = ${id} AND kind = 'smc_completed'`)) === 4);
  check("u4. exactly one completed event", (await nonPendingEvents(id)) === 1);

  // 5. Double sweep.
  await reset();
  const t3 = await seedReq({ room: "B-225", student: S5, slot: T3, status: "booked" });
  const t4 = await seedReq({ room: "B-223", student: S1, slot: T4, status: "booked" });
  [ra, rb] = await race(held(sweepSql(END21)), plain(sweepSql(END21)));
  check("u5. double sweep: both exit 0", ra.code === 0 && rb.code === 0, { ra, rb });
  check("u5. A expired 2, B none", idsOf(ra).length === 2 && idsOf(rb).length === 0, { a: ra.out, b: rb.out });
  check(
    "u5. one expired event per request",
    (await count(`request_id = ${t3} AND to_status = 'expired'`, "cleaning_request_events")) === 1 &&
      (await count(`request_id = ${t4} AND to_status = 'expired'`, "cleaning_request_events")) === 1 &&
      (await eventCount()) === 2
  );
  check("u5. exactly 1 expired row for S5", (await noteList(`kind = 'expired' AND request_id = ${t3}`)) === "student:5:expired");
  check(
    "u5. exactly 2 expired rows for B-223 (S1, S2)",
    (await noteList(`kind = 'expired' AND request_id = ${t4}`)) === `student:${S1}:expired,student:${S2}:expired`
  );
  check("u5. 3 notifications in total", (await notes()) === 3);

  // 6. Roommate booking race (different slots, same room).
  await reset();
  [ra, rb] = await race(held(lockSql(T1) + " " + bookSql(S1, T1)), plain(lockSql(T2) + " " + bookSql(S2, T2)));
  const bErr = pgErrFromStderr(rb.err);
  check("u6. A exits 0 with one booking", ra.code === 0 && idsOf(ra).length === 1, ra);
  check(
    "u6. B lost: 23505 on cleaning_requests_room_open_uq, or no row",
    (rb.code !== 0 && bErr.code === "23505" && bErr.constraint === "cleaning_requests_room_open_uq") || (rb.code === 0 && idsOf(rb).length === 0),
    { code: rb.code, bErr, out: rb.out }
  );
  check("u6. exactly one booking", (await count("true")) === 1 && (await eventCount()) === 1);
  const winner = Number(await one(`SELECT booked_by_student_id FROM cleaning_requests;`));
  const loser = winner === S1 ? S2 : S1;
  check(
    "u6. notifications: 1 booking_created for the loser roommate, 2 cleaner rows",
    (await noteList("true")) === `cleaner:1:booking_created,cleaner:2:booking_created,student:${loser}:booking_created` && winner === S1,
    await noteList("true")
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 5 scenarios (Plan 5.3): admin schedule upsert, bookings and audit filters
// ─────────────────────────────────────────────────────────────────────────────
type Schedule = { firstSlotMinute: number; dayEndMinute: number; workingDaysMask: number; horizonDays: number };
const sched = (firstSlotMinute: number, dayEndMinute: number, workingDaysMask: number, horizonDays: number): Schedule => ({
  firstSlotMinute,
  dayEndMinute,
  workingDaysMask,
  horizonDays,
});
const upsertSql = (adminId: number, schedule: Schedule, now: Date) =>
  toPsql(A.buildScheduleUpsertSql({ adminId, schedule, now })) + ";";
const settingsRow = () =>
  one(
    "SELECT first_slot_minute||','||day_end_minute||','||working_days_mask||','||horizon_days||','||coalesce(updated_by,'') FROM cleaning_settings;"
  );

async function scenarioW(): Promise<void> {
  await reset();
  await q(`TRUNCATE cleaning_settings, admins RESTART IDENTITY;
INSERT INTO admins (id, username, password_hash, is_super_admin, is_active) VALUES
  (1, 'root', 'x', true, true),
  (2, 'old', 'x', false, false);`);

  // Existing requests: booked, active and completed, in different rooms and slots.
  await seedReq({ room: "B-223", student: S1, slot: T1, status: "booked" });
  await seedReq({ room: "C-223", student: S3, slot: T2, status: "active", extra: activeExtra(K1, T2) });
  await seedReq({
    room: "B-225",
    student: S5,
    slot: T3,
    status: "completed",
    extra: {
      ...pendingExtra(K1, T3),
      approved_at: ts(plusMin(T3, 30)),
      approved_by_student_id: String(S5),
      ended_at: ts(plusMin(T3, 30)),
    },
  });
  const snapshotSql = `SELECT id, status, to_char(slot_start, ${TS_FMT}), to_char(slot_end, ${TS_FMT}), to_char(expires_at, ${TS_FMT}), to_char(updated_at, ${TS_FMT}) FROM cleaning_requests ORDER BY id;`;
  const snapBefore = JSON.stringify(await q(snapshotSql));
  check("w. setup: 3 requests seeded", (await count("true")) === 3);
  const eventsBefore = await eventCount();
  const notesBefore = await notes();
  const settingsCount = () => count("true", "cleaning_settings");
  const auditRow = (id: number) =>
    one(
      `SELECT actor_type, actor_id, action, target_type, target_id, to_char(created_at, ${TS_FMT}) FROM audit_log WHERE id = ${id};`
    );
  const detail = (id: number, path: string) => one(`SELECT ${path} FROM audit_log WHERE id = ${id};`);

  // w1: no row yet; insert.
  check("w1. setup: no cleaning_settings row", (await settingsCount()) === 0);
  const r1 = await q(upsertSql(1, sched(600, 1020, 62, 3), NOW));
  check("w1. insert returns one id '1'", r1.length === 1 && r1[0][0] === "1", r1);
  check("w1. row is 600,1020,62,3,root", (await settingsRow()) === "600,1020,62,3,root", await settingsRow());
  check("w1. exactly 1 settings row", (await settingsCount()) === 1);
  check("w1. exactly 1 audit row", (await auditCount()) === 1);
  check(
    "w1. audit row: admin, root, update_cleaning_schedule, cleaning_settings/1, created_at NOW",
    (await auditRow(1)) === `admin|root|update_cleaning_schedule|cleaning_settings|1|${iso(NOW)}`,
    await auditRow(1)
  );
  check("w1. details before is JSON null", (await detail(1, "json_typeof(details::json->'before')")) === "null", await detail(1, "details"));
  check(
    "w1. details after: workingDaysMask 62 (and the other three)",
    (await detail(1, "details::json->'after'->>'workingDaysMask'")) === "62" &&
      (await detail(
        1,
        "(details::json->'after'->>'firstSlotMinute')||','||(details::json->'after'->>'dayEndMinute')||','||(details::json->'after'->>'horizonDays')"
      )) === "600,1020,3",
    await detail(1, "details")
  );

  // w2: update to the defaults.
  const r2 = await q(upsertSql(1, sched(660, 1050, 127, 2), NOW21));
  check("w2. update returns one id '1'", r2.length === 1 && r2[0][0] === "1", r2);
  check("w2. still exactly 1 settings row", (await settingsCount()) === 1);
  check("w2. row is 660,1050,127,2,root", (await settingsRow()) === "660,1050,127,2,root", await settingsRow());
  check(
    "w2. updated_at = NOW21",
    (await one(`SELECT to_char(updated_at, ${TS_FMT}) FROM cleaning_settings;`)) === iso(NOW21),
    await one(`SELECT to_char(updated_at, ${TS_FMT}) FROM cleaning_settings;`)
  );
  check("w2. exactly 2 audit rows", (await auditCount()) === 2);
  check(
    "w2. second audit row: admin, root, update_cleaning_schedule, cleaning_settings/1, created_at NOW21",
    (await auditRow(2)) === `admin|root|update_cleaning_schedule|cleaning_settings|1|${iso(NOW21)}`,
    await auditRow(2)
  );
  check(
    "w2. before firstSlotMinute 600, after 660",
    (await detail(2, "(details::json->'before'->>'firstSlotMinute')||','||(details::json->'after'->>'firstSlotMinute')")) === "600,660",
    await detail(2, "details")
  );
  check(
    "w2. before is the w1 schedule in full",
    (await detail(
      2,
      "(details::json->'before'->>'dayEndMinute')||','||(details::json->'before'->>'workingDaysMask')||','||(details::json->'before'->>'horizonDays')"
    )) === "1020,62,3",
    await detail(2, "details")
  );

  // w3, w4: inactive and unknown admins change nothing.
  for (const [tag, adminId] of [
    ["w3. inactive admin 2", 2],
    ["w4. unknown admin 99", 99],
  ] as const) {
    const r = await q(upsertSql(adminId, sched(700, 1100, 1, 0), plusMin(NOW21, 5)));
    check(`${tag}: no id returned`, r.length === 0, r);
    check(`${tag}: row unchanged`, (await settingsRow()) === "660,1050,127,2,root", await settingsRow());
    check(
      `${tag}: updated_at still NOW21`,
      (await one(`SELECT to_char(updated_at, ${TS_FMT}) FROM cleaning_settings;`)) === iso(NOW21)
    );
    check(`${tag}: audit count still 2`, (await auditCount()) === 2);
  }

  // w5: existing requests untouched.
  check("w5. request snapshot identical", JSON.stringify(await q(snapshotSql)) === snapBefore);
  check("w5. events and notifications counts unchanged", (await eventCount()) === eventsBefore && (await notes()) === notesBefore, {
    eventsBefore,
    notesBefore,
  });

  // w6: read back through resolveCleaningSchedule.
  const cols = (await q("SELECT first_slot_minute, day_end_minute, working_days_mask, horizon_days FROM cleaning_settings;"))[0].map(Number);
  const resolved = R.resolveCleaningSchedule({
    firstSlotMinute: cols[0],
    dayEndMinute: cols[1],
    workingDaysMask: cols[2],
    horizonDays: cols[3],
  });
  const want = sched(660, 1050, 127, 2);
  check(
    "w6. resolveCleaningSchedule(stored row) deep-equals the w2 input",
    Object.keys(resolved).length === 4 &&
      (Object.keys(want) as (keyof Schedule)[]).every((k) => resolved[k] === want[k]),
    resolved
  );

  // w7: the DB CHECK agrees with the validator.
  const bad = await psql("UPDATE cleaning_settings SET first_slot_minute = 1040;");
  const badErr = pgErrFromStderr(bad.err);
  check(
    "w7. first_slot_minute 1040 (1060 > 1050) fails with 23514 cleaning_settings_window",
    bad.code !== 0 && badErr.code === "23514" && bad.err.includes("cleaning_settings_window"),
    { code: bad.code, badErr, err: bad.err }
  );
  check("w7. row unchanged", (await settingsRow()) === "660,1050,127,2,root", await settingsRow());
}

type BookingFilters = import("../../src/lib/admin-cleaning").AdminBookingFilters;
const f = (partial: Partial<BookingFilters>): BookingFilters => ({ ...AC.EMPTY_BOOKING_FILTERS, ...partial });

/** Ids matched by the admin bookings filter, ascending, comma-joined. */
async function bookingIds(filters: BookingFilters, now: Date): Promise<string> {
  const qb = new QueryBuilder()
    .select({ id: DB.cleaningRequests.id })
    .from(DB.cleaningRequests)
    .where(A.adminBookingWhere(filters, now))
    .orderBy(asc(DB.cleaningRequests.id));
  return (await q(toPsql(qb.getSQL()) + ";")).map((r) => r[0]).join(",");
}

/** Audit actions matched by the admin audit filter, by id, comma-joined. */
async function auditActions(action: string | null): Promise<string> {
  const qb = new QueryBuilder()
    .select({ action: DB.auditLog.action })
    .from(DB.auditLog)
    .where(A.adminAuditWhere(action))
    .orderBy(asc(DB.auditLog.id));
  return (await q(toPsql(qb.getSQL()) + ";")).map((r) => r[0]).join(",");
}

async function scenarioX(): Promise<void> {
  await reset();
  const R3_SLOT = R.istInstant("2026-12-21", 300); // 05:00 IST 21 Dec = 23:30 UTC 20 Dec
  const D20 = R.istInstant("2026-12-20", 660); // 11:00 IST 20 Dec
  if (iso(R3_SLOT) !== "2026-12-20T23:30:00.000Z") throw new Error(`r3 slot is ${iso(R3_SLOT)}`);

  const ids = [
    // r1: completed, assigned K1, done by K2.
    await seedReq({
      room: "B-223",
      student: S1,
      slot: T1,
      status: "completed",
      extra: {
        assigned_cleaner_id: String(K1),
        activated_at: ts(T1),
        done_at: ts(plusMin(T1, 15)),
        done_by_cleaner_id: String(K2),
        approved_at: ts(plusMin(T1, 30)),
        approved_by_student_id: String(S1),
        ended_at: ts(plusMin(T1, 30)),
      },
    }),
    // r2: denied by K2 (recorded only in the event row).
    await seedReq({
      room: "C-223",
      student: S3,
      slot: T2,
      status: "denied_by_cleaner",
      extra: { deny_reason: "'Room locked'", ended_at: ts(NOW21) },
    }),
    // r3: expired, IST 21 Dec but UTC 20 Dec.
    await seedReq({ room: "B-225", student: S5, slot: R3_SLOT, status: "expired", extra: { ended_at: ts(NOW21) } }),
    // r4: booked, 22 Dec (future at NOW21).
    await seedReq({ room: "B-223", student: S1, slot: D22, status: "booked" }),
    // r5: booked, 20 Dec (started at NOW21; the sweep is not run).
    await seedReq({ room: "B-225", student: S5, slot: D20, status: "booked" }),
    // r6: pending_approval, assigned and done by K1.
    await seedReq({ room: "C-223", student: S3, slot: T4, status: "pending_approval", extra: pendingExtra(K1, T4) }),
  ];
  check("x. setup: ids 1 to 6", ids.join(",") === "1,2,3,4,5,6", ids);
  await q(`INSERT INTO cleaning_request_events (request_id, from_status, to_status, actor_type, actor_id, reason, created_at)
VALUES (${ids[1]}, 'booked', 'denied_by_cleaner', 'cleaner', ${K2}, 'Room locked', ${ts(NOW21)});`);

  const x = async (name: string, filters: Partial<BookingFilters>, want: string, now: Date = NOW21) => {
    const got = await bookingIds(f(filters), now);
    check(`${name} gives "${want}"`, got === want, `got "${got}"`);
  };

  await x("x1. no filters", {}, "1,2,3,4,5,6");
  check("x1. no filters: the condition is undefined", A.adminBookingWhere(f({}), NOW21) === undefined);
  await x("x2. from = to = 2026-12-21 (r3 by its IST date)", { from: "2026-12-21", to: "2026-12-21" }, "1,2,3,6");
  await x("x3. from 2026-12-22 only", { from: "2026-12-22" }, "4");
  await x("x4. to 2026-12-20 only (r3 excluded: IST 21 Dec)", { to: "2026-12-20" }, "5");
  await x("x4b. from = to = 2026-12-20", { from: "2026-12-20", to: "2026-12-20" }, "5");
  await x("x5. room B-223", { room: "B-223" }, "1,4");
  await x("x5. room C-223", { room: "C-223" }, "2,6");
  await x("x5. room Z-999", { room: "Z-999" }, "");
  await x("x6. cleaner K2 (done_by and deny event)", { cleanerId: K2 }, "1,2");
  await x("x6. cleaner K1", { cleanerId: K1 }, "1,6");
  await x("x6. cleaner K3", { cleanerId: K3 }, "");
  await x("x7. status completed", { status: "completed" }, "1");
  await x("x7. status booked", { status: "booked" }, "4,5");
  await x("x7. status delayed at NOW21 (r4 in the future)", { status: "delayed" }, "5");
  await x("x7. status expired", { status: "expired" }, "3");
  await x("x7. status cancelled_by_smc", { status: "cancelled_by_smc" }, "");
  await x("x7. status denied_by_cleaner", { status: "denied_by_cleaner" }, "2");
  await x("x7. status pending_approval", { status: "pending_approval" }, "6");
  await x("x8. status delayed at 22 Dec 11:05 IST", { status: "delayed" }, "4,5", R.istInstant("2026-12-22", 665));
  await x("x8. status delayed exactly at r4's slot start", { status: "delayed" }, "4,5", D22);
  await x("x9. room B-223 + status booked", { room: "B-223", status: "booked" }, "4");
  await x("x9. room B-223 + cleaner K2", { room: "B-223", cleanerId: K2 }, "1");
  await x("x9. from/to 2026-12-21 + cleaner K1", { from: "2026-12-21", to: "2026-12-21", cleanerId: K1 }, "1,6");
  check("x. filters wrote nothing", (await count("true")) === 6 && (await eventCount()) === 1);

  // x10: audit filter.
  await q(`INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, details, created_at) VALUES
  ('admin', 'root', 'create_cleaner_user', 'cleaner_user', '1', NULL, ${ts(NOW21)}),
  ('smc', 'M1', 'cleaning_smc_cleaned', 'cleaning_request', '6', NULL, ${ts(NOW21)}),
  ('admin', 'root', 'update_cleaning_schedule', 'cleaning_settings', '1', NULL, ${ts(NOW21)}),
  ('admin', 'root', 'delete_complaint', 'complaint', '9', NULL, ${ts(NOW21)}),
  ('admin', 'root', 'create_smc_user', 'smc_user', '3', NULL, ${ts(NOW21)});`);
  const all = await auditActions(null);
  check(
    "x10. adminAuditWhere(null) returns exactly the 3 cleaning rows",
    all === "create_cleaner_user,cleaning_smc_cleaned,update_cleaning_schedule",
    all
  );
  const one1 = await auditActions("cleaning_smc_cleaned");
  check("x10. adminAuditWhere('cleaning_smc_cleaned') returns 1 row", one1 === "cleaning_smc_cleaned", one1);
}

// ─────────────────────────────────────────────────────────────────────────────
// y. transition matrix: every seeded status × every transition builder
// ─────────────────────────────────────────────────────────────────────────────
type YStatus = import("../../src/lib/cleaning-rules").CleaningStatus;
type YActor = import("../../src/lib/cleaning-rules").CleaningActor;
type YCallName = "activate" | "done" | "deny" | "cancel" | "sweep" | "approve" | "smc_cleaned" | "smc_cancel";

/** The 8 statuses, written out so a change to CLEANING_STATUSES is caught. */
const Y_STATUSES = [
  "booked",
  "active",
  "pending_approval",
  "completed",
  "cancelled_by_boarder",
  "denied_by_cleaner",
  "expired",
  "cancelled_by_smc",
] as const;

/** The 9 allowed (from, call) cells, written out from SPEC / RESEARCH §2. */
const Y_ALLOWED_LITERAL: readonly string[] = [
  "booked>activate",
  "booked>deny",
  "booked>cancel",
  "booked>sweep",
  "active>done",
  "active>sweep",
  "pending_approval>approve",
  "pending_approval>smc_cleaned",
  "pending_approval>smc_cancel",
];

/** What a cell did on PostgreSQL. */
type YOutcome = "changed" | "refused" | "partial" | "error";

/**
 * Cells whose outcome disagrees with `allowed`: an allowed cell must be
 * "changed", every other cell "refused". Pure; also used for the negative control.
 */
function yMismatches(allowed: readonly string[], outcomes: ReadonlyMap<string, YOutcome>): string[] {
  const want = new Set(allowed);
  const bad: string[] = [];
  for (const [cell, got] of outcomes) {
    const expected: YOutcome = want.has(cell) ? "changed" : "refused";
    if (got !== expected) bad.push(`${cell}: want ${expected}, got ${got}`);
  }
  for (const cell of want) if (!outcomes.has(cell)) bad.push(`${cell}: not run`);
  return bad;
}

/** status # events|notifications|audit_log # this request's event triples. */
async function yState(id: number): Promise<{ status: string; effects: string; events: string }> {
  const row = await one(`SELECT coalesce((SELECT status FROM cleaning_requests WHERE id = ${id}), '')
  || '#' || (SELECT count(*) FROM cleaning_request_events) || '|' || (SELECT count(*) FROM notifications) || '|' || (SELECT count(*) FROM audit_log)
  || '#' || coalesce((SELECT string_agg(from_status || '>' || to_status || ':' || actor_type, ',' ORDER BY id) FROM cleaning_request_events WHERE request_id = ${id}), '');`);
  const [status, effects, events] = row.split("#");
  return { status, effects, events: events ?? "" };
}

async function scenarioY(): Promise<void> {
  console.log("\ny. transition matrix");
  const NOW_DONE = plusMin(NOW21, 30);
  const NOW_RESOLVE = plusMin(NOW21, 60);
  const NOW_SWEEP = plusMin(END21, 1);
  // Every call carries a `now` that passes its non-status guards (same IST day,
  // before expires_at, before the slot for cancel, after expires_at for the
  // sweep), so a refusal can only come from the status.
  const calls: { name: YCallName; to: YStatus; actor: YActor; render: (id: number) => string }[] = [
    { name: "activate", to: "active", actor: "cleaner", render: (id) => activateSql(K1, id, NOW21) },
    { name: "done", to: "pending_approval", actor: "cleaner", render: (id) => doneSql(K2, id, NOW_DONE) },
    { name: "deny", to: "denied_by_cleaner", actor: "cleaner", render: (id) => denySql(K1, id, "y", NOW21) },
    { name: "cancel", to: "cancelled_by_boarder", actor: "boarder", render: (id) => cancelSql(S1, id, NOW21) },
    { name: "sweep", to: "expired", actor: "system", render: () => sweepSql(NOW_SWEEP) },
    { name: "approve", to: "completed", actor: "boarder", render: (id) => approveSql(S1, id, NOW_RESOLVE) },
    { name: "smc_cleaned", to: "completed", actor: "smc", render: (id) => smcSql(M1, id, "cleaned", null, NOW_RESOLVE) },
    { name: "smc_cancel", to: "cancelled_by_smc", actor: "smc", render: (id) => smcSql(M1, id, "cancel", null, NOW_RESOLVE) },
  ];
  const callByName = new Map(calls.map((c) => [c.name as string, c]));

  check(
    "y. CLEANING_STATUSES is exactly the 8 statuses of the matrix",
    JSON.stringify(R.CLEANING_STATUSES) === JSON.stringify(Y_STATUSES),
    R.CLEANING_STATUSES
  );
  const derived = calls
    .flatMap((c) => R.allowedFromStates(c.to, c.actor).map((from) => `${from}>${c.name}`))
    .sort();
  const literal = [...Y_ALLOWED_LITERAL].sort();
  check(
    "y. literal allowed cells (9) equal those derived from R.allowedFromStates",
    literal.length === 9 && JSON.stringify(derived) === JSON.stringify(literal),
    { derived, literal }
  );

  const seedExtra = (status: YStatus): Record<string, string> | undefined => {
    if (status === "active") return activeExtra(K1, NOW21);
    if (status === "pending_approval" || status === "cancelled_by_smc") return pendingExtra(K1, NOW21);
    if (status === "completed") {
      return { ...pendingExtra(K1, NOW21), approved_at: ts(plusMin(NOW21, 20)), approved_by_student_id: String(S1) };
    }
    return undefined;
  };

  const outcomes = new Map<string, YOutcome>();
  for (const status of Y_STATUSES) {
    for (const c of calls) {
      const cell = `${status}>${c.name}`;
      const allowed = Y_ALLOWED_LITERAL.includes(cell);
      await reset();
      const id = await seedReq({ room: "B-223", student: S1, slot: T1, status, extra: seedExtra(status) });
      const before = await yState(id);
      let rows: string[][];
      try {
        rows = await q(c.render(id));
      } catch (e) {
        outcomes.set(cell, "error");
        check(`y. ${cell} ran`, false, e instanceof Error ? e.message.split("\n")[0] : String(e));
        continue;
      }
      const after = await yState(id);
      const [ev0, nt0, au0] = before.effects.split("|").map(Number);
      const [ev1, , au1] = after.effects.split("|").map(Number);
      const isSmc = c.actor === "smc";

      if (after.status !== status) outcomes.set(cell, "changed");
      else if (rows.length === 0 && after.effects === before.effects) outcomes.set(cell, "refused");
      else outcomes.set(cell, "partial");

      if (allowed) {
        const wantEvent = `${status}>${c.to}:${c.actor}`;
        const ok =
          rows.length === 1 &&
          after.status === c.to &&
          ev0 === 0 &&
          ev1 - ev0 === 1 &&
          after.events === wantEvent &&
          au1 - au0 === (isSmc ? 1 : 0);
        check(
          `y. ${cell} (allowed): 1 row, status ${c.to}, 1 event ${wantEvent}${isSmc ? ", 1 audit row" : ", no audit row"}`,
          ok,
          { rows: rows.length, status: after.status, events: after.events, before: before.effects, after: after.effects }
        );
      } else {
        const ok = rows.length === 0 && after.status === status && after.effects === before.effects && ev0 === 0 && nt0 === 0 && au0 === 0;
        check(
          `y. ${cell} (refused): 0 rows, status ${status} unchanged, 0 events / notifications / audit rows`,
          ok,
          { rows: rows.length, status: after.status, before: before.effects, after: after.effects }
        );
      }
    }
  }

  const changed = [...outcomes.values()].filter((o) => o === "changed").length;
  const refused = [...outcomes.values()].filter((o) => o === "refused").length;
  check("y. 64 cells run", outcomes.size === 64, outcomes.size);
  check("y. exactly 9 cells changed state", changed === 9, changed);
  check("y. exactly 55 cells refused and wrote nothing", refused === 55, refused);
  const mismatches = yMismatches(Y_ALLOWED_LITERAL, outcomes);
  check("y. recorded outcomes match the literal table (0 mismatches)", mismatches.length === 0, mismatches);

  // Negative control, in memory over the recorded outcomes (no SQL re-run): a
  // wrong table that allows "active > cancel" must be reported as a mismatch.
  const wrong = [...Y_ALLOWED_LITERAL, "active>cancel"];
  const neg = yMismatches(wrong, outcomes);
  check(
    "y. negative control: treating active>cancel as allowed is reported as exactly that mismatch",
    callByName.has("cancel") && neg.length === 1 && neg[0] === "active>cancel: want changed, got refused",
    neg
  );
}

// ─────────────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  S = await import("../../src/lib/cleaning-sql");
  R = await import("../../src/lib/cleaning-rules");
  A = await import("../../src/lib/admin-cleaning-sql");
  AC = await import("../../src/lib/admin-cleaning");
  DB = await import("../../src/db/schema");
  const pgCore = await import("drizzle-orm/pg-core");
  dialect = new pgCore.PgDialect();
  QueryBuilder = pgCore.QueryBuilder;
  ({ asc } = await import("drizzle-orm"));

  T1 = R.istInstant("2026-12-21", 660);
  T2 = R.istInstant("2026-12-21", 680);
  T3 = R.istInstant("2026-12-21", 700);
  T4 = R.istInstant("2026-12-21", 720);
  T5 = R.istInstant("2026-12-21", 740);
  if (iso(T1) !== "2026-12-21T05:30:00.000Z") throw new Error(`T1 is ${iso(T1)}`);
  D22 = R.istInstant("2026-12-22", 660);
  if (iso(R.expiresAtFor(T1, R.DEFAULT_CLEANING_SCHEDULE)) !== iso(END21)) throw new Error("END21 is not T1's expires_at");

  const ver = await one("SELECT current_setting('server_version_num');");
  console.log(`Connected to ${PG_HOST}:${PG_PORT}/${PG_DB} (server_version_num ${ver})`);

  await scenarioA_B_C();
  await scenarioD();
  await scenarioE();
  await scenarioF();
  await scenarioG();
  await scenarioH();
  await scenarioI();
  await scenarioJ();
  await scenarioK();
  await scenarioL();
  await scenarioM();
  await scenarioN();
  await scenarioP();
  await scenarioQ();
  await scenarioO();
  await scenarioR();
  await scenarioS();
  await scenarioT();
  await scenarioV();
  await scenarioU();
  await scenarioW();
  await scenarioX();
  await scenarioY();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
