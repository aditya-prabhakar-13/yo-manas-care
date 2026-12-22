/**
 * Source-level guard tests for the staff pantry actions (SPEC v4.0 SMC and
 * Admin Rules; Non-Functional: server-side guards).
 * Run: npx tsx tests/pantry-staff-actions.test.ts
 *
 * Reads src/actions/pantry-smc.ts and src/actions/pantry-admin.ts with
 * comments stripped; executes no DB query. Every check is a named matcher that
 * runs on the real source AND on a negative sample built from it, and the
 * sample must be flagged, so no check can pass vacuously. A missing sample
 * anchor is a failed assert, not a throw.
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

function norm(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ─────────────────────────────────────────────────────────────────────────────
// ROLE SPECS
// ─────────────────────────────────────────────────────────────────────────────
type Kind = "close" | "disable" | "enable";
const KINDS: Kind[] = ["close", "disable", "enable"];

interface RoleSpec {
  file: string;
  role: "smc" | "admin";
  guard: string;
  guardModule: string;
  /** Guard result variable. */
  v: string;
  /** Id field on the guard result, and the `write` parameter name. */
  idField: string;
  actions: Record<Kind, string>;
  /** Identifiers and names of the other role that must never appear. */
  foreign: string[];
}

const SMC: RoleSpec = {
  file: "src/actions/pantry-smc.ts",
  role: "smc",
  guard: "getActiveSmcUser",
  guardModule: "@/lib/smc-guard",
  v: "smc",
  idField: "smcUserId",
  actions: {
    close: "closePantryBookingBySmcAction",
    disable: "disablePantryBookingBySmcAction",
    enable: "enablePantryBookingBySmcAction",
  },
  foreign: ["getActiveAdmin", "adminId", "pantry-admin"],
};

const ADMIN: RoleSpec = {
  file: "src/actions/pantry-admin.ts",
  role: "admin",
  guard: "getActiveAdmin",
  guardModule: "@/lib/admin-guard",
  v: "admin",
  idField: "adminId",
  actions: {
    close: "closePantryBookingByAdminAction",
    disable: "disablePantryBookingByAdminAction",
    enable: "enablePantryBookingByAdminAction",
  },
  foreign: ["getActiveSmcUser", "smcUserId", "pantry-smc"],
};

const SPECS = [SMC, ADMIN];
const SRC: Record<string, string> = Object.fromEntries(SPECS.map((s) => [s.role, stripComments(read(s.file))]));

