/**
 * Schema/migration checks for the v3.0 room cleaning tables (REQ-40, NFR-10).
 * Run: npx tsx tests/cleaning-schema.test.ts
 *
 * Reads files only (no database). Proves that the cleaning migration is
 * ADD-only and that the status lists in the SQL predicates stay in lock-step
 * with src/lib/cleaning-rules.ts (the source of truth).
 */
import fs from "node:fs";
import path from "node:path";
import {
  CLEANING_STATUSES,
  OPEN_STATUSES,
  SLOT_RELEASING_STATUSES,
} from "../src/lib/cleaning-rules";

const ROOT = path.resolve(__dirname, "..");
const DRIZZLE_DIR = path.join(ROOT, "drizzle");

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

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** Split a drizzle migration into trimmed, non-empty statements. */
function statementsOf(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const DANGEROUS = /\b(DROP|RENAME|TRUNCATE|DELETE|UPDATE)\b|ALTER COLUMN/i;
/** FK referential actions ("ON DELETE no action") are not DML; drop them before the danger scan. */
const FK_ACTION = /\bON\s+(DELETE|UPDATE)\s+(NO\s+ACTION|CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT)\b/gi;

/**
 * Every statement that is NOT one of: CREATE TABLE of a new table,
 * ALTER TABLE <new table> ADD CONSTRAINT ... FOREIGN KEY, or
 * CREATE [UNIQUE] INDEX ... ON <new table>; plus any statement that drops,
 * renames, truncates, deletes, updates or alters a column.
 */
function nonAdditive(stmts: string[], newTables: string[]): string[] {
  const isNew = (name: string) => newTables.includes(name);
  return stmts.filter((stmt) => {
    const scan = stmt.replace(FK_ACTION, "");
    if (DANGEROUS.test(scan)) return true;
    let m = /^CREATE TABLE "([^"]+)"/i.exec(stmt);
    if (m) return !isNew(m[1]);
    m = /^ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY\b/i.exec(stmt);
    if (m) return !isNew(m[1]);
    m = /^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?"[^"]+" ON "([^"]+)"/i.exec(stmt);
    if (m) return !isNew(m[1]);
    return true;
  });
}

/**
 * From the first occurrence of `name`, find the first `IN (` and return the
 * single-quoted items of that parenthesised list (null if not found).
 */
function inListAfter(text: string, name: string): string[] | null {
  const start = text.indexOf(name);
  if (start < 0) return null;
  const rest = text.slice(start);
  const open = rest.indexOf("IN (");
  if (open < 0) return null;
  const close = rest.indexOf(")", open);
  if (close < 0) return null;
  const inner = rest.slice(open + "IN (".length, close);
  return [...inner.matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x)) && a.length === sa.size;
}

const NEW_TABLES = [
  "cleaner_users",
  "cleaning_settings",
  "cleaning_slot_blocks",
  "cleaning_requests",
  "cleaning_request_events",
  "notifications",
];

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n🧹 Cleaning schema migration checks\n");

// 1. Locate the migration
const journal = JSON.parse(
  fs.readFileSync(path.join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")
) as { entries: { idx: number; tag: string }[] };

const sqlFiles = fs.readdirSync(DRIZZLE_DIR).filter((f) => f.endsWith(".sql"));
const matches = sqlFiles.filter((f) =>
  fs.readFileSync(path.join(DRIZZLE_DIR, f), "utf8").includes('CREATE TABLE "cleaning_requests"')
);
assert(matches.length === 1, `Exactly one migration creates cleaning_requests (found: ${matches.join(", ") || "none"})`);
if (matches.length !== 1) {
  console.error("\n❌ Cannot continue without the cleaning migration");
  process.exit(1);
}
const file = matches[0];
const tag = file.replace(/\.sql$/, "");
const entry = journal.entries.find((e) => e.tag === tag);
assert(entry !== undefined, `Journal lists the migration tag ${tag}`);
assert(entry?.idx === 4, `The cleaning migration is journal idx 4 (is ${entry?.idx})`);
assert(journal.entries.length >= 5, `Journal has at least 5 entries (has ${journal.entries.length}); the pantry suite pins the exact count`);
const snapshot = entry
  ? path.join(DRIZZLE_DIR, "meta", `${String(entry.idx).padStart(4, "0")}_snapshot.json`)
  : "";
assert(entry !== undefined && fs.existsSync(snapshot), `Snapshot exists for ${tag}`);

const sqlText = fs.readFileSync(path.join(DRIZZLE_DIR, file), "utf8");
const stmts = statementsOf(sqlText);

// 2. ADD-only
assertDeepEqual(nonAdditive(stmts, NEW_TABLES), [], "Migration is ADD-only (no statement outside the allowed shapes)");
const created = stmts
  .map((s) => /^CREATE TABLE "([^"]+)"/i.exec(s)?.[1])
  .filter((x): x is string => Boolean(x));
assert(created.length === 6, `Exactly 6 CREATE TABLE statements (found ${created.length})`);
assert(sameSet(created, NEW_TABLES), `CREATE TABLE set is the six cleaning tables (${created.join(", ")})`);

