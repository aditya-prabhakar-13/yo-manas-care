/**
 * Schema/migration checks for the v4.0 pantry tables (SPEC v4.0 Data Model, ADR-v4-01).
 * Run: npx tsx tests/pantry-schema.test.ts
 *
 * Reads files only (no database). Proves that migration 0005 is additive only
 * (three new tables plus the five allowed notifications statements), that its
 * single hand-written statement is the documented settings-row seed, and that
 * the lists in its CHECK predicates stay in lock-step with
 * src/lib/pantry-rules.ts (the source of truth).
 */
import fs from "node:fs";
import path from "node:path";
import {
  PANTRY_STATUSES,
  PANTRY_ACTIVE_STATUS,
  PANTRY_CLOSERS,
  PANTRY_STAFF_ACTORS,
  PANTRY_AVAILABILITY_ACTIONS,
  PANTRY_REASON_MAX,
  PANTRY_SETTINGS_ID,
  PANTRY_ONE_ACTIVE_INDEX,
} from "../src/lib/pantry-rules";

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

// ── Pure helpers (statementsOf, inListAfter, sameSet as in cleaning-schema) ──

/** Split a drizzle migration into trimmed, non-empty statements. */
function statementsOf(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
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

/** The single documented hand-written statement in 0005 (data only). */
const SEED =
  'INSERT INTO "pantry_settings" ("id", "booking_enabled") VALUES (1, true) ON CONFLICT ("id") DO NOTHING;';

const NEW_TABLES = ["pantry_bookings", "pantry_settings", "pantry_availability_events"];

/** The only statements 0005 may run against the existing `notifications` table. */
const ALLOWED_NOTIFICATIONS: readonly RegExp[] = [
  /^ALTER TABLE "notifications" ALTER COLUMN "request_id" DROP NOT NULL;$/,
  /^ALTER TABLE "notifications" ADD COLUMN "pantry_booking_id" integer;$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_booking_id_pantry_bookings_id_fk" FOREIGN KEY \("pantry_booking_id"\) REFERENCES "public"\."pantry_bookings"\("id"\)(?: ON DELETE no action ON UPDATE no action)?;$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject" CHECK \(num_nonnulls\("notifications"\."request_id", "notifications"\."pantry_booking_id"\) = 1\);$/,
  /^ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_recipient" CHECK \("notifications"\."pantry_booking_id" IS NULL OR "notifications"\."recipient_type" = 'student'\);$/,
];

const DANGEROUS = /\b(RENAME|TRUNCATE|DELETE|UPDATE)\b|SET NOT NULL|SET DEFAULT|DROP (TABLE|COLUMN|INDEX|CONSTRAINT)/i;
/** FK referential actions ("ON DELETE no action") are not DML; drop them before the danger scan. */
const FK_ACTION = /\bON\s+(DELETE|UPDATE)\s+(NO\s+ACTION|CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT)\b/gi;

/**
 * Every statement other than the seed that is NOT one of: CREATE TABLE of a new
 * pantry table; ALTER TABLE <new table> ADD CONSTRAINT ... FOREIGN KEY;
 * CREATE [UNIQUE] INDEX ... ON <new table>; or one of the five allowed
 * notifications statements. Also every statement that renames, truncates,
 * deletes, updates, sets NOT NULL or a default, or drops a table, column,
 * index or constraint.
 */
function pantryNonAdditive(stmts: string[]): string[] {
  const isNew = (name: string) => NEW_TABLES.includes(name);
  return stmts.filter((stmt) => {
    if (stmt === SEED) return false;
    const scan = stmt.replace(FK_ACTION, "");
    if (DANGEROUS.test(scan)) return true;
    if (ALLOWED_NOTIFICATIONS.some((re) => re.test(stmt))) return false;
    let m = /^CREATE TABLE "([^"]+)"/i.exec(stmt);
    if (m) return !isNew(m[1]);
    m = /^ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY\b/i.exec(stmt);
    if (m) return !isNew(m[1]);
    m = /^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?"[^"]+" ON "([^"]+)"/i.exec(stmt);
    if (m) return !isNew(m[1]);
    return true;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n🍳 Pantry schema migration checks\n");

// 1. Locate the migration
console.log("── 1. Locate ──────────────────────────────────────────────────");
const journal = JSON.parse(
  fs.readFileSync(path.join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")
) as { entries: { idx: number; tag: string }[] };

const sqlFiles = fs.readdirSync(DRIZZLE_DIR).filter((f) => f.endsWith(".sql"));
const matches = sqlFiles.filter((f) =>
  fs.readFileSync(path.join(DRIZZLE_DIR, f), "utf8").includes('CREATE TABLE "pantry_bookings"')
);
assert(matches.length === 1, `Exactly one migration creates pantry_bookings (found: ${matches.join(", ") || "none"})`);
if (matches.length !== 1) {
  console.error("\n❌ Cannot continue without the pantry migration");
  process.exit(1);
}
const file = matches[0];
const tag = file.replace(/\.sql$/, "");
const entry = journal.entries.find((e) => e.tag === tag);
assert(entry !== undefined, `Journal lists the migration tag ${tag}`);
assert(entry?.idx === 5, `The pantry migration is journal idx 5 (is ${entry?.idx})`);
assert(journal.entries.length === 6, `Journal has exactly 6 entries (has ${journal.entries.length})`);
const snapshotPath = path.join(DRIZZLE_DIR, "meta", "0005_snapshot.json");
assert(fs.existsSync(snapshotPath), "drizzle/meta/0005_snapshot.json exists");

const sqlText = fs.readFileSync(path.join(DRIZZLE_DIR, file), "utf8");
const stmts = statementsOf(sqlText);

// 2. Seed pin
console.log("\n── 2. Seed pin ────────────────────────────────────────────────");
assert(stmts[stmts.length - 1] === SEED, "The last statement is exactly the settings-row seed INSERT");
const inserts = stmts.filter((s) => /\bINSERT\b/i.test(s));
assertDeepEqual(inserts, [SEED], "The seed is the only statement containing INSERT");
const seedId = /VALUES \((\d+),/.exec(SEED);
assert(seedId !== null && Number(seedId[1]) === PANTRY_SETTINGS_ID, `The seeded id equals PANTRY_SETTINGS_ID (${PANTRY_SETTINGS_ID})`);

// 3. Additive only
console.log("\n── 3. Additive only ───────────────────────────────────────────");
assertDeepEqual(pantryNonAdditive(stmts), [], "Every statement is additive (or the seed, or one of the 5 allowed notifications statements)");
ALLOWED_NOTIFICATIONS.forEach((re, i) => {
  const n = stmts.filter((s) => re.test(s)).length;
  assert(n === 1, `Allowed notifications statement #${i + 1} is present exactly once (found ${n})`);
});

// 4. Shape
console.log("\n── 4. Shape ───────────────────────────────────────────────────");
const created = stmts
  .map((s) => /^CREATE TABLE "([^"]+)"/.exec(s)?.[1])
  .filter((x): x is string => x !== undefined);
assert(created.length === 3, `Exactly 3 CREATE TABLE statements (found ${created.length})`);
assert(sameSet(created, NEW_TABLES), `The created tables are ${NEW_TABLES.join(", ")}`);

const uqStmt = stmts.find((s) => s.includes(`"${PANTRY_ONE_ACTIVE_INDEX}"`) && s.startsWith("CREATE")) ?? "";
assert(
  uqStmt.startsWith(`CREATE UNIQUE INDEX "${PANTRY_ONE_ACTIVE_INDEX}" ON "pantry_bookings"`),
  `${PANTRY_ONE_ACTIVE_INDEX} is a UNIQUE INDEX on pantry_bookings`
);
assert(
  uqStmt.endsWith(`WHERE "pantry_bookings"."status" = '${PANTRY_ACTIVE_STATUS}';`),
  `${PANTRY_ONE_ACTIVE_INDEX} is partial: WHERE status = '${PANTRY_ACTIVE_STATUS}'`
);

const bookingsStmt = stmts.find((s) => s.startsWith('CREATE TABLE "pantry_bookings"')) ?? "";
const settingsStmt = stmts.find((s) => s.startsWith('CREATE TABLE "pantry_settings"')) ?? "";
const eventsStmt = stmts.find((s) => s.startsWith('CREATE TABLE "pantry_availability_events"')) ?? "";
assert(
  bookingsStmt.includes(`"close_reason" varchar(${PANTRY_REASON_MAX})`),
  `pantry_bookings.close_reason is varchar(${PANTRY_REASON_MAX})`
);
assert(
  settingsStmt.includes(`"disabled_reason" varchar(${PANTRY_REASON_MAX})`),
  `pantry_settings.disabled_reason is varchar(${PANTRY_REASON_MAX})`
);
assert(
  eventsStmt.includes(`"reason" varchar(${PANTRY_REASON_MAX})`),
  `pantry_availability_events.reason is varchar(${PANTRY_REASON_MAX})`
);
assert(settingsStmt.includes('"booking_enabled" boolean DEFAULT true NOT NULL'), '"booking_enabled" boolean DEFAULT true NOT NULL');
assert(
  settingsStmt.length > 0 && !/enabled_by|enabled_at/.test(settingsStmt),
  "pantry_settings has no enabled_by / enabled_at column (Enable clears the disabled fields)"
);

// 5. Lock-step with pantry-rules.ts
console.log("\n── 5. Lock-step with pantry-rules.ts ──────────────────────────");
const lockStep: [string, readonly string[], string][] = [
  ["pantry_bookings_status_valid", PANTRY_STATUSES, "PANTRY_STATUSES"],
  ["pantry_bookings_closed_by_valid", PANTRY_CLOSERS, "PANTRY_CLOSERS"],
  ["pantry_availability_events_action", PANTRY_AVAILABILITY_ACTIONS, "PANTRY_AVAILABILITY_ACTIONS"],
  ["pantry_availability_events_actor", PANTRY_STAFF_ACTORS, "PANTRY_STAFF_ACTORS"],
  ["pantry_settings_disabled_fields", PANTRY_STAFF_ACTORS, "PANTRY_STAFF_ACTORS"],
];
for (const [name, expected, label] of lockStep) {
  const list = inListAfter(sqlText, name);
  assert(
    list !== null && sameSet(list, expected),
    `${name} IN list equals ${label} (sql: ${JSON.stringify(list)}, ts: ${JSON.stringify(expected)})`
  );
}

const NAMES = [
  "pantry_bookings_one_active_uq",
  "pantry_bookings_student_idx",
  "pantry_bookings_started_idx",
  "pantry_bookings_status_valid",
  "pantry_bookings_closed_by_valid",
  "pantry_bookings_lifecycle",
  "pantry_bookings_end_after_start",
  "pantry_bookings_boarder_close",
  "pantry_settings_singleton",
  "pantry_settings_disabled_fields",
  "pantry_availability_events_action",
  "pantry_availability_events_actor",
  "pantry_availability_events_reason",
  "pantry_availability_events_created_idx",
  "notifications_subject",
  "notifications_pantry_recipient",
];
const missingNames = NAMES.filter((n) => !sqlText.includes(`"${n}"`));
assertDeepEqual(missingNames, [], `Every constraint and index name appears (${NAMES.length})`);
assert(PANTRY_ONE_ACTIVE_INDEX === "pantry_bookings_one_active_uq", "PANTRY_ONE_ACTIVE_INDEX names the partial unique index");

// 6. Snapshot
console.log("\n── 6. Snapshot ────────────────────────────────────────────────");
type SnapCol = { notNull: boolean };
const snapshot = fs.existsSync(snapshotPath)
  ? (JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
      tables: Record<string, { columns: Record<string, SnapCol> }>;
    })
  : { tables: {} as Record<string, { columns: Record<string, SnapCol> }> };
const notifCols = snapshot.tables["public.notifications"]?.columns ?? {};
assert(notifCols.request_id?.notNull === false, "Snapshot: notifications.request_id is nullable");
assert(notifCols.pantry_booking_id?.notNull === false, "Snapshot: notifications.pantry_booking_id exists and is nullable");
for (const t of NEW_TABLES) {
  assert(snapshot.tables[`public.${t}`] !== undefined, `Snapshot has public.${t}`);
}

// 7. Negative sanity checks on the helpers
console.log("\n── 7. Negative sanity ─────────────────────────────────────────");
const fakes = [
  'DROP TABLE "students";',
  'ALTER TABLE "students" ADD COLUMN "x" integer;',
  'ALTER TABLE "notifications" ALTER COLUMN "student_id" DROP NOT NULL;',
  'ALTER TABLE "notifications" ADD COLUMN "pantry_booking_id" integer NOT NULL;',
  'CREATE INDEX "i" ON "students" ("id");',
  'DELETE FROM "notifications";',
  'INSERT INTO "pantry_settings" ("id", "booking_enabled") VALUES (2, true);',
];
for (const fake of fakes) {
  assertDeepEqual(pantryNonAdditive([fake]), [fake], `pantryNonAdditive flags ${fake}`);
}
assertDeepEqual(pantryNonAdditive([SEED]), [], "pantryNonAdditive accepts the seed");
assertDeepEqual(
  pantryNonAdditive([
    'ALTER TABLE "pantry_bookings" ADD CONSTRAINT "f" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;',
  ]).length,
  0,
  "pantryNonAdditive accepts a FK on a new table (ON DELETE/UPDATE actions are not DML)"
);
assert(!sameSet([...PANTRY_STATUSES, "cancelled"], PANTRY_STATUSES), "sameSet reports a mismatch for PANTRY_STATUSES plus cancelled");
assertDeepEqual(
  inListAfter('CONSTRAINT "x" CHECK ("t"."a" IS NULL OR "t"."a" IN (\'p\', \'q\'))', "x"),
  ["p", "q"],
  "inListAfter returns ['p','q']"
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
