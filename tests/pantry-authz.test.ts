/**
 * v4.0 Pantry authorisation sweep (Phase 5, Plans 5.1 and 5.5).
 * Section 1 and 2: active-account guards driven behaviourally with a stubbed
 * `db.select` (closes Phase 3 VERIFICATION Observation 1). The real exported
 * guards run against the shared drizzle `db` object, whose `select` is shadowed
 * by a recording stub that returns scripted rows. No database, no network.
 * Sections 3 to 5 (Plan 5.5): IDOR and deactivated-account sweeps. The REAL
 * runners (src/lib/pantry-db), boarder reads (src/lib/pantry-boarder-db),
 * guards, middleware and view model run with only `db` replaced; every
 * captured SQL is rendered with PgDialect and checked by placeholder number.
 * Wrong-role and no-cookie middleware redirects on the staff pantry routes are
 * proven in tests/security-hardening.test.ts sections 9 and 10, not here.
 * Run: npx tsx tests/pantry-authz.test.ts
 */
delete process.env.DATABASE_URL;

import { readFileSync } from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  signToken,
  COOKIE_ADMIN,
  COOKIE_SMC,
  ADMIN_SESSION_TTL,
  SMC_SESSION_TTL,
  BOARDER_SESSION_TTL,
  CANTEEN_SESSION_TTL,
  CLEANER_SESSION_TTL,
} from "../src/lib/auth";
import { getActiveAdmin } from "../src/lib/admin-guard";
import { getActiveSmcUser } from "../src/lib/smc-guard";
import { db } from "../src/db";
import {
  bookPantry,
  closePantryBooking,
  disablePantryBooking,
  enablePantryBooking,
  endPantryBooking,
  markPantryNotificationsRead,
  type PantryStatus,
  type PantryStaffActorRef,
} from "../src/lib/pantry-db";
import {
  countPantryUnread,
  getOwnPantryBooking,
  listOwnPantryBookings,
  listPantryNotices,
} from "../src/lib/pantry-boarder-db";
import { pantryNoticeJoinOn } from "../src/lib/pantry-history-sql";
import {
  buildPantryDisableSql,
  buildPantryEnableSql,
  buildPantryOwnerEndSql,
  buildPantryStaffCloseSql,
} from "../src/lib/pantry-sql";
import { PANTRY_ERROR_MESSAGES } from "../src/lib/pantry-rules";
import { buildPantryBoarderView } from "../src/lib/pantry-boarder";
import { middleware } from "../src/middleware";

let passed = 0;
let failed = 0;

