/**
 * Transition sweep for room cleaning (Plan 6.5, NFR-10, NFR-11).
 * Run: npx tsx tests/cleaning-transition-sweep.test.ts
 *
 * No database. The 7 transition builders (8 calls, since SMC has two
 * decisions) are only RENDERED with PgDialect.sqlToQuery; nothing is executed.
 * For every call, the statuses bound inside each `"status" IN (…)` guard must
 * equal BOTH a hand-written literal of the 9 SPEC transitions (EXPECTED, never
 * derived from the code) AND `allowedFromStates(to, actor)`, with every other
 * status absent. A sequential race-pair model then shows that once one side of
 * a named race has applied, the other side is no longer allowed.
 *
 * This is the v3.0 counterpart of the v2.0 "SQL ⇔ derived" sweep
 * (tests/acceptance-v2.test.ts, V2-6).
 */
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  CLEANING_ACTORS,
  CLEANING_STATUSES,
  TERMINAL_STATUSES,
  allowedFromStates,
  canTransition,
  type CleaningActor,
} from "../src/lib/cleaning-rules";
import {
  buildBoarderApproveSql,
  buildBoarderCancelSql,
  buildCleanerActivateSql,
  buildCleanerDenySql,
  buildCleanerDoneSql,
  buildExpirySweepSql,
  buildSmcResolveSql,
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

type Rendered = { sql: string; params: unknown[] };

const dialect = new PgDialect();
const render = (q: SQL): Rendered => {
  const r = dialect.sqlToQuery(q);
  return { sql: r.sql, params: r.params as unknown[] };
};

const sorted = (xs: readonly unknown[]) => [...xs].map(String).sort();
const sameSet = (a: readonly unknown[], b: readonly unknown[]) =>
  JSON.stringify([...new Set(sorted(a))]) === JSON.stringify([...new Set(sorted(b))]);

// ─────────────────────────────────────────────────────────────────────────────
// EXPECTED: hand-written from the SPEC state machine (.gsd/SPEC.md §9,
// "Transitions"). NEVER derived from the code under test.
// ─────────────────────────────────────────────────────────────────────────────
type CallName =
  | "activate"
  | "done"
  | "deny"
  | "cancel"
  | "sweep"
  | "approve"
  | "smc_cleaned"
  | "smc_cancel";

const EXPECTED: Record<CallName, { to: string; actor: CleaningActor; from: readonly string[] }> = {
  activate: { to: "active", actor: "cleaner", from: ["booked"] },
  done: { to: "pending_approval", actor: "cleaner", from: ["active"] },
  deny: { to: "denied_by_cleaner", actor: "cleaner", from: ["booked"] },
  cancel: { to: "cancelled_by_boarder", actor: "boarder", from: ["booked"] },
  sweep: { to: "expired", actor: "system", from: ["booked", "active"] },
  approve: { to: "completed", actor: "boarder", from: ["pending_approval"] },
  smc_cleaned: { to: "completed", actor: "smc", from: ["pending_approval"] },
  smc_cancel: { to: "cancelled_by_smc", actor: "smc", from: ["pending_approval"] },
};
const CALLS = Object.keys(EXPECTED) as CallName[];

/** SPEC: "Terminal: completed, cancelled_by_boarder, denied_by_cleaner, expired, cancelled_by_smc". */
const SPEC_TERMINAL = ["completed", "cancelled_by_boarder", "denied_by_cleaner", "expired", "cancelled_by_smc"];

// Fixed valid inputs: ids 1, now 9:30 AM IST 21 Dec, slot T1 11:00 AM IST 21 Dec.
const NOW = new Date("2026-12-21T04:00:00.000Z");
const T1 = new Date("2026-12-21T05:30:00.000Z");

const BUILDERS: Record<CallName, () => SQL> = {
  activate: () => buildCleanerActivateSql({ cleanerId: 1, requestId: 1, now: NOW }),
  done: () => buildCleanerDoneSql({ cleanerId: 1, requestId: 1, now: NOW }),
  deny: () => buildCleanerDenySql({ cleanerId: 1, requestId: 1, reason: null, now: NOW, slotStart: T1 }),
  cancel: () => buildBoarderCancelSql({ studentId: 1, requestId: 1, now: NOW }),
  sweep: () => buildExpirySweepSql(NOW),
  approve: () =>
    buildBoarderApproveSql({ studentId: 1, requestId: 1, now: NOW, ip: "203.0.113.7", userAgent: "sweep-test" }),
  smc_cleaned: () => buildSmcResolveSql({ smcUserId: 1, requestId: 1, decision: "cleaned", note: null, now: NOW }),
  smc_cancel: () => buildSmcResolveSql({ smcUserId: 1, requestId: 1, decision: "cancel", note: null, now: NOW }),
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers (also exercised by the negative sanity checks)
// ─────────────────────────────────────────────────────────────────────────────
/** One array per `"status" IN (` guard (with or without a table alias): the bound statuses. */
function inListStatuses(q: Rendered): string[][] {
  const out: string[][] = [];
  const re = /(?:\b\w+\.)?"status" IN \(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q.sql)) !== null) {
    const start = m.index + m[0].length;
    const end = q.sql.indexOf(")", start);
    const inner = end === -1 ? "" : q.sql.slice(start, end);
    out.push([...inner.matchAll(/\$(\d+)/g)].map((p) => String(q.params[Number(p[1]) - 1])));
  }
  return out;
}

