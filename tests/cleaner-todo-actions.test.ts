/**
 * Source-level guard tests for the cleaner To-do data layer and actions
 * (REQ-47, REQ-48, REQ-49, REQ-50, NFR-10, NFR-11).
 * Run: npx tsx tests/cleaner-todo-actions.test.ts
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

const ACTIONS = stripComments(read("src/actions/cleaner-todo.ts"));
const DATA = stripComments(read("src/lib/cleaner-todo-db.ts"));

// ─────────────────────────────────────────────────────────────────────────────
// SOURCE HELPERS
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

/** Top-level comma-separated elements of an array literal's inner text. */
function topLevelElements(items: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(items.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = items.slice(start).trim();
  if (last !== "") out.push(last);
  return out;
}

/** Every sql`…` template (to its closing backtick, skipping ${…}). */
function sqlTemplates(src: string): string[] {
  const out: string[] = [];
  const re = /(?<![\w$])sql(?:<[^>]*>)?`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let i = m.index + m[0].length;
    let depth = 0;
    for (; i < src.length; i++) {
      if (depth === 0 && src[i] === "`") break;
      if (src[i] === "$" && src[i + 1] === "{") {
        depth++;
        i++;
      } else if (depth > 0 && src[i] === "{") depth++;
      else if (depth > 0 && src[i] === "}") depth--;
    }
    out.push(src.slice(m.index, i + 1));
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (each returns offender messages; [] means clean)
// ─────────────────────────────────────────────────────────────────────────────
const RUNNERS = [
  "activateCleaningRequest",
  "markCleaningRequestDone",
  "denyCleaningRequest",
  "disableCleaningSlot",
  "enableCleaningSlot",
];

/** The first await of an action body must be getActiveCleaner(. */
function firstAwaitOffenders(body: string): string[] {
  if (body === "") return ["action not found"];
  const at = body.search(/\bawait\b/);
  if (at === -1) return ["no await"];
  return /^await\s+getActiveCleaner\s*\(/.test(body.slice(at))
    ? []
    : [`first await is "${body.slice(at, at + 40).replace(/\s+/g, " ")}"`];
}

/** Each call in `order` must appear in `body`, in that order. */
function callOrderOffenders(body: string, order: string[]): string[] {
  let last = -1;
  for (const call of order) {
    const at = body.indexOf(`${call}(`);
    if (at === -1) return [`missing ${call}(`];
    if (at < last) return [`${call}( comes too early`];
    last = at;
  }
  return [];
}

/** Exactly one runner call, the expected one, taking cleanerId from the session. */
function runnerOffenders(body: string, expected: string): string[] {
  const out: string[] = [];
  for (const r of RUNNERS) {
    const calls = callArgs(body, r);
    if (r === expected) {
      if (calls.length !== 1) out.push(`${r}( called ${calls.length} times`);
      else if (!/\bcleanerId:\s*cleaner\.cleanerUserId\b/.test(calls[0])) {
        out.push(`${r}( does not pass cleanerId: cleaner.cleanerUserId`);
      }
    } else if (calls.length > 0) {
      out.push(`unexpected ${r}(`);
    }
  }
  return out;
}

const FORBIDDEN_FIELD = /cleanerId|status|\bto\b|room/i;

/** formData reads of a cleaner id, a status, a target state or a room. */
function forbiddenFieldOffenders(src: string): string[] {
  const out: string[] = [];
  const re = /formData\.get\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (FORBIDDEN_FIELD.test(m[1])) out.push(`formData.get(${m[1]})`);
  }
  return out;
}

/** redirect( lexically inside a try { … } block (redirect throws). */
function redirectInTryOffenders(src: string): string[] {
  const out: string[] = [];
  const re = /\btry\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const block = balanced(src, m.index + m[0].length - 1) ?? "";
    if (/(?<![\w$.])redirect\(/.test(block)) out.push(`redirect inside try at offset ${m.index}`);
  }
  return out;
}

/**
 * Every redirect( argument is CLEANER_PATHS.todo or exactly one cleanerHref(…)
 * call.
 */
function redirectArgOffenders(src: string): string[] {
  const out: string[] = [];
  const args = callArgs(src, "redirect");
  if (args.length === 0) out.push("no redirect( calls");
  for (const arg of args) {
    if (arg === "CLEANER_PATHS.todo") continue;
    if (arg.startsWith("cleanerHref(")) {
      const inner = balanced(arg, "cleanerHref".length);
      if (inner !== null && `cleanerHref(${inner})` === arg) continue;
    }
    out.push(`redirect(${arg.slice(0, 40)})`);
  }
  return out;
}

/** Every call in `required` is present in the body. */
function requiredCallOffenders(body: string, required: string[]): string[] {
  return required.filter((c) => callArgs(body, c).length === 0).map((c) => `missing ${c}(`);
}

/**
 * The body runs a db.batch whose FIRST element takes the slot lock, and every
 * buildDisableSlotSql( sits inside such a lock-first batch.
 */
function lockFirstBatchOffenders(body: string): string[] {
  if (body === "") return ["runner not found"];
  const batches: string[] = [];
  const re = /db\.batch\(\s*\[/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const items = balanced(body, m.index + m[0].length - 1);
    if (items !== null) batches.push(items);
  }
  if (batches.length === 0) return ["no db.batch(["];
  const lockFirst = batches.filter((items) => {
    const first = topLevelElements(items)[0] ?? "";
    return /buildSlotLockSql\(/.test(first);
  });
  if (lockFirst.length === 0) return ["no batch starts with buildSlotLockSql("];
  const disableTotal = callArgs(body, "buildDisableSlotSql").length;
  const disableInLocked = lockFirst.reduce((n, items) => n + callArgs(items, "buildDisableSlotSql").length, 0);
  if (disableTotal === 0) return ["no buildDisableSlotSql("];
  return disableTotal === disableInLocked ? [] : ["buildDisableSlotSql( outside a lock-first batch"];
}

/** No transaction API, no DB clock, no Date bound inside a raw sql template. */
function rawTimeOffenders(src: string): string[] {
  const out: string[] = [];
  if (src.includes("db.transaction")) out.push("db.transaction");
  if (src.includes("now()")) out.push("now()");
  for (const t of sqlTemplates(src)) {
    if (/\$\{\s*[\w.]*\bnow\s*\}/.test(t)) out.push(`now bound in ${t.slice(0, 40)}`);
    if (t.includes("new Date(")) out.push(`new Date( in ${t.slice(0, 40)}`);
  }
  return out;
}

/** A roll number anywhere in the given source. */
function rollNumberOffenders(src: string): string[] {
  return /rollNumber|roll_number/.test(src) ? ["mentions rollNumber"] : [];
}

/** listCleanerDay only reads and returns occupants/phones for booked requests. */
function bookedOnlyOffenders(body: string): string[] {
  if (body === "") return ["listCleanerDay not found"];
  const out: string[] = [];
  if (!/\.filter\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.status === "booked"\s*\)/.test(body)) {
    out.push("occupant lookup is not limited to booked requests");
  }
  if (!/bookingPhone:\s*booked\s*\?/.test(body)) out.push("bookingPhone is not limited to booked");
  if (!/occupants:\s*booked\s*\?/.test(body)) out.push("occupants are not limited to booked");
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
console.log("🧪 Cleaner To-do actions & data layer (source guards)\n");

const ACTION_RUNNER: Record<string, string> = {
  activateCleaningAction: "activateCleaningRequest",
  markCleaningDoneAction: "markCleaningRequestDone",
  denyCleaningAction: "denyCleaningRequest",
  disableCleaningSlotAction: "disableCleaningSlot",
  enableCleaningSlotAction: "enableCleaningSlot",
};

console.log("1. Guard, sweep, runner and session id per action");
for (const [action, runner] of Object.entries(ACTION_RUNNER)) {
  const body = functionBody(ACTIONS, action);
  assert(body !== "", `${action} exists`);
  const fa = firstAwaitOffenders(body);
  assert(fa.length === 0, `${action}: first await is getActiveCleaner(${fa.length ? ` (${fa.join(", ")})` : ""}`);
  const order = callOrderOffenders(body, ["getActiveCleaner", "safeExpirySweep", runner]);
  assert(order.length === 0, `${action}: guard, then sweep, then ${runner}(${order.length ? ` (${order.join(", ")})` : ""}`);
  const run = runnerOffenders(body, runner);
  assert(run.length === 0, `${action}: calls only ${runner}( with cleanerId: cleaner.cleanerUserId${run.length ? ` (${run.join(", ")})` : ""}`);
}
{
  const exported = ACTIONS.match(/^export\s+async\s+function\s+\w+/gm) ?? [];
  assert(exported.length === 5, `exactly five exported actions (found ${exported.length})`);
  const ff = forbiddenFieldOffenders(ACTIONS);
  assert(ff.length === 0, `no formData.get of cleanerId, status, to, room or roomKey${ff.length ? ` (${ff.join(", ")})` : ""}`);
  assert(/formData\.get\(/.test(ACTIONS), "the actions file has formData.get calls to scan");
  const inTry = redirectInTryOffenders(ACTIONS);
  assert(inTry.length === 0, `no redirect( inside a try block${inTry.length ? ` (${inTry.join(", ")})` : ""}`);
  assert((ACTIONS.match(/\btry\s*\{/g) ?? []).length === 5, "each action has one try block to scan");
  const ra = redirectArgOffenders(ACTIONS);
  assert(ra.length === 0, `every redirect( is CLEANER_PATHS.todo or cleanerHref(…)${ra.length ? ` (${ra.join(", ")})` : ""}`);
}

console.log("\n1b. No mark-read action (opening /cleaner/notifications marks read)");
{
  /** Anything in an actions file that would mark notifications read from a POST. */
  const markReadActionOffenders = (src: string): string[] =>
    ["markCleanerNotificationsReadAction", "markNotificationsRead", "parseUpToId", "NOTIFICATION_FIELDS", "NOTIFICATION_PATHS"].filter((n) =>
      new RegExp(`\\b${n}\\b`).test(src)
    );
  const found = markReadActionOffenders(ACTIONS);
  assert(found.length === 0, `the actions file has no mark-read action, call, bound or notifications redirect${found.length ? ` (found: ${found.join(", ")})` : ""}`);
  assert(
    markReadActionOffenders(`export async function markCleanerNotificationsReadAction(formData: FormData) {}`).length > 0,
    "negative: a mark-read action is flagged"
  );
  const guardLater = `export async function activateCleaningAction(formData: FormData): Promise<void> {
  await safeExpirySweep(now);
  const cleaner = await getActiveCleaner();
}`;
  assert(firstAwaitOffenders(guardLater).length > 0, "negative: the sweep before the guard is flagged");
  assert(redirectArgOffenders(`redirect(NOTIFICATION_PATHS.cleaner);`).length > 0, "negative: redirect(NOTIFICATION_PATHS.cleaner) is no longer an allowed action redirect");
}

console.log("\n2. Parsing per action");
{
  const deny = requiredCallOffenders(functionBody(ACTIONS, "denyCleaningAction"), ["parseRequestId", "parseDenyReason", "parseAlsoClose"]);
  assert(deny.length === 0, `deny parses the request id, reason and alsoClose${deny.length ? ` (${deny.join(", ")})` : ""}`);
  const dis = requiredCallOffenders(functionBody(ACTIONS, "disableCleaningSlotAction"), ["parseSlotField", "validateSlotChoice"]);
  assert(dis.length === 0, `disable parses and validates the slot${dis.length ? ` (${dis.join(", ")})` : ""}`);
  const en = requiredCallOffenders(functionBody(ACTIONS, "enableCleaningSlotAction"), ["parseSlotField"]);
  assert(en.length === 0, `enable parses the slot${en.length ? ` (${en.join(", ")})` : ""}`);
  for (const a of ["activateCleaningAction", "markCleaningDoneAction"]) {
    const r = requiredCallOffenders(functionBody(ACTIONS, a), ["parseRequestId"]);
    assert(r.length === 0, `${a} parses the request id${r.length ? ` (${r.join(", ")})` : ""}`);
  }
  assert(
    requiredCallOffenders("async function x() { const r = formData.get(\"reason\"); }", ["parseDenyReason"]).length > 0,
    "negative: a deny without parseDenyReason( is flagged"
  );
}

console.log("\n3. Data module");
{
  for (const name of ["disableCleaningSlot", "denyCleaningRequest"]) {
    const lb = lockFirstBatchOffenders(functionBody(DATA, name));
    assert(lb.length === 0, `${name} runs buildDisableSlotSql( only in a batch led by buildSlotLockSql(${lb.length ? ` (${lb.join(", ")})` : ""}`);
  }
  const whole = lockFirstBatchOffenders(DATA);
  assert(whole.length === 0, `every buildDisableSlotSql( in the module is inside a lock-first batch${whole.length ? ` (${whole.join(", ")})` : ""}`);
  const time = rawTimeOffenders(DATA);
  assert(time.length === 0, `no db.transaction, now() or Date in a raw sql template${time.length ? ` (${time.join("; ")})` : ""}`);
  assert(sqlTemplates(DATA).length > 0, "the data module's sql templates were found and scanned");
  assert(rollNumberOffenders(DATA).length === 0, "the data module never mentions rollNumber");
  assert(rollNumberOffenders(functionBody(DATA, "listCleanerDay")).length === 0, "listCleanerDay never mentions rollNumber");
  const occBody = functionBody(DATA, "listBookedRoomOccupants");
  assert(occBody !== "" && rollNumberOffenders(occBody).length === 0, "the occupant query never mentions rollNumber");
  const bo = bookedOnlyOffenders(functionBody(DATA, "listCleanerDay"));
  assert(bo.length === 0, `occupants and booking phone only for booked requests${bo.length ? ` (${bo.join(", ")})` : ""}`);
  const builders: Record<string, string> = {
    activateCleaningRequest: "buildCleanerActivateSql",
    markCleaningRequestDone: "buildCleanerDoneSql",
    denyCleaningRequest: "buildCleanerDenySql",
    enableCleaningSlot: "buildEnableSlotSql",
  };
  for (const [runner, builder] of Object.entries(builders)) {
    const body = functionBody(DATA, runner);
    assert(body !== "" && callArgs(body, builder).length > 0, `${runner} runs ${builder}(`);
  }
  const deny = functionBody(DATA, "denyCleaningRequest");
  assert(
    callArgs(deny, "buildCleanerDenySql").some((a) => /\bslotStart:\s*slot\b/.test(a)),
    "deny-and-close pins the deny to the closed slot (slotStart: slot)"
  );
}

console.log("\n4. Negative samples are flagged");
{
  const scheduleFirst = `export async function activateCleaningAction(formData: FormData): Promise<void> {
  const schedule = await getCleaningSchedule();
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);
}`;
  assert(firstAwaitOffenders(scheduleFirst).length > 0, "negative: first await getCleaningSchedule() is flagged");
  assert(forbiddenFieldOffenders(`const id = Number(formData.get("cleanerId"));`).length > 0, "negative: formData.get(\"cleanerId\") is flagged");
  assert(forbiddenFieldOffenders(`const s = formData.get("status");`).length > 0, "negative: formData.get(\"status\") is flagged");
  assert(forbiddenFieldOffenders(`const t = formData.get("to");`).length > 0, "negative: formData.get(\"to\") is flagged");
  assert(forbiddenFieldOffenders(`const k = formData.get("roomKey");`).length > 0, "negative: formData.get(\"roomKey\") is flagged");
  assert(
    runnerOffenders(`await activateCleaningRequest({ cleanerId: Number(formData.get("c")), requestId, now });`, "activateCleaningRequest").length > 0,
    "negative: a runner cleanerId not from the session is flagged"
  );
  assert(
    runnerOffenders(`await markCleaningRequestDone({ cleanerId: cleaner.cleanerUserId, requestId, now });`, "activateCleaningRequest").length > 0,
    "negative: the wrong runner is flagged"
  );
  assert(
    redirectInTryOffenders(`try {\n  const r = await activateCleaningRequest(x);\n  if (r.ok) { redirect(cleanerHref("todo", {})); }\n} catch (err) {}`).length > 0,
    "negative: redirect inside try is flagged"
  );
  assert(redirectArgOffenders("redirect(`/cleaner?error=${code}`);").length > 0, "negative: a hand-built redirect URL is flagged");
  const noBatch = `export async function disableCleaningSlot({ cleanerId, slotStart, now, horizonEnd }) {
  const res = await db.execute(buildDisableSlotSql({ cleanerId, slotStart, now, horizonEnd }));
  return rowsOf(res).length === 1;
}`;
  assert(lockFirstBatchOffenders(noBatch).length > 0, "negative: db.execute(buildDisableSlotSql( without a batch is flagged");
  const lockSecond = `await db.batch([db.execute(buildDisableSlotSql(x)), db.execute(buildSlotLockSql(s))]);`;
  assert(lockFirstBatchOffenders(lockSecond).length > 0, "negative: a batch with the lock second is flagged");
  const mixed = `await db.batch([db.execute(buildSlotLockSql(s)), db.execute(buildCleanerDenySql(d))]);\nawait db.execute(buildDisableSlotSql(x));`;
  assert(lockFirstBatchOffenders(mixed).length > 0, "negative: a disable outside the locked batch is flagged");
  assert(
    rollNumberOffenders(`db.select({ id: students.id, name: students.name, rollNumber: students.rollNumber })`).length > 0,
    "negative: rollNumber: students.rollNumber is flagged"
  );
  assert(rawTimeOffenders("await db.transaction(async (tx) => {});").length > 0, "negative: db.transaction is flagged");
  assert(rawTimeOffenders("sql`WHERE x < ${now}`").length > 0, "negative: ${now} in a sql template is flagged");
  assert(
    bookedOnlyOffenders(`async function listCleanerDay(date) {
  const occupants = await listBookedRoomOccupants(rows.map((r) => r.roomKey));
  return rows.map((r) => ({ ...r, bookingPhone: r.phone, occupants: occupants.get(r.roomKey) }));
}`).length > 0,
    "negative: occupants and phones for every status are flagged"
  );
  // Mutation of the real source: move the sweep below the runner call.
  const realActivate = functionBody(ACTIONS, "activateCleaningAction");
  const sweepLine = "  await safeExpirySweep(now);\n";
  const afterRun = "  revalidateCleaning();\n";
  const mutated =
    realActivate.includes(sweepLine) && realActivate.includes(afterRun)
      ? realActivate.replace(sweepLine, "").replace(afterRun, `${sweepLine}${afterRun}`)
      : "";
  assert(
    mutated !== "" && callOrderOffenders(mutated, ["getActiveCleaner", "safeExpirySweep", "activateCleaningRequest"]).length > 0,
    "mutation: the real activate body with the sweep moved after the runner is flagged"
  );
}

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
