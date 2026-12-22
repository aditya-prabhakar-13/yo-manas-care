/**
 * Source-level guard tests for the boarder pantry actions (SPEC v4.0 Boarder
 * Rules: Book, End; Non-Functional: server-side guards).
 * Run: npx tsx tests/pantry-boarder-actions.test.ts
 *
 * Reads src/actions/pantry-boarder.ts with comments stripped; executes no DB
 * query. Every check is a named matcher that runs on the real source AND on a
 * negative sample, and the sample must be flagged, so no check can pass
 * vacuously.
 */
import { readFileSync } from "fs";
import path from "path";
import { PANTRY_ERROR_CODES } from "../src/lib/pantry-rules";
import { PANTRY_PATH, writeResultRedirect } from "../src/lib/pantry-boarder";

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

const ACTIONS = stripComments(read("src/actions/pantry-boarder.ts"));

// ─────────────────────────────────────────────────────────────────────────────
// SOURCE HELPERS
// ─────────────────────────────────────────────────────────────────────────────
const PAIRS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

/** Index of the bracket matching the one at `open`; -1 when unbalanced. */
function matchingClose(src: string, open: number): number {
  const opener = src[open];
  const closer = PAIRS[opener];
  if (!closer) return -1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === opener) depth++;
    else if (src[i] === closer) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Text between the bracket at `open` and its matching closer (exclusive). */
function balanced(src: string, open: number): string | null {
  const close = matchingClose(src, open);
  return close === -1 ? null : src.slice(open + 1, close);
}

/** Body (inside the braces) of function NAME, sliced by balanced braces; "" when absent. */
function functionBody(src: string, name: string): string {
  const m = new RegExp(`function ${name}\\s*\\(`).exec(src);
  if (!m) return "";
  const paramsClose = matchingClose(src, m.index + m[0].length - 1);
  if (paramsClose === -1) return "";
  const open = src.indexOf("{", paramsClose);
  if (open === -1) return "";
  return balanced(src, open) ?? "";
}

/** Parameter list text of function NAME; null when absent. */
function functionParams(src: string, name: string): string | null {
  const m = new RegExp(`function ${name}\\s*\\(`).exec(src);
  if (!m) return null;
  return balanced(src, m.index + m[0].length - 1);
}

/** Arguments text of every call to NAME (not a suffix of a longer identifier or member). */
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

/** Bodies of every `try { ... }` block. */
function tryBlocks(src: string): string[] {
  const out: string[] = [];
  const re = /\btry\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const body = balanced(src, m.index + m[0].length - 1);
    if (body !== null) out.push(body);
  }
  return out;
}

/** Module specifiers of every import (static, side-effect, dynamic and require). */
function importSpecifiers(src: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
}

