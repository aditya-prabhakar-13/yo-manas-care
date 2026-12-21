/**
 * Source-level tests for the admin schedule page (Plan 5.5, REQ-54, NFR-11,
 * DESIGN.md): src/app/admin/cleaning/schedule/page.tsx and ScheduleForm.tsx.
 * Run: npx tsx tests/admin-cleaning-schedule-page.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every
 * matcher is also run on a negative sample that must be flagged, so no check
 * can pass vacuously.
 */
import { readFileSync } from "fs";
import path from "path";
import { SCHEDULE_FIELDS } from "../src/lib/admin-cleaning";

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

function section(title: string) {
  console.log(`\n── ${title} ──`);
}

const ROOT = path.join(__dirname, "..");
const PAGE_PATH = "src/app/admin/cleaning/schedule/page.tsx";
const FORM_PATH = "src/app/admin/cleaning/schedule/ScheduleForm.tsx";

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────

function startsWithUseClient(src: string): boolean {
  return /^["']use client["'];?/.test(src.trimStart());
}

/** Every module spec: `from "x"`, side-effect `import "x"` and `import("x")`. */
function importSpecs(src: string): string[] {
  return Array.from(src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)).map((m) => m[1]);
}

/** Module specs of value imports: every import statement except `import type ...`, plus dynamic imports. */
function valueImportSpecs(src: string): string[] {
  const statements = Array.from(src.matchAll(/^\s*import\s+(?!type\b)[^;]*?["']([^"']+)["'];?/gm)).map((m) => m[1]);
  const dynamic = Array.from(src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)).map((m) => m[1]);
  return [...statements, ...dynamic];
}

const FORM_ALLOWED_IMPORTS = ["react", "@/actions/cleaning-schedule"];

function strayValueImports(src: string): string[] {
  return valueImportSpecs(src).filter((s) => !FORM_ALLOWED_IMPORTS.includes(s));
}

function untypedButtons(src: string): string[] {
  return Array.from(src.matchAll(/<button\b([^>]*)>/g))
    .filter((m) => !/\btype=/.test(m[1]))
    .map((m) => m[0]);
}

function dashes(src: string): string[] {
  return src.match(/[—–]/g) ?? [];
}

function literalColours(src: string): string[] {
  return src.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? [];
}

function countPrimary(src: string): number {
  return (src.match(/\bbtn-primary\b/g) ?? []).length;
}

function inOrder(src: string, needles: string[]): boolean {
  const at = needles.map((n) => src.indexOf(n));
  return at.every((i) => i !== -1) && at.every((i, k) => k === 0 || at[k - 1] < i);
}

function isForceDynamic(src: string): boolean {
  return /export const dynamic = ["']force-dynamic["']/.test(src);
}

function importsCleaningCss(src: string): boolean {
  return importSpecs(src).some((s) => /cleaning\.css$/.test(s));
}

/**
 * Every opening JSX tag `<tag ...>` as text. Braces are tracked so a `>` inside
 * `{() => ...}` does not end the tag.
 */
function openingTags(src: string, tag: string): Array<{ text: string; index: number }> {
  const out: Array<{ text: string; index: number }> = [];
  const re = new RegExp(`<${tag}\\b`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let depth = 0;
    let quote: string | null = null;
    for (let i = m.index + 1; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = null;
        continue;
      }
      if (depth === 0 && (c === '"' || c === "'")) quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        out.push({ text: src.slice(m.index, i + 1), index: m.index });
        break;
      }
    }
  }
  return out;
}

function inputNamed(src: string, name: string): { text: string; index: number } | null {
  return openingTags(src, "input").find((t) => new RegExp(`\\sname="${name}"`).test(t.text)) ?? null;
}

function inputNames(src: string): string[] {
  return openingTags(src, "input")
    .map((t) => /\sname="([^"]+)"/.exec(t.text)?.[1])
    .filter((n): n is string => typeof n === "string");
}

function hasAttr(tag: string, attr: string): boolean {
  return new RegExp(`\\s${attr.replace(/[{}]/g, "\\$&")}(?=[\\s/>])`).test(tag);
}