function assert(condition: boolean | undefined | null, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

// ── Stubbed database ────────────────────────────────────────────────────────

interface RecordedOp {
  op: string;
  args: unknown[];
}

interface RecordedSelect {
  keys: string[];
  ops: RecordedOp[];
}

type ExecuteEntry = unknown | { throws: unknown };

interface StubScript {
  /** One row array per `db.select(...)` call, in call order. */
  selectRows: unknown[][];
  /** One result (or `{ throws: err }`) per `db.execute(q)` call, in call order. */
  executeResults: ExecuteEntry[];
  /** Optional: make the chain of the Nth select (0-based) reject with this error. */
  selectRejects?: Record<number, unknown>;
}

interface StubOutcome<T> {
  result: T | undefined;
  selects: RecordedSelect[];
  executes: unknown[];
  error: unknown;
}

const CHAIN_OPS = ["from", "where", "innerJoin", "leftJoin", "orderBy", "limit", "offset"] as const;

/**
 * Shadows `db.select` and `db.execute` with own properties for the duration of
 * `fn`, then deletes them so the prototype methods are back. Generic on
 * purpose: Plan 5.5 reuses it for the pantry reads and runners.
 */
async function withDbStub<T>(script: StubScript, fn: () => Promise<T>): Promise<StubOutcome<T>> {
  const rowQueue = [...script.selectRows];
  const execQueue = [...script.executeResults];
  const selects: RecordedSelect[] = [];
  const executes: unknown[] = [];

  const select = (fields?: Record<string, unknown>) => {
    const index = selects.length;
    const record: RecordedSelect = { keys: Object.keys(fields ?? {}), ops: [] };
    selects.push(record);
    if (rowQueue.length === 0) throw new Error(`Unscripted select (call #${index + 1})`);
    const rows = rowQueue.shift();
    const rejectWith = script.selectRejects?.[index];

    const chain: Record<string, unknown> = {};
    for (const op of CHAIN_OPS) {
      chain[op] = (...args: unknown[]) => {
        record.ops.push({ op, args });
        return chain;
      };
    }
    chain.then = (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      const p = rejectWith !== undefined ? Promise.reject(rejectWith) : Promise.resolve(rows);
      return p.then(res, rej);
    };
    return chain;
  };

  const execute = async (q: unknown) => {
    executes.push(q);
    if (execQueue.length === 0) throw new Error(`Unscripted execute (call #${executes.length})`);
    const entry = execQueue.shift();
    if (entry && typeof entry === "object" && "throws" in (entry as object)) {
      throw (entry as { throws: unknown }).throws;
    }
    return entry;
  };

  Object.defineProperty(db, "select", { value: select, configurable: true, writable: true });
  Object.defineProperty(db, "execute", { value: execute, configurable: true, writable: true });

  let result: T | undefined;
  let error: unknown;
  try {
    result = await fn();
  } catch (err) {
    error = err;
  } finally {
    delete (db as unknown as Record<string, unknown>).select;
    delete (db as unknown as Record<string, unknown>).execute;
  }
  return { result, selects, executes, error };
}

function assertRestored(label: string) {
  assert(
    Object.prototype.hasOwnProperty.call(db, "select") === false &&
      Object.prototype.hasOwnProperty.call(db, "execute") === false,
    `${label}: db.select / db.execute stubs removed after the run`
  );
}

const dialect = new PgDialect();

function renderWhere(sel: RecordedSelect | undefined): { sql: string; params: unknown[] } | null {
  const where = sel?.ops.find((o) => o.op === "where");
  if (!where || where.args[0] === undefined) return null;
  return dialect.sqlToQuery(where.args[0] as SQL);
}

function limitArg(sel: RecordedSelect | undefined): unknown {
  return sel?.ops.find((o) => o.op === "limit")?.args[0];
}

function sameKeys(sel: RecordedSelect | undefined, expected: string[]): boolean {
  return !!sel && isDeepStrictEqual([...sel.keys].sort(), [...expected].sort());
}

// ── Sections 3 to 5 helpers ─────────────────────────────────────────────────

interface Rendered {
  sql: string;
  params: unknown[];
}

function render(q: unknown): Rendered {
  return dialect.sqlToQuery(q as SQL);
}

function renderJoin(sel: RecordedSelect | undefined): { table: unknown; on: unknown; rendered: Rendered } | null {
  const join = sel?.ops.find((o) => o.op === "innerJoin");
  if (!join || join.args[1] === undefined) return null;
  return { table: join.args[0], on: join.args[1], rendered: render(join.args[1]) };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The params bound at each `<lhs>$N` placeholder, read by placeholder number
 * (never "the value is somewhere in params"). Empty when the predicate is gone.
 */
function paramsAt(q: Rendered, lhs: string): unknown[] {
  // Not preceded by an identifier char, a dot or a quote, so `s."id" = ` never
  // matches inside `ps."id" = `.
  const re = new RegExp(`(?<![\\w."])${escapeRe(lhs)}\\$(\\d+)`, "g");
  const out: unknown[] = [];
  for (const m of q.sql.matchAll(re)) out.push(q.params[Number(m[1]) - 1]);
  return out;
}

/** True only when the predicate is present and every occurrence binds `expected`. */
function boundTo(q: Rendered | null, lhs: string, expected: unknown): boolean {
  if (!q) return false;
  const vals = paramsAt(q, lhs);
  return vals.length > 0 && vals.every((v) => v === expected);
}

/** Identity strings of the occupant that appear in a serialised view. */
function leakedIdentity(json: string, ids: string[]): string[] {
  return ids.filter((s) => json.includes(s));
}

async function rejectionOf(fn: () => unknown): Promise<unknown> {
  try {
    await fn();
    return undefined;
  } catch (err) {
    return err;
  }
}

function isInvalidActor(err: unknown): boolean {
  return err instanceof Error && err.message === "Invalid actor";
}

const ROOT = path.join(__dirname, "..");
function readSrc(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

/** Problems with the boarder action module's reach (empty array = fine). */
function boarderModuleProblems(src: string): string[] {
  const problems: string[] = [];
  const m = src.match(/import\s*\{([^}]*)\}\s*from\s*"@\/lib\/pantry-db"/);
  const names = m
    ? m[1]
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.startsWith("type "))
        .sort()
    : [];
  if (!isDeepStrictEqual(names, ["bookPantry", "endPantryBooking"])) {
    problems.push(`pantry-db value imports are ${JSON.stringify(names)}`);
  }
  for (const banned of ["disablePantryBooking", "enablePantryBooking", "closePantryBooking"]) {
    if (src.includes(banned)) problems.push(`mentions ${banned}`);
  }
  for (const mod of ["@/lib/pantry-sql", "@/lib/pantry-runner", "@/db"]) {
    if (new RegExp(`from\\s*"${escapeRe(mod)}(/[^"]*)?"`).test(src)) problems.push(`imports ${mod}`);
  }
  const gets = [...src.matchAll(/formData\.get\(([^)]*)\)/g)].map((g) => g[1].trim());
  if (!isDeepStrictEqual(gets, ["PANTRY_FIELDS.bookingId"])) {
    problems.push(`formData.get reads ${JSON.stringify(gets)}`);
  }
  for (const call of ["bookPantry", "endPantryBooking"]) {
    if (!new RegExp(`await ${call}\\(\\{ studentId: session\\.studentId[,\\s]`).test(src)) {
      problems.push(`${call} is not called with studentId: session.studentId`);
    }
  }
  return problems;
}