// 3. Lock-step with src/lib/cleaning-rules.ts
const slotHeldStmt = stmts.find((s) => s.includes('"cleaning_requests_slot_held_uq"')) ?? "";
assert(/NOT IN \(/.test(slotHeldStmt), "cleaning_requests_slot_held_uq predicate is a NOT IN list");
const slotHeld = inListAfter(sqlText, "cleaning_requests_slot_held_uq") ?? [];
assert(
  sameSet(slotHeld, SLOT_RELEASING_STATUSES),
  `slot_held_uq list equals SLOT_RELEASING_STATUSES (${slotHeld.join(", ")})`
);
const roomOpen = inListAfter(sqlText, "cleaning_requests_room_open_uq") ?? [];
assert(sameSet(roomOpen, OPEN_STATUSES), `room_open_uq list equals OPEN_STATUSES (${roomOpen.join(", ")})`);
const statusValid = inListAfter(sqlText, "cleaning_requests_status_valid") ?? [];
assert(
  sameSet(statusValid, CLEANING_STATUSES),
  `status_valid CHECK list equals CLEANING_STATUSES (${statusValid.length} items)`
);

// 4. Every constraint and index name is present
const NAMES = [
  "cleaner_users_username_unique",
  "cleaning_settings_singleton",
  "cleaning_settings_window",
  "cleaning_settings_days",
  "cleaning_settings_horizon",
  "cleaning_slot_blocks_active_uq",
  "cleaning_slot_blocks_minute",
  "cleaning_slot_blocks_enable_pair",
  "cleaning_requests_slot_held_uq",
  "cleaning_requests_room_open_uq",
  "cleaning_requests_status_slot_idx",
  "cleaning_requests_room_slot_idx",
  "cleaning_requests_slot_idx",
  "cleaning_requests_status_valid",
  "cleaning_requests_slot_len",
  "cleaning_requests_slot_minute",
  "cleaning_requests_expiry",
  "cleaning_requests_done_when_awaiting",
  "cleaning_requests_done_pair",
  "cleaning_requests_completed_fields",
  "cleaning_requests_cleaner_when_worked",
  "cleaning_request_events_request_idx",
  "cleaning_request_events_actor",
  "cleaning_request_events_system_actor",
  "notifications_recipient",
  "notifications_student_idx",
  "notifications_cleaner_idx",
  "notifications_student_unread_idx",
  "notifications_cleaner_unread_idx",
];
const missing = NAMES.filter((n) => !sqlText.includes(`"${n}"`));
assert(missing.length === 0, `All ${NAMES.length} constraint/index names present${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`);

// 5. Column details
assert(sqlText.includes('"done_by_cleaner_id" integer'), '"done_by_cleaner_id" integer column present');
assert(
  /FOREIGN KEY \("done_by_cleaner_id"\) REFERENCES "public"\."cleaner_users"/.test(sqlText),
  "done_by_cleaner_id has a FOREIGN KEY to cleaner_users"
);
const cleanerStmt = stmts.find((s) => s.startsWith('CREATE TABLE "cleaner_users"')) ?? "";
assert(cleanerStmt.includes('"display_name" varchar(100) NOT NULL'), "cleaner_users.display_name is varchar(100) NOT NULL");
const cleanerPhone = /"phone" varchar\(10\)([^,\n]*)/.exec(cleanerStmt);
assert(cleanerPhone !== null && !/NOT NULL/i.test(cleanerPhone[1]), "cleaner_users.phone is varchar(10) and nullable");
const requestsStmt = stmts.find((s) => s.startsWith('CREATE TABLE "cleaning_requests"')) ?? "";
assert(
  /"phone" varchar\(10\) NOT NULL/.test(requestsStmt),
  "cleaning_requests.phone is NOT NULL (so the cleaner_users phone check must be scoped)"
);

// 6. Negative sanity checks on the helpers
assertDeepEqual(
  nonAdditive(['DROP TABLE "students"'], NEW_TABLES),
  ['DROP TABLE "students"'],
  "nonAdditive flags DROP TABLE students"
);
assertDeepEqual(
  nonAdditive(['ALTER TABLE "students" ADD COLUMN "x" integer'], NEW_TABLES),
  ['ALTER TABLE "students" ADD COLUMN "x" integer'],
  "nonAdditive flags ALTER TABLE students ADD COLUMN"
);
assertDeepEqual(
  nonAdditive(['CREATE INDEX "i" ON "students" ("id")'], NEW_TABLES),
  ['CREATE INDEX "i" ON "students" ("id")'],
  "nonAdditive flags an index on an existing table"
);
assertDeepEqual(
  nonAdditive(['ALTER TABLE "cleaning_requests" ALTER COLUMN "status" SET DATA TYPE text'], NEW_TABLES).length,
  1,
  "nonAdditive flags ALTER COLUMN even on a new table"
);
assertDeepEqual(
  nonAdditive(
    ['ALTER TABLE "notifications" ADD CONSTRAINT "f" FOREIGN KEY ("cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action'],
    NEW_TABLES
  ),
  [],
  "nonAdditive accepts a FK on a new table (ON DELETE/UPDATE actions are not DML)"
);
assert(!sameSet([...OPEN_STATUSES, "expired"], OPEN_STATUSES), "Set comparison reports a mismatch for an extra status");
assertDeepEqual(
  inListAfter('CREATE UNIQUE INDEX "x" ON "t" USING btree ("slot_start") WHERE "status" NOT IN (\'a\', \'b\')', "x"),
  ["a", "b"],
  "inListAfter skips the quoted-identifier column list and returns ['a','b']"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
