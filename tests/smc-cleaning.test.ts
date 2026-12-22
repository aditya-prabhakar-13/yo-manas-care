/**
 * Unit tests for smc-cleaning.ts (REQ-53, NFR-11)
 * Run: npx tsx tests/smc-cleaning.test.ts
 *
 * Fixed instants only, never the real clock. Expected values are literals.
 */
import {
  SMC_CLEANING_PATH,
  SMC_NAV_LINKS,
  SMC_CLEANING_FIELDS,
  SMC_OK_CODES,
  SMC_ERROR_CODES,
  SMC_OK_MESSAGES,
  SMC_ERROR_MESSAGES,
  waitLabel,
  parseSmcNote,
  parseSmcNotice,
  smcCleaningHref,
  parseCancelOpen,
  explainSmcRefusal,
  contactLink,
  type SmcOkCode,
} from "../src/lib/smc-cleaning";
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

const DONE = new Date("2026-12-21T05:45:00.000Z");
const after = (minutes: number) => new Date(DONE.getTime() + minutes * 60_000);
const DASH = /[\u2013\u2014]/;

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 1. Constants ────────────────────────────────────────────────");
assertEqual(SMC_CLEANING_PATH, "/smc/cleaning", "SMC cleaning path");
assertDeepEqual(
  SMC_NAV_LINKS,
  [
    { href: "/smc/complaints", label: "Active feed" },
    { href: "/smc/archive", label: "Archive" },
    { href: "/smc/cleaning", label: "Cleaning" },
    { href: "/smc/pantry", label: "Pantry" },
  ],
  "SMC nav links literal"
);
assertDeepEqual(SMC_CLEANING_FIELDS, { requestId: "requestId", note: "note" }, "SMC cleaning fields");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 2. waitLabel ────────────────────────────────────────────────");
assertEqual(waitLabel(DONE, after(0)), "Waiting 0 min", "0 min");
assertEqual(waitLabel(DONE, new Date(DONE.getTime() + 59_999)), "Waiting 0 min", "59.999 s floors to 0 min");
assertEqual(waitLabel(DONE, after(59)), "Waiting 59 min", "59 min");
assertEqual(waitLabel(DONE, after(60)), "Waiting 1 h", "60 min is 1 h (no 0 min)");
assertEqual(waitLabel(DONE, after(65)), "Waiting 1 h 5 min", "65 min");
assertEqual(waitLabel(DONE, after(1439)), "Waiting 23 h 59 min", "1439 min");
assertEqual(waitLabel(DONE, after(1440)), "Waiting 1 day", "1440 min is 1 day");
assertEqual(waitLabel(DONE, after(1441)), "Waiting 1 day", "1441 min drops minutes");
assertEqual(waitLabel(DONE, after(1500)), "Waiting 1 day 1 h", "1 day 1 h");
assertEqual(waitLabel(DONE, after(2 * 1440 + 3 * 60 + 59)), "Waiting 2 days 3 h", "2 days 3 h 59 min");
assertEqual(waitLabel(DONE, after(2 * 1440)), "Waiting 2 days", "2 days (no 0 h)");
assertEqual(waitLabel(DONE, after(-30)), "Waiting 0 min", "doneAt after now clamps to 0 min");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 3. parseSmcNote ─────────────────────────────────────────────");
assertDeepEqual(parseSmcNote(undefined), { ok: true, note: null }, "missing note is null");
assertDeepEqual(parseSmcNote(5), { ok: true, note: null }, "non-string note is null");
assertDeepEqual(parseSmcNote(""), { ok: true, note: null }, "empty note is null");
assertDeepEqual(parseSmcNote("   "), { ok: true, note: null }, "blank note is null");
assertDeepEqual(parseSmcNote("  Room  was\n fine "), { ok: true, note: "Room was fine" }, "whitespace collapsed and trimmed");
assertDeepEqual(parseSmcNote("a".repeat(200)), { ok: true, note: "a".repeat(200) }, "200 characters ok");
assertDeepEqual(parseSmcNote("a".repeat(201)), { ok: false }, "201 characters rejected");
assertDeepEqual(
  parseSmcNote("   " + "a".repeat(199) + "   "),
  { ok: true, note: "a".repeat(199) },
  "199 characters with surrounding spaces ok after trim"
);

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 4. Notices ──────────────────────────────────────────────────");
assertDeepEqual([...SMC_OK_CODES], ["cleaned", "cancelled"], "ok codes");
assertDeepEqual([...SMC_ERROR_CODES], ["invalid", "note_too_long", "stale", "failed"], "error codes");
assertDeepEqual(
  parseSmcNotice({ ok: "cleaned" }),
  { tone: "success", text: "Marked as cleaned. The room's 14-day wait counts from the day it was done." },
  "cleaned notice"
);
assertDeepEqual(
  parseSmcNotice({ ok: "cancelled" }),
  { tone: "success", text: "Cleaning cancelled. The room can book again at once." },
  "cancelled notice"
);
assertDeepEqual(
  parseSmcNotice({ error: "invalid" }),
  { tone: "error", text: "That request was not valid. Please try again." },
  "invalid notice"
);
assertDeepEqual(
  parseSmcNotice({ error: "note_too_long" }),
  { tone: "error", text: "Keep the note to 200 characters or fewer." },
  "note_too_long notice"
);
assertDeepEqual(
  parseSmcNotice({ error: "stale" }),
  { tone: "error", text: "This cleaning was already resolved. The list shows the current queue." },
  "stale notice"
);
assertDeepEqual(
  parseSmcNotice({ error: "failed" }),
  { tone: "error", text: "Could not complete that. Please try again." },
  "failed notice"
);
assertEqual(parseSmcNotice({}), null, "no codes gives null");
assertEqual(parseSmcNotice({ ok: "hacked" }), null, "unknown ok code gives null");
assertEqual(parseSmcNotice({ error: "<script>" }), null, "unknown error code gives null");
assertEqual(parseSmcNotice({ ok: ["cleaned"] }), null, "array ok gives null");
assertEqual(parseSmcNotice({ error: ["stale", "failed"] }), null, "array error gives null");
assertEqual(parseSmcNotice({ ok: "__proto__" }), null, "__proto__ code gives null");
assertDeepEqual(
  parseSmcNotice({ ok: "cancelled", error: "failed" }),
  { tone: "success", text: "Cleaning cancelled. The room can book again at once." },
  "known ok wins over error"
);
assertDeepEqual(
  parseSmcNotice({ ok: "nope", error: "stale" }),
  { tone: "error", text: "This cleaning was already resolved. The list shows the current queue." },
  "unknown ok falls through to a known error"
);
{
  const all = [...Object.values(SMC_OK_MESSAGES), ...Object.values(SMC_ERROR_MESSAGES)];
  assertEqual(all.length, 6, "six messages");
  assertEqual(all.filter((s) => DASH.test(s)).length, 0, "no message has an em or en dash");
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 5. Hrefs ────────────────────────────────────────────────────");
assertEqual(smcCleaningHref({}), "/smc/cleaning", "no params");
assertEqual(smcCleaningHref({ cancel: 5 }), "/smc/cleaning?cancel=5", "cancel open");
assertEqual(smcCleaningHref({ ok: "cleaned" }), "/smc/cleaning?ok=cleaned", "ok code");
assertEqual(
  smcCleaningHref({ error: "note_too_long", cancel: 5 }),
  "/smc/cleaning?cancel=5&error=note_too_long",
  "fixed order cancel then error"
);
assertEqual(
  smcCleaningHref({ cancel: 7, ok: "cancelled", error: "failed" }),
  "/smc/cleaning?cancel=7&ok=cancelled&error=failed",
  "fixed order cancel, ok, error"
);
{
  const stray = { ok: "cancelled" as SmcOkCode, note: "x", name: "Asha", phone: "9876543210", room: "B-223" };
  const href = smcCleaningHref(stray as unknown as { ok: SmcOkCode });
  assertEqual(href, "/smc/cleaning?ok=cancelled", "stray note, name, phone and room never reach the URL");
}
assertEqual(parseCancelOpen("5"), 5, "cancel 5");
assertEqual(parseCancelOpen("0"), null, "cancel 0 rejected");
assertEqual(parseCancelOpen("abc"), null, "cancel abc rejected");
assertEqual(parseCancelOpen(5), null, "cancel number rejected");
assertEqual(parseCancelOpen(["5"]), null, "cancel array rejected");
assertEqual(parseCancelOpen(undefined), null, "cancel missing");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 6. Refusal ──────────────────────────────────────────────────");
assertEqual(explainSmcRefusal(null), "invalid", "missing request is invalid");
assertEqual(explainSmcRefusal("completed"), "stale", "completed is stale");
assertEqual(explainSmcRefusal("cancelled_by_smc"), "stale", "cancelled_by_smc is stale");
assertEqual(explainSmcRefusal("booked"), "stale", "booked is stale");
assertEqual(explainSmcRefusal("pending_approval"), "failed", "still pending is failed");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 7. Contact link ─────────────────────────────────────────────");
assertDeepEqual(
  contactLink("Asha", "9876543210"),
  { name: "Asha", label: "Call Asha", tel: "tel:+919876543210" },
  "saved phone gives a tel link"
);
assertDeepEqual(contactLink("Ravi", null), { name: "Ravi", label: "Call Ravi", tel: null }, "no phone gives tel null");
assertDeepEqual(contactLink("Ravi", "12345"), { name: "Ravi", label: "Call Ravi", tel: null }, "invalid phone gives tel null");

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 8. Actions and data layer (source) ──────────────────────────");
// Reads source files only; executes no DB query. Every matcher runs on the
// real source AND on a negative sample that must be flagged. Helpers copied
// from tests/cleaner-todo-actions.test.ts.
const ROOT = path.join(__dirname, "..");
function readSrc(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf-8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
}

/** Source without block and line comments, so prose never trips a matcher. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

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

/** Names of everything the source exports. */
function exportedNames(src: string): string[] {
  const out: string[] = [];
  const re = /^export\s+(?:async\s+)?(?:function|const|let|var|class|interface|type)\s+(\w+)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  if (/^export\s+(?:default|\{|\*)/m.test(src)) out.push("<other export>");
  return out;
}

/** The first await of an action body is getActiveSmcUser(, then `if (!smc)`. */
function smcFirstAwaitOffenders(body: string): string[] {
  if (body === "") return ["action not found"];
  const at = body.search(/\bawait\b/);
  if (at === -1) return ["no await"];
  const rest = body.slice(at);
  if (!/^await\s+getActiveSmcUser\s*\(\s*\)/.test(rest)) {
    return [`first await is "${rest.slice(0, 40).replace(/\s+/g, " ")}"`];
  }
  return /^await\s+getActiveSmcUser\s*\(\s*\)\s*;\s*if\s*\(\s*!\s*smc\s*\)/.test(rest)
    ? []
    : ["the guard is not followed by if (!smc)"];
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

/** Exactly one runner call, with the SMC id from the session and the fixed decision. */
function smcRunnerOffenders(body: string, decision: "cleaned" | "cancel"): string[] {
  const calls = callArgs(body, "resolvePendingCleaning");
  if (calls.length !== 1) return [`resolvePendingCleaning( called ${calls.length} times`];
  const out: string[] = [];
  const input = calls[0];
  if (!/\bsmcUserId:\s*smc\.smcUserId\b/.test(input)) out.push("smcUserId is not smc.smcUserId");
  if (!new RegExp(`\\bdecision:\\s*"${decision}"`).test(input)) out.push(`decision is not "${decision}"`);
  if ((input.match(/\bdecision:/g) ?? []).length !== 1) out.push("decision given more than once");
  if (/formData/.test(input)) out.push("runner input reads formData");
  if (decision === "cleaned" && !/\bnote:\s*null\b/.test(input)) out.push("cleaned does not pass note: null");
  if (decision === "cancel" && /\bnote:\s*null\b/.test(input)) out.push("cancel drops the parsed note");
  return out;
}

/** Every formData.get( argument is one of `allowed`. */
function smcFormFieldOffenders(src: string, allowed: string[]): string[] {
  const out: string[] = [];
  const re = /formData\.get\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(src)) !== null) {
    n++;
    if (!allowed.includes(m[1].trim())) out.push(`formData.get(${m[1]})`);
  }
  if (n === 0) out.push("no formData.get(");
  return out;
}

/** A separate audit write in the actions (the statement already audits). */
function separateAuditOffenders(src: string): string[] {
  const out: string[] = [];
  if (/\brecordAuditLog\b/.test(src)) out.push("recordAuditLog");
  if (/from\s+["']@\/lib\/audit["']/.test(src)) out.push("imports @/lib/audit");
  if (/\bauditLog\b/.test(src)) out.push("auditLog table");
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

/** Every redirect( argument is SMC_CLEANING_PATH or exactly one smcCleaningHref(…) call. */
function smcRedirectArgOffenders(src: string): string[] {
  const out: string[] = [];
  const args = callArgs(src, "redirect");
  if (args.length === 0) out.push("no redirect( calls");
  for (const arg of args) {
    if (arg === "SMC_CLEANING_PATH") continue;
    if (arg.startsWith("smcCleaningHref(")) {
      const inner = balanced(arg, "smcCleaningHref".length);
      if (inner !== null && `smcCleaningHref(${inner})` === arg && !inner.includes("smcCleaningHref(")) continue;
    }
    out.push(`redirect(${arg.slice(0, 40)})`);
  }
  return out;
}

/** The queue data layer: no roll number, oldest Done first, active occupants, the one builder. */
function smcDataOffenders(src: string): string[] {
  const out: string[] = [];
  if (/rollNumber|roll_number/.test(src)) out.push("mentions rollNumber");
  const list = functionBody(src, "listPendingApprovals");
  if (list === "") out.push("listPendingApprovals not found");
  const orderAt = list.search(/\.orderBy\(/);
  const order = orderAt === -1 ? "" : (balanced(list, orderAt + ".orderBy".length) ?? "").trim();
  if (!/^asc\(cleaningRequests\.doneAt\)/.test(order)) out.push("queue is not ordered by asc(cleaningRequests.doneAt) first");
  if (/desc\(\s*cleaningRequests\.doneAt\s*\)/.test(src)) out.push("desc(cleaningRequests.doneAt)");
  if (!/eq\(cleaningRequests\.status,\s*"pending_approval"\)/.test(list)) out.push("queue is not limited to pending_approval");
  if (!/eq\(students\.isActive,\s*true\)/.test(src)) out.push("occupant query does not filter students.isActive");
  if (callArgs(src, "buildSmcResolveSql").length !== 1) out.push("does not use buildSmcResolveSql( exactly once");
  if (/db\.transaction|recordAuditLog/.test(src)) out.push("transaction or separate audit");
  return out;
}

{
  const ACTIONS_RAW = readSrc("src/actions/smc-cleaning.ts");
  const ACTIONS = stripComments(ACTIONS_RAW);
  const DATA = stripComments(readSrc("src/lib/smc-cleaning-db.ts"));
  const cleaned = functionBody(ACTIONS, "markCleanedAction");
  const cancel = functionBody(ACTIONS, "cancelCleaningBySmcAction");
  const ORDER = ["getActiveSmcUser", "safeExpirySweep", "parseRequestId", "resolvePendingCleaning"];
  const FIELDS = ["SMC_CLEANING_FIELDS.requestId", "SMC_CLEANING_FIELDS.note"];

  assert(/^\s*["']use server["']/.test(ACTIONS_RAW), "actions file starts with \"use server\"");
  assertDeepEqual(
    exportedNames(ACTIONS).sort(),
    ["cancelCleaningBySmcAction", "markCleanedAction"],
    "exactly two exports: markCleanedAction and cancelCleaningBySmcAction"
  );
  for (const [name, body] of [
    ["markCleanedAction", cleaned],
    ["cancelCleaningBySmcAction", cancel],
  ] as const) {
    assertDeepEqual(smcFirstAwaitOffenders(body), [], `${name}: first await is getActiveSmcUser(), then if (!smc)`);
    assertDeepEqual(callOrderOffenders(body, ORDER), [], `${name}: guard, sweep, parse, runner in order`);
  }
  assertDeepEqual(smcRunnerOffenders(cleaned, "cleaned"), [], "markCleaned: smcUserId from the session, decision \"cleaned\", note null");
  assertDeepEqual(smcRunnerOffenders(cancel, "cancel"), [], "cancel: smcUserId from the session, decision \"cancel\"");
  assert(callArgs(cancel, "parseSmcNote").length === 1, "cancel parses the note with parseSmcNote(");
  assert(callArgs(cleaned, "parseSmcNote").length === 0, "markCleaned reads no note");
  assertDeepEqual(smcFormFieldOffenders(ACTIONS, FIELDS), [], "formData.get reads only requestId and note");
  assertDeepEqual(smcFormFieldOffenders(cleaned, ["SMC_CLEANING_FIELDS.requestId"]), [], "markCleaned reads only requestId");
  assertDeepEqual(separateAuditOffenders(ACTIONS), [], "no recordAuditLog and no @/lib/audit import (audited in the statement)");
  assertDeepEqual(redirectInTryOffenders(ACTIONS), [], "no redirect( inside a try block");
  assertDeepEqual(smcRedirectArgOffenders(ACTIONS), [], "every redirect( is SMC_CLEANING_PATH or one smcCleaningHref(…)");
  assert(
    callArgs(cancel, "smcCleaningHref").some((a) => /\bcancel:\s*requestId\b/.test(a) && /"note_too_long"/.test(a)),
    "a too-long note reopens the cancel section"
  );
  assertDeepEqual(smcDataOffenders(DATA), [], "data layer: no rollNumber, asc(doneAt), active occupants, buildSmcResolveSql(");

  // Negative samples: each must be flagged.
  const swap = (from: string, to: string) => {
    assert(cleaned.includes(from), `sample source contains ${from}`);
    return cleaned.replace(from, to);
  };
  assert(smcFirstAwaitOffenders(swap("getActiveSmcUser()", "getSmcSession()")).length > 0, "negative: getSmcSession() as the guard is flagged");
  assert(smcFirstAwaitOffenders(swap("if (!smc)", "if (smc === undefined)")).length > 0, "negative: a guard without if (!smc) is flagged");
  assert(
    smcFirstAwaitOffenders(`async function x() {\n  await safeExpirySweep(now);\n  const smc = await getActiveSmcUser();\n  if (!smc) redirect(SMC_CLEANING_PATH);\n}`).length > 0,
    "negative: the sweep before the guard is flagged"
  );
  assert(callOrderOffenders(swap("await safeExpirySweep(now);", ""), ORDER).length > 0, "negative: a missing sweep is flagged");
  assert(smcRunnerOffenders(swap("smcUserId: smc.smcUserId", "smcUserId: Number(formData.get(\"smcUserId\"))"), "cleaned").length > 0, "negative: smcUserId not from the session is flagged");
  assert(smcRunnerOffenders(swap('decision: "cleaned"', 'decision: "cancel"'), "cleaned").length > 0, "negative: the wrong decision is flagged");
  assert(smcRunnerOffenders(swap("note: null", "note: note.note"), "cleaned").length > 0, "negative: markCleaned with a note is flagged");
  assert(smcFormFieldOffenders(`const id = Number(formData.get("smcUserId"));`, FIELDS).length > 0, "negative: formData.get(\"smcUserId\") is flagged");
  assert(smcFormFieldOffenders(`const s = formData.get("status");`, FIELDS).length > 0, "negative: formData.get(\"status\") is flagged");
  assert(separateAuditOffenders(`import { recordAuditLog } from "@/lib/audit";`).length > 0, "negative: a sample importing @/lib/audit is flagged");
  assert(separateAuditOffenders(`await recordAuditLog({ action: "x" });`).length > 0, "negative: a recordAuditLog( call is flagged");
  assert(redirectInTryOffenders(`try {\n  redirect(SMC_CLEANING_PATH);\n} catch {}`).length > 0, "negative: redirect inside try is flagged");
  assert(smcRedirectArgOffenders("redirect(`/smc/cleaning?error=${code}`);").length > 0, "negative: a hand-built redirect URL is flagged");
  assert(smcRedirectArgOffenders(`redirect("/smc");`).length > 0, "negative: redirect(\"/smc\") is flagged");
  assert(
    smcRedirectArgOffenders(`redirect(ok ? smcCleaningHref({ ok: "cleaned" }) : smcCleaningHref({ error: code }));`).length > 0,
    "negative: a redirect with two smcCleaningHref( calls is flagged"
  );
  assert(smcDataOffenders(DATA.replace("asc(cleaningRequests.doneAt)", "desc(cleaningRequests.doneAt)")).length > 0, "negative: desc(doneAt) is flagged");
  assert(smcDataOffenders(DATA.replace("eq(students.isActive, true)", "sql`true`")).length > 0, "negative: occupants without isActive are flagged");
  assert(smcDataOffenders(DATA.replace("name: students.name,", "name: students.name,\n      rollNumber: students.rollNumber,")).length > 0, "negative: selecting rollNumber is flagged");
  assert(smcDataOffenders(DATA.replace("buildSmcResolveSql({", "sql`UPDATE`({")).length > 0, "negative: a resolve without buildSmcResolveSql( is flagged");
  assert(
    exportedNames(`${ACTIONS}\nexport async function resolveAnyAction() {}\n`).length === 3,
    "negative: a third exported action is counted"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n── 9. SMC cleaning page (source) ───────────────────────────────");
// Reads source files only; renders nothing and runs no DB query. Matchers
// copied from tests/cleaner-todo-pages.test.ts; each also runs on a negative
// sample that must be flagged.

/** Indexes of `a`, `b`, `c`, ... are all found and strictly increasing. */
function inOrder(src: string, needles: string[]): boolean {
  const at = needles.map((n) => src.indexOf(n));
  return at.every((i) => i !== -1) && at.every((i, k) => k === 0 || at[k - 1] < i);
}

/**
 * [start, end] of each `(` ... `)` block opened right after a guard match
 * (the guard regex must end at the opening paren), found by paren balancing.
 */
function guardedBlocks(src: string, guard: RegExp): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of src.matchAll(new RegExp(guard.source, "g"))) {
    const open = (m.index ?? 0) + m[0].length - 1;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")" && --depth === 0) {
        out.push([open, i]);
        break;
      }
    }
  }
  return out;
}

/** `needle` occurs at least once, and every occurrence sits inside a block opened by `guard`. */
function onlyInside(src: string, needle: string, guard: RegExp): boolean {
  const blocks = guardedBlocks(src, guard);
  const hits: number[] = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) hits.push(i);
  return hits.length > 0 && hits.every((h) => blocks.some(([s, e]) => h > s && h < e));
}

/** The `{ ... }` body of `if (!smc)`, found by brace balancing, or null. */
function smcInactiveBranch(src: string): string | null {
  const m = /if\s*\(\s*!smc\s*\)\s*\{/.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1);
  }
  return null;
}

function smcInactiveBranchOk(src: string): boolean {
  const body = smcInactiveBranch(src);
  return body !== null && body.includes("Account not active") && !body.includes("redirect(");
}

/**
 * Problems with the Cleaned form: every `<form action={markCleanedAction}>`
 * holds exactly one named field, a hidden requestId, and no opaque child
 * expression (such as `{fields}`) that could hide more.
 */
function cleanedFormOffenders(src: string): string[] {
  const out: string[] = [];
  const forms = Array.from(src.matchAll(/<form\b[^>]*action=\{markCleanedAction\}[^>]*>([\s\S]*?)<\/form>/g));
  if (forms.length === 0) return ["no markCleanedAction form"];
  for (const f of forms) {
    const body = f[1];
    const named = Array.from(body.matchAll(/<(?:input|select|textarea|button)\b[^>]*\bname=[^>]*>/g)).map((m) => m[0]);
    if (named.length !== 1) out.push(`${named.length} named fields`);
    for (const el of named) {
      const ok =
        /^<input\b/.test(el) &&
        /type="hidden"/.test(el) &&
        /name=(?:\{SMC_CLEANING_FIELDS\.requestId\}|["']requestId["'])/.test(el);
      if (!ok) out.push(el);
    }
    if (/>\s*\{\s*[A-Za-z_$][\w$]*\s*\}/.test(body)) out.push("opaque child expression");
  }
  return out;
}

function noteMaxOk(src: string): boolean {
  return /<textarea\b[^>]*\bmaxLength=\{CLEANING_NOTE_MAX\}/.test(src);
}

function smcRollOffenders(src: string, allowed: number): string[] {
  const out: string[] = [];
  if (/roll_number/.test(src)) out.push("roll_number");
  const all = src.match(/rollNumber/g) ?? [];
  const own = src.match(/\{smc\.rollNumber\}/g) ?? [];
  if (all.length !== own.length) out.push(`${all.length - own.length} rollNumber other than {smc.rollNumber}`);
  if (own.length > allowed) out.push(`${own.length} {smc.rollNumber} (allowed ${allowed})`);
  return out;
}

function untypedButtons(src: string): string[] {
  return Array.from(src.matchAll(/<button\b([^>]*)>/g))
    .filter((m) => !/\btype=/.test(m[1]))
    .map((m) => m[0]);
}

function literalColours(src: string): string[] {
  return src.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? [];
}

function clientCode(src: string): string[] {
  return src.match(/["']use client["']|<script\b/g) ?? [];
}

function cleaningCssImports(src: string): string[] {
  return src.match(/import\s+(?:[^"';]*\bfrom\s+)?["'][^"']*cleaning\.css["']/g) ?? [];
}

{
  const PAGE_RAW = readSrc("src/app/smc/cleaning/page.tsx");
  const ITEM_RAW = readSrc("src/app/smc/cleaning/PendingItem.tsx");
  const PAGE = stripComments(PAGE_RAW);
  const ITEM = stripComments(ITEM_RAW);
  const COMPLAINTS = stripComments(readSrc("src/app/smc/complaints/page.tsx"));
  const ARCHIVE = stripComments(readSrc("src/app/smc/archive/page.tsx"));
  const ORDER = ["getSmcSession(", "getActiveSmcUser(", "safeExpirySweep(", "listPendingApprovals("];
  const CANCEL_OPEN_GUARD = /\bcancelId\s*===\s*item\.id\s*(?:&&|\?)\s*\(/;
  const CANCEL_FORM = "action={cancelCleaningBySmcAction}";
  const COPY = [
    "Cleaning approvals",
    "Cleaned",
    "Cancel cleaning",
    "Confirm cancellation",
    "No cleanings are waiting for approval.",
  ];

  assert(/export const dynamic = "force-dynamic";/.test(PAGE), 'page exports dynamic = "force-dynamic"');
  assert(inOrder(PAGE, ORDER), "getSmcSession(, getActiveSmcUser(, safeExpirySweep( and listPendingApprovals( appear in that order");
  assert(
    !inOrder("const session = await getSmcSession();\nconst smc = await getActiveSmcUser();\nconst items = await listPendingApprovals();\nawait safeExpirySweep(now);", ORDER),
    "negative: a page that lists before the sweep is flagged"
  );
  assert(
    !inOrder("const smc = await getActiveSmcUser();\nconst session = await getSmcSession();\nawait safeExpirySweep(now);\nawait listPendingApprovals();", ORDER),
    "negative: a page that checks the account before the session is flagged"
  );

  assert(smcInactiveBranchOk(PAGE), 'the inactive branch (if (!smc)) renders "Account not active" with no redirect(');
  assert(
    !smcInactiveBranchOk('if (!smc) {\n  redirect("/smc");\n  return (<div>Account not active</div>);\n}'),
    "negative: an inactive branch that redirects is flagged"
  );
  assert(!smcInactiveBranchOk("if (!session) { return null; }"), "negative: a page with no inactive branch is flagged");

  assert(onlyInside(ITEM, CANCEL_FORM, CANCEL_OPEN_GUARD), "cancelCleaningBySmcAction appears only inside a cancelId === item.id branch");
  assert(!PAGE.includes(CANCEL_FORM), "the page itself renders no cancel form");
  const CANCEL_OUTSIDE = `{cancelId !== item.id && (<a href={smcCleaningHref({ cancel: id })}>Cancel cleaning</a>)}
<form action={cancelCleaningBySmcAction}><button type="submit">Confirm cancellation</button></form>`;
  assert(!onlyInside(CANCEL_OUTSIDE, CANCEL_FORM, CANCEL_OPEN_GUARD), "negative: a cancel form outside the cancelId branch is flagged");
  assert(
    !onlyInside(`{cancelId !== item.id && (<form action={cancelCleaningBySmcAction}></form>)}`, CANCEL_FORM, CANCEL_OPEN_GUARD),
    "negative: a cancel form inside the cancelId !== item.id branch is flagged"
  );

  assertDeepEqual(cleanedFormOffenders(ITEM), [], "the Cleaned form posts only a hidden requestId");
  const CLEANED_GOOD = `<form action={markCleanedAction}>\n<input type="hidden" name={SMC_CLEANING_FIELDS.requestId} value={id} />\n<button type="submit" className="btn btn-ink">Cleaned</button>\n</form>`;
  assertDeepEqual(cleanedFormOffenders(CLEANED_GOOD), [], "control: a form with one hidden requestId passes");
  assert(
    cleanedFormOffenders(CLEANED_GOOD.replace("<button", '<input type="hidden" name="smcUserId" value={smc.smcUserId} />\n<button')).length > 0,
    'negative: an extra name="smcUserId" input is flagged'
  );
  assert(cleanedFormOffenders(CLEANED_GOOD.replace('type="hidden" ', "")).length > 0, "negative: a visible requestId input is flagged");
  assert(cleanedFormOffenders(CLEANED_GOOD.replace("<button", "{fields}\n<button")).length > 0, "negative: an opaque {fields} child is flagged");

  assert(noteMaxOk(ITEM), "the note textarea has maxLength={CLEANING_NOTE_MAX}");
  assert(!noteMaxOk('<textarea name={SMC_CLEANING_FIELDS.note} maxLength={500} />'), "negative: a literal maxLength is flagged");

  for (const [name, src] of [
    ["/smc/complaints", COMPLAINTS],
    ["/smc/archive", ARCHIVE],
    ["/smc/cleaning", PAGE],
  ] as const) {
    assert(src.includes("links={SMC_NAV_LINKS}"), `${name} passes links={SMC_NAV_LINKS}`);
  }
  assert(!'links={[{ href: "/smc/complaints", label: "Active feed" }]}'.includes("links={SMC_NAV_LINKS}"), "negative: an inline links array is flagged");

  // Privacy and DESIGN.md over page.tsx and PendingItem.tsx (raw source).
  assertDeepEqual(smcRollOffenders(PAGE_RAW, 1), [], "page: no roll_number, and rollNumber only as the single {smc.rollNumber} in the TopBar meta");
  assertDeepEqual(smcRollOffenders(ITEM_RAW, 0), [], "PendingItem: no rollNumber or roll_number at all");
  assert(smcRollOffenders("<dd>{o.rollNumber}</dd>", 0).length > 0, "negative: {o.rollNumber} in PendingItem is flagged");
  assert(smcRollOffenders("<strong>{smc.rollNumber}</strong>", 0).length > 0, "negative: {smc.rollNumber} in PendingItem is flagged");
  assert(smcRollOffenders("{smc.rollNumber} {session.rollNumber}", 1).length > 0, "negative: a second roll number on the page is flagged");
  const BOTH = `${PAGE}\n${ITEM}`;
  const BOTH_RAW = `${PAGE_RAW}\n${ITEM_RAW}`;
  assert(untypedButtons(BOTH).length === 0, `every <button is typed (untyped: ${untypedButtons(BOTH).join(" ") || "none"})`);
  assert(untypedButtons('<button className="btn">Cleaned</button>').length === 1, "negative: an untyped button is flagged");
  assert(!DASH.test(BOTH_RAW), "no em or en dash");
  assert(DASH.test("Room 101 – waiting"), "negative: an en dash is flagged");
  assert(literalColours(BOTH).length === 0, `no #hex or rgb( (found: ${literalColours(BOTH).join(", ") || "none"})`);
  assert(literalColours('<div style={{ color: "#ff0000" }} />').length === 1, "negative: a #hex colour is flagged");
  assert(clientCode(BOTH_RAW).length === 0, 'no "use client" and no <script');
  assert(clientCode('"use client";\nexport function X() {}').length === 1, 'negative: "use client" is flagged');
  assert(clientCode("<script>alert(1)</script>").length === 1, "negative: a <script tag is flagged");
  assert(cleaningCssImports(BOTH).length === 0, "no cleaning.css import");
  assert(cleaningCssImports('import "../../cleaning.css";').length === 1, "negative: a cleaning.css import is flagged");

  const missing = COPY.filter((c) => !BOTH.includes(c));
  assertDeepEqual(missing, [], "copy present: Cleaning approvals, Cleaned, Cancel cleaning, Confirm cancellation, empty state");
  assert(COPY.filter((c) => !"<h1>Cleaning approvals</h1>".includes(c)).length > 0, "negative: a page missing the copy is flagged");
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