/** Names imported from module SPEC by `import { a, type B } from "SPEC"`. */
function namesImportedFrom(src: string, spec: string): string[] {
  const out: string[] = [];
  const re = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m[2] !== spec) continue;
    for (const part of m[1].split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
      if (name) out.push(name);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (each returns offender messages; [] means clean)
// ─────────────────────────────────────────────────────────────────────────────
const EXPECTED_ACTIONS = ["bookPantryAction", "endPantryBookingAction"];
const RUNNER_BY_ACTION: Record<string, { runner: string; other: string; verb: "book" | "end" }> = {
  bookPantryAction: { runner: "bookPantry", other: "endPantryBooking", verb: "book" },
  endPantryBookingAction: { runner: "endPantryBooking", other: "bookPantry", verb: "end" },
};

/** The file must begin with the "use server" directive. */
function useServerOffenders(src: string): string[] {
  return /^\s*["']use server["'];?/.test(src) ? [] : ['the file does not start with "use server"'];
}

/** Exports other than exactly the two actions, each as `export async function`. */
function exportOffenders(src: string): string[] {
  const out: string[] = [];
  const names: string[] = [];
  const re = /^\s*export\s+(?:default\s+)?(async\s+)?(function|const|let|var|class|type|interface|enum)?\s*(\w*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const name = m[3] || "default";
    names.push(name);
    if (m[1] === undefined || m[2] !== "function") out.push(`${name} is not exported as an async function`);
  }
  if (/^\s*export\s*\{/m.test(src)) out.push("export { ... } list");
  if (/^\s*export\s+default\b/m.test(src)) out.push("export default");
  const sorted = [...names].sort();
  if (sorted.join(",") !== EXPECTED_ACTIONS.join(",")) out.push(`exports are ${sorted.join(", ") || "none"}`);
  return out;
}

const GUARD_HEAD = /^\s*const session = await getVerifiedBoarderSession\(\);\s*if \(!session\) redirect\("\/login"\);/;

/** The first statement is the boarder guard and the next is the /login redirect. */
function guardFirstOffenders(body: string): string[] {
  if (body === "") return ["no body"];
  const firstAwait = body.search(/\bawait\b/);
  if (firstAwait === -1) return ["no await"];
  if (!/^await\s+getVerifiedBoarderSession\(\)/.test(body.slice(firstAwait))) {
    return [`first await is "${body.slice(firstAwait, firstAwait + 40).replace(/\s+/g, " ")}"`];
  }
  if (!GUARD_HEAD.test(body)) return ['body does not start with the guard and `if (!session) redirect("/login")`'];
  return [];
}

/** Each runner called exactly once, in its own action, with studentId from the session. */
function runnerCallOffenders(src: string): string[] {
  const out: string[] = [];
  for (const [action, { runner, other }] of Object.entries(RUNNER_BY_ACTION)) {
    const all = callArgs(src, runner);
    if (all.length !== 1) out.push(`${runner}( is called ${all.length} times in the file`);
    const body = functionBody(src, action);
    const own = callArgs(body, runner);
    if (own.length !== 1) {
      out.push(`${action} calls ${runner}( ${own.length} times`);
      continue;
    }
    if (!/(?:^|[{,\s])studentId:\s*session\.studentId\s*(?:[,}]|$)/.test(own[0])) {
      out.push(`${action}: ${runner}( studentId is not session.studentId`);
    }
    if (callArgs(body, other).length !== 0) out.push(`${action} also calls ${other}(`);
  }
  return out;
}

/** Every `studentId` source in the file is the session; formData never names it. */
function studentIdSourceOffenders(src: string): string[] {
  const out: string[] = [];
  const re = /\bstudentId\s*:\s*([^,}\n]+)/g;
  let m: RegExpExecArray | null;
  let count = 0;
  while ((m = re.exec(src)) !== null) {
    count++;
    if (m[1].trim() !== "session.studentId") out.push(`studentId: ${m[1].trim()}`);
  }
  if (count !== 2) out.push(`${count} studentId: properties (expected 2)`);
  if (/\{\s*studentId\s*[,}]/.test(src) || /[,{]\s*studentId\s*\}/.test(src)) out.push("shorthand studentId property");
  if (/formData\.get\([^)]*student/i.test(src)) out.push("formData names a student field");
  return out;
}

/** Exactly one form read in the file: formData.get(PANTRY_FIELDS.bookingId); Book takes no form. */
function formDataOffenders(src: string): string[] {
  const out: string[] = [];
  const uses = src.match(/\bformData\s*\.\s*\w+/g) ?? [];
  if (uses.length !== 1 || uses[0].replace(/\s+/g, "") !== "formData.get") {
    out.push(`formData members used: ${uses.join(", ") || "none"}`);
  }
  const gets = src.match(/\bformData\.get\(([^)]*)\)/g) ?? [];
  if (gets.length !== 1 || gets[0] !== "formData.get(PANTRY_FIELDS.bookingId)") {
    out.push(`form reads: ${gets.join(", ") || "none"}`);
  }
  const bookParams = functionParams(src, "bookPantryAction");
  if (bookParams === null || bookParams.trim() !== "") out.push(`bookPantryAction takes (${bookParams ?? "?"})`);
  const endParams = functionParams(src, "endPantryBookingAction");
  if (endParams === null || endParams.replace(/\s+/g, " ").trim() !== "formData: FormData") {
    out.push(`endPantryBookingAction takes (${endParams ?? "?"})`);
  }
  return out;
}

/** End parses the id with parseBookingIdField and refuses a bad id before its runner. */
function parseBeforeEndOffenders(body: string): string[] {
  const out: string[] = [];
  const parse = body.indexOf("parseBookingIdField(");
  const run = body.indexOf("endPantryBooking(");
  if (parse === -1) return ["no parseBookingIdField("];
  if (run === -1) return ["no endPantryBooking("];
  if (parse > run) out.push("parseBookingIdField( comes after endPantryBooking(");
  if (!/const bookingId = parseBookingIdField\(formData\.get\(PANTRY_FIELDS\.bookingId\)\);/.test(body)) {
    out.push("bookingId is not parseBookingIdField(formData.get(PANTRY_FIELDS.bookingId))");
  }
  const refuse = body.search(/if \(bookingId === null\) redirect\(pantryRedirect\(\{ error: "not_found" \}\)\);/);
  if (refuse === -1 || refuse > run) out.push("a null bookingId is not refused before endPantryBooking(");
  const [args] = callArgs(body, "endPantryBooking");
  if (args === undefined || !/(?:^|[{,\s])bookingId\s*[,}]/.test(args)) out.push("endPantryBooking( is not given bookingId");
  return out;
}

/** No redirect( inside a try block; every runner call sits inside one. */
function redirectInTryOffenders(src: string): string[] {
  const out: string[] = [];
  const blocks = tryBlocks(src);
  blocks.forEach((b, i) => {
    if (/\bredirect\s*\(/.test(b)) out.push(`try block ${i + 1} calls redirect(`);
  });
  for (const { runner } of Object.values(RUNNER_BY_ACTION)) {
    if (!blocks.some((b) => callArgs(b, runner).length === 1)) out.push(`${runner}( is not inside a try block`);
  }
  return out;
}

/** After the runner: revalidate /pantry and home, then end with the result redirect. */
function revalidateOffenders(body: string, action: string): string[] {
  const { runner, verb } = RUNNER_BY_ACTION[action];
  const finalRedirect = `redirect(writeResultRedirect("${verb}", result));`;
  const out: string[] = [];
  if (!body.trimEnd().endsWith(finalRedirect)) out.push(`does not end with ${finalRedirect}`);
  const run = body.indexOf(`${runner}(`);
  const end = body.lastIndexOf(finalRedirect);
  for (const call of ["revalidatePath(PANTRY_PATH);", 'revalidatePath("/");']) {
    const at = body.lastIndexOf(call);
    if (at === -1) out.push(`no ${call}`);
    else if (at < run || at > end) out.push(`${call} is not between ${runner}( and the final redirect`);
  }
  if (!/let result: PantryWriteResult \| null = null;/.test(body)) out.push("result is not PantryWriteResult | null, starting null");
  return out;
}

/** Every redirect( argument is "/login", a writeResultRedirect(...) or the not_found refusal. */
function redirectArgOffenders(src: string): string[] {
  const allowed = [
    '"/login"',
    'writeResultRedirect("book", result)',
    'writeResultRedirect("end", result)',
    'pantryRedirect({ error: "not_found" })',
  ];
  return callArgs(src, "redirect")
    .filter((a) => !allowed.includes(a.replace(/\s+/g, " ")))
    .map((a) => `redirect(${a})`);
}

const ALLOWED_IMPORTS = [
  "next/navigation",
  "next/cache",
  "@/lib/boarder-guard",
  "@/lib/pantry-db",
  "@/lib/pantry-boarder",
];

/** Closed import set; runners only from @/lib/pantry-db; no DB, SQL or raw session reads. */
function importOffenders(src: string): string[] {
  const out: string[] = [];
  for (const spec of importSpecifiers(src)) {
    if (/^@\/db(?:\/|$)|pantry-sql$|pantry-runner$/.test(spec)) out.push(`imports ${spec}`);
    else if (!ALLOWED_IMPORTS.includes(spec)) out.push(`unexpected import ${spec}`);
  }
  const fromDb = namesImportedFrom(src, "@/lib/pantry-db").sort();
  if (fromDb.join(",") !== "PantryWriteResult,bookPantry,endPantryBooking") {
    out.push(`@/lib/pantry-db names: ${fromDb.join(", ")}`);
  }
  for (const [name, re] of [
    ["getSession(", /(?<![\w$])getSession\s*\(/],
    ["verifyToken(", /(?<![\w$])verifyToken\s*\(/],
    ["db.", /(?<![\w$.])db\s*\./],
    ["sql`", /(?<![\w$.])sql\s*`/],
  ] as const) {
    if (re.test(src)) out.push(`uses ${name}`);
  }
  return out;
}

/** The only clock: `now: new Date()` once per runner call; no Date built from input. */
function timeOffenders(src: string): string[] {
  const out: string[] = [];
  const dates = src.match(/\bDate\s*(?:\.\s*\w+\s*)?\(([^)]*)\)/g) ?? [];
  for (const d of dates) if (!/^Date\(\)$/.test(d.replace(/\s+/g, ""))) out.push(d);
  if (/\bDate\s*\.\s*(?:now|parse|UTC)\b/.test(src)) out.push("Date.now/parse/UTC");
  const nows = src.match(/\bnow\s*:\s*[^,}\n]+/g) ?? [];
  for (const n of nows) if (n.replace(/\s+/g, " ").trim() !== "now: new Date()") out.push(n.trim());
  if ((src.match(/\bnow: new Date\(\)/g) ?? []).length !== 2) out.push("now: new Date() does not appear exactly twice");
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// NEGATIVE SAMPLES
// ─────────────────────────────────────────────────────────────────────────────
const BOOK = functionBody(ACTIONS, "bookPantryAction");
const END = functionBody(ACTIONS, "endPantryBookingAction");

/**
 * Replaces the first `from` in `src`. A missing anchor (the real source has
 * drifted) is a failed check, not a crash, so the matchers still run.
 */
function swap(src: string, from: string, to: string): string {
  if (!src.includes(from)) {
    assert(false, `negative sample anchor present in the source: ${from.replace(/\s+/g, " ").slice(0, 70)}`);
    return src;
  }
  return src.replace(from, to);
}

const SAMPLES = {
  noDirective: swap(ACTIONS, '"use server";', ""),
  exportConst: `${ACTIONS}\nexport const PANTRY_ACTIONS = 1;\n`,
  exportSyncFn: swap(ACTIONS, "export async function bookPantryAction", "export function bookPantryAction"),
  extraExport: `${ACTIONS}\nexport async function helperAction(): Promise<void> {}\n`,
  formStudentId: swap(
    ACTIONS,
    "studentId: session.studentId, bookingId",
    'studentId: Number(formData.get("studentId")), bookingId'
  ),
  shorthandStudentId: swap(
    ACTIONS,
    "{ studentId: session.studentId, now: new Date() }",
    "{ studentId, now: new Date() }"
  ),
  runnerTwice: swap(BOOK, "revalidatePath(PANTRY_PATH);", "await bookPantry({ studentId: session.studentId, now: new Date() });\n  revalidatePath(PANTRY_PATH);"),
  secondFormRead: swap(ACTIONS, "parseBookingIdField(formData.get(PANTRY_FIELDS.bookingId))", 'parseBookingIdField(formData.get(PANTRY_FIELDS.bookingId) ?? formData.get("id"))'),
  bookTakesForm: swap(ACTIONS, "bookPantryAction()", "bookPantryAction(formData: FormData)"),
  parseAfterRunner: swap(
    END,
    "if (bookingId === null) redirect(pantryRedirect({ error: \"not_found\" }));",
    ""
  ),
  redirectInTry: swap(
    ACTIONS,
    "result = await bookPantry({ studentId: session.studentId, now: new Date() });",
    'result = await bookPantry({ studentId: session.studentId, now: new Date() });\n    redirect(writeResultRedirect("book", result));'
  ),
  runnerOutsideTry: swap(
    ACTIONS,
    "  try {\n    result = await bookPantry({ studentId: session.studentId, now: new Date() });\n  } catch (err) {\n    console.error(\"[pantry] booking failed:\", err);\n  }",
    "  result = await bookPantry({ studentId: session.studentId, now: new Date() });"
  ),
  wrongFinalRedirect: swap(BOOK, 'redirect(writeResultRedirect("book", result));', 'redirect("/pantry");'),
  freeRedirect: swap(ACTIONS, 'redirect(pantryRedirect({ error: "not_found" }))', 'redirect("/pantry?error=whatever")'),
  dbImport: `import { db } from "@/db";\n${ACTIONS}`,
  sqlImport: `import { buildPantryBookSql } from "@/lib/pantry-sql";\n${ACTIONS}`,
  runnerImport: swap(ACTIONS, 'from "@/lib/pantry-db"', 'from "@/lib/pantry-runner"'),
  rawSession: `${ACTIONS}\nconst s = getSession();\n`,
  formDate: swap(
    ACTIONS,
    "{ studentId: session.studentId, now: new Date() }",
    '{ studentId: session.studentId, now: new Date(String(formData.get("at"))) }'
  ),
  dateNow: swap(ACTIONS, "now: new Date() })", "now: new Date(Date.now()) })"),
};

/** Per-action body samples for the guard and revalidation matchers. */
function bodySamples(body: string, verb: "book" | "end") {
  return {
    awaitBeforeGuard: swap(body, "const session = await", "await Promise.resolve();\n  const session = await"),
    noLoginRedirect: swap(body, 'if (!session) redirect("/login");', ""),
    noPantryRevalidate: swap(body, "revalidatePath(PANTRY_PATH);", ""),
    noHomeRevalidate: swap(body, 'revalidatePath("/");', ""),
    revalidateBeforeRunner: swap(
      swap(body, "revalidatePath(PANTRY_PATH);", ""),
      "let result",
      "revalidatePath(PANTRY_PATH);\n  let result"
    ),
    otherFinalRedirect: swap(body, `redirect(writeResultRedirect("${verb}", result));`, 'redirect("/pantry");'),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
function check(label: string, offenders: string[], negatives: [string, string[]][]) {
  assert(offenders.length === 0, `${label}${offenders.length ? ` (offenders: ${offenders.join("; ")})` : ""}`);
  for (const [name, neg] of negatives) {
    assert(neg.length > 0, `Negative check: ${label} flags the ${name} sample`);
  }
}

function runTests() {
  console.log("🧪 Boarder pantry actions (src/actions/pantry-boarder.ts)\n");

  console.log("1. File shape");
  assert(BOOK !== "" && END !== "", "both action bodies are sliced by balanced braces");
  check('starts with "use server"', useServerOffenders(ACTIONS), [["no directive", useServerOffenders(SAMPLES.noDirective)]]);
  check("exports exactly bookPantryAction and endPantryBookingAction as async functions", exportOffenders(ACTIONS), [
    ["export const", exportOffenders(SAMPLES.exportConst)],
    ["sync function", exportOffenders(SAMPLES.exportSyncFn)],
    ["extra action", exportOffenders(SAMPLES.extraExport)],
  ]);

  console.log("\n2. Session guard first");
  for (const name of EXPECTED_ACTIONS) {
    const own = bodySamples(functionBody(ACTIONS, name), RUNNER_BY_ACTION[name].verb);
    check(`${name}: first await is getVerifiedBoarderSession(), then if (!session) redirect("/login")`, guardFirstOffenders(functionBody(ACTIONS, name)), [
      ["await before the guard", guardFirstOffenders(own.awaitBeforeGuard)],
      ["no /login redirect", guardFirstOffenders(own.noLoginRedirect)],
      ["empty body", guardFirstOffenders("")],
    ]);
  }

  console.log("\n3. Student id from the session only, one runner call each");
  check("each runner is called once, in its own action, with studentId: session.studentId", runnerCallOffenders(ACTIONS), [
    ["form student id", runnerCallOffenders(SAMPLES.formStudentId)],
    ["shorthand studentId", runnerCallOffenders(SAMPLES.shorthandStudentId)],
    ["second runner call", runnerCallOffenders(ACTIONS.replace(BOOK, SAMPLES.runnerTwice))],
  ]);
  check("every studentId: in the file is session.studentId", studentIdSourceOffenders(ACTIONS), [
    ["form student id", studentIdSourceOffenders(SAMPLES.formStudentId)],
    ["shorthand studentId", studentIdSourceOffenders(SAMPLES.shorthandStudentId)],
  ]);
  check("the only form read is formData.get(PANTRY_FIELDS.bookingId); Book takes no form", formDataOffenders(ACTIONS), [
    ["form student id", formDataOffenders(SAMPLES.formStudentId)],
    ["second form read", formDataOffenders(SAMPLES.secondFormRead)],
    ["Book takes a form", formDataOffenders(SAMPLES.bookTakesForm)],
  ]);
  check("End parses the id with parseBookingIdField( and refuses null before endPantryBooking(", parseBeforeEndOffenders(END), [
    ["no null refusal", parseBeforeEndOffenders(SAMPLES.parseAfterRunner)],
    ["no parser", parseBeforeEndOffenders(END.replace(/parseBookingIdField\(/g, "Number("))],
  ]);

  console.log("\n4. Redirects and revalidation");
  check("no redirect( inside a try block; each runner call is inside one", redirectInTryOffenders(ACTIONS), [
    ["redirect in try", redirectInTryOffenders(SAMPLES.redirectInTry)],
    ["runner outside try", redirectInTryOffenders(SAMPLES.runnerOutsideTry)],
  ]);
  for (const name of EXPECTED_ACTIONS) {
    const own = bodySamples(functionBody(ACTIONS, name), RUNNER_BY_ACTION[name].verb);
    check(`${name}: revalidatePath(PANTRY_PATH) and revalidatePath("/") after the runner, then the final writeResultRedirect`, revalidateOffenders(functionBody(ACTIONS, name), name), [
      ["no /pantry revalidation", revalidateOffenders(own.noPantryRevalidate, name)],
      ["no home revalidation", revalidateOffenders(own.noHomeRevalidate, name)],
      ["revalidate before the runner", revalidateOffenders(own.revalidateBeforeRunner, name)],
      ["other final redirect", revalidateOffenders(own.otherFinalRedirect, name)],
    ]);
  }
  check("every redirect( goes to /login, writeResultRedirect(...) or the not_found refusal", redirectArgOffenders(ACTIONS), [
    ["free-form redirect", redirectArgOffenders(SAMPLES.freeRedirect)],
    ["final redirect to a literal", redirectArgOffenders(SAMPLES.wrongFinalRedirect)],
  ]);

  console.log("\n5. Every outcome lands on /pantry with a closed-set result");
  const outcomes: [string, string][] = [
    ["thrown book", writeResultRedirect("book", null)],
    ["thrown end", writeResultRedirect("end", null)],
    ["booked", writeResultRedirect("book", { ok: true, id: 7 })],
    ["ended", writeResultRedirect("end", { ok: true, id: 7 })],
    ...PANTRY_ERROR_CODES.map((code): [string, string] => [code, writeResultRedirect("book", { ok: false, code })]),
  ];
  for (const [label, url] of outcomes) {
    assert(url.startsWith(`${PANTRY_PATH}?`), `${label} redirects to ${PANTRY_PATH} (${url})`);
  }

  console.log("\n6. Imports, session source and clock");
  check("imports are closed; runners only from @/lib/pantry-db; no @/db, pantry-sql, pantry-runner, getSession(, verifyToken(", importOffenders(ACTIONS), [
    ["@/db import", importOffenders(SAMPLES.dbImport)],
    ["pantry-sql import", importOffenders(SAMPLES.sqlImport)],
    ["pantry-runner import", importOffenders(SAMPLES.runnerImport)],
    ["raw getSession(", importOffenders(SAMPLES.rawSession)],
  ]);
  check("now: new Date() is the only source of time", timeOffenders(ACTIONS), [
    ["Date from the form", timeOffenders(SAMPLES.formDate)],
    ["Date.now()", timeOffenders(SAMPLES.dateNow)],
  ]);

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests();
