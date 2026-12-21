/**
 * Source-level guard tests for the boarder cleaning data layer and actions
 * (REQ-45, REQ-46, NFR-10, NFR-11).
 * Run: npx tsx tests/cleaning-boarder-actions.test.ts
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

const ACTIONS = stripComments(read("src/actions/cleaning-boarder.ts"));
const DATA = read("src/lib/cleaning-db.ts");
const SQL_BUILDERS = read("src/lib/cleaning-sql.ts");

// ─────────────────────────────────────────────────────────────────────────────
// SOURCE HELPERS
// ─────────────────────────────────────────────────────────────────────────────
/** Source of function NAME, from its declaration to the first top-level `}`. */
function functionBody(src: string, name: string): string {
  const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}\\s*\\(`).exec(src);
  if (!m) return "";
  const rest = src.slice(m.index);
  const end = rest.search(/\n\}/);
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
  const re = new RegExp(`(?<![\\w$.])${name}\\(`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const args = balanced(src, m.index + m[0].length - 1);
    if (args !== null) out.push(args.trim());
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (each returns offender messages; [] means clean)
// ─────────────────────────────────────────────────────────────────────────────
const EXPECTED_ACTIONS = [
  "approveCleaningAction",
  "bookCleaningSlotAction",
  "cancelCleaningBookingAction",
];

/** Exports other than exactly the three boarder actions. */
function unexpectedExports(src: string): string[] {
  const names: string[] = [];
  const re = /^export\s+(?:async\s+)?(?:function|const|let|var|class|default|type|interface)\s*(\w*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) names.push(m[1] || "default");
  const sorted = [...names].sort();
  return sorted.join(",") === EXPECTED_ACTIONS.join(",") ? [] : [`exports are ${sorted.join(", ")}`];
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

const IDENTITY_FIELD = /room|block|student|cleaner|name/i;

/** formData reads of identity fields, or the session's room snapshot. */
function clientIdentityOffenders(src: string): string[] {
  const out: string[] = [];
  for (const arg of callArgs(src, "formData.get")) {
    if (IDENTITY_FIELD.test(arg)) out.push(`formData.get(${arg})`);
  }
  // callArgs excludes `.`-prefixed matches, so scan formData.get directly too.
  const re = /formData\.get\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (IDENTITY_FIELD.test(m[1]) && !out.includes(`formData.get(${m[1]})`)) out.push(`formData.get(${m[1]})`);
  }
  const snap = src.match(/session\.(?:blockRoom|block|roomNumber)\b/g);
  if (snap) out.push(...snap);
  return out;
}

/** The object passed to bookCleaningSlot must take studentId from the fresh row. */
function bookInputOffenders(body: string): string[] {
  const [arg] = callArgs(body, "bookCleaningSlot");
  if (arg === undefined) return ["no bookCleaningSlot( call"];
  let obj = arg;
  if (/^\w+$/.test(arg)) {
    const decl = new RegExp(`const\\s+${arg}\\b[^=]*=\\s*\\{`).exec(body);
    if (!decl) return [`no object literal for ${arg}`];
    obj = balanced(body, decl.index + decl[0].length - 1) ?? "";
  }
  const out: string[] = [];
  if (!/\bstudentId:\s*student\.id\b/.test(obj)) out.push("studentId is not student.id");
  if (/\bsession\./.test(obj)) out.push("booking input reads the session");
  return out;
}

/**
 * Every redirect( argument is "/login" or exactly one cleaningRedirect(...)
 * call.
 */
function redirectArgOffenders(src: string): string[] {
  const out: string[] = [];
  const args = callArgs(src, "redirect");
  if (args.length === 0) out.push("no redirect( calls");
  for (const arg of args) {
    if (arg === `"/login"`) continue;
    if (arg.startsWith("cleaningRedirect(")) {
      const inner = balanced(arg, "cleaningRedirect".length);
      if (inner !== null && `cleaningRedirect(${inner})` === arg) continue;
    }
    out.push(`redirect(${arg})`);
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

/** bookCleaningSlot must batch the slot lock before the guarded INSERT. */
function batchOrderOffenders(body: string): string[] {
  const at = body.indexOf("db.batch([");
  if (at === -1) return ["no db.batch(["];
  const items = balanced(body, at + "db.batch(".length) ?? "";
  const lock = items.indexOf("buildSlotLockSql(");
  const insert = items.indexOf("buildBookingInsertSql(");
  if (lock === -1 || insert === -1) return ["batch lacks the lock or the insert"];
  return lock < insert ? [] : ["insert batched before the lock"];
}

/** Every sql`…` template (to its closing backtick, skipping ${…}). */
function sqlTemplates(src: string): string[] {
  const out: string[] = [];
  const re = /(?<![\w$])sql`/g;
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

/** The roommates read must not select roll numbers or phones. */
function occupantOffenders(body: string): string[] {
  if (body === "") return ["listRoomOccupants not found"];
  return ["rollNumber", "phone"].filter((f) => body.includes(f)).map((f) => `selects ${f}`);
}

/** Property names of an object type text that mention a room. */
function roomPropertyOffenders(typeText: string): string[] {
  if (typeText === "") return ["type not found"];
  const out: string[] = [];
  const re = /(\w+)\??\s*:/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(typeText)) !== null) if (/room/i.test(m[1])) out.push(m[1]);
  return out;
}

function interfaceBody(src: string, name: string): string {
  const m = new RegExp(`interface ${name}\\s*\\{`).exec(src);
  return m ? balanced(src, m.index + m[0].length - 1) ?? "" : "";
}

/** Parameter list text of function NAME. */
function paramsOf(src: string, name: string): string {
  const m = new RegExp(`function ${name}\\s*\\(`).exec(src);
  return m ? balanced(src, m.index + m[0].length - 1) ?? "" : "";
}

/** Property names of an object literal text (shorthand and spread ignored). */
function objectKeys(obj: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[{,]\s*)(\w+)\s*:/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(obj)) !== null) out.push(m[1]);
  return out;
}