const RUNNER_NAMES = ["closePantryBooking", "disablePantryBooking", "enablePantryBooking"];

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (each returns offender messages; [] means clean)
// ─────────────────────────────────────────────────────────────────────────────
/** The file must begin with the "use server" directive. */
function useServerOffenders(src: string): string[] {
  return /^\s*["']use server["'];?/.test(src) ? [] : ['the file does not start with "use server"'];
}

/** Closed world: exactly the three actions, each as `export async function`. */
function exportOffenders(src: string, spec: RoleSpec): string[] {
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
  const expected = Object.values(spec.actions).sort();
  const sorted = [...names].sort();
  if (sorted.join(",") !== expected.join(",")) out.push(`exports are ${sorted.join(", ") || "none"}`);
  return out;
}

/**
 * One action body, in order: the role guard as the first await, immediately
 * `if (!v) redirect(PANTRY_STAFF_PATHS.<role>)`, exactly one
 * `write("<kind>", formData, v.<id>)`, then `revalidatePantry()`, then a final
 * `redirect(href)`. No other await.
 */
function actionBodyOffenders(body: string, spec: RoleSpec, kind: Kind): string[] {
  if (body === "") return ["no body"];
  const out: string[] = [];
  const firstAwait = body.search(/\bawait\b/);
  if (firstAwait === -1) return ["no await"];
  if (!new RegExp(`^await\\s+${spec.guard}\\(\\)`).test(body.slice(firstAwait))) {
    return [`first await is "${norm(body.slice(firstAwait, firstAwait + 40))}"`];
  }
  const head = new RegExp(
    `^\\s*const ${spec.v} = await ${spec.guard}\\(\\);\\s*if \\(!${spec.v}\\) redirect\\(PANTRY_STAFF_PATHS\\.${spec.role}\\);`
  ).exec(body);
  if (!head) return [`body does not start with the guard and \`if (!${spec.v}) redirect(PANTRY_STAFF_PATHS.${spec.role})\``];

  const awaits = body.match(/\bawait\b/g) ?? [];
  if (awaits.length !== 2) out.push(`${awaits.length} awaits (expected the guard and write)`);

  const writes = callArgs(body, "write");
  if (writes.length !== 1) out.push(`write( is called ${writes.length} times`);
  else if (norm(writes[0]) !== `"${kind}", formData, ${spec.v}.${spec.idField}`) {
    out.push(`write(${norm(writes[0])}) (expected "${kind}", formData, ${spec.v}.${spec.idField})`);
  }
  const writeAt = body.indexOf("const href = await write(");
  if (writeAt === -1) out.push("no `const href = await write(`");
  else if (writeAt < head[0].length) out.push("write( comes before the guard check");

  const revals = callArgs(body, "revalidatePantry");
  if (revals.length !== 1 || revals[0] !== "") out.push(`revalidatePantry() is called ${revals.length} times`);
  const revalAt = body.indexOf("revalidatePantry();");
  const finalAt = body.lastIndexOf("redirect(href);");
  if (!body.trimEnd().endsWith("redirect(href);")) out.push("does not end with redirect(href);");
  if (revalAt === -1 || revalAt < writeAt || revalAt > finalAt) out.push("revalidatePantry() is not between write( and the final redirect");

  const redirects = callArgs(body, "redirect").map(norm);
  const allowed = [`PANTRY_STAFF_PATHS.${spec.role}`, "href"];
  if (redirects.length !== 2 || redirects.join(",") !== allowed.join(",")) {
    out.push(`redirect( arguments: ${redirects.join(", ") || "none"}`);
  }
  return out;
}

/** Each action takes exactly (formData: FormData). */
function paramOffenders(src: string, spec: RoleSpec): string[] {
  const out: string[] = [];
  for (const name of Object.values(spec.actions)) {
    const p = functionParams(src, name);
    if (p === null || norm(p) !== "formData: FormData") out.push(`${name} takes (${p ?? "?"})`);
  }
  return out;
}

/**
 * `write` builds the actor literally from its id parameter, passes the form,
 * `now: new Date()` and RUNNERS, and is the file's only runStaffPantryWrite( call.
 */
function writeOffenders(src: string, spec: RoleSpec): string[] {
  const out: string[] = [];
  const params = functionParams(src, "write");
  if (params === null || norm(params) !== `kind: PantryStaffDialogKind, formData: FormData, ${spec.idField}: number`) {
    out.push(`write takes (${params === null ? "?" : norm(params)})`);
  }
  const body = functionBody(src, "write");
  if (body === "") return [...out, "no write body"];
  const all = callArgs(src, "runStaffPantryWrite");
  if (all.length !== 1) out.push(`runStaffPantryWrite( is called ${all.length} times in the file`);
  const own = callArgs(body, "runStaffPantryWrite");
  if (own.length !== 1) return [...out, `write calls runStaffPantryWrite( ${own.length} times`];
  const args = norm(own[0]);
  const actor = `actor: { type: "${spec.role}", id: ${spec.idField} }`;
  if (!args.includes(actor)) out.push(`actor is not ${actor}`);
  if (!/(?:^|[{,\s])now: new Date\(\)\s*[,}]/.test(args)) out.push("now is not new Date()");
  if (!/(?:^|[{,\s])form: formData\s*[,}]/.test(args)) out.push("form is not formData");
  if (!/(?:^|[{,\s])kind\s*[,}]/.test(args)) out.push("kind is not passed through");
  if (!/,\s*RUNNERS$/.test(args)) out.push("the runners argument is not RUNNERS");
  if (!/^\s*return runStaffPantryWrite\(/.test(body)) out.push("write does not return runStaffPantryWrite(...)");
  const actors = src.match(/\bactor\s*:/g) ?? [];
  if (actors.length !== 1) out.push(`${actors.length} actor: properties in the file (expected 1)`);
  const ids = src.match(new RegExp(`\\bid\\s*:\\s*([^,}\\n]+)`, "g")) ?? [];
  for (const i of ids) if (norm(i) !== `id: ${spec.idField}`) out.push(`unexpected ${norm(i)}`);
  return out;
}

/** RUNNERS holds exactly the three pantry-db runners, imported from @/lib/pantry-db. */
function runnersOffenders(src: string): string[] {
  const out: string[] = [];
  const m = /const RUNNERS\s*=\s*\{([^}]*)\}\s*;/.exec(src);
  if (!m) return ["no const RUNNERS = { ... };"];
  const names = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  if (names.join(",") !== [...RUNNER_NAMES].sort().join(",")) out.push(`RUNNERS holds ${names.join(", ")}`);
  const fromDb = namesImportedFrom(src, "@/lib/pantry-db").sort();
  if (fromDb.join(",") !== [...RUNNER_NAMES].sort().join(",")) out.push(`@/lib/pantry-db names: ${fromDb.join(", ")}`);
  return out;
}

/** revalidatePantry revalidates both staff pages, /pantry and home; nothing else revalidates. */
function revalidateHelperOffenders(src: string): string[] {
  const out: string[] = [];
  const body = functionBody(src, "revalidatePantry");
  if (body === "") return ["no revalidatePantry body"];
  const expected = ['"/"', '"/pantry"', "PANTRY_STAFF_PATHS.admin", "PANTRY_STAFF_PATHS.smc"];
  const own = callArgs(body, "revalidatePath").map(norm).sort();
  if (own.join(",") !== expected.join(",")) out.push(`revalidatePantry revalidates ${own.join(", ") || "nothing"}`);
  const all = callArgs(src, "revalidatePath");
  if (all.length !== own.length) out.push(`${all.length - own.length} revalidatePath( calls outside revalidatePantry`);
  return out;
}

/** No form reads, no try, no audit call, no raw session reads, no weaker guard. */
function forbiddenOffenders(src: string): string[] {
  const out: string[] = [];
  for (const [name, re] of [
    ["formData.get(", /\bformData\s*\.\s*get\s*\(/],
    ["try {", /\btry\s*\{/],
    ["recordAuditLog", /\brecordAuditLog\b/],
    ["getSession(", /(?<![\w$])getSession\s*\(/],
    ["verifyToken(", /(?<![\w$])verifyToken\s*\(/],
    ["getVerifiedAdminSession", /\bgetVerifiedAdminSession\b/],
    ["getAdminSession", /\bgetAdminSession\b/],
    ["getSmcSession", /\bgetSmcSession\b/],
    ["getVerifiedSmcSession", /\bgetVerifiedSmcSession\b/],
    ["db.", /(?<![\w$.])db\s*\./],
    ["sql`", /(?<![\w$.])sql\s*`/],
  ] as const) {
    if (re.test(src)) out.push(`uses ${name}`);
  }
  return out;
}

/** Closed import set for the role; no @/db, pantry-sql or pantry-runner. */
function importOffenders(src: string, spec: RoleSpec): string[] {
  const allowed = ["next/navigation", "next/cache", spec.guardModule, "@/lib/pantry-db", "@/lib/pantry-staff"];
  const out: string[] = [];
  for (const s of importSpecifiers(src)) {
    if (/^@\/db(?:\/|$)|pantry-sql$|pantry-runner$/.test(s)) out.push(`imports ${s}`);
    else if (!allowed.includes(s)) out.push(`unexpected import ${s}`);
  }
  const guardNames = namesImportedFrom(src, spec.guardModule);
  if (guardNames.join(",") !== spec.guard) out.push(`${spec.guardModule} names: ${guardNames.join(", ")}`);
  return out;
}

/** The file never mentions the other role's guard, id or action file. */
function crossRoleOffenders(src: string, spec: RoleSpec): string[] {
  return spec.foreign
    .filter((f) => (/^\w+$/.test(f) ? new RegExp(`\\b${escapeRe(f)}\\b`).test(src) : src.includes(f)))
    .map((f) => `mentions ${f}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// NEGATIVE SAMPLES
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Replaces the first `from` in `src`. A missing anchor (the real source has
 * drifted) is a failed check, not a crash, so the matchers still run.
 */
function swap(src: string, from: string, to: string): string {
  if (!src.includes(from)) {
    assert(false, `negative sample anchor present in the source: ${norm(from).slice(0, 70)}`);
    return src;
  }
  return src.replace(from, to);
}

function samples(src: string, spec: RoleSpec) {
  const other = spec === SMC ? ADMIN : SMC;
  const guardCall = `await ${spec.guard}();`;
  const actor = `{ type: "${spec.role}", id: ${spec.idField} }`;
  return {
    noDirective: swap(src, '"use server";', ""),
    exportConst: `${src}\nexport const PANTRY_ACTIONS = 1;\n`,
    exportList: `${src}\nexport { RUNNERS };\n`,
    exportDefault: `${src}\nexport default async function x(): Promise<void> {}\n`,
    extraExport: `${src}\nexport async function helperAction(): Promise<void> {}\n`,
    exportSyncFn: swap(src, `export async function ${spec.actions.close}`, `export function ${spec.actions.close}`),
    formActor: swap(src, actor, `{ type: "${spec.role}", id: Number(formData.get("${spec.idField}")) }`),
    otherRoleActor: swap(src, actor, `{ type: "${other.role}", id: ${spec.idField} }`),
    noNow: swap(src, "now: new Date()", 'now: new Date(String(formData.get("at")))'),
    otherRunners: swap(src, ", RUNNERS)", ", { closePantryBooking, disablePantryBooking, enablePantryBooking })"),
    secondRunCall: swap(
      src,
      "function revalidatePantry(): void {",
      "function revalidatePantry(): void {\n  void runStaffPantryWrite;\n  runStaffPantryWrite(null as never, RUNNERS);"
    ),
    runnersExtra: swap(src, "const RUNNERS = { closePantryBooking,", "const RUNNERS = { endPantryBooking, closePantryBooking,"),
    runnersMissing: swap(src, "const RUNNERS = { closePantryBooking, disablePantryBooking, enablePantryBooking };", "const RUNNERS = { closePantryBooking, disablePantryBooking };"),
    runnerImport: swap(src, 'from "@/lib/pantry-db"', 'from "@/lib/pantry-runner"'),
    noPantryRevalidate: swap(src, 'revalidatePath("/pantry");', ""),
    noHomeRevalidate: swap(src, 'revalidatePath("/");', ""),
    noOtherStaffRevalidate: swap(src, `revalidatePath(PANTRY_STAFF_PATHS.${other.role});`, ""),
    strayRevalidate: `${src}\nfunction x(): void { revalidatePath("/x"); }\n`,
    formRead: `${src}\nfunction y(f: FormData) { return f.get("a") ?? formData.get("b"); }\n`,
    tryBlock: swap(src, "revalidatePantry();\n  redirect(href);", "try { revalidatePantry(); } catch {}\n  redirect(href);"),
    audit: `${src}\nvoid recordAuditLog;\n`,
    rawSession: `${src}\nconst s = getSession();\n`,
    weakGuard: swap(src, guardCall, spec === SMC ? "await getVerifiedSmcSession();" : "await getVerifiedAdminSession();"),
    dbImport: `import { db } from "@/db";\n${src}`,
    sqlImport: `import { buildPantryCloseSql } from "@/lib/pantry-sql";\n${src}`,
    otherGuardImport: swap(src, `import { ${spec.guard} } from "${spec.guardModule}";`, `import { ${spec.guard}, ${other.guard} } from "${spec.guardModule}";`),
    foreignGuard: `${src}\nvoid ${other.guard};\n`,
    foreignId: `${src}\nconst ${other.idField} = 1;\n`,
    foreignFile: `${src}\nconst f = "${other.file.replace("src/actions/", "").replace(".ts", "")}";\n`,
  };
}

function bodySamples(body: string, spec: RoleSpec, kind: Kind) {
  const otherKind = kind === "enable" ? "disable" : "enable";
  return {
    awaitBeforeGuard: swap(body, `const ${spec.v} = await`, `await Promise.resolve();\n  const ${spec.v} = await`),
    noRedirect: swap(body, `if (!${spec.v}) redirect(PANTRY_STAFF_PATHS.${spec.role});`, ""),
    wrongRedirect: swap(body, `redirect(PANTRY_STAFF_PATHS.${spec.role});`, `redirect("/${spec.role}");`),
    otherKind: swap(body, `write("${kind}"`, `write("${otherKind}"`),
    formId: swap(body, `${spec.v}.${spec.idField})`, `Number(formData.get("id")))`),
    writeTwice: swap(body, "revalidatePantry();", `await write("${kind}", formData, ${spec.v}.${spec.idField});\n  revalidatePantry();`),
    noRevalidate: swap(body, "revalidatePantry();", ""),
    revalidateFirst: swap(swap(body, "revalidatePantry();", ""), "const href", "revalidatePantry();\n  const href"),
    otherFinal: swap(body, "redirect(href);", `redirect(PANTRY_STAFF_PATHS.${spec.role});`),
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
  console.log("🧪 Staff pantry actions (src/actions/pantry-smc.ts, src/actions/pantry-admin.ts)\n");

  for (const spec of SPECS) {
    const src = SRC[spec.role];
    const s = samples(src, spec);
    const f = spec.file;
    console.log(`\n── ${f} ──`);

    console.log("1. File shape");
    check(`${f}: starts with "use server"`, useServerOffenders(src), [["no directive", useServerOffenders(s.noDirective)]]);
    check(`${f}: exports exactly ${Object.values(spec.actions).join(", ")} as async functions`, exportOffenders(src, spec), [
      ["export const", exportOffenders(s.exportConst, spec)],
      ["export { }", exportOffenders(s.exportList, spec)],
      ["export default", exportOffenders(s.exportDefault, spec)],
      ["extra action", exportOffenders(s.extraExport, spec)],
      ["sync function", exportOffenders(s.exportSyncFn, spec)],
    ]);
    check(`${f}: each action takes (formData: FormData)`, paramOffenders(src, spec), [
      ["no form param", paramOffenders(swap(src, `${spec.actions.enable}(formData: FormData)`, `${spec.actions.enable}()`), spec)],
    ]);

    console.log("2. Guard first, then one write, revalidate, redirect");
    for (const kind of KINDS) {
      const name = spec.actions[kind];
      const body = functionBody(src, name);
      const b = bodySamples(body, spec, kind);
      check(
        `${name}: ${spec.guard}() first, if (!${spec.v}) redirect(PANTRY_STAFF_PATHS.${spec.role}), write("${kind}", formData, ${spec.v}.${spec.idField}), revalidatePantry(), redirect(href)`,
        actionBodyOffenders(body, spec, kind),
        [
          ["await before the guard", actionBodyOffenders(b.awaitBeforeGuard, spec, kind)],
          ["no inactive redirect", actionBodyOffenders(b.noRedirect, spec, kind)],
          ["inactive redirect elsewhere", actionBodyOffenders(b.wrongRedirect, spec, kind)],
          ["wrong kind", actionBodyOffenders(b.otherKind, spec, kind)],
          ["id from the form", actionBodyOffenders(b.formId, spec, kind)],
          ["write twice", actionBodyOffenders(b.writeTwice, spec, kind)],
          ["no revalidation", actionBodyOffenders(b.noRevalidate, spec, kind)],
          ["revalidate before write", actionBodyOffenders(b.revalidateFirst, spec, kind)],
          ["other final redirect", actionBodyOffenders(b.otherFinal, spec, kind)],
          ["weaker guard", actionBodyOffenders(functionBody(s.weakGuard, spec.actions.close), spec, "close")],
          ["empty body", actionBodyOffenders("", spec, kind)],
        ]
      );
    }

    console.log("3. Actor from the session only, one guarded statement");
    check(`${f}: write builds actor { type: "${spec.role}", id: ${spec.idField} }, now: new Date(), RUNNERS; one runStaffPantryWrite(`, writeOffenders(src, spec), [
      ["actor id from the form", writeOffenders(s.formActor, spec)],
      ["other role actor", writeOffenders(s.otherRoleActor, spec)],
      ["time from the form", writeOffenders(s.noNow, spec)],
      ["inline runners", writeOffenders(s.otherRunners, spec)],
      ["second runStaffPantryWrite(", writeOffenders(s.secondRunCall, spec)],
    ]);
    check(`${f}: RUNNERS is exactly the three @/lib/pantry-db runners`, runnersOffenders(src), [
      ["extra runner", runnersOffenders(s.runnersExtra)],
      ["missing runner", runnersOffenders(s.runnersMissing)],
      ["runners from pantry-runner", runnersOffenders(s.runnerImport)],
    ]);

    console.log("4. Revalidation");
    check(`${f}: revalidatePantry revalidates /smc/pantry, /admin/pantry, /pantry and /`, revalidateHelperOffenders(src), [
      ["no /pantry", revalidateHelperOffenders(s.noPantryRevalidate)],
      ["no home", revalidateHelperOffenders(s.noHomeRevalidate)],
      ["no other staff page", revalidateHelperOffenders(s.noOtherStaffRevalidate)],
      ["stray revalidatePath(", revalidateHelperOffenders(s.strayRevalidate)],
    ]);

    console.log("5. Forbidden constructs and imports");
    check(`${f}: no formData.get(, try {, recordAuditLog, getSession(, verifyToken(, weaker guards, db or sql`, forbiddenOffenders(src), [
      ["formData.get(", forbiddenOffenders(s.formActor)],
      ["second form read", forbiddenOffenders(s.formRead)],
      ["try block", forbiddenOffenders(s.tryBlock)],
      ["recordAuditLog", forbiddenOffenders(s.audit)],
      ["raw getSession(", forbiddenOffenders(s.rawSession)],
      ["weaker guard", forbiddenOffenders(s.weakGuard)],
    ]);
    check(`${f}: imports are closed (no @/db, pantry-sql, pantry-runner); only ${spec.guard} from ${spec.guardModule}`, importOffenders(src, spec), [
      ["@/db import", importOffenders(s.dbImport, spec)],
      ["pantry-sql import", importOffenders(s.sqlImport, spec)],
      ["pantry-runner import", importOffenders(s.runnerImport, spec)],
      ["second guard import", importOffenders(s.otherGuardImport, spec)],
    ]);
    check(`${f}: never mentions ${spec.foreign.join(", ")}`, crossRoleOffenders(src, spec), [
      ["other guard", crossRoleOffenders(s.foreignGuard, spec)],
      ["other id", crossRoleOffenders(s.foreignId, spec)],
      ["other file", crossRoleOffenders(s.foreignFile, spec)],
    ]);
  }

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests();