/** The raw text inside every `IN (…)` (status guards and any other IN list). */
function inListBodies(q: Rendered): string[] {
  return [...q.sql.matchAll(/\bIN \(([^)]*)\)/g)].map((m) => m[1]);
}

/** Every reason the IN-clause sets differ from `expected`; empty when they match. */
function fromStateProblems(clauses: string[][], expected: readonly string[]): string[] {
  const problems: string[] = [];
  if (clauses.length === 0) problems.push("no status IN clause");
  clauses.forEach((c, i) => {
    if (c.length === 0) problems.push(`clause ${i}: no bound statuses`);
    if (new Set(c).size !== c.length) problems.push(`clause ${i}: duplicates ${JSON.stringify(c)}`);
    if (!sameSet(c, expected)) {
      problems.push(`clause ${i}: ${JSON.stringify(sorted(c))} != ${JSON.stringify(sorted(expected))}`);
    }
    for (const s of CLEANING_STATUSES) {
      if (!expected.includes(s) && c.includes(s)) problems.push(`clause ${i}: unexpected status ${s}`);
    }
  });
  return problems;
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n1. The SPEC table itself");
{
  assertEqual(CLEANING_STATUSES.length, 8, "8 statuses");
  assertEqual(CLEANING_ACTORS.length, 4, "4 actor types");
  assertEqual(CALLS.length, 8, "8 transition calls (7 builders, SMC has two decisions)");
  const sum = CALLS.reduce((n, c) => n + EXPECTED[c].from.length, 0);
  assertEqual(sum, 9, "sum of the literal from-state lists is 9 (the SPEC's 9 transitions)");

  let trueCells = 0;
  for (const from of CLEANING_STATUSES) {
    for (const to of CLEANING_STATUSES) {
      for (const actor of CLEANING_ACTORS) {
        if (canTransition(from, to, actor)) trueCells++;
      }
    }
  }
  assertEqual(trueCells, sum, "canTransition is true in exactly 9 cells of the 8 × 8 × 4 grid");

  // Every true cell is one of the literal SPEC triples (no extra, no missing).
  const literalTriples = new Set(
    CALLS.flatMap((c) => EXPECTED[c].from.map((f) => `${f}>${EXPECTED[c].to}>${EXPECTED[c].actor}`))
  );
  assertEqual(literalTriples.size, 9, "the literal holds 9 distinct (from, to, actor) triples");
  for (const t of literalTriples) {
    const [from, to, actor] = t.split(">");
    assert(canTransition(from, to, actor as CleaningActor), `canTransition allows SPEC triple ${t}`);
  }
  assert(sameSet(TERMINAL_STATUSES, SPEC_TERMINAL), "TERMINAL_STATUSES = the SPEC's 5 terminal statuses");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n2. SQL from-states = SPEC literal = allowedFromStates (8 calls)");
let rendered = 0;
for (const call of CALLS) {
  const exp = EXPECTED[call];
  let q: Rendered | null = null;
  try {
    q = render(BUILDERS[call]());
  } catch (err) {
    assert(false, `${call}: builder renders (threw ${(err as Error).message})`);
    continue;
  }
  rendered++;
  const clauses = inListStatuses(q);
  assert(clauses.length >= 1, `${call}: at least one "status" IN guard (got ${clauses.length})`);
  if (call === "sweep") assertEqual(clauses.length, 2, "sweep: exactly 2 status IN guards (cand and upd)");

  const vsLiteral = fromStateProblems(clauses, exp.from);
  assert(vsLiteral.length === 0, `${call}: every IN set = SPEC literal ${JSON.stringify(exp.from)} ${vsLiteral.join("; ")}`);

  const derived = allowedFromStates(exp.to, exp.actor);
  const vsDerived = fromStateProblems(clauses, derived);
  assert(
    vsDerived.length === 0,
    `${call}: every IN set = allowedFromStates("${exp.to}", "${exp.actor}") = ${JSON.stringify(derived)} ${vsDerived.join("; ")}`
  );

  const others = CLEANING_STATUSES.filter((s) => !exp.from.includes(s));
  const leaked = others.filter((s) => clauses.some((c) => c.includes(s)));
  assert(leaked.length === 0, `${call}: none of the other ${others.length} statuses in any IN guard ${JSON.stringify(leaked)}`);

  // Target status bound as the SET value, with ::varchar.
  const set = q.sql.match(/SET "status" = \$(\d+)::varchar/);
  assert(
    set !== null && q.params[Number(set[1]) - 1] === exp.to,
    `${call}: SET "status" = $n::varchar binds "${exp.to}"`
  );

  // The event insert binds the expected actor (and the target status).
  const evStart = q.sql.indexOf(`INSERT INTO "cleaning_request_events"`);
  const evEnd = evStart === -1 ? -1 : q.sql.indexOf("FROM upd", evStart);
  const evText = evStart === -1 || evEnd === -1 ? "" : q.sql.slice(evStart, evEnd);
  const evParams = [...evText.matchAll(/\$(\d+)::(\w+)/g)].map((p) => q!.params[Number(p[1]) - 1]);
  const evActors = evParams.filter((v) => (CLEANING_ACTORS as readonly unknown[]).includes(v));
  assert(evText.includes(`"actor_type"`), `${call}: event insert writes actor_type`);
  assert(
    evActors.length === 1 && evActors[0] === exp.actor,
    `${call}: event insert binds actor "${exp.actor}" (got ${JSON.stringify(evActors)})`
  );
  assert(evParams.includes(exp.to), `${call}: event insert binds to_status "${exp.to}"`);

  // Structural: statuses are always bound, IN placeholders are always cast.
  const literal = CLEANING_STATUSES.filter((s) => q!.sql.includes(`'${s}'`));
  assert(literal.length === 0, `${call}: no literal quoted status in the SQL text ${JSON.stringify(literal)}`);
  const bodies = inListBodies(q);
  assert(
    bodies.length > 0 && bodies.every((b) => /^\$\d+::varchar(, \$\d+::varchar)*$/.test(b)),
    `${call}: every IN (…) list is only $n::varchar placeholders ${JSON.stringify(bodies)}`
  );
}
assertEqual(rendered, 8, "all 8 transition calls rendered");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n3. Negative sanity: the comparator catches both kinds of drift");
{
  const extra: Rendered = {
    sql: `UPDATE "cleaning_requests" r SET "status" = $3::varchar WHERE r."status" IN ($1::varchar, $2::varchar)`,
    params: ["booked", "active", "denied_by_cleaner"],
  };
  const extraProblems = fromStateProblems(inListStatuses(extra), EXPECTED.deny.from);
  assert(extraProblems.length > 0, `an extra from-state (booked, active) vs deny is reported: ${extraProblems.join("; ")}`);

  const missing: Rendered = {
    sql: `UPDATE "cleaning_requests" SET "status" = $2::varchar WHERE "status" IN ($1::varchar)`,
    params: ["booked", "expired"],
  };
  const missingProblems = fromStateProblems(inListStatuses(missing), EXPECTED.sweep.from);
  assert(missingProblems.length > 0, `a missing from-state (only booked) vs sweep is reported: ${missingProblems.join("; ")}`);

  const dup: Rendered = { sql: `WHERE "status" IN ($1::varchar, $2::varchar)`, params: ["booked", "booked"] };
  assert(fromStateProblems(inListStatuses(dup), EXPECTED.deny.from).length > 0, "a duplicated from-state is reported");

  assert(fromStateProblems([], EXPECTED.deny.from).length > 0, "no IN clause at all is reported");

  const good: Rendered = { sql: `WHERE r."status" IN ($1::varchar, $2::varchar)`, params: ["active", "booked"] };
  assertEqual(fromStateProblems(inListStatuses(good), EXPECTED.sweep.from).length, 0, "a matching set (any order) is accepted");

  const notIn: Rendered = { sql: `WHERE r."status" NOT IN ($1::varchar)`, params: ["booked"] };
  assertEqual(inListStatuses(notIn).length, 0, `"status" NOT IN (…) is not read as a status IN guard`);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n4. Race pairs (sequential model)");
// Pure model only. The real concurrency proof is the local PG harness
// (tests/db: scenarios g, h/u6, o2, u1 to u4, i, y). Disable vs book is a lock
// race on the slot, not a status transition (harness scenario i), so it is not
// modelled here.
{
  const apply = (status: string, call: CallName): string | null =>
    canTransition(status, EXPECTED[call].to, EXPECTED[call].actor) ? EXPECTED[call].to : null;

  const PAIRS: [CallName, CallName, string][] = [
    ["cancel", "activate", "booked"],
    ["activate", "deny", "booked"],
    ["activate", "activate", "booked"],
    ["done", "sweep", "active"],
    ["approve", "approve", "pending_approval"],
    ["approve", "smc_cleaned", "pending_approval"],
    ["approve", "smc_cancel", "pending_approval"],
    ["smc_cleaned", "smc_cleaned", "pending_approval"],
  ];
  for (const [a, b, start] of PAIRS) {
    const afterA = apply(start, a);
    assert(afterA !== null, `${a} applies from ${start}`);
    assert(afterA !== null && apply(afterA, b) === null, `${a} then ${b} (from ${start}): ${b} is refused`);
    const afterB = apply(start, b);
    assert(afterB !== null, `${b} applies from ${start}`);
    assert(afterB !== null && apply(afterB, a) === null, `${b} then ${a} (from ${start}): ${a} is refused`);
  }

  // SPEC: nobody but the system ends an Active request.
  const ENDINGS = ["cancelled_by_boarder", "denied_by_cleaner", "cancelled_by_smc", "expired"];
  for (const call of CALLS) {
    if (EXPECTED[call].actor !== "boarder" && EXPECTED[call].actor !== "cleaner") continue;
    const next = apply("active", call);
    assert(next === null || !ENDINGS.includes(next), `${call} (${EXPECTED[call].actor}) never moves active to a cancelled state`);
  }
  for (const actor of ["boarder", "cleaner", "smc"] as const) {
    const allowed = ENDINGS.filter((to) => canTransition("active", to, actor));
    assert(allowed.length === 0, `${actor} cannot cancel, deny or expire an Active request ${JSON.stringify(allowed)}`);
  }
  assert(canTransition("active", "expired", "system"), "only the system sweep ends an Active request (active → expired)");

  // Terminal statuses have no exit for any call, nor any (to, actor) at all.
  for (const t of SPEC_TERMINAL) {
    const exits = CALLS.filter((call) => apply(t, call) !== null);
    assert(exits.length === 0, `terminal ${t}: no call applies ${JSON.stringify(exits)}`);
    const anyExit = CLEANING_STATUSES.some((to) => CLEANING_ACTORS.some((actor) => canTransition(t, to, actor)));
    assert(!anyExit, `terminal ${t}: canTransition false for every (to, actor)`);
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