/** The approve runner input: studentId from the session, no room or status key, nothing from formData. */
function approveInputOffenders(body: string): string[] {
  const calls = callArgs(body, "approveRoomRequest");
  if (calls.length !== 1) return [`approveRoomRequest( called ${calls.length} times`];
  const obj = calls[0];
  const out: string[] = [];
  if (!/\bstudentId:\s*session\.studentId\b/.test(obj)) out.push("studentId is not session.studentId");
  for (const k of objectKeys(obj)) if (/room|status/i.test(k)) out.push(`input has a ${k} key`);
  if (/\b(?:roomKey|room|status)\b\s*[,}]/.test(obj)) out.push("input has a shorthand room or status key");
  if (/formData/.test(obj)) out.push("input reads formData");
  return out;
}

/** Client IP and user agent come from headers() through approvalClientMeta(, never from the form. */
function clientMetaOffenders(actions: string, approveBody: string): string[] {
  const out: string[] = [];
  const meta = functionBody(actions, "clientMeta");
  if (meta === "") return ["clientMeta not found"];
  if (!/\bheaders\(\)/.test(meta)) out.push("clientMeta does not read headers()");
  if (!/\bapprovalClientMeta\(/.test(meta)) out.push("clientMeta does not use approvalClientMeta(");
  if (/formData/.test(meta)) out.push("clientMeta reads formData");
  if (!/\bclientMeta\(\)/.test(approveBody)) out.push("approve does not call clientMeta()");
  const re = /formData\.get\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(approveBody)) !== null) {
    if (/\bip\b|agent|\bua\b/i.test(m[1])) out.push(`approve reads formData.get(${m[1]})`);
  }
  return out;
}

/** revalidatePath( targets that must all be present. */
function revalidateOffenders(body: string, required: string[][]): string[] {
  const args = callArgs(body, "revalidatePath");
  return required
    .filter((alts) => !alts.some((a) => args.includes(a)))
    .map((alts) => `no revalidatePath(${alts[0]})`);
}

