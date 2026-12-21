/**
 * Source-level tests for the cleaner app assets and pages (REQ-47, NFR-12,
 * DESIGN.md). Plans 3.6 and 3.7 add the To-do and slots page sections;
 * Plan 4.10 adds the notifications page and unread count section; Plan 4.12
 * makes opening the notifications page mark it read and links to it with the
 * shared NotificationBell.
 * Run: npx tsx tests/cleaner-todo-pages.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every check
 * is a named matcher run on the real source AND on a negative sample that
 * must be flagged, so no check can pass vacuously.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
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

function section(title: string) {
  console.log(`\n── ${title} ──`);
}

const ROOT = path.join(__dirname, "..");
function read(relPath: string): string {
  const full = path.join(ROOT, relPath);
  if (!existsSync(full)) return "";
  return readFileSync(full, "utf-8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
}

/** Source without block and line comments, so prose never trips a matcher. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Every file under a directory, recursively, as repo-relative paths. */
function listFiles(relDir: string): string[] {
  const full = path.join(ROOT, relDir);
  if (!existsSync(full)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(full)) {
    const rel = `${relDir}/${entry}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...listFiles(rel));
    else out.push(rel);
  }
  return out.sort();
}

const REFRESH_FILE = "src/components/cleaner/CleanerLiveRefresh.tsx";
const REFRESH_RAW = read(REFRESH_FILE);
const REFRESH = stripComments(REFRESH_RAW);
const CLEANER_CSS = read("src/app/cleaner/cleaner.css");
const CLEANER_FILES = [...listFiles("src/app/cleaner"), ...listFiles("src/components/cleaner")];
const RAW: Record<string, string> = Object.fromEntries(CLEANER_FILES.map((f) => [f, read(f)]));
const SRC: Record<string, string> = Object.fromEntries(
  CLEANER_FILES.map((f) => [f, f.endsWith(".css") ? RAW[f] : stripComments(RAW[f])])
);

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
const REFRESH_IMPORTS = ["react", "next/navigation"];

function startsWithUseClient(src: string): boolean {
  return /^["']use client["'];?/.test(src.trimStart());
}

/** Every module spec: `from "x"`, side-effect `import "x"` and `import("x")`. */
function importSpecs(src: string): string[] {
  return Array.from(src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)).map((m) => m[1]);
}

function strayImports(src: string): string[] {
  return importSpecs(src).filter((s) => !REFRESH_IMPORTS.includes(s));
}

function missingStrings(src: string, wanted: string[]): string[] {
  return wanted.filter((w) => !src.includes(w));
}

/** The refresh must pause when hidden and resume when visible. */
function visibilityOk(src: string): boolean {
  return missingStrings(src, ["visibilitychange", "clearInterval", "router.refresh()", "visibilityState"]).length === 0;
}

/** A tick checks document.activeElement against input, textarea and select. */
function typingGuardOk(src: string): boolean {
  return /\bactiveElement\b/.test(src) && ["input", "textarea", "select"].every((t) => new RegExp(`["']${t}["']`, "i").test(src));
}

/** CLEANER_REFRESH_MS as a number, or null when it is missing. */
function refreshMs(src: string): number | null {
  const m = /CLEANER_REFRESH_MS\s*=\s*([\d_]+)/.exec(src);
  return m ? Number(m[1].replace(/_/g, "")) : null;
}

function refreshMsOk(src: string): boolean {
  const ms = refreshMs(src);
  return ms !== null && ms >= 15000 && ms <= 30000;
}

function forbiddenApis(src: string): string[] {
  return ["AudioContext", "localStorage", "sessionStorage"].filter((w) => src.includes(w));
}

/** Every problem of a live refresh component; [] when it follows the rules. */
function refreshProblems(src: string): string[] {
  const out: string[] = [];
  if (!startsWithUseClient(src)) out.push("use client");
  if (strayImports(src).length > 0) out.push("imports");
  if (!visibilityOk(src)) out.push("visibility");
  if (!typingGuardOk(src)) out.push("typing");
  if (!refreshMsOk(src)) out.push("interval");
  if (forbiddenApis(src).length > 0) out.push("apis");
  return out;
}

/** Largest min-height in px of the rules whose selector list holds a selector matching `sel`, or null. */
function ruleMinHeight(css: string, sel: RegExp): number | null {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@(?:media|supports)[^{]*\{/g, "");
  let best: number | null = null;
  for (const m of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim().replace(/\s*>\s*/g, ">").replace(/\s+/g, " "));
    if (!selectors.some((s) => sel.test(s))) continue;
    const h = /min-height:\s*(\d+)px/.exec(m[2]);
    if (h) best = Math.max(best ?? 0, Number(h[1]));
  }
  return best;
}

function targetOk(css: string, sel: RegExp): boolean {
  const h = ruleMinHeight(css, sel);
  return h !== null && h >= 48;
}

const SUMMARY_SEL = /^\.cl-item>summary$/;
const DAYS_LINK_SEL = /^\.cl-days>?\s?a$/;
const NAV_LINK_SEL = /^\.cl-root \.nav>?\s?a$/;

function rollNumbers(src: string): string[] {
  return src.match(/rollNumber|roll_number|\bRoll/g) ?? [];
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

function scriptTags(src: string): string[] {
  return src.match(/<script\b/g) ?? [];
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
section("1. CleanerLiveRefresh");
assert(REFRESH_RAW.length > 0, `${REFRESH_FILE} exists`);
assert(startsWithUseClient(REFRESH_RAW), 'starts with "use client"');
assert(!startsWithUseClient('import { useEffect } from "react";\n"use client";'), 'negative: a late "use client" is flagged');
assert(
  strayImports(REFRESH).length === 0 && importSpecs(REFRESH).length > 0,
  `imports only "react" and "next/navigation" (stray: ${strayImports(REFRESH).join(", ") || "none"})`
);
const SAMPLE_GOOD = `"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
export const CLEANER_REFRESH_MS = 20_000;
function typing() { const t = document.activeElement?.tagName.toLowerCase(); return t === "input" || t === "textarea" || t === "select"; }
export function CleanerLiveRefresh(): null {
  const router = useRouter();
  useEffect(() => {
    let id = window.setInterval(() => { if (!typing()) router.refresh(); }, CLEANER_REFRESH_MS);
    const on = () => { if (document.visibilityState === "visible") router.refresh(); else clearInterval(id); };
    document.addEventListener("visibilitychange", on);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", on); };
  }, [router]);
  return null;
}`;
assert(refreshProblems(SAMPLE_GOOD).length === 0, `control: a well-formed sample has no problems (got: ${refreshProblems(SAMPLE_GOOD).join(", ") || "none"})`);
assert(
  JSON.stringify(strayImports(SAMPLE_GOOD.replace('import { useRouter }', 'import "@/lib/cleaner-todo";\nimport { useRouter }'))) ===
    JSON.stringify(["@/lib/cleaner-todo"]),
  'negative: a file importing "@/lib/cleaner-todo" is flagged'
);
assert(
  refreshProblems(SAMPLE_GOOD.replace('import { useRouter }', 'import { x } from "@/lib/cleaner-todo";\nimport { useRouter }')).includes("imports"),
  "negative: a named import from @/lib/cleaner-todo is flagged"
);
assert(visibilityOk(REFRESH), "uses visibilitychange, visibilityState, clearInterval and router.refresh()");
const NO_VISIBILITY = `"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
export const CLEANER_REFRESH_MS = 20_000;
export function CleanerLiveRefresh(): null {
  const router = useRouter();
  useEffect(() => { const id = window.setInterval(() => { if (document.activeElement?.tagName !== "input" && "textarea" && "select") router.refresh(); }, CLEANER_REFRESH_MS); return () => clearInterval(id); }, [router]);
  return null;
}`;
assert(!visibilityOk(NO_VISIBILITY) && refreshProblems(NO_VISIBILITY).includes("visibility"), "negative: a file with no visibility handling is flagged");
assert(typingGuardOk(REFRESH), "skips the refresh while an input, textarea or select has focus (activeElement check)");
assert(!typingGuardOk(SAMPLE_GOOD.replace(/ \|\| t === "select"/, "")), "negative: an activeElement check without select is flagged");
assert(refreshMsOk(REFRESH), `CLEANER_REFRESH_MS is from 15,000 to 30,000 ms (actual: ${refreshMs(REFRESH)})`);
assert(!refreshMsOk(SAMPLE_GOOD.replace("20_000", "5_000")) && refreshMs(SAMPLE_GOOD.replace("20_000", "5000")) === 5000, "negative: an interval of 5000 is flagged");
assert(!refreshMsOk("export const POLL = 20_000;"), "negative: a missing CLEANER_REFRESH_MS is flagged");
assert(forbiddenApis(REFRESH).length === 0, `no AudioContext, localStorage or sessionStorage (found: ${forbiddenApis(REFRESH).join(", ") || "none"})`);
assert(forbiddenApis("window.localStorage.setItem('a','1')").length === 1, "negative: localStorage is flagged");
assert(refreshProblems(REFRESH).length === 0, `the real component has no problems (got: ${refreshProblems(REFRESH).join(", ") || "none"})`);

section("2. cleaner.css touch targets (48px)");
assert(CLEANER_CSS.length > 0, "src/app/cleaner/cleaner.css exists");
assert(targetOk(CLEANER_CSS, SUMMARY_SEL), `.cl-item>summary has min-height of 48px or more (actual: ${ruleMinHeight(CLEANER_CSS, SUMMARY_SEL)})`);
assert(targetOk(CLEANER_CSS, DAYS_LINK_SEL), `a .cl-days link rule has min-height 48px (actual: ${ruleMinHeight(CLEANER_CSS, DAYS_LINK_SEL)})`);
assert(targetOk(CLEANER_CSS, NAV_LINK_SEL), `.cl-root .nav a has min-height 48px (actual: ${ruleMinHeight(CLEANER_CSS, NAV_LINK_SEL)})`);
assert(!targetOk(".cl-item > summary{min-height:40px}", SUMMARY_SEL), "negative: a 40px summary is flagged");
assert(!targetOk(".cl-days{min-height:48px}", DAYS_LINK_SEL), "negative: a .cl-days rule without a link selector is flagged");
assert(!targetOk(".cl-other .nav a{min-height:48px}", NAV_LINK_SEL), "negative: a missing .cl-root .nav a rule is flagged");
assert(targetOk(".cl-a,.cl-root  .nav  a{min-height:56px}", NAV_LINK_SEL), "control: a grouped selector with extra spaces is matched");

section("3. Every cleaner file (src/app/cleaner, src/components/cleaner)");
console.log(`     Files: ${CLEANER_FILES.join(", ")}`);
assert(CLEANER_FILES.includes(REFRESH_FILE) && CLEANER_FILES.includes("src/app/cleaner/layout.tsx"), "the scan covers the layout and the refresh component");
const ALL_RAW = CLEANER_FILES.map((f) => RAW[f]).join("\n");
const TSX = CLEANER_FILES.filter((f) => /\.tsx?$/.test(f));
const ALL_TSX = TSX.map((f) => SRC[f]).join("\n");
assert(rollNumbers(ALL_RAW).length === 0, `no rollNumber, roll_number or "Roll" (found: ${rollNumbers(ALL_RAW).join(", ") || "none"})`);
assert(rollNumbers("<td>{s.rollNumber}</td>").length === 1, "negative: rollNumber is flagged");
assert(rollNumbers('<th>Roll no.</th>').length === 1, 'negative: "Roll" is flagged');
assert(untypedButtons(ALL_TSX).length === 0, `every <button has a type (untyped: ${untypedButtons(ALL_TSX).join(" ") || "none"})`);
assert(untypedButtons('<button className="btn">Go</button>').length === 1, "negative: an untyped button is flagged");
assert(dashes(ALL_RAW).length === 0, `no em or en dash (found: ${dashes(ALL_RAW).length})`);
assert(dashes("Room 101 – Active").length === 1, "negative: an en dash is flagged");
assert(literalColours(ALL_TSX).length === 0, `no #hex or rgb( in TSX (found: ${literalColours(ALL_TSX).join(", ") || "none"})`);
assert(literalColours('<div style={{ color: "#ff0000" }} />').length === 1, "negative: a #hex colour is flagged");
assert(scriptTags(ALL_TSX).length === 0, `no <script tag (found: ${scriptTags(ALL_TSX).length})`);
assert(scriptTags("<script>alert(1)</script>").length === 1, "negative: a <script tag is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// TO-DO PAGE MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
const PAGE_FILE = "src/app/cleaner/page.tsx";
const ITEM_FILE = "src/app/cleaner/TodoItem.tsx";
const PAGE = stripComments(read(PAGE_FILE));
const ITEM = stripComments(read(ITEM_FILE));

/** Indexes of `a`, `b`, `c`, ... are all found and strictly increasing. */
function inOrder(src: string, needles: string[]): boolean {
  const at = needles.map((n) => src.indexOf(n));
  return at.every((i) => i !== -1) && at.every((i, k) => k === 0 || at[k - 1] < i);
}

const SWEEP_ORDER = ["getActiveCleaner(", "safeExpirySweep(", "listCleanerDay("];

function countOf(src: string, needle: string): number {
  return src.split(needle).length - 1;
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

const DENY_OPEN_GUARD = /(?<!!)\bdenyOpen\s*(?:&&|\?)\s*\(/;
const DENY_CLOSED_GUARD = /!denyOpen\s*&&\s*\(/;
const ACTIVATE_GUARD = /\bactions\.activate\s*&&\s*\(/;
const DONE_GUARD = /\bactions\.done\s*&&\s*\(/;
const TEL_HREF = "href={t.tel}";

/** Every `href={t.tel}` has a `t.tel ?` or `t.tel &&` guard shortly before it, with no closed expression between. */
function telGuarded(src: string): boolean {
  const hits: number[] = [];
  for (let i = src.indexOf(TEL_HREF); i !== -1; i = src.indexOf(TEL_HREF, i + 1)) hits.push(i);
  return (
    hits.length > 0 &&
    hits.every((h) => {
      const before = src.slice(Math.max(0, h - 200), h);
      const guards = Array.from(before.matchAll(/\bt\.tel\s*(?:\?|&&)/g));
      if (guards.length === 0) return false;
      const last = guards[guards.length - 1];
      const between = before.slice((last.index ?? 0) + last[0].length);
      return !between.includes(")}") && !between.includes("</a>");
    })
  );
}

function reasonMaxOk(src: string): boolean {
  return /<textarea\b[^>]*\bmaxLength=\{DENY_REASON_MAX\}/.test(src);
}

function alsoCloseOk(src: string): boolean {
  return Array.from(src.matchAll(/<input\b[^>]*>/g)).some(
    (m) => /type="checkbox"/.test(m[0]) && /alsoClose/.test(m[0]) && /\bvalue="1"/.test(m[0])
  );
}

// ─────────────────────────────────────────────────────────────────────────────
section("4. To-do page (src/app/cleaner/page.tsx)");
assert(PAGE.length > 0, `${PAGE_FILE} exists`);
assert(inOrder(PAGE, SWEEP_ORDER), "getActiveCleaner( precedes safeExpirySweep(, which precedes listCleanerDay(");
const SWEEP_LATE = `const cleaner = await getActiveCleaner();\nconst items = await listCleanerDay(date);\nawait safeExpirySweep(now);`;
assert(!inOrder(SWEEP_LATE, SWEEP_ORDER), "negative: a page that calls listCleanerDay before safeExpirySweep is flagged");
assert(!inOrder("const cleaner = await getActiveCleaner();\nconst items = await listCleanerDay(date);", SWEEP_ORDER), "negative: a page with no sweep is flagged");
assert(PAGE.includes("parseCleanerDate("), "uses parseCleanerDate(");
assert(/dayTabs\([^)]*["']todo["']\s*\)/.test(PAGE), 'uses dayTabs( with "todo"');
assert(!/dayTabs\([^)]*["']todo["']\s*\)/.test('dayTabs(now, schedule, date, "slots")'), 'negative: dayTabs with "slots" is flagged');
assert(PAGE.includes("parseCleanerNotice("), "uses parseCleanerNotice(");
assert(countOf(PAGE, "<CleanerLiveRefresh") === 1, `renders <CleanerLiveRefresh exactly once (found: ${countOf(PAGE, "<CleanerLiveRefresh")})`);
assert(countOf("<CleanerLiveRefresh />\n<CleanerLiveRefresh />", "<CleanerLiveRefresh") !== 1, "negative: two live refresh components are flagged");
assert(PAGE.includes("links={CLEANER_NAV_LINKS}"), "passes links={CLEANER_NAV_LINKS}");
assert(PAGE.includes('current="/cleaner"'), 'passes current="/cleaner"');
assert(!'current="/cleaner/slots"'.includes('current="/cleaner"'), 'negative: current="/cleaner/slots" is not taken for current="/cleaner"');
assert(/export const dynamic = "force-dynamic";/.test(PAGE), 'exports dynamic = "force-dynamic"');
assert(countOf(PAGE, "btn-primary") === 0, "page has no btn-primary");
assert(countOf('<button type="submit" className="btn btn-primary">Go</button>', "btn-primary") === 1, "negative: a btn-primary is flagged");

section("5. To-do item (src/app/cleaner/TodoItem.tsx)");
assert(ITEM.length > 0, `${ITEM_FILE} exists`);
assert(!startsWithUseClient(ITEM), 'TodoItem is a server component (no "use client")');
assert(ITEM.includes("<details") && ITEM.includes("<summary"), "renders <details> and <summary>");
assert(ITEM.includes("displayStatus(") && ITEM.includes("statusTagClass("), "uses displayStatus( (gives Delayed) and statusTagClass(");
assert(inOrder(ITEM, ["callTargets(", TEL_HREF]), "callTargets( feeds the call buttons");
assert(telGuarded(ITEM), `every ${TEL_HREF} anchor sits inside a t.tel guard`);
assert(!telGuarded('{targets.map((t) => (<a className="btn" href={t.tel}>{t.label}</a>))}'), "negative: an anchor href={t.tel} without a guard is flagged");
assert(!telGuarded('{t.tel && <span>ok</span>)}<a className="btn" href={t.tel}>Call</a>'), "negative: a guard that closed before the anchor is flagged");
assert(telGuarded('{t.tel ? (<a className="btn" href={t.tel}>{t.label}</a>) : null}'), "control: a ternary guard passes");
assert(onlyInside(ITEM, "action={denyCleaningAction}", DENY_OPEN_GUARD), "the denyCleaningAction form appears only inside the denyOpen branch");
assert(onlyInside(ITEM, "deny:", DENY_CLOSED_GUARD), "the other (!denyOpen) branch links with deny:");
const DENY_OUTSIDE = `{actions.deny && !denyOpen && (<a href={cleanerHref("todo", { date, deny: id })}>Cancel booking</a>)}
<form action={denyCleaningAction}><button type="submit">Confirm cancellation</button></form>`;
assert(!onlyInside(DENY_OUTSIDE, "action={denyCleaningAction}", DENY_OPEN_GUARD), "negative: a deny form outside the denyOpen branch is flagged");
assert(
  !onlyInside(`{actions.deny && !denyOpen && (<form action={denyCleaningAction}></form>)}`, "action={denyCleaningAction}", DENY_OPEN_GUARD),
  "negative: a deny form inside the !denyOpen branch is flagged"
);
assert(reasonMaxOk(ITEM), "the textarea uses maxLength={DENY_REASON_MAX}");
assert(!reasonMaxOk('<textarea name="reason" maxLength={500} />'), "negative: a textarea with a literal maxLength is flagged");
assert(alsoCloseOk(ITEM), 'the alsoClose checkbox has value="1"');
assert(!alsoCloseOk('<input type="checkbox" name={CLEANER_FIELDS.alsoClose} />'), 'negative: an alsoClose checkbox without value="1" is flagged');
assert(onlyInside(ITEM, "action={activateCleaningAction}", ACTIVATE_GUARD), "activateCleaningAction is gated by actions.activate");
const ACTIVE_UNGATED = `{item.status === "booked" && (<form action={activateCleaningAction}><button type="submit">Active</button></form>)}`;
assert(!onlyInside(ACTIVE_UNGATED, "action={activateCleaningAction}", ACTIVATE_GUARD), "negative: an Active form with no actions.activate check is flagged");
assert(onlyInside(ITEM, "action={markCleaningDoneAction}", DONE_GUARD), "markCleaningDoneAction is gated by actions.done");
assert(
  !onlyInside(`<form action={markCleaningDoneAction}><button type="submit">Mark as done</button></form>`, "action={markCleaningDoneAction}", DONE_GUARD),
  "negative: a Mark as done form with no actions.done check is flagged"
);
assert(countOf(ITEM, "btn-primary") === 0, "TodoItem has no btn-primary");

// ─────────────────────────────────────────────────────────────────────────────
// SLOTS PAGE MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
const SLOTS_FILE = "src/app/cleaner/slots/page.tsx";
const SLOTS_RAW = read(SLOTS_FILE);
const SLOTS = stripComments(SLOTS_RAW);

const SLOTS_ORDER = ["getCleanerSession(", "getActiveCleaner(", "safeExpirySweep(", "getDaySlotStates("];
const DISABLE_GUARD = /\brow\.action\s*===\s*["']disable["']\s*(?:&&|\?)\s*\(/;
const ENABLE_GUARD = /\brow\.action\s*===\s*["']enable["']\s*(?:&&|\?)\s*\(/;

/** The `{ ... }` body of `if (!cleaner)`, found by brace balancing, or null. */
function inactiveBranch(src: string): string | null {
  const m = /if\s*\(\s*!cleaner\s*\)\s*\{/.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1);
  }
  return null;
}

function inactiveBranchOk(src: string): boolean {
  const body = inactiveBranch(src);
  return body !== null && body.includes("Account not active") && !body.includes("redirect(");
}

/** Every hidden input named slot carries row.iso, and there is at least one. */
function slotInputsOk(src: string): boolean {
  const inputs = Array.from(src.matchAll(/<input\b[^>]*>/g))
    .map((m) => m[0])
    .filter((i) => /name=(?:\{CLEANER_FIELDS\.slot\}|["']slot["'])/.test(i));
  return inputs.length > 0 && inputs.every((i) => /type="hidden"/.test(i) && /value=\{row\.iso\}/.test(i));
}

/** Any form field that would post a request id. */
function postsRequestId(src: string): boolean {
  return Array.from(src.matchAll(/<(?:input|button|select|textarea)\b[^>]*>/g)).some((m) =>
    /name=(?:\{CLEANER_FIELDS\.requestId\}|["']requestId["'])/.test(m[0])
  );
}

function privateWords(src: string): string[] {
  return src.match(/phone|occupants|callTargets/gi) ?? [];
}

// ─────────────────────────────────────────────────────────────────────────────
section("6. Slots page (src/app/cleaner/slots/page.tsx)");
assert(SLOTS.length > 0, `${SLOTS_FILE} exists`);
assert(!startsWithUseClient(SLOTS), 'the slots page is a server component (no "use client")');
assert(/export const dynamic = "force-dynamic";/.test(SLOTS), 'exports dynamic = "force-dynamic"');
assert(inOrder(SLOTS, SLOTS_ORDER), "getCleanerSession(, getActiveCleaner(, safeExpirySweep( and getDaySlotStates( appear in that order");
const SLOTS_SWEEP_LATE = `const session = await getCleanerSession();\nconst cleaner = await getActiveCleaner();\nconst { held, disabled } = await getDaySlotStates(date);\nawait safeExpirySweep(now);`;
assert(!inOrder(SLOTS_SWEEP_LATE, SLOTS_ORDER), "negative: a page that reads slots before the sweep is flagged");
assert(
  !inOrder("const cleaner = await getActiveCleaner();\nconst session = await getCleanerSession();\nawait safeExpirySweep(now);\nawait getDaySlotStates(date);", SLOTS_ORDER),
  "negative: a page that checks the account before the session is flagged"
);
assert(inactiveBranchOk(SLOTS), 'the "Account not active" branch has no redirect(');
assert(
  !inactiveBranchOk('if (!cleaner) {\n  redirect("/cleaner/login");\n  return (<div>Account not active</div>);\n}'),
  "negative: an inactive branch that redirects is flagged"
);
assert(!inactiveBranchOk("if (!session) { return null; }"), "negative: a page with no inactive branch is flagged");
assert(SLOTS.includes("slotRows("), "uses slotRows(");
assert(/dayTabs\([^)]*["']slots["']\s*\)/.test(SLOTS), 'uses dayTabs( with "slots"');
assert(!/dayTabs\([^)]*["']slots["']\s*\)/.test('dayTabs(now, schedule, date, "todo")'), 'negative: dayTabs with "todo" is flagged');
assert(onlyInside(SLOTS, "action={disableCleaningSlotAction}", DISABLE_GUARD), 'the disableCleaningSlotAction form sits only inside a row.action === "disable" branch');
assert(onlyInside(SLOTS, "action={enableCleaningSlotAction}", ENABLE_GUARD), 'the enableCleaningSlotAction form sits only inside a row.action === "enable" branch');
const DISABLE_EVERY_ROW = `{rows.map((row) => (<li key={row.iso} className="cl-slot">{row.label}
<form action={disableCleaningSlotAction}><input type="hidden" name={CLEANER_FIELDS.slot} value={row.iso} /><button type="submit" className="btn">Close slot</button></form>
{row.action === "enable" ? (<form action={enableCleaningSlotAction}><button type="submit" className="btn btn-ink">Open slot</button></form>) : null}</li>))}`;
assert(!onlyInside(DISABLE_EVERY_ROW, "action={disableCleaningSlotAction}", DISABLE_GUARD), "negative: a page that renders the disable form for every row is flagged");
assert(
  !onlyInside('{row.action === "enable" ? (<form action={disableCleaningSlotAction}></form>) : null}', "action={disableCleaningSlotAction}", DISABLE_GUARD),
  'negative: a disable form inside the "enable" branch is flagged'
);
assert(slotInputsOk(SLOTS), "every hidden input named slot takes row.iso");
assert(!slotInputsOk('<input type="hidden" name={CLEANER_FIELDS.slot} value={row.label} />'), "negative: a slot input with row.label is flagged");
assert(!slotInputsOk("<p>no inputs</p>"), "negative: a page with no slot input is flagged");
assert(!postsRequestId(SLOTS), "the page posts no requestId");
assert(postsRequestId('<input type="hidden" name={CLEANER_FIELDS.requestId} value={row.requestId} />'), "negative: a requestId input is flagged");
assert(SLOTS.includes('current="/cleaner/slots"'), 'passes current="/cleaner/slots"');
assert(SLOTS.includes("links={CLEANER_NAV_LINKS}"), "passes links={CLEANER_NAV_LINKS}");
assert(privateWords(SLOTS_RAW).length === 0, `no phone, occupants or callTargets (found: ${privateWords(SLOTS_RAW).join(", ") || "none"})`);
assert(privateWords('<a href={telHref(o.phone)}>Call</a>').length === 1, "negative: a phone is flagged");
assert(rollNumbers(SLOTS_RAW).length === 0, `no roll number (found: ${rollNumbers(SLOTS_RAW).join(", ") || "none"})`);
assert(countOf(SLOTS, "btn-primary") === 0, "the slots page has no btn-primary");
assert(untypedButtons(SLOTS).length === 0, `every <button is typed (untyped: ${untypedButtons(SLOTS).join(" ") || "none"})`);
assert(dashes(SLOTS_RAW).length === 0, `no em or en dash (found: ${dashes(SLOTS_RAW).length})`);

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATIONS MATCHERS (Plan 4.10, REQ-52)
// ─────────────────────────────────────────────────────────────────────────────
const NOTES_FILE = "src/app/cleaner/notifications/page.tsx";
const NOTES_RAW = read(NOTES_FILE);
const NOTES = stripComments(NOTES_RAW);

const NOTES_ORDER = ["getCleanerSession(", "getActiveCleaner(", "safeExpirySweep(", "listCleanerNotifications("];
const UNREAD_COUNT_ORDER = ["safeExpirySweep(", "countCleanerUnread("];

/** The /cleaner unread count reads the session cleaner's id and never throws the page. */
function unreadCountOk(src: string): boolean {
  return /countCleanerUnread\(\s*cleaner\.cleanerUserId\s*\)\s*\.catch\(/.test(src) && inOrder(src, UNREAD_COUNT_ORDER);
}

/** Every listCleanerNotifications( call takes cleaner.cleanerUserId, and nothing reads searchParams or form data. */
function sessionIdOnly(src: string): boolean {
  const calls = Array.from(src.matchAll(/listCleanerNotifications\(([^)]*)\)/g)).map((m) => m[1].trim());
  return (
    calls.length > 0 &&
    calls.every((a) => a === "cleaner.cleanerUserId") &&
    !/searchParams|formData|\bsp\./.test(src)
  );
}

/** [start, end) of the `{ … }` block of every match of `head` (the head ends before its `{`). */
function braceBlocks(src: string, head: RegExp): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of src.matchAll(new RegExp(head.source, "g"))) {
    const open = src.indexOf("{", (m.index ?? 0) + m[0].length);
    if (open === -1) continue;
    let depth = 0;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        out.push([m.index ?? 0, i + 1]);
        break;
      }
    }
  }
  return out;
}

/**
 * Opening the page marks the cleaner's listed notifications read: exactly one
 * markNotificationsRead( call, after the single listCleanerNotifications(
 * read, inside `if (hasUnread(rows)…) { try { … } }`, for recipient "cleaner"
 * and the session's cleaner.cleanerUserId, bounded by latestId(rows) (directly
 * or through `const upToId = latestId(rows)`), with the page's `now`; never in
 * the inactive branch, and no second list read after it (the page renders the
 * rows read before the update).
 */
function autoReadOffenders(src: string): string[] {
  const out: string[] = [];
  const calls = Array.from(src.matchAll(/\bmarkNotificationsRead\(/g)).map((m) => m.index ?? 0);
  if (calls.length !== 1) return [`markNotificationsRead( called ${calls.length} times`];
  const at = calls[0];
  const close = src.indexOf(");", at);
  const args = src.slice(at, close === -1 ? undefined : close);
  if (!/\brecipient:\s*"cleaner"/.test(args)) out.push('recipient is not "cleaner"');
  if (!/\brecipientId:\s*cleaner\.cleanerUserId\b/.test(args)) out.push("recipientId is not cleaner.cleanerUserId");
  if (!/\bnow\b/.test(args)) out.push("now not passed");
  const bound =
    /\bupToId:\s*latestId\(rows\)/.test(args) ||
    (/(?:^|[{,\s])upToId\s*(?:,|\})/.test(args) && /const upToId = latestId\(rows\);/.test(src));
  if (!bound) out.push("upToId is not latestId(rows)");
  const lists = Array.from(src.matchAll(/\blistCleanerNotifications\(/g)).map((m) => m.index ?? 0);
  if (lists.length !== 1) out.push(`listCleanerNotifications( called ${lists.length} times`);
  else if (lists[0] > at) out.push("marked before the list read");
  if (!braceBlocks(src, /\bif \(hasUnread\(rows\)[^{]*/).some(([s, e]) => at > s && at < e)) out.push("not inside if (hasUnread(rows)");
  if (!braceBlocks(src, /\btry\s*/).some(([s, e]) => at > s && at < e)) out.push("not inside a try block");
  if (braceBlocks(src, /\bif\s*\(\s*!cleaner\s*\)\s*/).some(([s, e]) => at > s && at < e)) out.push("inside the inactive branch");
  return out;
}

/** Every notificationText( call passes the "cleaner" recipient. */
function cleanerCopyOnly(src: string): boolean {
  const calls = src.split("notificationText(").length - 1;
  const recipients = Array.from(src.matchAll(/notificationText\([^,()]+,\s*["'](\w+)["']/g)).map((m) => m[1]);
  return calls > 0 && recipients.length === calls && recipients.every((r) => r === "cleaner");
}

// ─────────────────────────────────────────────────────────────────────────────
section("7. Notifications page and count (src/app/cleaner/notifications/page.tsx, /cleaner)");
assert(unreadCountOk(PAGE), "/cleaner calls countCleanerUnread(cleaner.cleanerUserId).catch( after safeExpirySweep(");
assert(
  !unreadCountOk("await safeExpirySweep(now);\nconst unread = await countCleanerUnread(cleaner.cleanerUserId);"),
  "negative: an unread count without .catch( is flagged"
);
assert(
  !unreadCountOk("const unread = await countCleanerUnread(cleaner.cleanerUserId).catch(() => 0);\nawait safeExpirySweep(now);"),
  "negative: an unread count read before the sweep is flagged"
);
assert(
  !unreadCountOk("await safeExpirySweep(now);\nconst unread = await countCleanerUnread(Number(sp.id)).catch(() => 0);"),
  "negative: an unread count for an input id is flagged"
);
assert(
  /links=\{CLEANER_NAV_LINKS\}[\s\S]*?unread=\{unread\}[\s\S]*?\/>/.test(PAGE) && countOf(PAGE, "<NotificationBell") === 0,
  "/cleaner passes unread={unread} to the nav bell and has no page-head bell (one bell per screen)"
);
assert(unreadCountOk(SLOTS), "/cleaner/slots calls countCleanerUnread(cleaner.cleanerUserId).catch( after safeExpirySweep(");
assert(
  /links=\{CLEANER_NAV_LINKS\}[\s\S]*?unread=\{unread\}[\s\S]*?\/>/.test(SLOTS) && countOf(SLOTS, "<NotificationBell") === 0,
  "/cleaner/slots passes unread={unread} to the nav bell and has no page-head bell"
);
assert(
  !/links=\{CLEANER_NAV_LINKS\}[\s\S]*?unread=\{unread\}[\s\S]*?\/>/.test('<TopBar links={CLEANER_NAV_LINKS} current="/cleaner/slots" />'),
  "negative: a nav without unread is flagged"
);
assert(!/unreadLabel|>\s*Notifications\s*</.test(PAGE), '/cleaner has no text "Notifications" link (the bell replaces it)');
assert(countOf(PAGE, "<CleanerLiveRefresh") === 1, "/cleaner still renders its single live refresh (keeps the count current)");

assert(NOTES.length > 0, `${NOTES_FILE} exists`);
assert(!startsWithUseClient(NOTES), 'the notifications page is a server component (no "use client")');
assert(/export const dynamic = "force-dynamic";/.test(NOTES), 'exports dynamic = "force-dynamic"');
assert(!/export const dynamic = "force-dynamic";/.test('export const dynamic = "auto";'), "negative: a non-dynamic page is flagged");
assert(inOrder(NOTES, NOTES_ORDER), "getCleanerSession(, getActiveCleaner(, safeExpirySweep( and listCleanerNotifications( appear in that order");
assert(
  !inOrder(
    "const session = await getCleanerSession();\nconst cleaner = await getActiveCleaner();\nconst rows = await listCleanerNotifications(cleaner.cleanerUserId);\nawait safeExpirySweep(now);",
    NOTES_ORDER
  ),
  "negative: a page that lists notifications before the sweep is flagged"
);
assert(inactiveBranchOk(NOTES), 'the "Account not active" branch has no redirect(');
assert(
  !inactiveBranchOk('if (!cleaner) {\n  redirect("/cleaner/login");\n}'),
  "negative: an inactive branch that redirects is flagged"
);
assert(sessionIdOnly(NOTES), "lists notifications for cleaner.cleanerUserId only (no searchParam or form id)");
assert(
  !sessionIdOnly("const sp = await searchParams;\nconst rows = await listCleanerNotifications(Number(sp.cleaner));"),
  "negative: a page that lists notifications for a searchParam id is flagged"
);
const autoRead = autoReadOffenders(NOTES);
assert(
  autoRead.length === 0,
  `opening the page marks the listed rows read (one markNotificationsRead( after the list read, inside if (hasUnread(rows)) and try, cleaner.cleanerUserId, upToId = latestId(rows), not in the inactive branch)${autoRead.length ? ` (${autoRead.join(", ")})` : ""}`
);
const GOOD_READ = `const cleaner = await getActiveCleaner();
if (!cleaner) {
  return <p>Account not active</p>;
}
const rows = await listCleanerNotifications(cleaner.cleanerUserId);
const upToId = latestId(rows);
if (hasUnread(rows) && upToId !== null) {
  try {
    await markNotificationsRead({ recipient: "cleaner", recipientId: cleaner.cleanerUserId, upToId, now });
  } catch (err) {
    console.error(err);
  }
}`;
assert(autoReadOffenders(GOOD_READ).length === 0, "sanity: the intended auto-read shape passes the matcher");
const MARK_CALL = `await markNotificationsRead({ recipient: "cleaner", recipientId: cleaner.cleanerUserId, upToId, now });`;
const AUTO_READ_NEGATIVES: Array<[string, string, string]> = [
  ["outside the hasUnread branch", GOOD_READ.replace("if (hasUnread(rows) && upToId !== null) {", "if (upToId !== null) {"), "not inside if (hasUnread(rows)"],
  [
    "before the list read",
    GOOD_READ.replace("const rows = await listCleanerNotifications(cleaner.cleanerUserId);\n", "") + "\nconst rows = await listCleanerNotifications(cleaner.cleanerUserId);",
    "marked before the list read",
  ],
  ["bounded by the query string", GOOD_READ.replace("upToId, now", "upToId: Number(sp.upTo), now"), "upToId is not latestId(rows)"],
  ["for an id from the query string", GOOD_READ.replace("recipientId: cleaner.cleanerUserId", "recipientId: Number(sp.id)"), "recipientId is not cleaner.cleanerUserId"],
  ["for the student recipient", GOOD_READ.replace('recipient: "cleaner"', 'recipient: "student"'), 'recipient is not "cleaner"'],
  ["without try", GOOD_READ.replace(/try \{([\s\S]*?)\} catch \(err\) \{\s*console\.error\(err\);\s*\}/, "$1"), "not inside a try block"],
  [
    "inside the inactive branch",
    `if (!cleaner) {\n  if (hasUnread(rows)) { try { ${MARK_CALL} } catch {} }\n  return <p>Account not active</p>;\n}\nconst rows = await listCleanerNotifications(cleaner.cleanerUserId);\nconst upToId = latestId(rows);`,
    "inside the inactive branch",
  ],
  ["followed by a second list read", `${GOOD_READ}\nconst fresh = await listCleanerNotifications(cleaner.cleanerUserId);`, "listCleanerNotifications( called 2 times"],
];
for (const [name, sample, why] of AUTO_READ_NEGATIVES) {
  const found = autoReadOffenders(sample);
  assert(found.includes(why), `negative: a mark-read ${name} is flagged ("${why}"; got: ${found.join(", ") || "none"})`);
}
assert(!/<form\b/.test(NOTES.replace(/<TopBar[\s\S]*?\/>/g, "")) && !NOTES.includes("Mark all as read"), "no form outside the TopBar and no Mark all as read button");
assert(NOTES.includes("links={CLEANER_NAV_LINKS}"), "passes links={CLEANER_NAV_LINKS}");
assert(NOTES.includes('current="/cleaner/notifications"'), 'passes current="/cleaner/notifications"');
assert(cleanerCopyOnly(NOTES), 'every notificationText( call passes "cleaner"');
assert(
  !cleanerCopyOnly('{notificationText(row, "student", today)}'),
  'negative: a cleaner page passing "student" to notificationText is flagged'
);
assert(
  !cleanerCopyOnly('{notificationText(row, "cleaner", today)}{notificationText(row, "student", today)}'),
  'negative: one "student" call among cleaner calls is flagged'
);
assert(!NOTES.includes("bookerName"), "the page never reads bookerName");
assert(!NOTES.includes("<CleanerLiveRefresh"), "the notifications page has no live refresh");
assert(NOTES.includes("No notifications yet."), 'shows "No notifications yet." when empty');
assert(privateWords(NOTES_RAW).length === 0, `no phone, occupants or callTargets (found: ${privateWords(NOTES_RAW).join(", ") || "none"})`);
assert(rollNumbers(NOTES_RAW).length === 0, `no roll number (found: ${rollNumbers(NOTES_RAW).join(", ") || "none"})`);
assert(countOf(NOTES, "btn-primary") === 0, "the notifications page has no btn-primary");

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