/** The named input lies inside a `<fieldset>` that has a `<legend>`. */
function inFieldsetWithLegend(src: string, name: string): boolean {
  const input = inputNamed(src, name);
  if (!input) return false;
  const open = src.lastIndexOf("<fieldset", input.index);
  if (open === -1) return false;
  const close = src.indexOf("</fieldset>", open);
  if (close === -1 || close < input.index) return false;
  const legend = src.indexOf("<legend>", open);
  return legend !== -1 && legend < close;
}

/** Every `<input>` has an id and some `htmlFor` refers to it (literal or template id). */
function unlabelledInputs(src: string): string[] {
  return openingTags(src, "input")
    .map((t) => t.text)
    .filter((t) => {
      const lit = /\sid="([^"]+)"/.exec(t);
      if (lit) return !src.includes(`htmlFor="${lit[1]}"`);
      const expr = /\sid=\{([^}]+)\}/.exec(t);
      if (expr) return !src.includes(`htmlFor={${expr[1]}}`);
      return true;
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHER SELF-CHECKS (negative samples)
// ─────────────────────────────────────────────────────────────────────────────
section("Matcher self-checks");

assert(startsWithUseClient('"use client";\nimport x from "y";'), "use client at the top is seen");
assert(!startsWithUseClient('import x from "y";\n"use client";'), "negative: use client not first is flagged");
assert(
  strayValueImports('import { WEEKDAY_OPTIONS } from "@/lib/admin-cleaning";').length === 1,
  "negative: a value import from @/lib/admin-cleaning is flagged"
);
assert(strayValueImports('import { db } from "@/db";').length === 1, "negative: a value import from @/db is flagged");
assert(
  strayValueImports('import type { CleaningSchedule } from "@/lib/cleaning-rules";').length === 0,
  "an import type is not a value import"
);
assert(
  strayValueImports('import { useActionState } from "react";\nimport { a, type B } from "@/actions/cleaning-schedule";').length === 0,
  "react and the schedule action are allowed"
);
assert(strayValueImports('const m = import("@/lib/x");').length === 1, "negative: a dynamic import is flagged");
assert(untypedButtons('<button className="btn">Go</button>').length === 1, "negative: an untyped button is flagged");
assert(untypedButtons('<button type="submit" className="btn">Go</button>').length === 0, "a typed button passes");
assert(dashes("Save — now").length === 1 && dashes("a – b").length === 1, "negative: em and en dashes are flagged");
assert(literalColours('style={{ color: "#ff0000" }}').length === 1, "negative: a hex colour is flagged");
assert(literalColours('style={{ color: "rgb(1,2,3)" }}').length === 1, "negative: rgb( is flagged");
assert(countPrimary('"btn btn-primary" "btn btn-primary"') === 2, "btn-primary counter counts");
assert(!isForceDynamic("export const dynamic = \"auto\";"), "negative: a non force-dynamic page is flagged");
assert(importsCleaningCss('import "../../../cleaning.css";'), "negative: a cleaning.css import is flagged");
const GUARD_ORDER = ["getVerifiedAdminSession(", 'redirect("/admin/login")', "getScheduleSettings("];
assert(
  !inOrder(
    'const s = await getScheduleSettings();\nconst session = await getVerifiedAdminSession();\nif (!session) redirect("/admin/login");',
    GUARD_ORDER
  ),
  "negative: settings read before the guard fails inOrder"
);
assert(
  inOrder('const session = await getVerifiedAdminSession();\nif (!session) redirect("/admin/login");\nawait getScheduleSettings();', GUARD_ORDER),
  "guard then read passes inOrder"
);
const NEG_FORM = '<div><input id="x" type="checkbox" name="workingDays" /></div><fieldset><legend>Days</legend></fieldset>';
assert(!inFieldsetWithLegend(NEG_FORM, "workingDays"), "negative: a checkbox outside the fieldset is flagged");
assert(
  !inFieldsetWithLegend('<fieldset><input id="x" type="checkbox" name="workingDays" /></fieldset>', "workingDays"),
  "negative: a fieldset with no legend is flagged"
);
assert(
  inFieldsetWithLegend('<fieldset><legend>Days</legend><input type="checkbox" name="workingDays" /></fieldset>', "workingDays"),
  "a checkbox inside a fieldset with a legend passes"
);
assert(unlabelledInputs('<input id="a" name="a" />').length === 1, "negative: an input with no matching htmlFor is flagged");
assert(unlabelledInputs('<input name="a" />').length === 1, "negative: an input with no id is flagged");
assert(
  unlabelledInputs('<label htmlFor={id}><input id={id} name="a" /></label>').length === 0,
  "an expression id with a matching htmlFor passes"
);
assert(inputNames('<input name="days" type="checkbox" />').join() === "days", "inputNames reads name literals");
assert(hasAttr('<input type="time" required />', "required") && !hasAttr("<input />", "required"), "hasAttr finds bare attributes");