function scheduleOffenders(body: string): string[] {
  if (body === "") return ["getCleaningSchedule not found"];
  return body.includes("resolveCleaningSchedule(") ? [] : ["row not passed through resolveCleaningSchedule("];
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
console.log("🧪 Cleaning boarder actions & data layer (source guards)\n");

const bookBody = functionBody(ACTIONS, "bookCleaningSlotAction");
const cancelBody = functionBody(ACTIONS, "cancelCleaningBookingAction");
const BOOK_ORDER = ["getVerifiedBoarderSession", "safeExpirySweep", "bookCleaningSlot"];
const CANCEL_ORDER = ["getVerifiedBoarderSession", "safeExpirySweep", "cancelRoomRequest"];

console.log("1. Exports and call order");
{
  assert(unexpectedExports(ACTIONS).length === 0, "actions file exports exactly the three boarder actions");
  assert(
    unexpectedExports(`${ACTIONS}\nexport async function extraAction() {}\n`).length > 0,
    "negative: an extra exported action is flagged"
  );
  assert(bookBody !== "" && callOrderOffenders(bookBody, BOOK_ORDER).length === 0, "book: guard, then sweep, then bookCleaningSlot(");
  assert(cancelBody !== "" && callOrderOffenders(cancelBody, CANCEL_ORDER).length === 0, "cancel: guard, then sweep, then cancelRoomRequest(");
  const bookBeforeSweep = `async function x() {
  const session = await getVerifiedBoarderSession();
  const r = await bookCleaningSlot(input);
  await safeExpirySweep(now);
}`;
  assert(callOrderOffenders(bookBeforeSweep, BOOK_ORDER).length > 0, "negative: booking before the sweep is flagged");
  // Mutation of the real source: move the sweep below the booking call.
  const sweepLine = "  await safeExpirySweep(now);\n";
  const bookLine = "result = await bookCleaningSlot(input);\n";
  const mutated = bookBody.includes(sweepLine) && bookBody.includes(bookLine)
    ? bookBody.replace(sweepLine, "").replace(bookLine, `${bookLine}${sweepLine}`)
    : "";
  assert(mutated !== "" && callOrderOffenders(mutated, BOOK_ORDER).length > 0, "mutation: real book body with the sweep moved after booking is flagged");
  assert(callOrderOffenders("const session = await getVerifiedBoarderSession();", CANCEL_ORDER).length > 0, "negative: a missing sweep is flagged");
}

console.log("\n2. No client-trusted identity");
{
  const offenders = clientIdentityOffenders(ACTIONS);
  assert(offenders.length === 0, `no identity field read from formData or the session snapshot${offenders.length ? ` (${offenders.join(", ")})` : ""}`);
  assert(clientIdentityOffenders(`formData.get("roomKey")`).length > 0, "negative: formData.get(\"roomKey\") is flagged");
  assert(clientIdentityOffenders(`formData.get(FIELDS.studentId)`).length > 0, "negative: formData.get(FIELDS.studentId) is flagged");
  assert(clientIdentityOffenders(`formData.get("cleanerName")`).length > 0, "negative: formData.get(\"cleanerName\") is flagged");
  assert(clientIdentityOffenders(`const r = session.blockRoom;`).length > 0, "negative: session.blockRoom is flagged");
  assert(clientIdentityOffenders(`const b = session.block;`).length > 0, "negative: session.block is flagged");
  assert(clientIdentityOffenders(`const n = session.roomNumber;`).length > 0, "negative: session.roomNumber is flagged");
  assert(bookInputOffenders(bookBody).length === 0, "bookCleaningSlot input uses student.id (fresh row), not the session");
  assert(
    bookInputOffenders(`const input = { studentId: session.studentId, phone };\n  await bookCleaningSlot(input);`).length > 0,
    "negative: studentId: session.studentId in the booking input is flagged"
  );
  assert(
    bookInputOffenders(`await bookCleaningSlot({ studentId: session.studentId, phone });`).length > 0,
    "negative: an inline object with session.studentId is flagged"
  );
}

console.log("\n3. Redirects");
{
  const bad = redirectArgOffenders(ACTIONS);
  assert(bad.length === 0, `every redirect( is "/login" or cleaningRedirect(…)${bad.length ? ` (${bad.join(", ")})` : ""}`);
  assert(redirectArgOffenders("redirect(`/cleaning?error=${code}`);").length > 0, "negative: a hand-built redirect URL is flagged");
  assert(redirectArgOffenders(`redirect(cleaningRedirect({ booked: true }) + "&x=1");`).length > 0, "negative: a suffixed cleaningRedirect is flagged");
  const inTry = redirectInTryOffenders(ACTIONS);
  assert(inTry.length === 0, `no redirect( inside a try block${inTry.length ? ` (${inTry.join(", ")})` : ""}`);
  assert(/\btry\s*\{/.test(ACTIONS), "the actions file has try blocks to scan");
  assert(stripComments("// see redirect() docs\nconst a = 1;").includes("redirect") === false, "comment stripping removes prose mentions");
  assert(
    redirectInTryOffenders(`try {\n  const r = await bookCleaningSlot(input);\n  if (r.ok) { redirect(cleaningRedirect({ booked: true })); }\n} catch (err) {}`).length > 0,
    "negative: redirect inside try (nested braces) is flagged"
  );
}

console.log("\n4. Data module");
{
  const bookSlot = functionBody(DATA, "bookCleaningSlot");
  assert(batchOrderOffenders(bookSlot).length === 0, "bookCleaningSlot batches buildSlotLockSql( before buildBookingInsertSql(");
  assert(
    batchOrderOffenders("await db.batch([db.execute(buildBookingInsertSql(input)), db.execute(buildSlotLockSql(s))]);").length > 0,
    "negative: insert before lock is flagged"
  );
  assert(batchOrderOffenders("await db.execute(buildBookingInsertSql(input));").length > 0, "negative: no batch is flagged");
  const time = rawTimeOffenders(DATA);
  assert(time.length === 0, `no db.transaction, now() or Date in a raw sql template${time.length ? ` (${time.join("; ")})` : ""}`);
  assert(sqlTemplates(DATA).length > 0, "the data module's sql templates were found and scanned");
  assert(rawTimeOffenders("await db.transaction(async (tx) => {});").length > 0, "negative: db.transaction is flagged");
  assert(rawTimeOffenders("sql`WHERE x < now()`").length > 0, "negative: now() is flagged");
  assert(rawTimeOffenders("sql`WHERE x < ${now}`").length > 0, "negative: ${now} in a sql template is flagged");
  assert(rawTimeOffenders("sql`WHERE x < ${input.now}::timestamp`").length > 0, "negative: ${input.now} in a sql template is flagged");
  assert(rawTimeOffenders("sql`WHERE x < ${new Date()}`").length > 0, "negative: new Date( in a sql template is flagged");
  const occ = occupantOffenders(functionBody(DATA, "listRoomOccupants"));
  assert(occ.length === 0, `listRoomOccupants selects no rollNumber or phone${occ.length ? ` (${occ.join(", ")})` : ""}`);
  assert(
    occupantOffenders("async function listRoomOccupants(key) { return db.select({ id: students.id, rollNumber: students.rollNumber }); }").length > 0,
    "negative: selecting rollNumber is flagged"
  );
  assert(occupantOffenders("async function listRoomOccupants(key) { return db.select({ phone: students.phone }); }").length > 0, "negative: selecting phone is flagged");
}

console.log("\n5. Write inputs carry no room");
{
  const bookingInput = interfaceBody(SQL_BUILDERS, "BookingInsertInput");
  const bi = roomPropertyOffenders(bookingInput);
  assert(bi.length === 0, `BookingInsertInput has no room property${bi.length ? ` (${bi.join(", ")})` : ""}`);
  assert(/\bstudentId\b/.test(bookingInput), "BookingInsertInput was found (has studentId)");
  const cancelParams = paramsOf(DATA, "cancelRoomRequest");
  const cp = roomPropertyOffenders(cancelParams);
  assert(cp.length === 0, `cancelRoomRequest parameter type has no room property${cp.length ? ` (${cp.join(", ")})` : ""}`);
  assert(/\brequestId\b/.test(cancelParams), "cancelRoomRequest parameters were found (has requestId)");
  assert(roomPropertyOffenders("{ studentId: number; roomKey: string; now: Date }").length > 0, "negative: a roomKey property is flagged");
  assert(roomPropertyOffenders("{ studentId: number; room?: string }").length > 0, "negative: an optional room property is flagged");
}

console.log("\n6. Schedule defaults");
{
  assert(scheduleOffenders(functionBody(DATA, "getCleaningSchedule")).length === 0, "getCleaningSchedule passes the row through resolveCleaningSchedule(");
  assert(
    scheduleOffenders("export async function getCleaningSchedule() { const [row] = await q; return row; }").length > 0,
    "negative: returning the raw row is flagged"
  );
}

console.log("\n7. Approve action");
{
  const approveBody = functionBody(ACTIONS, "approveCleaningAction");
  const APPROVE_ORDER = ["getVerifiedBoarderSession", "safeExpirySweep", "parseRequestId", "approveRoomRequest"];
  assert(approveBody !== "", "approveCleaningAction exists");
  const order = callOrderOffenders(approveBody, APPROVE_ORDER);
  assert(order.length === 0, `approve: guard, sweep, parseRequestId(, then approveRoomRequest(${order.length ? ` (${order.join(", ")})` : ""}`);
  const sweepLine = "  await safeExpirySweep(now);\n";
  const runLine = "approved = await approveRoomRequest(";
  const mutated =
    approveBody.includes(sweepLine) && approveBody.includes(runLine)
      ? approveBody.replace(sweepLine, "").replace(runLine, `await safeExpirySweep(now);\n    ${runLine}`)
      : "";
  assert(mutated !== "" && callOrderOffenders(mutated, APPROVE_ORDER).length > 0, "mutation: the real approve body with the sweep moved after the runner is flagged");
  const input = approveInputOffenders(approveBody);
  assert(input.length === 0, `approveRoomRequest input: studentId: session.studentId, no room or status key${input.length ? ` (${input.join(", ")})` : ""}`);
  assert(
    approveInputOffenders(`await approveRoomRequest({ studentId: Number(formData.get("studentId")), requestId, now });`).length > 0,
    "negative: a studentId from formData is flagged"
  );
  assert(
    approveInputOffenders(`await approveRoomRequest({ studentId: session.studentId, roomKey: key, requestId, now });`).length > 0,
    "negative: a roomKey key is flagged"
  );
  assert(
    approveInputOffenders(`await approveRoomRequest({ studentId: session.studentId, requestId, status, now });`).length > 0,
    "negative: a shorthand status key is flagged"
  );
  const meta = clientMetaOffenders(ACTIONS, approveBody);
  assert(meta.length === 0, `ip and user agent come from headers() via approvalClientMeta(${meta.length ? ` (${meta.join(", ")})` : ""}`);
  assert(
    clientMetaOffenders(
      `async function clientMeta() {\n  return approvalClientMeta(formData.get("ip"), formData.get("ua"));\n}`,
      "const meta = await clientMeta();"
    ).length > 0,
    "negative: a clientMeta reading the form (no headers()) is flagged"
  );
  assert(
    clientMetaOffenders(ACTIONS, `${approveBody}\nconst ip = formData.get("ip");`).length > 0,
    "negative: an approve body reading formData.get(\"ip\") is flagged"
  );
  const rv = revalidateOffenders(approveBody, [[`"/cleaning"`, "CLEANING_PATH"], [`"/"`]]);
  assert(rv.length === 0, `approve revalidates "/cleaning" and "/"${rv.length ? ` (${rv.join(", ")})` : ""}`);
  assert(revalidateOffenders(`revalidatePath(CLEANING_PATH);`, [[`"/cleaning"`, "CLEANING_PATH"], [`"/"`]]).length > 0, "negative: a missing \"/\" revalidate is flagged");
  assert(clientIdentityOffenders(`formData.get("studentId")`).length > 0, "negative: formData.get(\"studentId\") is flagged by the identity matcher");
  assert(clientIdentityOffenders(approveBody).length === 0, "approve reads no identity field from formData");
}

console.log("\n8. No mark-read action (opening /cleaning/notifications marks read)");
{
  /** Anything in an actions file that would mark notifications read from a POST. */
  const markReadActionOffenders = (src: string): string[] =>
    ["markCleaningNotificationsReadAction", "markNotificationsRead", "parseUpToId", "NOTIFICATION_FIELDS"].filter((n) =>
      new RegExp(`\\b${n}\\b`).test(src)
    );
  const found = markReadActionOffenders(ACTIONS);
  assert(found.length === 0, `the actions file has no mark-read action, call or bound${found.length ? ` (found: ${found.join(", ")})` : ""}`);
  assert(
    markReadActionOffenders(`export async function markCleaningNotificationsReadAction(formData: FormData) {}`).length > 0,
    "negative: a mark-read action is flagged"
  );
  assert(redirectArgOffenders(`redirect(NOTIFICATION_PATHS.student);`).length > 0, "negative: redirect(NOTIFICATION_PATHS.student) is no longer an allowed action redirect");
}

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
