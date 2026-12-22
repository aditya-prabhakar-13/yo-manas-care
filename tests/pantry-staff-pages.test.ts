/**
 * Source-level tests for the staff pantry pages /smc/pantry and /admin/pantry
 * and their shared components (SPEC v4.0 SMC and Admin Rules, States,
 * Non-Functional; ADR-v4-02; DESIGN.md).
 * Run: npx tsx tests/pantry-staff-pages.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every check
 * is a named matcher run on the real source AND on a negative sample that
 * must be flagged, so no check can pass vacuously.
 */
import { existsSync, readdirSync, readFileSync } from "fs";
import path from "path";
import { PANTRY_ERROR_MESSAGES } from "../src/lib/pantry-rules";
import { buildPantryStaffView, parseStaffNotice, staffDialogOf } from "../src/lib/pantry-staff";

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
  return readFileSync(full, "utf-8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}
function list(dir: string): string[] {
  const full = path.join(ROOT, dir);
  return existsSync(full) ? readdirSync(full).sort() : [];
}

/** Source without block and line comments, so prose never trips a matcher. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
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

const SMC_PATH = "src/app/smc/pantry/page.tsx";
const ADMIN_PATH = "src/app/admin/pantry/page.tsx";
const PANEL_PATH = "src/components/pantry/PantryStatusPanel.tsx";
const DIALOG_PATH = "src/components/pantry/PantryStaffDialog.tsx";
const SMC = stripComments(read(SMC_PATH));
const ADMIN = stripComments(read(ADMIN_PATH));
const PANEL = stripComments(read(PANEL_PATH));
const DIALOG = stripComments(read(DIALOG_PATH));
const FILES: Record<string, string> = { [SMC_PATH]: SMC, [ADMIN_PATH]: ADMIN, [PANEL_PATH]: PANEL, [DIALOG_PATH]: DIALOG };
const ALL = Object.values(FILES).join("\n");

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
function sameList(got: string[], want: string[]): boolean {
  return JSON.stringify([...got].sort()) === JSON.stringify([...want].sort());
}

function cssFiles(files: string[]): string[] {
  return files.filter((f) => f.endsWith(".css"));
}

function forceDynamic(src: string): boolean {
  return /export const dynamic = "force-dynamic";/.test(src);
}

/** Callees of every `await`, in source order. */
function awaitCallees(src: string): string[] {
  return Array.from(src.matchAll(/\bawait\s+([\w.]+)/g)).map((m) => m[1]);
}

interface Guard {
  session: string;
  login: string;
  active: string;
  activeVar: string;
}
const SMC_GUARD: Guard = { session: "getSmcSession", login: "/smc", active: "getActiveSmcUser", activeVar: "smc" };
const ADMIN_GUARD: Guard = { session: "getVerifiedAdminSession", login: "/admin/login", active: "getActiveAdmin", activeVar: "admin" };

/** First await is the session guard plus the login redirect; the second is the active-account check. */
function guardsOk(src: string, g: Guard): boolean {
  const calls = awaitCallees(src);
  const sessionRe = new RegExp(`const session = await ${g.session}\\(\\);\\s*if \\(!session\\) redirect\\("${g.login.replace(/\//g, "\\/")}"\\);`);
  const activeRe = new RegExp(`const ${g.activeVar} = await ${g.active}\\(\\);\\s*if \\(!${g.activeVar}\\) \\{`);
  return calls[0] === g.session && calls[1] === g.active && sessionRe.test(src) && activeRe.test(src);
}

/** The body of `if (!<activeVar>) { ... }`. */
function inactiveBranch(src: string, activeVar: string): string {
  const m = new RegExp(`if \\(!${activeVar}\\) \\{`).exec(src);
  return m ? (balanced(src, m.index + m[0].length - 1) ?? "") : "";
}

function inactiveOk(branch: string, copyKey: string): boolean {
  return (
    branch.includes("inactiveTitle") &&
    branch.includes(copyKey) &&
    !/getPantryStatus|\bredirect\(|PantryStatusPanel|PantryStaffDialog/.test(branch)
  );
}

/** The pantry read comes after both guards. */
function readAfterGuards(src: string, g: Guard): boolean {
  const read = src.indexOf("getPantryStatus(");
  const active = src.indexOf(`await ${g.active}(`);
  const session = src.indexOf(`await ${g.session}(`);
  return read !== -1 && active !== -1 && session !== -1 && read > active && read > session;
}

function tryBodies(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\btry\s*\{/g)) out.push(balanced(src, (m.index ?? 0) + m[0].length - 1) ?? "");
  return out;
}

function redirectInTry(src: string): boolean {
  return tryBodies(src).some((b) => /\bredirect\(/.test(b));
}

/** Exactly one try (around the status read only) whose catch logs and renders the error state. */
function errorStateOk(src: string, pathConst: string): boolean {
  const tries = tryBodies(src);
  if (tries.length !== 1 || tries[0].trim() !== "status = await getPantryStatus();") return false;
  const m = /\bcatch\s*\(err\)\s*\{/.exec(src);
  if (!m) return false;
  const body = balanced(src, m.index + m[0].length - 1) ?? "";
  return (
    body.includes('console.error("[pantry] staff page load failed:", err)') &&
    body.includes("loadErrorTitle") &&
    new RegExp(`<a href=\\{${pathConst.replace(/\./g, "\\.")}\\} className="btn">\\s*\\{\\w+\\.tryAgain\\}`).test(body)
  );
}

const FLOW_CALLS = ["buildPantryStaffView({ status, now })", "staffDialogOf(", "parseStaffConfirm(q.confirm)", "parseStaffNotice(q)", "bookingRef: q.booking"];
function missingStrings(src: string, wanted: string[]): string[] {
  return wanted.filter((s) => !src.includes(s));
}

/** A dialog validation error shows inside the dialog, and the page notice then stays hidden. */
function dialogErrorOk(src: string): boolean {
  return (
    src.includes('const dialogError = dialog !== null && notice !== null && notice.tone === "error" ? notice.text : null;') &&
    src.includes("{notice && !stale && dialogError === null && (") &&
    src.includes("error={dialogError}")
  );
}

/**
 * A stale message hides the page notice: the notice block's guard contains
 * `!stale`, and the `{stale && ` alert still renders PANTRY_ERROR_MESSAGES[stale].
 * Without it a stale close plus a reason error shows two alerts at once.
 */
function staleHidesNoticeOk(src: string): boolean {
  const m = /\{notice && ([^(]*)\(/.exec(src);
  return m !== null && /(^|&& )!stale &&/.test(m[1]) && guardedBy(src, "PANTRY_ERROR_MESSAGES[stale]", /^\s*stale &&/);
}

/** Every enclosing `{ ... }` JSX expression of `at`, innermost first. */
function enclosingExprs(src: string, at: number): string[] {
  const out: string[] = [];
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    if (src[i] === "}") depth++;
    else if (src[i] === "{") {
      if (depth === 0) out.push(balanced(src, i) ?? "");
      else depth--;
    }
  }
  return out;
}

function hits(src: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/** Every `needle` sits inside an enclosing expression that starts with `cond` (and there is one). */
function guardedBy(src: string, needle: string, cond: RegExp): boolean {
  const at = hits(src, needle);
  return at.length > 0 && at.every((h) => enclosingExprs(src, h).some((e) => cond.test(e)));
}

function liveRefreshOk(src: string): boolean {
  return (
    (src.match(/<CleanerLiveRefresh \/>/g) ?? []).length === 1 &&
    /import \{ CleanerLiveRefresh \} from "@\/components\/cleaner\/CleanerLiveRefresh";/.test(src)
  );
}

/** The role literals a page passes (role="smc" / role="admin" / pantryStaffHref("...")). */
function roleLiterals(src: string): string[] {
  const roles = [
    ...Array.from(src.matchAll(/\brole="(smc|admin)"/g)).map((m) => m[1]),
    ...Array.from(src.matchAll(/pantryStaffHref\("(\w+)"/g)).map((m) => m[1]),
  ];
  return Array.from(new Set(roles)).sort();
}

function importSpecs(src: string): string[] {
  return Array.from(src.matchAll(/\bfrom\s+"([^"]+)"/g)).map((m) => m[1]);
}
function actionImports(src: string): string[] {
  return importSpecs(src).filter((s) => s.startsWith("@/actions/")).sort();
}

/** The identifiers in the `actions={{ ... }}` object passed to the dialog. */
function actionsObject(src: string): string[] {
  const m = /actions=\{\{/.exec(src);
  if (!m) return [];
  const body = balanced(src, m.index + m[0].length - 1) ?? "";
  return Array.from(body.matchAll(/\b(close|disable|enable):\s*(\w+)/g)).map((x) => `${x[1]}:${x[2]}`);
}

function roleIsolationOk(src: string, role: "Smc" | "Admin", imports: string[]): boolean {
  const other = role === "Smc" ? "Admin" : "Smc";
  const want = ["close", "disable", "enable"].map((k) => `${k}:${k}PantryBookingBy${role}Action`);
  return (
    sameList(actionImports(src), imports) &&
    JSON.stringify(actionsObject(src)) === JSON.stringify(want) &&
    !new RegExp(`PantryBookingBy${other}Action`).test(src)
  );
}

/** The text of the `<form ...>...</form>` that has `marker` in its opening tag. */
function formText(src: string, marker: string): string {
  const start = src.indexOf(`<form ${marker}`);
  if (start === -1) return "";
  const end = src.indexOf("</form>", start);
  return end === -1 ? "" : src.slice(start, end);
}

function tagsOf(src: string, tag: string): string[] {
  return Array.from(src.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))).map((m) => m[0]);
}

/** Close: the reason is a textarea with maxLength and NOT required. */
function closeReasonOk(dialog: string): boolean {
  const form = formText(dialog, "action={actions.close}");
  const areas = tagsOf(form, "textarea").filter((t) => t.includes("name={PANTRY_STAFF_FIELDS.reason}"));
  return areas.length === 1 && areas[0].includes("maxLength={PANTRY_REASON_MAX}") && !/\brequired\b/.test(form);
}

/** Disable: the reason input is required with maxLength. */
function disableReasonOk(dialog: string): boolean {
  const form = formText(dialog, "action={actions.disable}");
  const inputs = tagsOf(form, "input").filter((t) => t.includes("name={PANTRY_STAFF_FIELDS.reason}"));
  return inputs.length === 1 && /\srequired\s/.test(inputs[0]) && inputs[0].includes("maxLength={PANTRY_REASON_MAX}");
}

/** Enable: no input or textarea at all. */
function enableFormOk(dialog: string): boolean {
  const form = formText(dialog, "action={actions.enable}");
  return form !== "" && !/<input\b|<textarea\b|PANTRY_STAFF_FIELDS\.reason/.test(form);
}

function hiddenInputNames(src: string): string[] {
  return tagsOf(src, "input")
    .filter((tag) => /type="hidden"/.test(tag))
    .map((tag) => /name=(\{[^}]*\}|"[^"]*")/.exec(tag)?.[1] ?? "?");
}

/** Inputs named after an identity the server must take from the session. */
function identityInputs(src: string): string[] {
  return [...tagsOf(src, "input"), ...tagsOf(src, "textarea"), ...tagsOf(src, "select")].filter((t) =>
    /name=[^>]*\b(?:actor|role|smcUserId|adminId|studentId)\b/i.test(t)
  );
}

const DIALOG_MARKUP = ['className="scrim"', 'className="dialog card"', 'role="dialog"', 'aria-modal="true"'];

/** The validation error renders after the dialog opens, inside it. */
function errorInDialog(dialog: string): boolean {
  const open = dialog.indexOf('className="dialog card"');
  const err = dialog.search(/\{error && <div className="alert alert-error" role="alert">\{error\}<\/div>\}/);
  return open !== -1 && err > open;
}

function goBackOk(dialog: string): boolean {
  return /<a href=\{pantryStaffHref\(role\)\} className="btn">\{(?:C|PANTRY_STAFF_COPY)\.goBack\}<\/a>/.test(dialog);
}

function hasUseClient(src: string): boolean {
  return /^\s*["']use client["'];?/m.test(src);
}
function clientConstructs(src: string): string[] {
  return src.match(/\bonClick\b|<script\b|["']use server["']/g) ?? [];
}
function untypedButtons(src: string): string[] {
  return Array.from(src.matchAll(/<button\b([^>]*)>/g))
    .filter((m) => !/\btype=/.test(m[1]))
    .map((m) => m[0]);
}
function primaryCount(src: string): number {
  return (src.match(/\bbtn-primary\b/g) ?? []).length;
}
function dashes(src: string): string[] {
  return src.match(/[—–]/g) ?? [];
}
function literalColours(src: string): string[] {
  return src.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g) ?? [];
}
function badStyles(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/style=\{\{([^}]*)\}\}/g)) {
    const values = Array.from(m[1].matchAll(/:\s*("[^"]*"|'[^']*'|[^,]+)/g)).map((v) => v[1].trim());
    if (values.length === 0 || values.some((v) => !/^["']var\(--[^"']*\)["']$/.test(v) || /px/.test(v))) out.push(m[0]);
  }
  return out;
}
function allCapsButtons(src: string): string[] {
  const texts = [
    ...Array.from(src.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)).map((m) => m[1]),
    ...Array.from(src.matchAll(/<a\b[^>]*className="btn[^"]*"[^>]*>([\s\S]*?)<\/a>/g)).map((m) => m[1]),
  ].map((t) => t.replace(/<[^>]*>|\{[^}]*\}/g, "").trim());
  return texts.filter((t) => /[A-Z]{2}/.test(t) && t === t.toUpperCase());
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. SHAPE
// ─────────────────────────────────────────────────────────────────────────────
section("1. Shape: a page and a history folder per route, admin availability and audit folders, six shared components, no stylesheet");
const SMC_LIST = list("src/app/smc/pantry");
const ADMIN_LIST = list("src/app/admin/pantry");
const COMP_LIST = list("src/components/pantry");
const ROUTE_PIN = ["history", "page.tsx"];
const ADMIN_PIN = ["audit", "availability", "history", "page.tsx"];
const COMP_PIN = ["PantryAdminTabs.tsx", "PantryHistoryFilters.tsx", "PantryHistoryTable.tsx", "PantryPager.tsx", "PantryStaffDialog.tsx", "PantryStatusPanel.tsx"];
assert(sameList(SMC_LIST, ROUTE_PIN), `src/app/smc/pantry holds exactly history and page.tsx (got: ${SMC_LIST.join(", ") || "none"})`);
assert(sameList(ADMIN_LIST, ADMIN_PIN), `src/app/admin/pantry holds exactly audit, availability, history and page.tsx (got: ${ADMIN_LIST.join(", ") || "none"})`);
assert(
  sameList(COMP_LIST, COMP_PIN),
  `src/components/pantry holds exactly PantryAdminTabs.tsx, PantryHistoryFilters.tsx, PantryHistoryTable.tsx, PantryPager.tsx, PantryStaffDialog.tsx and PantryStatusPanel.tsx (got: ${COMP_LIST.join(", ") || "none"})`
);
assert(!sameList([...SMC_LIST, "Extra.tsx"], ROUTE_PIN), "negative: an extra file in a route folder is flagged");
assert(!sameList([...SMC_LIST, "audit"], ROUTE_PIN), "negative: an audit folder under /smc/pantry is flagged");
assert(!sameList([...ADMIN_LIST, "Extra.tsx"], ADMIN_PIN), "negative: an extra file in the admin route folder is flagged");
assert(!sameList(ADMIN_LIST.filter((f) => f !== "audit"), ADMIN_PIN), "negative: a missing admin audit folder is flagged");
assert(!sameList(COMP_LIST.filter((f) => f !== "PantryAdminTabs.tsx"), COMP_PIN), "negative: a missing PantryAdminTabs is flagged");
assert(!sameList(COMP_LIST.filter((f) => f !== "PantryStaffDialog.tsx"), COMP_PIN), "negative: a missing component is flagged");
assert(!sameList(COMP_LIST.filter((f) => f !== "PantryPager.tsx"), COMP_PIN), "negative: a missing history component is flagged");
for (const [name, src, role] of [["SMC", SMC, "smc"], ["Admin", ADMIN, "admin"]] as const) {
  const LINK = `<a href={PANTRY_STAFF_HISTORY_PATHS.${role}} className="btn btn-quiet">{C.historyLink}</a>`;
  assert(hits(src, LINK).length === 1, `${name} status page links once to its history: ${LINK}`);
  assert(hits(src.replace(LINK, ""), LINK).length === 0, `negative: a ${name} status page without the history link is flagged`);
}
const css = cssFiles([...SMC_LIST, ...ADMIN_LIST, ...COMP_LIST]);
assert(css.length === 0, `no .css file in the staff folders (found: ${css.join(", ") || "none"})`);
assert(cssFiles([...SMC_LIST, "staff.css"]).length === 1, "negative: a staff stylesheet is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 2. GUARDS AND ACTIVE-ACCOUNT CHECK
// ─────────────────────────────────────────────────────────────────────────────
section("2. Guard first, then the active-account check");
for (const [name, src] of [["SMC", SMC], ["Admin", ADMIN]] as const) {
  assert(forceDynamic(src), `${name} page exports dynamic = "force-dynamic"`);
  assert(!forceDynamic(src.replace('export const dynamic = "force-dynamic";', "")), `negative: a ${name} page without force-dynamic is flagged`);
}

assert(guardsOk(SMC, SMC_GUARD), 'SMC: first await getSmcSession() then redirect("/smc"); second await getActiveSmcUser() with if (!smc)');
assert(
  !guardsOk(SMC.replace("const session = await", "await Promise.resolve();\n  const session = await"), SMC_GUARD),
  "negative: an await before the SMC session guard is flagged"
);
assert(!guardsOk(SMC.replace('if (!session) redirect("/smc");', ""), SMC_GUARD), "negative: an SMC guard without the redirect is flagged");
assert(guardsOk(ADMIN, ADMIN_GUARD), 'Admin: first await getVerifiedAdminSession() then redirect("/admin/login"); second await getActiveAdmin() with if (!admin)');
assert(
  !guardsOk(ADMIN.replace(/const admin = await getActiveAdmin\(\);\s*if \(!admin\) \{/, "{"), ADMIN_GUARD),
  "negative: an admin page without the getActiveAdmin check is flagged"
);

const smcInactive = inactiveBranch(SMC, "smc");
const adminInactive = inactiveBranch(ADMIN, "admin");
assert(inactiveOk(smcInactive, "inactiveSmc"), "SMC inactive branch shows inactiveTitle and inactiveSmc, with no pantry read, redirect or panel");
assert(
  !inactiveOk(inactiveBranch(SMC.replace(/if \(!smc\) \{/, 'if (!smc) {\n    redirect("/smc");'), "smc"), "inactiveSmc"),
  "negative: an SMC inactive branch that redirects to /smc is flagged"
);
assert(inactiveOk(adminInactive, "inactiveAdmin"), "Admin inactive branch shows inactiveTitle and inactiveAdmin, with no pantry read, redirect or panel");
assert(
  !inactiveOk(inactiveBranch(ADMIN.replace(/if \(!admin\) \{/, "if (!admin) {\n    const s = await getPantryStatus();"), "admin"), "inactiveAdmin"),
  "negative: an admin inactive branch that reads the pantry is flagged"
);
assert(readAfterGuards(SMC, SMC_GUARD), "SMC: getPantryStatus( comes after both guards");
assert(readAfterGuards(ADMIN, ADMIN_GUARD), "Admin: getPantryStatus( comes after both guards");
assert(
  !readAfterGuards(SMC.replace("const session = await getSmcSession();", "await getPantryStatus();\n  const session = await getSmcSession();"), SMC_GUARD),
  "negative: a pantry read before the guards is flagged"
);

assert(missingStrings(SMC, ["links={SMC_NAV_LINKS}", "current={PANTRY_STAFF_PATHS.smc}", "logout={logoutSmcAction}"]).length === 0, "SMC TopBar uses SMC_NAV_LINKS, current PANTRY_STAFF_PATHS.smc and logoutSmcAction");
assert(/\{bar\(\)\}|<TopBar\b/.test(smcInactive), "SMC inactive branch still renders the TopBar");
assert(missingStrings(SMC.replace("links={SMC_NAV_LINKS}", "links={[]}"), ["links={SMC_NAV_LINKS}"]).length === 1, "negative: missing SMC nav links are flagged");
const NAV = '<AdminNav currentPath="/admin/pantry" session={session} />';
const adminRest = ADMIN.slice(ADMIN.indexOf("if (!admin) {") + adminInactive.length);
assert(adminInactive.includes(NAV) && adminRest.includes(NAV), `${NAV} renders in both the inactive branch and the page shell`);
assert(!inactiveBranch(ADMIN.replace(NAV, "<></>"), "admin").includes(NAV), "negative: an inactive branch without AdminNav is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 3. ONE READ, ERROR STATE, DIALOG FLOW, REFRESH
// ─────────────────────────────────────────────────────────────────────────────
section("3. One read with an error state, dialogs only for the current state, refresh");
for (const [name, src, pathConst, role] of [
  ["SMC", SMC, "PANTRY_STAFF_PATHS.smc", "smc"],
  ["Admin", ADMIN, "PANTRY_STAFF_PATHS.admin", "admin"],
] as const) {
  assert(errorStateOk(src, pathConst), `${name}: one try around getPantryStatus(); its catch logs and renders loadErrorTitle and Try again to ${pathConst}`);
  assert(!errorStateOk(src.replace(/\bcatch\s*\(err\)\s*\{/, "finally {"), pathConst), `negative: ${name} page without the catch is flagged`);
  assert(!errorStateOk(`${src}\nfunction x() { try { a(); } catch (e) {} }`, pathConst), `negative: ${name} page with a second try is flagged`);
  assert(!redirectInTry(src), `${name}: no redirect( inside a try`);
  const missing = missingStrings(src, FLOW_CALLS);
  assert(missing.length === 0, `${name}: builds the view and dialog from the one read (missing: ${missing.join(", ") || "none"})`);
  assert(missingStrings(src.replace("parseStaffConfirm(q.confirm)", '"close"'), FLOW_CALLS).length === 1, `negative: ${name} page skipping parseStaffConfirm is flagged`);
  assert(dialogErrorOk(src), `${name}: a dialog error shows in the dialog and hides the page notice`);
  assert(!dialogErrorOk(src.replace("{notice && !stale && dialogError === null && (", "{notice && (")), `negative: ${name} page showing the notice twice is flagged`);
  assert(staleHidesNoticeOk(src), `${name}: a stale message hides the page notice (notice guard has !stale; stale alert still renders)`);
  assert(!staleHidesNoticeOk(src.replace("{notice && !stale && ", "{notice && ")), `negative: ${name} page showing the stale message and the notice together is flagged`);
  assert(!staleHidesNoticeOk(src.replace("{stale && ", "{")), `negative: ${name} page whose stale alert lost its guard is flagged`);
  assert(guardedBy(src, "<PantryStaffDialog", /^\s*dialog &&/), `${name}: <PantryStaffDialog renders only under dialog &&`);
  assert(!guardedBy(src.replace("{dialog && (", "{("), "<PantryStaffDialog", /^\s*dialog &&/), `negative: ${name} dialog without the dialog && guard is flagged`);
  assert(guardedBy(src, "PANTRY_ERROR_MESSAGES[stale]", /^\s*stale &&/), `${name}: stale && renders PANTRY_ERROR_MESSAGES[stale]`);
  assert(!guardedBy(src.replace("{stale && ", "{"), "PANTRY_ERROR_MESSAGES[stale]", /^\s*stale &&/), `negative: ${name} stale message without its guard is flagged`);
  assert(liveRefreshOk(src), `${name}: <CleanerLiveRefresh /> once, from "@/components/cleaner/CleanerLiveRefresh"`);
  assert(!liveRefreshOk(src.replace("<CleanerLiveRefresh />", "")), `negative: ${name} page without the refresh is flagged`);
  assert(JSON.stringify(roleLiterals(src)) === JSON.stringify([role]), `${name}: only the "${role}" role literal (got: ${JSON.stringify(roleLiterals(src))})`);
  assert(!sameList(roleLiterals(`${src}\n<PantryStatusPanel role="${role === "smc" ? "admin" : "smc"}" view={view} />`), [role]), `negative: ${name} page passing the other role is flagged`);
}
assert(redirectInTry('try {\n  redirect("/smc");\n} catch (e) {}'), "negative: a redirect inside try is flagged");

// Behavioural: a Close refused for a reason error, where the booking ended
// before the redirect landed, gives a stale message AND an error notice. The
// page rule below mirrors the page condition; it must show one alert.
{
  const now = new Date("2026-12-22T10:00:00.000Z");
  const view = buildPantryStaffView({
    status: {
      availability: "AVAILABLE",
      settings: { bookingEnabled: true, disabledReason: null, disabledByType: null, disabledAt: null, updatedAt: now, updatedBy: null },
      settingsMissing: false,
      activeBooking: null,
      disabledWhileOccupied: false,
    },
    now,
  });
  const { dialog, stale } = staffDialogOf({ view, confirm: "close", bookingRef: "P-5" });
  assert(view.active === null && dialog === null && stale === "already_ended", `stale close: no dialog and stale "already_ended" (got: ${JSON.stringify({ dialog, stale })})`);
  const notice = parseStaffNotice({ confirm: "close", booking: "P-5", error: "reason_too_long" });
  assert(notice !== null && notice.tone === "error", `reason_too_long gives an error notice (got: ${JSON.stringify(notice)})`);
  const dialogError = dialog !== null && notice !== null && notice.tone === "error" ? notice.text : null;
  const alertsNew = (stale ? [PANTRY_ERROR_MESSAGES[stale]] : []).concat(notice && !stale && dialogError === null ? [notice.text] : []);
  const alertsOld = (stale ? [PANTRY_ERROR_MESSAGES[stale]] : []).concat(notice && dialogError === null ? [notice.text] : []);
  assert(alertsNew.length === 1 && alertsNew[0] === PANTRY_ERROR_MESSAGES.already_ended, `stale close with a reason error shows one alert, the stale one (got: ${JSON.stringify(alertsNew)})`);
  assert(alertsOld.length === 2, `negative: the old condition (no !stale) shows two alerts (got: ${alertsOld.length})`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. ROLE ISOLATION
// ─────────────────────────────────────────────────────────────────────────────
section("4. Role isolation: each page passes only its own actions");
assert(roleIsolationOk(SMC, "Smc", ["@/actions/pantry-smc", "@/actions/smc-auth"]), "SMC page imports only @/actions/pantry-smc and @/actions/smc-auth and passes the three BySmcAction functions");
const smcWithAdmin = SMC.replace("close: closePantryBookingBySmcAction", "close: closePantryBookingByAdminAction").replace(
  'from "@/actions/pantry-smc";',
  'from "@/actions/pantry-smc";\nimport { closePantryBookingByAdminAction } from "@/actions/pantry-admin";'
);
assert(!roleIsolationOk(smcWithAdmin, "Smc", ["@/actions/pantry-smc", "@/actions/smc-auth"]), "negative: an SMC page passing closePantryBookingByAdminAction is flagged");
assert(roleIsolationOk(ADMIN, "Admin", ["@/actions/pantry-admin"]), "Admin page imports only @/actions/pantry-admin and passes the three ByAdminAction functions");
assert(
  !roleIsolationOk(ADMIN.replace("enable: enablePantryBookingByAdminAction", "enable: enablePantryBookingBySmcAction"), "Admin", ["@/actions/pantry-admin"]),
  "negative: an admin page passing an SMC action is flagged"
);
for (const [file, src] of [[PANEL_PATH, PANEL], [DIALOG_PATH, DIALOG]] as const) {
  assert(actionImports(src).length === 0, `${file} imports no @/actions/ module (got: ${actionImports(src).join(", ") || "none"})`);
}
assert(actionImports('import { x } from "@/actions/pantry-smc";').length === 1, "negative: an action import in a component is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 5. STATUS PANEL
// ─────────────────────────────────────────────────────────────────────────────
section("5. Status panel: full active booking and first-tap links");
const CLOSE_HREF = 'pantryStaffHref(role, { confirm: "close", booking: view.active.id })';
assert(hits(PANEL, CLOSE_HREF).length === 1 && guardedBy(PANEL, CLOSE_HREF, /^\s*view\.active\b/), "Close is one link built from view.active.id inside an expression on view.active");
assert(!guardedBy(`${PANEL}\n{<a href={${CLOSE_HREF}}>x</a>}`, CLOSE_HREF, /^\s*view\.active\b/), "negative: an unguarded Close link is flagged");
const DISABLE_HREF = 'pantryStaffHref(role, { confirm: "disable" })';
const ENABLE_HREF = 'pantryStaffHref(role, { confirm: "enable" })';
assert(guardedBy(PANEL, DISABLE_HREF, /^\s*view\.canDisable &&/), "Disable sits under view.canDisable &&");
assert(guardedBy(PANEL, ENABLE_HREF, /^\s*view\.canEnable &&/), "Enable sits under view.canEnable &&");
assert(!guardedBy(PANEL.replace("view.canDisable &&", "view.canEnable &&"), DISABLE_HREF, /^\s*view\.canDisable &&/), "negative: Disable under the wrong guard is flagged");
const FULL = ["view.active.name", "view.active.rollNumber", "view.active.blockRoom", "view.active.ref", "view.active.startTime", "view.active.duration", "view.active.dateLabel"];
const missingFull = missingStrings(PANEL, FULL);
assert(missingFull.length === 0, `the active card shows the full booking (missing: ${missingFull.join(", ") || "none"})`);
assert(missingStrings(PANEL.replace("{view.active.rollNumber}", "{null}"), FULL).length === 1, "negative: an active card without the roll number is flagged");
const EMPTY_RE = /<div className="empty">\{PANTRY_STAFF_COPY\.noActive\}<\/div>/;
assert(EMPTY_RE.test(PANEL), 'the empty state is <div className="empty">{PANTRY_STAFF_COPY.noActive}</div>');
assert(!EMPTY_RE.test(PANEL.replace("PANTRY_STAFF_COPY.noActive", '"Nothing"')), "negative: a literal empty text is flagged");
assert(guardedBy(PANEL, "PANTRY_ERROR_MESSAGES.settings_missing", /^\s*view\.settingsMissing &&/), "the settings-missing alert shows only under view.settingsMissing");
assert(guardedBy(PANEL, "PANTRY_STAFF_COPY.overdueTag", /^\s*view\.active\.overdue &&/), "(nice-to-have) the overdue tag shows only under view.active.overdue");

// ─────────────────────────────────────────────────────────────────────────────
// 6. DIALOG
// ─────────────────────────────────────────────────────────────────────────────
section("6. Dialog: no JS, reasons, hidden inputs");
assert(missingStrings(DIALOG, DIALOG_MARKUP).length === 0, "the dialog is .scrim > .dialog.card with role=dialog and aria-modal");
assert(missingStrings(DIALOG.replace('aria-modal="true"', ""), DIALOG_MARKUP).length === 1, "negative: a dialog without aria-modal is flagged");
for (const form of ["action={actions.close}", "action={actions.disable}", "action={actions.enable}"]) {
  const total = Object.values(FILES).reduce((n, s) => n + hits(s, form).length, 0);
  assert(total === 1 && hits(DIALOG, form).length === 1, `${form} appears exactly once, in PantryStaffDialog.tsx`);
}
assert(hits(`${DIALOG}<form action={actions.close}></form>`, "action={actions.close}").length === 2, "negative: a second close form is counted");
assert(closeReasonOk(DIALOG), "the close reason is a textarea with maxLength={PANTRY_REASON_MAX} and NOT required");
assert(!closeReasonOk(DIALOG.replace("<textarea ", "<textarea required ")), "negative: a required close reason is flagged");
assert(disableReasonOk(DIALOG), "the disable reason input is required with maxLength={PANTRY_REASON_MAX}");
assert(!disableReasonOk(DIALOG.replace(/name=\{PANTRY_STAFF_FIELDS\.reason\} required /, "name={PANTRY_STAFF_FIELDS.reason} ")), "negative: an optional disable reason is flagged");
assert(enableFormOk(DIALOG), "the enable form has no reason field");
assert(
  !enableFormOk(DIALOG.replace("<form action={actions.enable} className=\"actions\">", '<form action={actions.enable} className="actions"><input name={PANTRY_STAFF_FIELDS.reason} />')),
  "negative: an enable form with a reason is flagged"
);
const hidden = hiddenInputNames(ALL);
assert(JSON.stringify(hidden) === JSON.stringify(["{PANTRY_STAFF_FIELDS.bookingId}"]), `the only hidden input is name={PANTRY_STAFF_FIELDS.bookingId} (got: ${JSON.stringify(hidden)})`);
assert(identityInputs(ALL).length === 0, "no input is named actor, role, smcUserId, adminId or studentId");
const withActor = `${ALL}\n<input type="hidden" name="smcUserId" value={1} />`;
assert(hiddenInputNames(withActor).length === 2 && identityInputs(withActor).length === 1, "negative: a smcUserId hidden input is flagged");
assert(errorInDialog(DIALOG), "the validation error renders inside the dialog");
assert(!errorInDialog(DIALOG.replace(/\{error && [^\n]*\}\n/, "")), "negative: a dialog without the error is flagged");
assert(goBackOk(DIALOG), "Go back links to pantryStaffHref(role)");
assert(!goBackOk(DIALOG.replace("pantryStaffHref(role)} className", '"/smc/pantry"} className')), "negative: a fixed Go back link is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 7. DESIGN RULES
// ─────────────────────────────────────────────────────────────────────────────
section("7. DESIGN.md rules across the four files");
for (const [file, src] of Object.entries(FILES)) {
  assert(src.length > 0 && !hasUseClient(src), `${file} exists and has no "use client"`);
}
assert(hasUseClient(`"use client";\n${PANEL}`), 'negative: a "use client" directive is flagged');
assert(clientConstructs(ALL).length === 0, 'no <script, onClick or "use server" in the four files');
assert(clientConstructs('<a onClick={() => 1}>x</a><script>1</script>"use server";').length === 3, "negative: onClick, <script and use server are flagged");
const untyped = untypedButtons(ALL);
assert(untyped.length === 0, `every <button> has a type (untyped: ${untyped.join(" ") || "none"})`);
assert(untypedButtons('<button className="btn">Go</button>').length === 1, "negative: an untyped button is flagged");
assert(primaryCount(ALL) === 0, `no btn-primary (found: ${primaryCount(ALL)})`);
assert(primaryCount('className="btn btn-primary"') === 1, "negative: a btn-primary is flagged");
assert(dashes(ALL).length === 0, "no em or en dash");
assert(dashes("Close now — today").length === 1, "negative: an em dash is flagged");
assert(literalColours(ALL).length === 0, "no literal colours");
assert(literalColours('<p style={{ color: "#fff" }}>x</p>').length === 1, "negative: a literal colour is flagged");
assert(badStyles(ALL).length === 0, "inline styles use tokens only");
assert(badStyles('<div style={{ gap: "8px" }}>x</div>').length === 1, "negative: a px inline style is flagged");
const caps = allCapsButtons(ALL);
assert(caps.length === 0, `no ALL-CAPS button text (found: ${caps.join(", ") || "none"})`);
assert(allCapsButtons('<button type="submit" className="btn">CLOSE</button>').length === 1, "negative: ALL-CAPS button text is flagged");

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