// ─────────────────────────────────────────────────────────────────────────────
// PAGE
// ─────────────────────────────────────────────────────────────────────────────
section("page.tsx");

const page = read(PAGE_PATH);

assert(isForceDynamic(page), "page is force-dynamic");
assert(!/["']use client["']/.test(page), "page has no use client");
assert(inOrder(page, GUARD_ORDER), "guard, then redirect to /admin/login, then getScheduleSettings(");
assert(page.includes('<CleaningTabs current="/admin/cleaning/schedule" />'), "renders the schedule tab as current");
assert(page.includes('<AdminNav currentPath="/admin/cleaning"'), "renders AdminNav on /admin/cleaning");
for (const copy of ["Current schedule", "Change schedule", "Changes apply to new bookings only", "Using the defaults"]) {
  assert(page.includes(copy), `page contains "${copy}"`);
}
assert(/settings\.isDefault/.test(page), "page branches on isDefault");
assert(page.includes("<ScheduleForm"), "page renders ScheduleForm");

// ─────────────────────────────────────────────────────────────────────────────
// FORM
// ─────────────────────────────────────────────────────────────────────────────
section("ScheduleForm.tsx");

const form = read(FORM_PATH);

assert(startsWithUseClient(form), "form starts with use client");
const stray = strayValueImports(form);
assert(stray.length === 0, `form value imports are only react and the schedule action (stray: ${stray.join(", ") || "none"})`);
assert(/useActionState\(\s*updateCleaningScheduleAction\b/.test(form), "form uses useActionState(updateCleaningScheduleAction");

const firstSlot = inputNamed(form, "firstSlot");
assert(firstSlot !== null && /\stype="time"/.test(firstSlot.text), "firstSlot is a time input");
assert(firstSlot !== null && hasAttr(firstSlot.text, "required"), "firstSlot is required");
const dayEnd = inputNamed(form, "dayEnd");
assert(dayEnd !== null && /\stype="time"/.test(dayEnd.text), "dayEnd is a time input");
const workingDays = inputNamed(form, "workingDays");
assert(workingDays !== null && /\stype="checkbox"/.test(workingDays.text), "workingDays is a checkbox");
assert(inFieldsetWithLegend(form, "workingDays"), "workingDays sits in a fieldset with a legend");
const horizon = inputNamed(form, "horizonDays");
assert(horizon !== null && /\stype="number"/.test(horizon.text), "horizonDays is a number input");
assert(horizon !== null && /\smin=\{0\}/.test(horizon.text) && /\smax=\{13\}/.test(horizon.text), "horizonDays has min 0 and max 13");

const names = [...new Set(inputNames(form))].sort();
const expected = Object.values(SCHEDULE_FIELDS).slice().sort();
assert(
  names.length === expected.length && names.every((n, i) => n === expected[i]),
  `form input names equal SCHEDULE_FIELDS (found: ${names.join(", ")})`
);
const unlabelled = unlabelledInputs(form);
assert(unlabelled.length === 0, `every input has an id and a matching htmlFor (${unlabelled.length} without)`);
for (const copy of ["Schedule saved.", "Nothing changed.", 'role="alert"', 'role="status"', "Save schedule"]) {
  assert(form.includes(copy), `form contains ${copy}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// BOTH FILES
// ─────────────────────────────────────────────────────────────────────────────
section("Both files");

const both = page + "\n" + form;
assert(countPrimary(both) === 1, `exactly one btn-primary across both files (found ${countPrimary(both)})`);
for (const [label, src] of [
  ["page", page],
  ["form", form],
] as const) {
  assert(untypedButtons(src).length === 0, `${label}: every button is typed`);
  assert(dashes(src).length === 0, `${label}: no em or en dash`);
  assert(literalColours(src).length === 0, `${label}: no hex or rgb colour`);
  assert(!importsCleaningCss(src), `${label}: no cleaning.css import`);
  assert(!src.includes("rollNumber"), `${label}: no rollNumber`);
}

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
