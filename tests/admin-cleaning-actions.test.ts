/**
 * Source-level guard tests for the admin cleaning schedule action and the
 * admin cleaning data layer (REQ-54, REQ-55, NFR-11).
 * Run: npx tsx tests/admin-cleaning-actions.test.ts
 *
 * Reads source files only; executes no DB query. Every check is a named
 * matcher that runs on the real source AND on a negative sample, and the
 * sample must be flagged, so no check can pass vacuously.
 */
import { readFileSync } from "fs";
import path from "path";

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

const ROOT = path.join(__dirname, "..");
function read(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf-8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
}

/** Source without block and line comments, so prose never trips a matcher. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const ACTION_RAW = read("src/actions/cleaning-schedule.ts");
const ACTION = stripComments(ACTION_RAW);
const DATA_RAW = read("src/lib/admin-cleaning-db.ts");
const DATA = stripComments(DATA_RAW);

// ─────────────────────────────────────────────────────────────────────────────
// SOURCE HELPERS (functionBody and callArgs as in cleaner-todo-actions.test.ts)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Source of function NAME, from its declaration to the first `}` alone on a
 * line (a destructured parameter list closes with `}: Type) {`, not alone).
 */
function functionBody(src: string, name: string): string {
  const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}\\s*\\(`).exec(src);
  if (!m) return "";
  const rest = src.slice(m.index);
  const end = rest.search(/\n\}(?=\n|$)/);
  return end === -1 ? rest : rest.slice(0, end + 2);
}

/** Text between the bracket at `open` and its matching closer (exclusive). */
function balanced(src: string, open: number): string | null {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const opener = src[open];
  const closer = pairs[opener];
  if (!closer) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === opener) depth++;
    else if (src[i] === closer) {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

/** Arguments text of every call to NAME (not a suffix of a longer identifier). */
function callArgs(src: string, name: string): string[] {
  const re = new RegExp(`(?<![\\w$.])${name.replace(/\./g, "\\.")}\\(`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const args = balanced(src, m.index + m[0].length - 1);
    if (args !== null) out.push(args.trim());
  }
  return out;
}

/** Index of the first call `NAME(` (not a suffix of a longer identifier), or -1. */
function callIndex(src: string, name: string): number {
  const m = new RegExp(`(?<![\\w$.])${name.replace(/\./g, "\\.")}\\(`).exec(src);
  return m ? m.index : -1;
}

/** True when every call appears, and the first call of each comes after the previous one's. */
function inOrder(body: string, calls: string[]): boolean {
  let prev = -1;
  for (const c of calls) {
    const idx = callIndex(body, c);
    if (idx === -1 || idx <= prev) return false;
    prev = idx;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (action)
// ─────────────────────────────────────────────────────────────────────────────
function exportedAsyncFunctions(src: string): string[] {
  return [...src.matchAll(/export\s+async\s+function\s+(\w+)/g)].map((m) => m[1]);
}

/** The first await is the admin guard, assigned to `session` and null-checked right after. */
function guardFirst(body: string): boolean {
  const first = body.search(/\bawait\b/);
  if (first === -1) return false;
  if (!/^await\s+getVerifiedAdminSession\(/.test(body.slice(first))) return false;
  return /const\s+session\s*=\s*await\s+getVerifiedAdminSession\(\s*\)\s*;\s*if\s*\(\s*!session\s*\)/.test(body);
}

const ACTION_ORDER = [
  "getVerifiedAdminSession",
  "parseScheduleForm",
  "getScheduleSettings",
  "sameSchedule",
  "saveCleaningSchedule",
  "revalidatePath",
];

/** saveCleaningSchedule's input takes the admin id from the verified session. */
function adminIdFromSession(body: string): boolean {
  const args = callArgs(body, "saveCleaningSchedule");
  return args.length === 1 && /\badminId:\s*session\.adminId\b/.test(args[0]);
}

const FIELD_ARG = /^SCHEDULE_FIELDS\.(firstSlot|dayEnd|workingDays|horizonDays)$/;

/** Offending formData reads: any key other than the four SCHEDULE_FIELDS, or any other formData access. */
function badFormDataReads(src: string): string[] {
  const bad: string[] = [];
  for (const a of [...callArgs(src, "formData.get"), ...callArgs(src, "formData.getAll")]) {
    if (!FIELD_ARG.test(a)) bad.push(a);
  }
  for (const m of src.matchAll(/(?<![\w$])formData\b(?!\s*:)(\s*\.\s*\w+)?/g)) {
    const member = (m[1] ?? "").replace(/\s/g, "");
    if (member !== ".get" && member !== ".getAll") bad.push(m[0]);
  }
  return bad;
}

function usedFieldKeys(src: string): Set<string> {
  const keys = new Set<string>();
  for (const a of [...callArgs(src, "formData.get"), ...callArgs(src, "formData.getAll")]) {
    const m = FIELD_ARG.exec(a);
    if (m) keys.add(m[1]);
  }
  return keys;
}

const ACTION_FORBIDDEN: Array<[string, RegExp]> = [
  ["recordAuditLog", /(?<![\w$])recordAuditLog\b/],
  ["redirect(", /(?<![\w$.])redirect\s*\(/],
  ["db.", /(?<![\w$.])db\./],
];

function actionForbidden(src: string): string[] {
  return ACTION_FORBIDDEN.filter(([, re]) => re.test(src)).map(([label]) => label);
}

/** The unchanged branch (sameSchedule → unchanged: true) returns before the save. */
function unchangedBeforeSave(body: string): boolean {
  const same = callIndex(body, "sameSchedule");
  const unchanged = body.search(/return\s*\{\s*success:\s*true,\s*unchanged:\s*true\s*\}/);
  const save = callIndex(body, "saveCleaningSchedule");
  return same !== -1 && unchanged !== -1 && save !== -1 && same < unchanged && unchanged < save;
}

const REVALIDATED = [
  "/admin/cleaning/schedule",
  "/admin/cleaning/slots",
  "/admin/cleaning/audit",
  "/cleaning",
  "/cleaner",
  "/cleaner/slots",
];

function revalidatedPaths(body: string): Set<string> {
  return new Set(callArgs(body, "revalidatePath").map((a) => a.replace(/^["'`]|["'`]$/g, "")));
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (data layer)
// ─────────────────────────────────────────────────────────────────────────────
const USE_SERVER = /["']use server["']/;

const DATA_FORBIDDEN: Array<[string, RegExp]> = [
  ["students.rollNumber", /students\.rollNumber/],
  ["passwordHash", /passwordHash/],
  ["db.transaction", /db\.transaction/],
  ["recordAuditLog", /recordAuditLog/],
  ["sql.raw", /sql\.raw/],
  ["bare .select()", /\.select\(\s*\)/],
];

function dataForbidden(src: string): string[] {
  return DATA_FORBIDDEN.filter(([, re]) => re.test(src)).map(([label]) => label);
}

/** The actor join for TYPE is guarded by `eq(<events>.actorType, "TYPE")`. */
function actorGuarded(body: string, type: string): boolean {
  return new RegExp(`eq\\(\\s*[\\w$.]*actorType\\s*,\\s*"${type}"\\s*\\)`).test(body);
}

function pageSize(src: string, name: string): number | null {
  const m = new RegExp(`export const ${name}\\s*=\\s*(\\d+)\\s*;`).exec(src);
  return m ? Number(m[1]) : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
console.log("🧪 Admin cleaning schedule action and data layer\n");

// ── 1. Action file ──────────────────────────────────────────────────────────
console.log("1. src/actions/cleaning-schedule.ts");
const BODY = functionBody(ACTION, "updateCleaningScheduleAction");
assert(BODY.length > 0, "updateCleaningScheduleAction body found");
assert(/^\s*["']use server["']/.test(ACTION_RAW), 'action file starts with "use server"');

const exported = exportedAsyncFunctions(ACTION);
assert(
  exported.length === 1 && exported[0] === "updateCleaningScheduleAction",
  `exactly one exported async function, updateCleaningScheduleAction (found ${exported.join(", ")})`
);
assert(
  exportedAsyncFunctions("export async function a() {}\nexport async function b() {}").length === 2,
  "negative: a second exported action is counted"
);

assert(guardFirst(BODY), "first await is getVerifiedAdminSession( and is followed by if (!session)");
assert(
  !guardFirst("{\n  const x = await parse();\n  const session = await getVerifiedAdminSession();\n  if (!session) return {};\n"),
  "negative: a guard that is not the first await is flagged"
);
assert(
  !guardFirst("{\n  const session = await getVerifiedAdminSession();\n  const p = parse();\n"),
  "negative: a guard result that is never checked is flagged"
);

assert(inOrder(BODY, ACTION_ORDER), `call order: ${ACTION_ORDER.join(" → ")}`);
assert(
  !inOrder(
    "getVerifiedAdminSession(); saveCleaningSchedule(x); parseScheduleForm(y); getScheduleSettings(); sameSchedule(a, b); revalidatePath(p);",
    ACTION_ORDER
  ),
  "negative: save before parse fails inOrder"
);
assert(
  !inOrder("getVerifiedAdminSession(); parseScheduleForm(y); saveCleaningSchedule(x); revalidatePath(p);", ACTION_ORDER),
  "negative: a missing call fails inOrder"
);

assert(adminIdFromSession(BODY), "saveCleaningSchedule input has adminId: session.adminId");
assert(
  !adminIdFromSession('saveCleaningSchedule({ adminId: Number(formData.get("adminId")), schedule, now })'),
  "negative: an admin id from formData is flagged"
);

const badReads = badFormDataReads(BODY);
assert(badReads.length === 0, `formData is read only through the four SCHEDULE_FIELDS keys${badReads.length ? ` (offenders: ${badReads.join(", ")})` : ""}`);
const keys = usedFieldKeys(BODY);
assert(
  ["firstSlot", "dayEnd", "workingDays", "horizonDays"].every((k) => keys.has(k)),
  `all four SCHEDULE_FIELDS keys are read (found ${[...keys].join(", ")})`
);
assert(
  callArgs(BODY, "formData.getAll").some((a) => a === "SCHEDULE_FIELDS.workingDays"),
  "workingDays is read with formData.getAll"
);
assert(badFormDataReads('formData.get("adminId")').length > 0, 'negative: formData.get("adminId") is flagged');
assert(
  badFormDataReads("formData.get(SCHEDULE_FIELDS.updatedBy)").length > 0,
  "negative: an unknown SCHEDULE_FIELDS key is flagged"
);
assert(
  badFormDataReads("const all = Object.fromEntries(formData.entries());").length > 0,
  "negative: formData.entries() is flagged"
);

const forbidden = actionForbidden(ACTION);
assert(forbidden.length === 0, `no recordAuditLog, redirect( or db. in the action file${forbidden.length ? ` (found: ${forbidden.join(", ")})` : ""}`);
assert(
  actionForbidden('recordAuditLog({ actorId: session.username, action: "x" });').includes("recordAuditLog"),
  "negative: recordAuditLog is flagged"
);
assert(actionForbidden('redirect("/admin");').includes("redirect("), "negative: redirect( is flagged");
assert(actionForbidden("await db.insert(auditLog)").includes("db."), "negative: db. is flagged");

assert(unchangedBeforeSave(BODY), "the unchanged branch returns before saveCleaningSchedule(");
assert(
  !unchangedBeforeSave(
    "const ok = await saveCleaningSchedule(x);\nif (sameSchedule(a, b)) {\n  return { success: true, unchanged: true };\n}"
  ),
  "negative: an unchanged check after the save is flagged"
);

const paths = revalidatedPaths(BODY);
for (const p of REVALIDATED) assert(paths.has(p), `revalidatePath("${p}")`);
assert(!revalidatedPaths('revalidatePath("/cleaning");').has("/cleaner"), "negative: a missing path is not reported present");

// ── 2. Data layer ───────────────────────────────────────────────────────────
console.log("\n2. src/lib/admin-cleaning-db.ts");
assert(!USE_SERVER.test(DATA_RAW), 'not a "use server" file');
assert(USE_SERVER.test('"use server";\nexport async function x() {}'), 'negative: a "use server" sample is detected');

const FUNCS = [
  "getScheduleSettings",
  "saveCleaningSchedule",
  "listAdminBookings",
  "getAdminBookingDetail",
  "listCleanerOptions",
  "listCleaningAudit",
];
for (const f of FUNCS) {
  assert(new RegExp(`export async function ${f}\\s*\\(`).test(DATA), `exports async ${f}`);
}

const LIST = functionBody(DATA, "listAdminBookings");
const AUDIT = functionBody(DATA, "listCleaningAudit");
const SAVE = functionBody(DATA, "saveCleaningSchedule");
const DETAIL = functionBody(DATA, "getAdminBookingDetail");
assert(callIndex(LIST, "adminBookingWhere") !== -1, "listAdminBookings calls adminBookingWhere(");
assert(callIndex(AUDIT, "adminAuditWhere") !== -1, "listCleaningAudit calls adminAuditWhere(");
assert(callIndex(SAVE, "buildScheduleUpsertSql") !== -1, "saveCleaningSchedule calls buildScheduleUpsertSql(");
assert(callIndex(AUDIT, "adminBookingWhere") === -1, "negative: listCleaningAudit does not call adminBookingWhere(");
assert(callIndex("const where = and(eq(a, b));", "adminBookingWhere") === -1, "negative: a hand-built WHERE is not taken for adminBookingWhere(");

const dataBad = dataForbidden(DATA);
assert(
  dataBad.length === 0,
  `no students.rollNumber, passwordHash, db.transaction, recordAuditLog, sql.raw or bare .select()${dataBad.length ? ` (found: ${dataBad.join(", ")})` : ""}`
);
assert(dataForbidden("select({ rollNumber: students.rollNumber })").includes("students.rollNumber"), "negative: rollNumber: students.rollNumber is flagged");
assert(dataForbidden("select({ h: cleanerUsers.passwordHash })").includes("passwordHash"), "negative: passwordHash is flagged");
assert(dataForbidden("await db.transaction(async (tx) => {})").includes("db.transaction"), "negative: db.transaction is flagged");
assert(dataForbidden("db.select().from(cleanerUsers)").includes("bare .select()"), "negative: a bare .select() is flagged");

for (const t of ["boarder", "cleaner", "smc"]) {
  assert(actorGuarded(DETAIL, t), `getAdminBookingDetail guards the ${t} actor join with actorType "${t}"`);
}
assert(
  !actorGuarded(".leftJoin(students, eq(students.id, e.actorId))", "boarder"),
  "negative: an actor join without the actorType guard is flagged"
);
assert((DETAIL.match(/\.leftJoin\(/g) ?? []).length >= 7, "getAdminBookingDetail uses left joins (4 on the request, 3 on the events)");

assert(pageSize(DATA, "ADMIN_BOOKINGS_PAGE_SIZE") === 25, "ADMIN_BOOKINGS_PAGE_SIZE = 25");
assert(pageSize(DATA, "ADMIN_AUDIT_PAGE_SIZE") === 50, "ADMIN_AUDIT_PAGE_SIZE = 50");
assert(pageSize("export const ADMIN_AUDIT_PAGE_SIZE = 500;", "ADMIN_AUDIT_PAGE_SIZE") !== 50, "negative: a page size of 500 is not 50");

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