/** Bodies of `export async function NAME(` up to the next top-level declaration. */
function exportedFunctions(src: string): { name: string; body: string }[] {
  const out: { name: string; body: string }[] = [];
  const re = /export async function (\w+)\(/g;
  for (const m of src.matchAll(re)) {
    const start = m.index ?? 0;
    const rest = src.slice(start + 1);
    const next = rest.search(/\n(export |function |async function |const )/);
    out.push({ name: m[1], body: next === -1 ? rest : rest.slice(0, next) });
  }
  return out;
}

/**
 * Problems with a staff action module: every exported function's first await
 * is the guard, and the actor id passed on comes from the guard result.
 */
function staffModuleProblems(src: string, guard: string, guardVar: string, idField: string, actorType: string): string[] {
  const problems: string[] = [];
  const fns = exportedFunctions(src);
  if (fns.length !== 3) problems.push(`expected 3 exported actions, found ${fns.length}`);
  for (const { name, body } of fns) {
    const firstAwait = body.match(/await\s+([\w.]+)\(/);
    if (!firstAwait || firstAwait[1] !== guard) {
      problems.push(`${name}: first await is ${firstAwait?.[1] ?? "none"}, not ${guard}`);
    }
    if (!new RegExp(`const ${guardVar} = await ${guard}\\(\\);\\s*if \\(!${guardVar}\\) redirect\\(`).test(body)) {
      problems.push(`${name}: guard result is not checked before use`);
    }
    if (!new RegExp(`write\\("\\w+", formData, ${guardVar}\\.${idField}\\)`).test(body)) {
      problems.push(`${name}: actor id does not come from ${guardVar}.${idField}`);
    }
  }
  if (!new RegExp(`actor: \\{ type: "${actorType}", id: \\w+ \\}`).test(src)) {
    problems.push(`no fixed "${actorType}" actor literal`);
  }
  if (/formData\.get\(|\.get\("(actor|smcUserId|adminId|id)"\)/.test(src)) {
    problems.push("reads a form field in the action module");
  }
  return problems;
}

const DATA_READS = ["getPantryStatus(", "listPantryBookingHistory(", "listPantryAvailabilityEvents(", "listPantryAudit("];

/** Index of the matching `}` for the `{` at `open`, or -1. */
function matchBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Problems with a staff page's order: guard, inactive block that returns, then reads. */
function staffPageProblems(src: string): string[] {
  const problems: string[] = [];
  const m = src.match(/const (\w+) = await (getActiveSmcUser|getActiveAdmin)\(\);\s*if \(!\1\) (\{|return)/);
  if (!m || m.index === undefined) return ["no `const x = await guard(); if (!x)` found"];
  const guardAt = m.index;
  const blockStart = guardAt + m[0].length - m[3].length;
  const blockEnd = m[3] === "{" ? matchBrace(src, blockStart) : src.indexOf(";", blockStart);
  if (blockEnd === -1) return ["inactive block is not closed"];
  const block = src.slice(blockStart, blockEnd + 1);
  if (!/\breturn\b/.test(block)) problems.push("inactive block does not return");
  const readIdx = DATA_READS.map((r) => src.indexOf(r)).filter((i) => i !== -1);
  if (readIdx.length === 0) problems.push("no data read found");
  for (const r of DATA_READS) {
    if (block.includes(r)) problems.push(`inactive block contains ${r}`);
  }
  const firstRead = Math.min(...readIdx);
  if (readIdx.length > 0 && firstRead < blockEnd) problems.push("a data read comes before the inactive block ends");
  return problems;
}

// ── Tests ───────────────────────────────────────────────────────────────────

async function runTests() {
  console.log("🧪 v4.0 pantry authorisation sweep");

  const adminToken = await signToken(
    { role: "admin", adminId: 1, username: "token-name", isSuperAdmin: true },
    ADMIN_SESSION_TTL
  );
  const smcToken = await signToken(
    { role: "smc", smcUserId: 3, rollNumber: "TOKEN01" },
    SMC_SESSION_TTL
  );
  const boarderToken = await signToken(
    {
      role: "boarder",
      studentId: 5,
      rollNumber: "R1",
      name: "Asha",
      block: "A",
      roomNumber: "214",
      blockRoom: "A-214",
    },
    BOARDER_SESSION_TTL
  );

  // ── 1. getActiveAdmin ─────────────────────────────────────────────────────
  section("1. getActiveAdmin with a stubbed db.select");

  // 1a. Positive control: proves the stub is reached and the row is used.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: true, username: "row-name" }]], executeResults: [] },
      () => getActiveAdmin(adminToken)
    );
    assertRestored("1a");
    assert(out.error === undefined, "1a: active row does not throw");
    assert(
      isDeepStrictEqual(out.result, { adminId: 1, username: "row-name", isSuperAdmin: true }),
      "1a: active row → { adminId: 1, username: \"row-name\" (from the row, not the token), isSuperAdmin: true }"
    );
    assert(out.selects.length === 1, "1a: exactly one select call");
    assert(sameKeys(out.selects[0], ["isActive", "username"]), "1a: select keys are exactly isActive, username");
    assert(limitArg(out.selects[0]) === 1, "1a: query is limited to 1 row");
    const where = renderWhere(out.selects[0]);
    assert(
      !!where && where.sql.includes('"admins"."id" = $'),
      `1a: where clause filters on "admins"."id" (got ${where?.sql ?? "none"})`
    );
    assert(!!where && isDeepStrictEqual(where.params, [1]), "1a: where parameter is the session's adminId [1]");
    assert(out.executes.length === 0, "1a: no db.execute call");
  }

  // 1b. Inactive row: refused by the row, after the lookup.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false, username: "row-name" }]], executeResults: [] },
      () => getActiveAdmin(adminToken)
    );
    assertRestored("1b");
    assert(out.error === undefined && out.result === null, "1b: inactive admin row → null");
    assert(out.selects.length === 1, "1b: exactly one select call (refusal comes from the row)");
  }

  // 1c. Missing row.
  {
    const out = await withDbStub({ selectRows: [[]], executeResults: [] }, () =>
      getActiveAdmin(adminToken)
    );
    assertRestored("1c");
    assert(out.error === undefined && out.result === null, "1c: missing admin row → null");
    assert(out.selects.length === 1, "1c: exactly one select call");
  }

  // 1d. Wrong roles never reach the DB.
  for (const [label, token] of [
    ["SMC", smcToken],
    ["boarder", boarderToken],
  ] as const) {
    const out = await withDbStub({ selectRows: [], executeResults: [] }, () => getActiveAdmin(token));
    assertRestored(`1d ${label}`);
    assert(out.error === undefined && out.result === null, `1d: ${label} token → null`);
    assert(out.selects.length === 0, `1d: ${label} token → 0 select calls`);
  }

  // 1e. A DB error propagates as a rejection.
  {
    const boom = new Error("stubbed db failure");
    const out = await withDbStub(
      {
        selectRows: [[{ isActive: true, username: "row-name" }]],
        executeResults: [],
        selectRejects: { 0: boom },
      },
      () => getActiveAdmin(adminToken)
    );
    assertRestored("1e");
    assert(out.error === boom, "1e: a rejected lookup propagates (not swallowed)");
    assert(out.result === undefined, "1e: no result is produced when the lookup rejects");
  }

  // ── 2. getActiveSmcUser ───────────────────────────────────────────────────
  section("2. getActiveSmcUser with a stubbed db.select");

  // 2a. Positive control.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: true, rollNumber: "ROW01" }]], executeResults: [] },
      () => getActiveSmcUser(smcToken)
    );
    assertRestored("2a");
    assert(out.error === undefined, "2a: active row does not throw");
    assert(
      isDeepStrictEqual(out.result, { smcUserId: 3, rollNumber: "ROW01" }),
      "2a: active row → { smcUserId: 3, rollNumber: \"ROW01\" (from the row, not the token) }"
    );
    assert(out.selects.length === 1, "2a: exactly one select call");
    assert(sameKeys(out.selects[0], ["isActive", "rollNumber"]), "2a: select keys are exactly isActive, rollNumber");
    assert(limitArg(out.selects[0]) === 1, "2a: query is limited to 1 row");
    const where = renderWhere(out.selects[0]);
    assert(
      !!where && where.sql.includes('"smc_users"."id" = $') && isDeepStrictEqual(where.params, [3]),
      `2a: where clause filters on the SMC user id 3 (got ${where?.sql ?? "none"})`
    );
  }

  // 2b. Inactive row.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false, rollNumber: "ROW01" }]], executeResults: [] },
      () => getActiveSmcUser(smcToken)
    );
    assertRestored("2b");
    assert(out.error === undefined && out.result === null, "2b: inactive SMC row → null");
    assert(out.selects.length === 1, "2b: exactly one select call (refusal comes from the row)");
  }

  // 2c. Missing row.
  {
    const out = await withDbStub({ selectRows: [[]], executeResults: [] }, () =>
      getActiveSmcUser(smcToken)
    );
    assertRestored("2c");
    assert(out.error === undefined && out.result === null, "2c: missing SMC row → null");
    assert(out.selects.length === 1, "2c: exactly one select call");
  }

  // 2d. Wrong roles never reach the DB.
  for (const [label, token] of [
    ["admin", adminToken],
    ["boarder", boarderToken],
  ] as const) {
    const out = await withDbStub({ selectRows: [], executeResults: [] }, () => getActiveSmcUser(token));
    assertRestored(`2d ${label}`);
    assert(out.error === undefined && out.result === null, `2d: ${label} token → null`);
    assert(out.selects.length === 0, `2d: ${label} token → 0 select calls`);
  }

  // Fixtures for sections 3 to 5: owner S1 = student 5, other boarder S2 =
  // student 6, booking 9 owned by 5 and active.
  const NOW = new Date("2026-12-22T10:00:00.000Z");
  const OWNER = 5;
  const OTHER = 6;
  const BOOKING = 9;
  const ACTIVE_FACTS = { id: BOOKING, studentId: OWNER, status: "active" };
  const ENABLED_SETTINGS = {
    bookingEnabled: true,
    disabledReason: null,
    disabledByType: null,
    disabledAt: null,
    updatedAt: NOW,
    updatedBy: null,
  };
  const DISABLED_SETTINGS = {
    bookingEnabled: false,
    disabledReason: "Cleaning",
    disabledByType: "smc",
    disabledAt: NOW,
    updatedAt: NOW,
    updatedBy: "smc:TOKEN01",
  };

  // ── 3. A boarder against another boarder's booking ────────────────────────
  section("3. Boarder vs another boarder's booking (session-bound ids)");

  // 3a. The other boarder ends S1's booking through the REAL runner.
  let endSqlOther: Rendered | null = null;
  {
    const out = await withDbStub(
      { selectRows: [[ACTIVE_FACTS]], executeResults: [{ rows: [] }] },
      () => endPantryBooking({ studentId: OTHER, bookingId: BOOKING, now: NOW })
    );
    assertRestored("3a");
    assert(out.error === undefined, "3a: no throw");
    assert(
      isDeepStrictEqual(out.result, { ok: false, code: "not_owner" }),
      `3a: another boarder's End → { ok: false, code: "not_owner" } (got ${JSON.stringify(out.result)})`
    );
    assert(
      PANTRY_ERROR_MESSAGES.not_owner === "You can only end your own booking.",
      "3a: not_owner message is \"You can only end your own booking.\""
    );
    assert(out.executes.length === 1, "3a: exactly one execute");
    endSqlOther = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(
      !!endSqlOther && endSqlOther.sql.includes('b."student_id" = $'),
      "3a: the executed End SQL carries the b.\"student_id\" predicate"
    );
    assert(
      boundTo(endSqlOther, 'b."student_id" = ', OTHER),
      `3a: the b."student_id" placeholder binds the session's student 6 (got ${JSON.stringify(endSqlOther ? paramsAt(endSqlOther, 'b."student_id" = ') : null)})`
    );
    assert(boundTo(endSqlOther, 'b."id" = ', BOOKING), "3a: the b.\"id\" placeholder binds booking 9");
    assert(out.selects.length === 1, "3a: one fresh read explains the refusal (bookingById)");
    assert(
      boundTo(renderWhere(out.selects[0]), '"pantry_bookings"."id" = ', BOOKING),
      "3a: the explaining read looks up booking 9"
    );
  }

  // 3b. Owner control: the same call by the owner succeeds without a read.
  {
    const out = await withDbStub(
      { selectRows: [], executeResults: [{ rows: [{ id: BOOKING }] }] },
      () => endPantryBooking({ studentId: OWNER, bookingId: BOOKING, now: NOW })
    );
    assertRestored("3b");
    assert(isDeepStrictEqual(out.result, { ok: true, id: BOOKING }), "3b: owner's End → { ok: true, id: 9 }");
    assert(out.selects.length === 0, "3b: owner's End makes 0 select calls");
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(boundTo(q, 'b."student_id" = ', OWNER), "3b: the owner's End binds b.\"student_id\" to 5");
  }

  // 3c. Reads bound to the session id (REAL functions).
  {
    const out = await withDbStub({ selectRows: [[]], executeResults: [] }, () =>
      getOwnPantryBooking(OTHER, BOOKING)
    );
    assertRestored("3c own");
    assert(out.error === undefined && out.result === null, "3c: getOwnPantryBooking(6, 9) on another's booking → null");
    const where = renderWhere(out.selects[0]);
    assert(
      boundTo(where, '"pantry_bookings"."student_id" = ', OTHER),
      `3c: getOwnPantryBooking where binds "student_id" to 6 (got ${where?.sql ?? "none"})`
    );
    assert(boundTo(where, '"pantry_bookings"."id" = ', BOOKING), "3c: getOwnPantryBooking where binds \"id\" to 9");
  }
  {
    const out = await withDbStub({ selectRows: [[]], executeResults: [] }, () => listOwnPantryBookings(OTHER));
    assertRestored("3c list");
    assert(out.error === undefined && isDeepStrictEqual(out.result, []), "3c: listOwnPantryBookings(6) runs");
    assert(
      boundTo(renderWhere(out.selects[0]), '"pantry_bookings"."student_id" = ', OTHER),
      "3c: listOwnPantryBookings where binds \"student_id\" to 6"
    );
  }
  {
    const out = await withDbStub({ selectRows: [[{ count: 0 }]], executeResults: [] }, () =>
      countPantryUnread(OTHER)
    );
    assertRestored("3c count");
    assert(out.error === undefined && out.result === 0, "3c: countPantryUnread(6) runs → 0");
    const where = renderWhere(out.selects[0]);
    assert(boundTo(where, '"notifications"."student_id" = ', OTHER), "3c: countPantryUnread where binds \"student_id\" to 6");
    assert(
      !!where && where.sql.includes('"notifications"."pantry_booking_id" is not null'),
      "3c: countPantryUnread where has \"pantry_booking_id\" is not null"
    );
    assert(boundTo(where, '"notifications"."kind" = ', "pantry_closed"), "3c: countPantryUnread where binds \"kind\" to \"pantry_closed\"");
    const join = renderJoin(out.selects[0]);
    assert(join !== null && join.on === pantryNoticeJoinOn, "3c: countPantryUnread inner-joins with pantryNoticeJoinOn (own-booking join)");
    assert(
      !!join &&
        join.rendered.sql.includes('"pantry_bookings"."student_id" = "notifications"."student_id"') &&
        join.rendered.sql.includes('"pantry_bookings"."id" = "notifications"."pantry_booking_id"'),
      `3c: countPantryUnread join matches booking id AND student (got ${join?.rendered.sql ?? "none"})`
    );
  }
  {
    const since = new Date("2026-12-15T10:00:00.000Z");
    const out = await withDbStub({ selectRows: [[]], executeResults: [] }, () => listPantryNotices(OTHER, since));
    assertRestored("3c notices");
    assert(out.error === undefined && isDeepStrictEqual(out.result, []), "3c: listPantryNotices(6, since) runs");
    const join = renderJoin(out.selects[0]);
    assert(
      !!join &&
        join.rendered.sql.includes('"pantry_bookings"."student_id" = "notifications"."student_id"') &&
        join.rendered.sql.includes('"pantry_bookings"."id" = "notifications"."pantry_booking_id"'),
      `3c: listPantryNotices join matches booking id AND student (got ${join?.rendered.sql ?? "none"})`
    );
    assert(
      boundTo(renderWhere(out.selects[0]), '"notifications"."student_id" = ', OTHER),
      "3c: listPantryNotices where binds \"student_id\" to 6"
    );
  }
  {
    const out = await withDbStub({ selectRows: [], executeResults: [{ rows: [] }] }, () =>
      markPantryNotificationsRead({ studentId: OTHER, upToId: 40, now: NOW })
    );
    assertRestored("3c mark-read");
    assert(out.error === undefined && isDeepStrictEqual(out.result, []), "3c: markPantryNotificationsRead runs → []");
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(boundTo(q, 'n."student_id" = ', OTHER), "3c: mark-read SQL binds n.\"student_id\" to 6");
    assert(boundTo(q, 'n."id" <= ', 40), "3c: mark-read SQL binds n.\"id\" <= 40");
  }

  // 3d. The occupied view leaks no identity.
  const IDENTITY = ["Asha Owner", "21CS0005", "B-223", "P-9"];
  {
    const status: PantryStatus = {
      availability: "OCCUPIED",
      settings: ENABLED_SETTINGS,
      settingsMissing: false,
      activeBooking: {
        id: BOOKING,
        studentId: OWNER,
        nameSnapshot: "Asha Owner",
        rollNumberSnapshot: "21CS0005",
        blockRoomSnapshot: "B-223",
        startedAt: new Date("2026-12-22T09:20:00.000Z"),
      },
      disabledWhileOccupied: false,
    };
    const other = buildPantryBoarderView({ status, studentId: OTHER, studentActive: true, now: NOW });
    assert(other.state.kind === "occupied", "3d: viewer 6 sees state \"occupied\"");
    assert(other.canBook === false, "3d: viewer 6 cannot book");
    const leaks = leakedIdentity(JSON.stringify(other), IDENTITY);
    assert(leaks.length === 0, `3d: viewer 6's view has no name, roll, room or ref (leaked ${JSON.stringify(leaks)})`);
    const own = buildPantryBoarderView({ status, studentId: OWNER, studentActive: true, now: NOW });
    assert(
      own.state.kind === "own" && own.state.booking.ref === "P-9" && own.state.booking.name === "Asha Owner",
      "3d: control: viewer 5 sees state \"own\" with ref P-9 and the name"
    );
    assert(
      leakedIdentity(JSON.stringify(own), IDENTITY).length === IDENTITY.length,
      "3d: control: the leak check sees all four identity strings in the owner's view"
    );
  }

  // 3e. A boarder can never be a staff actor.
  {
    const boarderActor = { type: "boarder", id: OTHER } as unknown as PantryStaffActorRef;
    const calls: [string, () => Promise<unknown>][] = [
      ["closePantryBooking", () => closePantryBooking({ actor: boarderActor, bookingId: BOOKING, reason: null, now: NOW })],
      ["disablePantryBooking", () => disablePantryBooking({ actor: boarderActor, reason: "Cleaning", now: NOW })],
      ["enablePantryBooking", () => enablePantryBooking({ actor: boarderActor, now: NOW })],
    ];
    for (const [label, call] of calls) {
      const out = await withDbStub({ selectRows: [], executeResults: [] }, call);
      assertRestored(`3e ${label}`);
      assert(isInvalidActor(out.error), `3e: ${label} with a boarder actor rejects "Invalid actor"`);
      assert(out.executes.length === 0 && out.selects.length === 0, `3e: ${label} with a boarder actor → 0 DB calls`);
    }
    const builders: [string, () => unknown][] = [
      ["buildPantryStaffCloseSql", () => buildPantryStaffCloseSql({ actor: boarderActor, bookingId: BOOKING, reason: null, now: NOW })],
      ["buildPantryDisableSql", () => buildPantryDisableSql({ actor: boarderActor, reason: "Cleaning", now: NOW })],
      ["buildPantryEnableSql", () => buildPantryEnableSql({ actor: boarderActor, now: NOW })],
    ];
    for (const [label, build] of builders) {
      assert(isInvalidActor(await rejectionOf(build)), `3e: ${label} with a boarder actor throws "Invalid actor"`);
    }
    assert(
      (await rejectionOf(() => buildPantryEnableSql({ actor: { type: "smc", id: 3 }, now: NOW }))) === undefined,
      "3e: control: the same builder accepts an SMC actor"
    );
  }

  // Shared negatives for section 3's checks.
  {
    const owned = endSqlOther ?? { sql: "", params: [] };
    const stripped: Rendered = {
      sql: owned.sql.replace(/ AND b\."student_id" = \$\d+::integer/, ""),
      params: owned.params,
    };
    assert(stripped.sql !== owned.sql, "3 negative: the student predicate was stripped from the rendered End SQL");
    assert(
      !boundTo(stripped, 'b."student_id" = ', OTHER),
      "3 negative: End SQL without the student predicate is reported by the placeholder check"
    );
    const swapped: Rendered = { sql: 'b."student_id" = $1::integer AND b."id" = $2::integer', params: [BOOKING, OTHER] };
    assert(
      swapped.params.includes(OTHER) && !boundTo(swapped, 'b."student_id" = ', OTHER),
      "3 negative: 6 present in params but bound to the booking id is reported (placeholder, not presence)"
    );
    assert(
      leakedIdentity(JSON.stringify({ state: { kind: "occupied", name: "Asha Owner" } }), IDENTITY).length === 1,
      "3 negative: a view JSON that includes the name is reported by the leak check"
    );
  }

  // ── 4. A boarder against settings ─────────────────────────────────────────
  section("4. Boarder vs settings (staff guards, settings runners)");

  // 4a. Guard matrix: no non-staff token passes either staff guard, no DB call.
  {
    const canteenToken = await signToken({ role: "canteen", canteenUserId: 7, username: "canteen1" }, CANTEEN_SESSION_TTL);
    const cleanerToken = await signToken({ role: "cleaner", cleanerUserId: 9, username: "cleaner1" }, CLEANER_SESSION_TTL);
    const expiredSmcToken = await signToken({ role: "smc", smcUserId: 3, rollNumber: "TOKEN01" }, -10);
    const expiredAdminToken = await signToken(
      { role: "admin", adminId: 1, username: "token-name", isSuperAdmin: true },
      -10
    );
    const matrix: [string, string, (t: string) => Promise<unknown>][] = [];
    for (const [label, token] of [
      ["boarder", boarderToken],
      ["canteen", canteenToken],
      ["cleaner", cleanerToken],
    ] as const) {
      matrix.push([`${label} → getActiveSmcUser`, token, getActiveSmcUser]);
      matrix.push([`${label} → getActiveAdmin`, token, getActiveAdmin]);
    }
    matrix.push(["admin → getActiveSmcUser", adminToken, getActiveSmcUser]);
    matrix.push(["SMC → getActiveAdmin", smcToken, getActiveAdmin]);
    matrix.push(["expired SMC → getActiveSmcUser", expiredSmcToken, getActiveSmcUser]);
    matrix.push(["expired admin → getActiveAdmin", expiredAdminToken, getActiveAdmin]);
    for (const [label, token, guard] of matrix) {
      const out = await withDbStub({ selectRows: [], executeResults: [] }, () => guard(token));
      assertRestored(`4a ${label}`);
      assert(
        out.error === undefined && out.result === null && out.selects.length === 0,
        `4a: ${label} → null with 0 select calls`
      );
    }
    assert(matrix.length === 10, "4a: the matrix covers 10 token/guard pairs");
  }

  // 4b. The boarder action module cannot reach settings or close.
  {
    const src = readSrc("src/actions/pantry-boarder.ts");
    const problems = boarderModuleProblems(src);
    assert(problems.length === 0, `4b: boarder actions import only bookPantry/endPantryBooking, read only the booking id, pass session.studentId (${JSON.stringify(problems)})`);
    const fakeImport = src.replace(
      "import { bookPantry, endPantryBooking,",
      "import { bookPantry, endPantryBooking, disablePantryBooking,"
    );
    assert(fakeImport !== src && boarderModuleProblems(fakeImport).length > 0, "4b negative: adding disablePantryBooking to the import is flagged");
    const fakeStudent = src.replace(
      "endPantryBooking({ studentId: session.studentId,",
      'endPantryBooking({ studentId: Number(formData.get("studentId")),'
    );
    assert(fakeStudent !== src && boarderModuleProblems(fakeStudent).length > 0, "4b negative: a student id read from the form is flagged");
  }

  // 4c. Staff writes reachable only with an active staff identity.
  {
    const smcSrc = readSrc("src/actions/pantry-smc.ts");
    const adminSrc = readSrc("src/actions/pantry-admin.ts");
    const smcProblems = staffModuleProblems(smcSrc, "getActiveSmcUser", "smc", "smcUserId", "smc");
    const adminProblems = staffModuleProblems(adminSrc, "getActiveAdmin", "admin", "adminId", "admin");
    assert(smcProblems.length === 0, `4c: SMC actions: guard first, actor from smc.smcUserId (${JSON.stringify(smcProblems)})`);
    assert(adminProblems.length === 0, `4c: admin actions: guard first, actor from admin.adminId (${JSON.stringify(adminProblems)})`);
    assert(
      exportedFunctions(smcSrc).length + exportedFunctions(adminSrc).length === 6,
      "4c: the matcher covered 6 staff actions"
    );
    const fake = smcSrc.replace(
      'write("close", formData, smc.smcUserId)',
      'write("close", formData, Number(formData.get("smcUserId")))'
    );
    assert(fake !== smcSrc && staffModuleProblems(fake, "getActiveSmcUser", "smc", "smcUserId", "smc").length > 0, "4c negative: an actor id read from the form is flagged");
  }

  // ── 5. Deactivated staff (and boarder) with a still-valid cookie ──────────
  section("5. Deactivated account with a still-valid cookie");

  // 5a. Middleware only checks the JWT, so the cookie is let through.
  {
    const ORIGIN = "http://localhost:3000";
    for (const [p, cookie] of [
      ["/smc/pantry", `${COOKIE_SMC}=${smcToken}`],
      ["/admin/pantry", `${COOKIE_ADMIN}=${adminToken}`],
    ] as const) {
      const res = await middleware(new NextRequest(`${ORIGIN}${p}`, { headers: { cookie } }));
      const loc = res.headers.get("location");
      assert(
        res.status !== 307 && loc === null,
        `5a: GET ${p} with a valid ${p.startsWith("/smc") ? "SMC" : "admin"} cookie passes middleware (status ${res.status}, no location)`
      );
    }
  }

  // 5b. The guard refuses the deactivated row with that same token.
  {
    const smcOut = await withDbStub(
      { selectRows: [[{ isActive: false, rollNumber: "ROW01" }]], executeResults: [] },
      () => getActiveSmcUser(smcToken)
    );
    assertRestored("5b smc");
    assert(smcOut.result === null && smcOut.selects.length === 1, "5b: deactivated SMC row + valid cookie → getActiveSmcUser null (1 select)");
    const adminOut = await withDbStub(
      { selectRows: [[{ isActive: false, username: "row-name" }]], executeResults: [] },
      () => getActiveAdmin(adminToken)
    );
    assertRestored("5b admin");
    assert(adminOut.result === null && adminOut.selects.length === 1, "5b: deactivated admin row + valid cookie → getActiveAdmin null (1 select)");
  }

  // 5c. Staff pages return the inactive notice before any data read.
  {
    const PAGES = [
      "src/app/smc/pantry/page.tsx",
      "src/app/smc/pantry/history/page.tsx",
      "src/app/admin/pantry/page.tsx",
      "src/app/admin/pantry/history/page.tsx",
      "src/app/admin/pantry/availability/page.tsx",
      "src/app/admin/pantry/audit/page.tsx",
    ];
    for (const rel of PAGES) {
      const problems = staffPageProblems(readSrc(rel));
      assert(problems.length === 0, `5c: ${rel}: guard, then an inactive block that returns, then the data read (${JSON.stringify(problems)})`);
    }
    const fake = [
      "export default async function Page() {",
      "  const status = await getPantryStatus();",
      "  const smc = await getActiveSmcUser();",
      "  if (!smc) {",
      "    return <p>inactive</p>;",
      "  }",
      "  return <p>{status.availability}</p>;",
      "}",
    ].join("\n");
    assert(staffPageProblems(fake).length > 0, "5c negative: a page with the read moved above the guard is flagged");
    const fakeInside = [
      "  const smc = await getActiveSmcUser();",
      "  if (!smc) {",
      "    const s = await getPantryStatus();",
      "    return <p>{s.availability}</p>;",
      "  }",
    ].join("\n");
    assert(staffPageProblems(fakeInside).length > 0, "5c negative: a read inside the inactive block is flagged");
  }

  // 5d. Writes stay refused by the SQL actor check even past the guard.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false }], [ACTIVE_FACTS]], executeResults: [{ rows: [] }] },
      () => closePantryBooking({ actor: { type: "smc", id: 3 }, bookingId: BOOKING, reason: null, now: NOW })
    );
    assertRestored("5d smc close");
    assert(
      isDeepStrictEqual(out.result, { ok: false, code: "inactive_account" }),
      `5d: deactivated SMC close → inactive_account (got ${JSON.stringify(out.result)})`
    );
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(!!q && q.sql.includes('u."is_active" = true'), "5d: SMC close SQL re-checks u.\"is_active\" = true");
    assert(boundTo(q, 'u."id" = ', 3), "5d: SMC close SQL binds u.\"id\" to 3");
    assert(
      boundTo(renderWhere(out.selects[0]), '"smc_users"."id" = ', 3),
      "5d: the explaining read checks SMC user 3"
    );
  }
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false }], [ACTIVE_FACTS]], executeResults: [{ rows: [] }] },
      () => closePantryBooking({ actor: { type: "admin", id: 1 }, bookingId: BOOKING, reason: null, now: NOW })
    );
    assertRestored("5d admin close");
    assert(isDeepStrictEqual(out.result, { ok: false, code: "inactive_account" }), "5d: deactivated admin close → inactive_account");
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(!!q && q.sql.includes('a."is_active" = true'), "5d: admin close SQL re-checks a.\"is_active\" = true");
    assert(boundTo(q, 'a."id" = ', 1), "5d: admin close SQL binds a.\"id\" to 1");
  }
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false }], [ENABLED_SETTINGS]], executeResults: [{ rows: [] }] },
      () => disablePantryBooking({ actor: { type: "smc", id: 3 }, reason: "Cleaning", now: NOW })
    );
    assertRestored("5d smc disable");
    assert(isDeepStrictEqual(out.result, { ok: false, code: "inactive_account" }), "5d: deactivated SMC disable → inactive_account");
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(!!q && q.sql.includes('u."is_active" = true') && boundTo(q, 'u."id" = ', 3), "5d: SMC disable SQL re-checks the active SMC user 3");
  }
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false }], [DISABLED_SETTINGS]], executeResults: [{ rows: [] }] },
      () => enablePantryBooking({ actor: { type: "admin", id: 1 }, now: NOW })
    );
    assertRestored("5d admin enable");
    assert(isDeepStrictEqual(out.result, { ok: false, code: "inactive_account" }), "5d: deactivated admin enable → inactive_account");
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(!!q && q.sql.includes('a."is_active" = true') && boundTo(q, 'a."id" = ', 1), "5d: admin enable SQL re-checks the active admin 1");
  }
  {
    const out = await withDbStub(
      {
        selectRows: [[{ isActive: true }], [{ id: BOOKING, studentId: OWNER, status: "ended" }]],
        executeResults: [{ rows: [] }],
      },
      () => closePantryBooking({ actor: { type: "smc", id: 3 }, bookingId: BOOKING, reason: null, now: NOW })
    );
    assertRestored("5d control");
    assert(
      isDeepStrictEqual(out.result, { ok: false, code: "already_ended" }),
      "5d: control: active SMC + ended booking → already_ended (the code comes from the active flag)"
    );
  }

  // 5e. A deactivated boarder with a valid cookie cannot book.
  {
    const out = await withDbStub(
      { selectRows: [[{ isActive: false }], [ENABLED_SETTINGS], []], executeResults: [{ rows: [] }] },
      () => bookPantry({ studentId: OTHER, now: NOW })
    );
    assertRestored("5e book");
    assert(
      isDeepStrictEqual(out.result, { ok: false, code: "inactive_roster" }),
      `5e: deactivated boarder Book → inactive_roster (got ${JSON.stringify(out.result)})`
    );
    const q = out.executes[0] !== undefined ? render(out.executes[0]) : null;
    assert(!!q && q.sql.includes('s."is_active" = true'), "5e: Book SQL checks s.\"is_active\" = true");
    assert(boundTo(q, 's."id" = ', OTHER), "5e: Book SQL binds s.\"id\" to student 6");
    // Phase 2 decision: End does NOT re-check the roster, so a boarder
    // deactivated mid-booking can still free the pantry. Keep it visible.
    const endSql = render(buildPantryOwnerEndSql({ studentId: OTHER, bookingId: BOOKING, now: NOW }));
    assert(!endSql.sql.includes("is_active"), "5e: End SQL has no is_active check (deliberate, Phase 2 decision)");
  }

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
  console.log("\n✅ ALL TESTS PASSED");
}

runTests().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
