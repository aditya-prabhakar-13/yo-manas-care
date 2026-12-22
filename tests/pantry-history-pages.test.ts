/**
 * Source-level tests for the staff pantry history pages /smc/pantry/history
 * and /admin/pantry/history and their three shared components, plus the
 * admin-only /admin/pantry/availability and /admin/pantry/audit pages and the
 * PantryAdminTabs section tabs (SPEC v4.0 Roles, SMC and Admin Rules, States,
 * Non-Functional; DESIGN.md).
 * Run: npx tsx tests/pantry-history-pages.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every check
 * is a named matcher run on the real source AND on a negative sample built by
 * substitution that must be flagged, so no check can pass vacuously. A
 * negative whose anchor is missing from the source counts as a failed assert.
 */
import { existsSync, readdirSync, readFileSync } from "fs";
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

/**
 * A negative sample built by substitution. If the anchor is not in the
 * source the substitution would be a no-op, so it returns null and the
 * calling assert fails instead of passing vacuously.
 */
function sub(src: string, from: string | RegExp, to: string): string | null {
  const out = src.replace(from, to);
  return out === src ? null : out;
}
/** True when the negative sample exists AND the matcher flags it. */
function flagged(sample: string | null, ok: (s: string) => boolean): boolean {
  return sample !== null && !ok(sample);
}

type Role = "smc" | "admin";

const SMC_PATH = "src/app/smc/pantry/history/page.tsx";
const ADMIN_PATH = "src/app/admin/pantry/history/page.tsx";
const FILTERS_PATH = "src/components/pantry/PantryHistoryFilters.tsx";
const TABLE_PATH = "src/components/pantry/PantryHistoryTable.tsx";
const PAGER_PATH = "src/components/pantry/PantryPager.tsx";
const SMC_STATUS_PATH = "src/app/smc/pantry/page.tsx";
const AVAIL_PATH = "src/app/admin/pantry/availability/page.tsx";
const AUDIT_PATH = "src/app/admin/pantry/audit/page.tsx";
const TABS_PATH = "src/components/pantry/PantryAdminTabs.tsx";
const ADMIN_STATUS_PATH = "src/app/admin/pantry/page.tsx";
const RAW: Record<string, string> = {
  [SMC_PATH]: read(SMC_PATH),
  [ADMIN_PATH]: read(ADMIN_PATH),
  [FILTERS_PATH]: read(FILTERS_PATH),
  [TABLE_PATH]: read(TABLE_PATH),
  [PAGER_PATH]: read(PAGER_PATH),
};
const SMC = stripComments(RAW[SMC_PATH]);
const ADMIN = stripComments(RAW[ADMIN_PATH]);
const FILTERS = stripComments(RAW[FILTERS_PATH]);
const TABLE = stripComments(RAW[TABLE_PATH]);
const PAGER = stripComments(RAW[PAGER_PATH]);
const SMC_STATUS = stripComments(read(SMC_STATUS_PATH));
const ADMIN_STATUS = stripComments(read(ADMIN_STATUS_PATH));
const FILES: Record<string, string> = {
  [SMC_PATH]: SMC,
  [ADMIN_PATH]: ADMIN,
  [FILTERS_PATH]: FILTERS,
  [TABLE_PATH]: TABLE,
  [PAGER_PATH]: PAGER,
};
const ALL = Object.values(FILES).join("\n");
const AVAIL = stripComments(read(AVAIL_PATH));
const AUDIT = stripComments(read(AUDIT_PATH));
const TABS = stripComments(read(TABS_PATH));
/** Section 7's DESIGN.md rules cover the five history files and the three Plan 4.7 files. */
const DESIGN_ALL = [ALL, AVAIL, AUDIT, TABS].join("\n");
const PAGES: [string, string, Role][] = [
  ["SMC", SMC, "smc"],
  ["Admin", ADMIN, "admin"],
];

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
function hasUseClient(src: string): boolean {
  return /^\s*["']use client["'];?/m.test(src);
}
function importsLiveRefresh(src: string): boolean {
  return /\bCleanerLiveRefresh\b/.test(src);
}
function hits(src: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) out.push(i);
  return out;
}
function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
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
const GUARDS: Record<Role, Guard> = {
  smc: { session: "getSmcSession", login: "/smc", active: "getActiveSmcUser", activeVar: "smc" },
  admin: { session: "getVerifiedAdminSession", login: "/admin/login", active: "getActiveAdmin", activeVar: "admin" },
};

/** First await is the session guard plus its login redirect; the second is the active-account check. */
function guardsOk(src: string, g: Guard): boolean {
  const calls = awaitCallees(src);
  const sessionRe = new RegExp(`const session = await ${g.session}\\(\\);\\s*if \\(!session\\) redirect\\("${esc(g.login)}"\\);`);
  const activeRe = new RegExp(`const ${g.activeVar} = await ${g.active}\\(\\);\\s*if \\(!${g.activeVar}\\) \\{`);
  return calls[0] === g.session && calls[1] === g.active && sessionRe.test(src) && activeRe.test(src);
}

/** Every listPantry* reader and the filter parser come after the active-account await. */
function readsAfterActive(src: string, g: Guard): boolean {
  const active = src.indexOf(`await ${g.active}(`);
  const reads = [...hits(src, "listPantry"), ...hits(src, "parsePantryHistoryFilters(")].filter((i) => !isImportOffset(src, i));
  return active !== -1 && reads.length > 0 && reads.every((i) => i > active);
}
/** Offsets inside the import block do not count as calls. */
function isImportOffset(src: string, at: number): boolean {
  const lastImport = Array.from(src.matchAll(/^import[\s\S]*?from\s+"[^"]+";/gm)).pop();
  return lastImport !== undefined && at < (lastImport.index ?? 0) + lastImport[0].length;
}

/** The body of `if (!<activeVar>) { ... }`. */
function inactiveBranch(src: string, activeVar: string): string {
  const m = new RegExp(`if \\(!${activeVar}\\) \\{`).exec(src);
  return m ? (balanced(src, m.index + m[0].length - 1) ?? "") : "";
}
function inactiveOk(branch: string): boolean {
  return branch.includes("inactiveTitle") && !/listPantry|parsePantryHistoryFilters|\bredirect\(/.test(branch);
}

/** Filters come only from parsePantryHistoryFilters(await searchParams); searchParams is used nowhere else. */
const SIGNATURE_RE = /\(\{ searchParams \}: \{ searchParams: Promise<[^{}]*> \}\)/;
function filtersOnlyFromParser(src: string): boolean {
  if (!SIGNATURE_RE.test(src)) return false;
  const body = src.replace(SIGNATURE_RE, "");
  return (
    (body.match(/\bsearchParams\b/g) ?? []).length === 1 &&
    hits(body, "parsePantryHistoryFilters(").filter((i) => !isImportOffset(body, i)).length === 1 &&
    /const \{ filters, page, ignored \} = parsePantryHistoryFilters\(await searchParams\);/.test(body)
  );
}

/** The only listPantry* call is listPantryBookingHistory(filters, page). */
function readerCalls(src: string): string[] {
  return Array.from(src.matchAll(/\blistPantry\w*\(/g))
    .filter((m) => !isImportOffset(src, m.index ?? 0))
    .map((m) => {
      const open = (m.index ?? 0) + m[0].length - 1;
      return `${m[0]}${balanced(src, open) ?? "?"})`;
    });
}
function oneReadOk(src: string): boolean {
  const calls = readerCalls(src);
  return calls.length === 1 && calls[0] === "listPantryBookingHistory(filters, page)";
}

/** No `q.` or `sp.` token at all: raw query values never reach JSX or a reader. */
function rawQueryTokens(src: string): string[] {
  return src.match(/\b(?:q|sp)\.\w+/g) ?? [];
}

/** Every href / hrefOf expression comes from the role's history href helpers or paths. */
function hrefExprs(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\b(href|hrefOf)=\{/g)) out.push(`${m[1]}:${(balanced(src, (m.index ?? 0) + m[0].length - 1) ?? "?").trim()}`);
  return out;
}
function badHrefs(src: string, role: Role): string[] {
  const allowed = [
    new RegExp(`^href:pantryHistoryHref\\("${role}", filters\\)$`),
    new RegExp(`^href:PANTRY_STAFF_HISTORY_PATHS\\.${role}$`),
    new RegExp(`^href:PANTRY_STAFF_PATHS\\.${role}$`),
    new RegExp(`^hrefOf:\\(p\\) => pantryHistoryHref\\("${role}", filters, p\\)$`),
  ];
  const bad = hrefExprs(src).filter((h) => !allowed.some((re) => re.test(h)));
  const literal = src.match(/\bhref="[^"]*"/g) ?? [];
  return [...bad, ...literal];
}

function tryBodies(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\btry\s*\{/g)) out.push(balanced(src, (m.index ?? 0) + m[0].length - 1) ?? "");
  return out;
}
function redirectInTry(src: string): boolean {
  return tryBodies(src).some((b) => /\bredirect\(/.test(b));
}

/** Exactly one try (the read only) whose catch logs and renders the error state with Try again. */
function errorStateOk(src: string, role: Role): boolean {
  const tries = tryBodies(src);
  if (tries.length !== 1 || tries[0].trim() !== "data = await listPantryBookingHistory(filters, page);") return false;
  const m = /\bcatch\s*\(err\)\s*\{/.exec(src);
  if (!m) return false;
  const body = balanced(src, m.index + m[0].length - 1) ?? "";
  return (
    body.includes('console.error("[pantry] history load failed:", err)') &&
    body.includes("{H.loadErrorTitle}") &&
    body.includes(`<a href={PANTRY_STAFF_HISTORY_PATHS.${role}} className="btn">{H.tryAgain}</a>`)
  );
}

/** Role isolation: the tokens a page must never mention. */
const FORBIDDEN: Record<Role, RegExp[]> = {
  smc: [
    /["']admin["']/,
    /PANTRY_STAFF_HISTORY_PATHS\.admin\b/,
    /PANTRY_STAFF_PATHS\.admin\b/,
    /\bgetVerifiedAdminSession\b/,
    /\bgetActiveAdmin\b/,
    /\bAdminNav\b/,
    /\blistPantryAudit\b/,
    /\blistPantryAvailabilityEvents\b/,
  ],
  admin: [
    /["']smc["']/,
    /PANTRY_STAFF_HISTORY_PATHS\.smc\b/,
    /PANTRY_STAFF_PATHS\.smc\b/,
    /\bgetSmcSession\b/,
    /\bgetActiveSmcUser\b/,
    /\bSMC_NAV_LINKS\b/,
  ],
};
function roleLeaks(src: string, role: Role): string[] {
  return FORBIDDEN[role].filter((re) => re.test(src)).map((re) => re.source);
}

/** The table renders only in the true branch of `data.rows.length > 0 ?`. */
function tableGuardOk(src: string): boolean {
  return (
    hits(src, "<PantryHistoryTable").length === 1 &&
    /\{data\.rows\.length > 0 \? \(\s*<PantryHistoryTable rows=\{pantryStaffHistoryRows\(data\.rows, now\)\} \/>\s*\) :/.test(src)
  );
}
/** Past the end: H.pastEnd with a First page link to page 1 of the same filters. */
function pastEndOk(src: string, role: Role): boolean {
  return new RegExp(
    `\\) : pager\\.pastEnd \\? \\(\\s*<div className="empty">\\s*\\{H\\.pastEnd\\} <a href=\\{pantryHistoryHref\\("${role}", filters\\)\\} className="btn">\\{H\\.firstPage\\}</a>\\s*</div>`
  ).test(src);
}
function emptyOk(src: string): boolean {
  return src.includes('<div className="empty">{hasPantryHistoryFilters(filters) ? H.emptyFiltered : H.empty}</div>');
}
function pagerOk(src: string, role: Role): boolean {
  return (
    src.includes("{foundLine(data.total, page, pager.totalPages)}") &&
    src.includes(`<PantryPager pager={pager} hrefOf={(p) => pantryHistoryHref("${role}", filters, p)} />`)
  );
}
function backLinkOk(src: string, role: Role): boolean {
  const link = `<a href={PANTRY_STAFF_PATHS.${role}} className="btn btn-quiet">{H.back}</a>`;
  return hits(src, link).length === 1;
}
/** A status page links once to its own role's history and never to the other role's. */
function statusLinkOk(src: string, role: Role): boolean {
  const other: Role = role === "smc" ? "admin" : "smc";
  const link = `<a href={PANTRY_STAFF_HISTORY_PATHS.${role}} className="btn btn-quiet">{C.historyLink}</a>`;
  return hits(src, link).length === 1 && !new RegExp(`PANTRY_STAFF_HISTORY_PATHS\\.${other}\\b`).test(src);
}

function tagsOf(src: string, tag: string): string[] {
  return Array.from(src.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))).map((m) => m[0]);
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
/** Every `needle` sits inside an enclosing expression that starts with `cond` (and there is one). */
function guardedBy(src: string, needle: string, cond: RegExp): boolean {
  const at = hits(src, needle);
  return at.length > 0 && at.every((h) => enclosingExprs(src, h).slice(1).some((e) => cond.test(e)));
}

/** The opening tag of the filters form. */
function formTag(src: string): string {
  return tagsOf(src, "form")[0] ?? "";
}
function formOk(src: string): boolean {
  const tag = formTag(src);
  return tagsOf(src, "form").length === 1 && /\smethod="get"/.test(tag) && tag.includes("action={PANTRY_STAFF_HISTORY_PATHS[role]}");
}
/** The local name PANTRY_HISTORY_FIELDS is imported as (or itself). */
function fieldsAlias(src: string): string {
  return /\bPANTRY_HISTORY_FIELDS as (\w+)/.exec(src)?.[1] ?? "PANTRY_HISTORY_FIELDS";
}
function namedControls(src: string): string[] {
  return [...tagsOf(src, "input"), ...tagsOf(src, "select"), ...tagsOf(src, "textarea")]
    .map((t) => /\bname=(\{[^}]*\}|"[^"]*")/.exec(t)?.[1])
    .filter((n): n is string => n !== undefined);
}
const SIX_FIELDS = ["closedBy", "from", "room", "status", "to", "who"];
function controlsOk(src: string): boolean {
  const alias = fieldsAlias(src);
  const names = namedControls(src);
  const re = new RegExp(`^\\{(?:${alias}|PANTRY_HISTORY_FIELDS)\\.(\\w+)\\}$`);
  const keys = names.map((n) => re.exec(n)?.[1] ?? `?${n}`);
  return names.length === 6 && sameList(keys, SIX_FIELDS);
}
function controlTag(src: string, key: string): string {
  const alias = fieldsAlias(src);
  return [...tagsOf(src, "input"), ...tagsOf(src, "select")].find((t) => t.includes(`name={${alias}.${key}}`)) ?? "";
}
function maxLengthsOk(src: string): boolean {
  return controlTag(src, "who").includes("maxLength={PANTRY_WHO_MAX}") && controlTag(src, "room").includes("maxLength={PANTRY_ROOM_INPUT_MAX}");
}
/** Both selects open with an empty-value option. */
function selectsOk(src: string): boolean {
  const selects = Array.from(src.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/g)).map((m) => m[1]);
  return selects.length === 2 && selects.every((body) => /^\s*<option value="">/.test(body));
}
function submitOk(src: string): boolean {
  return tagsOf(src, "button").length === 1 && /<button type="submit" className="btn btn-ink">\{H\.apply\}<\/button>/.test(src);
}
function clearGuardOk(src: string): boolean {
  return guardedBy(src, "{H.clear}", /^\s*hasPantryHistoryFilters\(/);
}

function tableWrapOk(src: string): boolean {
  const wrap = src.indexOf('<div className="table-wrap">');
  const table = src.indexOf("<table>");
  return wrap !== -1 && table > wrap && hits(src, "<table").length === 1 && !/<table\b[^>]*>[\s\S]*<div className="table-wrap">/.test(src);
}
function refMonoOk(src: string): boolean {
  return src.includes('<span className="mono">{r.ref}</span>');
}
function tableLeaks(src: string): string[] {
  return src.match(/phone|studentId|dangerouslySetInnerHTML/gi) ?? [];
}

function pagerAriaOk(src: string): boolean {
  const disabled = tagsOf(src, "span").filter((t) => t.includes("muted"));
  return (
    src.includes('aria-current="page"') &&
    disabled.length > 0 &&
    disabled.every((t) => t.includes('aria-disabled="true"') && t.includes("page-link")) &&
    src.includes('className="page-link"')
  );
}
function arrows(src: string): string[] {
  return src.match(/[\u2190-\u21FF]/g) ?? [];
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
section("1. Shape: one page per history folder, force-dynamic, server only, no stylesheet");
const SMC_LIST = list("src/app/smc/pantry/history");
const ADMIN_LIST = list("src/app/admin/pantry/history");
assert(sameList(SMC_LIST, ["page.tsx"]), `src/app/smc/pantry/history holds exactly page.tsx (got: ${SMC_LIST.join(", ") || "none"})`);
assert(sameList(ADMIN_LIST, ["page.tsx"]), `src/app/admin/pantry/history holds exactly page.tsx (got: ${ADMIN_LIST.join(", ") || "none"})`);
assert(!sameList([...SMC_LIST, "loading.tsx"], ["page.tsx"]), "negative: an extra file in a history folder is flagged");
assert(!sameList([], ["page.tsx"]), "negative: a missing history page is flagged");
for (const [name, src] of PAGES) {
  assert(forceDynamic(src), `${name} history page exports dynamic = "force-dynamic"`);
  assert(flagged(sub(src, 'export const dynamic = "force-dynamic";', ""), forceDynamic), `negative: a ${name} history page without force-dynamic is flagged`);
}
for (const [file, src] of Object.entries(FILES)) {
  assert(src.length > 0 && !hasUseClient(src), `${file} exists and has no "use client"`);
  assert(!importsLiveRefresh(src), `${file} does not use CleanerLiveRefresh`);
}
assert(hasUseClient(`"use client";\n${PAGER}`), 'negative: a "use client" directive is flagged');
assert(importsLiveRefresh(`import { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";\n${SMC}`), "negative: a CleanerLiveRefresh import is flagged");
const css = cssFiles([...SMC_LIST, ...ADMIN_LIST, ...list("src/components/pantry")]);
assert(css.length === 0, `no .css file in the history folders or components (found: ${css.join(", ") || "none"})`);
assert(cssFiles([...SMC_LIST, "history.css"]).length === 1, "negative: a history stylesheet is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 2. GUARDS AND ACTIVE-ACCOUNT CHECK
// ─────────────────────────────────────────────────────────────────────────────
section("2. Guard first, then the active-account check, then the read");
for (const [name, src, role] of PAGES) {
  const g = GUARDS[role];
  assert(guardsOk(src, g), `${name}: first await ${g.session}() then redirect("${g.login}"); second await ${g.active}() with if (!${g.activeVar})`);
  assert(
    flagged(sub(src, `if (!session) redirect("${g.login}");`, ""), (s) => guardsOk(s, g)),
    `negative: a ${name} guard without the login redirect is flagged`
  );
  assert(
    flagged(sub(src, "const session = await", "await Promise.resolve();\n  const session = await"), (s) => guardsOk(s, g)),
    `negative: an await before the ${name} session guard is flagged`
  );
  assert(readsAfterActive(src, g), `${name}: every listPantry* read and parsePantryHistoryFilters( come after await ${g.active}()`);
  const readFirst = sub(
    src,
    `const ${g.activeVar} = await ${g.active}();`,
    `await listPantryBookingHistory(parsePantryHistoryFilters({}).filters, 1);\n  const ${g.activeVar} = await ${g.active}();`
  );
  assert(flagged(readFirst, (s) => readsAfterActive(s, g)), `negative: a ${name} read moved above the active check is flagged`);
  assert(flagged(readFirst, (s) => guardsOk(s, g)), `negative: a ${name} read moved above the active check breaks the await order`);

  const branch = inactiveBranch(src, g.activeVar);
  assert(branch.length > 0 && inactiveOk(branch), `${name}: the if (!${g.activeVar}) branch shows inactiveTitle and calls no listPantry*, parser or redirect`);
  const readInBranch = sub(src, `if (!${g.activeVar}) {`, `if (!${g.activeVar}) {\n    const d = await listPantryBookingHistory(parsePantryHistoryFilters(await searchParams).filters, 1);`);
  assert(
    readInBranch !== null && !inactiveOk(inactiveBranch(readInBranch, g.activeVar)),
    `negative: a ${name} inactive branch calling the reader is flagged`
  );
}
assert(inactiveBranch(SMC, "smc").includes("C.inactiveSmc"), "SMC inactive branch shows C.inactiveSmc");
assert(inactiveBranch(ADMIN, "admin").includes("C.inactiveAdmin"), "Admin inactive branch shows C.inactiveAdmin");
const NAV = '<AdminNav currentPath="/admin/pantry" session={session} />';
const adminInactive = inactiveBranch(ADMIN, "admin");
const adminRest = ADMIN.slice(ADMIN.indexOf("if (!admin) {") + adminInactive.length);
const navInBoth = (src: string) => {
  const b = inactiveBranch(src, "admin");
  const rest = src.slice(src.indexOf("if (!admin) {") + b.length);
  return b.includes(NAV) && rest.includes(NAV);
};
assert(adminInactive.includes(NAV) && adminRest.includes(NAV), `${NAV} renders in both the inactive branch and the page shell`);
assert(flagged(sub(ADMIN, NAV, "<></>"), navInBoth), "negative: an admin inactive branch without AdminNav is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 3. INPUTS AND THE ONE READ
// ─────────────────────────────────────────────────────────────────────────────
section("3. Filters only through the parser, one read, one try with an error state");
for (const [name, src, role] of PAGES) {
  assert(filtersOnlyFromParser(src), `${name}: filters come only from parsePantryHistoryFilters(await searchParams); searchParams is used nowhere else`);
  assert(
    flagged(sub(src, "listPantryBookingHistory(filters, page)", "listPantryBookingHistory({ ...filters, who: String((await searchParams).who) }, page)"), filtersOnlyFromParser),
    `negative: a ${name} page reading searchParams a second time is flagged`
  );
  assert(oneReadOk(src), `${name}: the only reader call is listPantryBookingHistory(filters, page) (got: ${readerCalls(src).join("; ") || "none"})`);
  const rawWho = sub(src, "listPantryBookingHistory(filters, page)", "listPantryBookingHistory({ ...filters, who: q.who }, page)");
  assert(flagged(rawWho, oneReadOk), `negative: a ${name} page passing a raw q.who to the reader is flagged`);
  assert(rawQueryTokens(src).length === 0, `${name}: no q. or sp. token anywhere (found: ${rawQueryTokens(src).join(", ") || "none"})`);
  assert(rawWho !== null && rawQueryTokens(rawWho).length === 1, `negative: a raw q.who token is flagged`);
  const bad = badHrefs(src, role);
  assert(
    hrefExprs(src).length >= 4 && bad.length === 0,
    `${name}: every href comes from pantryHistoryHref("${role}", ...), PANTRY_STAFF_HISTORY_PATHS.${role} or the back link (bad: ${bad.join(", ") || "none"})`
  );
  assert(
    flagged(sub(src, `pantryHistoryHref("${role}", filters)}`, "`?who=${filters.who}`}"), (s) => badHrefs(s, role).length === 0),
    `negative: a ${name} hand-built href is flagged`
  );
  assert(flagged(sub(src, `href={PANTRY_STAFF_HISTORY_PATHS.${role}}`, `href="/x"`), (s) => badHrefs(s, role).length === 0), `negative: a ${name} literal href is flagged`);
  assert(errorStateOk(src, role), `${name}: one try around the read; its catch logs "[pantry] history load failed:" and renders H.loadErrorTitle and Try again to PANTRY_STAFF_HISTORY_PATHS.${role}`);
  assert(flagged(`${src}\nfunction x() { try { a(); } catch (e) {} }`, (s) => errorStateOk(s, role)), `negative: a ${name} page with a second try is flagged`);
  assert(flagged(sub(src, 'console.error("[pantry] history load failed:", err);', ""), (s) => errorStateOk(s, role)), `negative: a ${name} catch without the log is flagged`);
  assert(flagged(sub(src, "{H.tryAgain}", "{H.back}"), (s) => errorStateOk(s, role)), `negative: a ${name} catch without Try again is flagged`);
  assert(!redirectInTry(src), `${name}: no redirect( inside a try`);
}
assert(redirectInTry('try {\n  redirect("/smc");\n} catch (e) {}'), "negative: a redirect inside try is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 4. ROLE ISOLATION
// ─────────────────────────────────────────────────────────────────────────────
section("4. Role isolation: each page knows only its own role");
for (const [name, src, role] of PAGES) {
  const leaks = roleLeaks(src, role);
  assert(leaks.length === 0, `${name} history page mentions nothing of the other role (found: ${leaks.join(", ") || "none"})`);
}
assert(roleLeaks(sub(SMC, 'role="smc"', 'role="admin"') ?? "", "smc").length === 1, 'negative: an SMC page passing role="admin" is flagged');
assert(roleLeaks(sub(SMC, "PANTRY_STAFF_HISTORY_PATHS.smc}", "PANTRY_STAFF_HISTORY_PATHS.admin}") ?? "", "smc").length === 1, "negative: an SMC page linking to PANTRY_STAFF_HISTORY_PATHS.admin is flagged");
assert(roleLeaks(`import { getActiveAdmin } from "@/lib/admin-guard";\n${SMC}`, "smc").length === 1, "negative: an SMC page importing getActiveAdmin is flagged");
assert(
  roleLeaks(sub(SMC, "import { listPantryBookingHistory }", "import { listPantryAudit, listPantryBookingHistory }") ?? "", "smc").length === 1,
  "negative: an SMC page importing listPantryAudit is flagged"
);
assert(roleLeaks(`import { listPantryAvailabilityEvents } from "@/lib/pantry-history-db";\n${SMC}`, "smc").length === 1, "negative: an SMC page importing listPantryAvailabilityEvents is flagged");
assert(roleLeaks(sub(ADMIN, 'role="admin"', 'role="smc"') ?? "", "admin").length === 1, 'negative: an admin page passing role="smc" is flagged');
assert(roleLeaks(`import { getSmcSession } from "@/lib/auth";\n${ADMIN}`, "admin").length === 1, "negative: an admin page importing getSmcSession is flagged");
assert(roleLeaks(`import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";\n${ADMIN}`, "admin").length === 1, "negative: an admin page importing SMC_NAV_LINKS is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 5. STATES
// ─────────────────────────────────────────────────────────────────────────────
section("5. States: table, past the end, empty, pager, back and status-page links");
for (const [name, src, role] of PAGES) {
  assert(tableGuardOk(src), `${name}: <PantryHistoryTable renders once, only under data.rows.length > 0`);
  assert(flagged(sub(src, "{data.rows.length > 0 ? (", "{true ? ("), tableGuardOk), `negative: a ${name} table without the rows guard is flagged`);
  assert(pastEndOk(src, role), `${name}: pager.pastEnd shows H.pastEnd with a First page link to pantryHistoryHref("${role}", filters)`);
  assert(flagged(sub(src, `{H.pastEnd} <a href={pantryHistoryHref("${role}", filters)}`, `{H.pastEnd} <a href={pantryHistoryHref("${role}", filters, page)}`), (s) => pastEndOk(s, role)), `negative: a ${name} First page link keeping the page is flagged`);
  assert(flagged(sub(src, ") : pager.pastEnd ? (", ") : false ? ("), (s) => pastEndOk(s, role)), `negative: a ${name} page without the past-end branch is flagged`);
  assert(emptyOk(src), `${name}: filtered-empty uses H.emptyFiltered and the plain empty H.empty`);
  assert(flagged(sub(src, "? H.emptyFiltered : H.empty", "? H.empty : H.empty"), emptyOk), `negative: a ${name} page without the filtered-empty text is flagged`);
  assert(pagerOk(src, role), `${name}: foundLine( and <PantryPager with hrefOf pantryHistoryHref("${role}", filters, p)`);
  assert(flagged(sub(src, "<PantryPager ", "<PantryPagerX "), (s) => pagerOk(s, role)), `negative: a ${name} page without the pager is flagged`);
  assert(backLinkOk(src, role), `${name}: the back link goes to PANTRY_STAFF_PATHS.${role}`);
  assert(flagged(sub(src, `<a href={PANTRY_STAFF_PATHS.${role}} className="btn btn-quiet">`, '<a href="/" className="btn btn-quiet">'), (s) => backLinkOk(s, role)), `negative: a ${name} back link elsewhere is flagged`);
}
for (const [name, src, role] of [["SMC", SMC_STATUS, "smc"], ["Admin", ADMIN_STATUS, "admin"]] as const) {
  const other = role === "smc" ? "admin" : "smc";
  assert(statusLinkOk(src, role), `${name} status page carries the Booking history link to PANTRY_STAFF_HISTORY_PATHS.${role} only`);
  assert(flagged(sub(src, `PANTRY_STAFF_HISTORY_PATHS.${role}}`, `PANTRY_STAFF_HISTORY_PATHS.${other}}`), (s) => statusLinkOk(s, role)), `negative: a ${name} status page linking to the ${other} history is flagged`);
  assert(flagged(sub(src, `<a href={PANTRY_STAFF_HISTORY_PATHS.${role}} className="btn btn-quiet">{C.historyLink}</a>`, ""), (s) => statusLinkOk(s, role)), `negative: a ${name} status page without the history link is flagged`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────
section("6. Components: filters form, table, pager");
assert(formOk(FILTERS), 'PantryHistoryFilters: one form, method="get", action={PANTRY_STAFF_HISTORY_PATHS[role]}');
assert(flagged(sub(FILTERS, 'method="get"', 'method="post"'), formOk), 'negative: a method="post" form is flagged');
assert(flagged(sub(FILTERS, "action={PANTRY_STAFF_HISTORY_PATHS[role]} className", 'action="/smc/pantry/history" className'), formOk), "negative: a fixed form action is flagged");
assert(controlsOk(FILTERS), `exactly six named controls, all from PANTRY_HISTORY_FIELDS (got: ${namedControls(FILTERS).join(", ")})`);
assert(flagged(sub(FILTERS, `name={${fieldsAlias(FILTERS)}.who}`, 'name="who"'), controlsOk), "negative: a field name typed as a literal string is flagged");
assert(flagged(sub(FILTERS, "</form>", '<input type="hidden" name={F.page} value="1" /></form>'), controlsOk), "negative: a seventh named control is flagged");
assert(maxLengthsOk(FILTERS), "who has maxLength={PANTRY_WHO_MAX} and room has maxLength={PANTRY_ROOM_INPUT_MAX}");
assert(flagged(sub(FILTERS, " maxLength={PANTRY_WHO_MAX}", ""), maxLengthsOk), "negative: a who input without maxLength is flagged");
assert(flagged(sub(FILTERS, "maxLength={PANTRY_ROOM_INPUT_MAX}", "maxLength={99}"), maxLengthsOk), "negative: a room input with a literal maxLength is flagged");
assert(selectsOk(FILTERS), 'both selects open with <option value="">');
assert(flagged(sub(FILTERS, '<option value="">{H.anyone}</option>', ""), selectsOk), "negative: a select without the empty option is flagged");
assert(submitOk(FILTERS), 'the only button is <button type="submit" className="btn btn-ink">{H.apply}</button>');
assert(flagged(sub(FILTERS, 'className="btn btn-ink"', 'className="btn"'), submitOk), "negative: a submit without btn-ink is flagged");
assert(clearGuardOk(FILTERS), "Clear filters renders only under hasPantryHistoryFilters(");
assert(flagged(sub(FILTERS, "{hasPantryHistoryFilters(filters) && <a", "{true && <a"), clearGuardOk), "negative: an unguarded Clear filters link is flagged");

assert(tableWrapOk(TABLE), 'PantryHistoryTable: one <table> inside <div className="table-wrap">');
assert(flagged(sub(TABLE, '<div className="table-wrap">', "<div>"), tableWrapOk), "negative: a table without .table-wrap is flagged");
assert(refMonoOk(TABLE), 'the booking ref renders as <span className="mono">{r.ref}</span>');
assert(flagged(sub(TABLE, '<span className="mono">{r.ref}</span>', "<span>{r.ref}</span>"), refMonoOk), "negative: a ref without .mono is flagged");
assert(tableLeaks(TABLE).length === 0, `the table never shows phone, studentId or dangerouslySetInnerHTML (found: ${tableLeaks(TABLE).join(", ") || "none"})`);
assert(tableLeaks(sub(TABLE, "{r.rollNumber}", "{r.phone}") ?? "").length === 1, "negative: a phone cell is flagged");
assert(tableLeaks(`${TABLE}\n<td>{r.studentId}</td><div dangerouslySetInnerHTML={{ __html: x }} />`).length === 2, "negative: studentId and dangerouslySetInnerHTML are flagged");

assert(pagerAriaOk(PAGER), 'PantryPager: aria-current="page", page-link, and aria-disabled="true" on every disabled span');
assert(flagged(sub(PAGER, ' aria-disabled="true"', ""), pagerAriaOk), "negative: a disabled span without aria-disabled is flagged");
assert(flagged(sub(PAGER, 'aria-current="page"', ""), pagerAriaOk), "negative: a pager without aria-current is flagged");
assert(arrows(PAGER).length === 0, "no arrow characters (U+2190 to U+21FF) in the pager");
assert(arrows(sub(PAGER, "{label}</a>", "{label} \u2192</a>") ?? "").length === 1, "negative: an arrow in a pager link is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 7. DESIGN RULES
// ─────────────────────────────────────────────────────────────────────────────
section("7. DESIGN.md rules across the four history, availability and audit pages and the four components");
assert(AVAIL.length > 0 && AUDIT.length > 0 && TABS.length > 0, "the availability page, the audit page and PantryAdminTabs exist, so the rules below cover them");
assert(primaryCount(DESIGN_ALL) === 0, `no btn-primary (found: ${primaryCount(DESIGN_ALL)})`);
assert(primaryCount(sub(FILTERS, "btn btn-ink", "btn btn-primary") ?? "") === 1, "negative: a btn-primary is flagged");
const untyped = untypedButtons(DESIGN_ALL);
assert(untyped.length === 0, `every <button> has a type (untyped: ${untyped.join(" ") || "none"})`);
assert(untypedButtons(sub(FILTERS, '<button type="submit" ', "<button ") ?? "<button type=\"submit\">").length === 1, "negative: an untyped button is flagged");
assert(dashes(DESIGN_ALL).length === 0, "no em or en dash");
assert(dashes("Page 1 \u2014 of 2 \u2013 x").length === 2, "negative: an em dash and an en dash are flagged");
assert(literalColours(DESIGN_ALL).length === 0, "no literal colours");
assert(literalColours('<p style={{ color: "#fff" }}>x</p><p style={{ color: "rgb(0,0,0)" }}>y</p>').length === 2, "negative: literal colours are flagged");
assert(badStyles(DESIGN_ALL).length === 0, "inline styles use tokens only");
assert(badStyles('<div style={{ gap: "8px" }}>x</div><div style={{ gap: "var(--s-2)" }}>y</div>').length === 1, "negative: a px inline style is flagged and a token style is not");
const caps = allCapsButtons(DESIGN_ALL);
assert(caps.length === 0, `no ALL-CAPS button text (found: ${caps.join(", ") || "none"})`);
assert(allCapsButtons('<button type="submit" className="btn">APPLY</button><a href={x} className="btn">FIRST PAGE</a>').length === 2, "negative: ALL-CAPS button and link text are flagged");
assert(clientConstructs(DESIGN_ALL).length === 0, 'no onClick, <script or "use server" in the eight files');
assert(primaryCount(sub(AUDIT, '"btn btn-sm btn-ink"', '"btn btn-sm btn-primary"') ?? "") === 1, "negative: a btn-primary in the audit filter is flagged");
assert(clientConstructs(sub(TABS, "<a\n", "<a onClick={() => 1}\n") ?? "").length === 1, "negative: an onClick on a tab is flagged");
assert(clientConstructs('<a onClick={() => 1}>x</a><script>1</script>').length === 2, "negative: onClick and <script are flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 8. ADMIN AVAILABILITY AND AUDIT
// ─────────────────────────────────────────────────────────────────────────────
section("8. Admin availability and audit pages and the section tabs");

interface AdminView {
  name: string;
  src: string;
  dir: string;
  reader: string;
  log: string;
  pathConst: string;
  hrefs: RegExp[];
}
const VIEWS: AdminView[] = [
  {
    name: "Availability",
    src: AVAIL,
    dir: "src/app/admin/pantry/availability",
    reader: "listPantryAvailabilityEvents(page)",
    log: "[pantry] availability load failed:",
    pathConst: "PANTRY_AVAILABILITY_PATH",
    hrefs: [/^href:PANTRY_AVAILABILITY_PATH$/, /^href:pantryEventsHref\(\)$/, /^hrefOf:\(p\) => pantryEventsHref\(p\)$/],
  },
  {
    name: "Audit",
    src: AUDIT,
    dir: "src/app/admin/pantry/audit",
    reader: "listPantryAudit({ action, page })",
    log: "[pantry] audit load failed:",
    pathConst: "PANTRY_AUDIT_PATH",
    hrefs: [/^href:PANTRY_AUDIT_PATH$/, /^href:pantryAuditHref\(v\)$/, /^href:pantryAuditHref\(action\)$/, /^hrefOf:\(p\) => pantryAuditHref\(action, p\)$/],
  },
];
const ADMIN_G = GUARDS.admin;

/** Every listPantry* call and query parser comes after the active-account await. */
const PARSERS8 = ["listPantry", "parsePageParam(", "parsePantryAuditAction(", "parsePantryHistoryFilters("];
function readsAfterActive8(src: string): boolean {
  const active = src.indexOf(`await ${ADMIN_G.active}(`);
  const reads = PARSERS8.flatMap((n) => hits(src, n)).filter((i) => !isImportOffset(src, i));
  return active !== -1 && reads.length > 0 && reads.every((i) => i > active);
}
function inactiveOk8(branch: string): boolean {
  return branch.includes("C.inactiveTitle") && branch.includes("C.inactiveAdmin") && !/listPantry|parsePageParam|parsePantryAuditAction|searchParams|\bredirect\(/.test(branch);
}

/** Exactly one try, around the single reader call; its catch logs and renders the error state with Try again to the page's own path. */
function errorState8(src: string, v: AdminView): boolean {
  const tries = tryBodies(src);
  if (tries.length !== 1 || tries[0].trim() !== `data = await ${v.reader};`) return false;
  const m = /\bcatch\s*\(err\)\s*\{/.exec(src);
  if (!m) return false;
  const body = balanced(src, m.index + m[0].length - 1) ?? "";
  return (
    body.includes(`console.error("${v.log}", err)`) &&
    body.includes("{H.loadErrorTitle}") &&
    body.includes(`<a href={${v.pathConst}} className="btn">{H.tryAgain}</a>`)
  );
}
function oneRead8(src: string, v: AdminView): boolean {
  const calls = readerCalls(src);
  return calls.length === 1 && calls[0] === v.reader;
}

/** The page number comes only from parsePageParam(; the audit action only from parsePantryAuditAction(sp.action). */
function availInputsOk(src: string): boolean {
  if (!SIGNATURE_RE.test(src)) return false;
  const body = src.replace(SIGNATURE_RE, "");
  return (
    (body.match(/\bsearchParams\b/g) ?? []).length === 1 &&
    hits(body, "parsePageParam(").filter((i) => !isImportOffset(body, i)).length === 1 &&
    body.includes("const { page, ignored } = parsePageParam((await searchParams).page);") &&
    rawQueryTokens(body).length === 0
  );
}
function auditInputsOk(src: string): boolean {
  if (!SIGNATURE_RE.test(src)) return false;
  const body = src.replace(SIGNATURE_RE, "");
  const tokens = rawQueryTokens(body);
  return (
    (body.match(/\bsearchParams\b/g) ?? []).length === 1 &&
    body.includes("const sp = await searchParams;") &&
    body.includes("const action = parsePantryAuditAction(sp.action);") &&
    body.includes("const { page } = parsePageParam(sp.page);") &&
    hits(body, "parsePageParam(").filter((i) => !isImportOffset(body, i)).length === 1 &&
    hits(body, "parsePantryAuditAction(").filter((i) => !isImportOffset(body, i)).length === 1 &&
    sameList(tokens, ["sp.action", "sp.page"])
  );
}

function badHrefs8(src: string, allowed: RegExp[]): string[] {
  const bad = hrefExprs(src).filter((h) => !allowed.some((re) => re.test(h)));
  const literal = src.match(/\bhref="[^"]*"/g) ?? [];
  return [...bad, ...literal];
}

/** The `current` of every <PantryAdminTabs /> element. */
function tabsCurrents(src: string): string[] {
  return Array.from(src.matchAll(/<PantryAdminTabs current=\{([^}]*)\} \/>/g)).map((m) => m[1]);
}
function tabsOk(src: string, want: string): boolean {
  const all = hits(src, "<PantryAdminTabs").length;
  const cur = tabsCurrents(src);
  return all === 1 && cur.length === 1 && cur[0] === want && /import \{ PantryAdminTabs \} from "@\/components\/pantry\/PantryAdminTabs";/.test(src);
}

/** PantryAdminTabs: one plain <a> per PANTRY_ADMIN_TABS entry, aria-current only on the current one. */
function tabsComponentOk(src: string): boolean {
  return (
    /import \{ PANTRY_ADMIN_TABS \} from "@\/lib\/pantry-history";/.test(src) &&
    !/next\/link|<Link\b/.test(src) &&
    tagsOf(src, "a").length === 1 &&
    hits(src, "PANTRY_ADMIN_TABS.map(").length === 1 &&
    src.includes("href={t.href}") &&
    src.includes('<nav aria-label="Pantry sections" className="row">')
  );
}
function tabsAriaOk(src: string): boolean {
  const aria = Array.from(src.matchAll(/aria-current=(\{[^}]*\}|"[^"]*")/g)).map((m) => m[1]);
  return (
    aria.length === 1 &&
    aria[0] === '{t.href === current ? "page" : undefined}' &&
    src.includes('className={t.href === current ? "btn btn-sm btn-ink" : "btn btn-sm"}')
  );
}

/** The audit action filter: "All actions" plus every listed action, as links; btn-ink and aria-current on the current one. */
function auditFilterOk(src: string): boolean {
  const aria = Array.from(src.matchAll(/aria-current=(\{[^}]*\}|"[^"]*")/g)).map((m) => m[1]);
  return (
    src.includes("{[null, ...PANTRY_AUDIT_ACTION_LIST].map((v) => (") &&
    src.includes("href={pantryAuditHref(v)}") &&
    src.includes('className={v === action ? "btn btn-sm btn-ink" : "btn btn-sm"}') &&
    aria.length === 1 &&
    aria[0] === '{v === action ? "page" : undefined}' &&
    src.includes("{v ? PANTRY_AUDIT_LABELS[v] : H.allActions}") &&
    tagsOf(src, "form").length === 0 &&
    tagsOf(src, "select").length === 0
  );
}

function states8(src: string, v: AdminView): boolean {
  const isAudit = v.name === "Audit";
  const first = isAudit ? "pantryAuditHref(action)" : "pantryEventsHref()";
  const pager = isAudit ? "(p) => pantryAuditHref(action, p)" : "(p) => pantryEventsHref(p)";
  const empty = isAudit ? "{H.auditEmpty}" : "{H.eventsEmpty}";
  const heads = isAudit ? "H.auditHeads" : "H.eventHeads";
  const title = isAudit ? "{H.auditTitle}" : "{H.eventsTitle}";
  return (
    hits(src, "<table").length === 1 &&
    /\{data\.rows\.length > 0 \? \(\s*<div className="table-wrap"><table>/.test(src) &&
    src.includes(`<thead><tr>{Object.values(${heads}).map((h) => <th key={h}>{h}</th>)}</tr></thead>`) &&
    new RegExp(`\\) : pager\\.pastEnd \\? \\(\\s*<div className="empty">\\{H\\.pastEnd\\} <a href=\\{${esc(first)}\\} className="btn">\\{H\\.firstPage\\}</a></div>`).test(src) &&
    src.includes(`<div className="empty">${empty}</div>`) &&
    src.includes(`<PantryPager pager={pager} hrefOf={${pager}} />`) &&
    src.includes(`<h1>${title}</h1>`) &&
    src.includes(`<AdminNav currentPath="/admin/pantry" session={session} />`)
  );
}
function availCellsOk(src: string): boolean {
  return (
    src.includes("{pantryEventRows(data.rows, new Date()).map((r) => (") &&
    src.includes("<td><span className={r.tagClass}>{r.actionLabel}</span></td>") &&
    src.includes('<td>{r.reason ?? <span className="muted">{H.none}</span>}</td>') &&
    src.includes("<td>{r.by}</td>")
  );
}
function auditCellsOk(src: string): boolean {
  return (
    src.includes("{pantryAuditRows(data.rows, new Date()).map((r) => (") &&
    src.includes('<td className="mono">{r.target}</td>') &&
    src.includes('<td>{r.detail || <span className="muted">{H.none}</span>}</td>') &&
    !/dangerouslySetInnerHTML|__html/.test(src)
  );
}
function ignoredNoteOk(src: string): boolean {
  return /\{ignored && \(\s*<div className="alert alert-error small" role="status">\s*<strong>\{H\.ignoredTitle\}<\/strong>\s*page\s*<\/div>\s*\)\}/.test(src);
}

/** Admin-only names an SMC page must never import or mention. */
const ADMIN_ONLY = [/\bPantryAdminTabs\b/, /\bPANTRY_AUDIT_PATH\b/, /\bPANTRY_AVAILABILITY_PATH\b/, /\bPANTRY_ADMIN_TABS\b/];
function adminOnlyLeaks(src: string): string[] {
  return ADMIN_ONLY.filter((re) => re.test(src)).map((re) => re.source);
}

// a. Shape.
for (const v of VIEWS) {
  const files = list(v.dir);
  assert(sameList(files, ["page.tsx"]), `${v.dir} holds exactly page.tsx (got: ${files.join(", ") || "none"})`);
  assert(!sameList([...files, "loading.tsx"], ["page.tsx"]), `negative: an extra file in ${v.dir} is flagged`);
  assert(forceDynamic(v.src), `${v.name} page exports dynamic = "force-dynamic"`);
  assert(flagged(sub(v.src, 'export const dynamic = "force-dynamic";', ""), forceDynamic), `negative: an ${v.name} page without force-dynamic is flagged`);
  assert(v.src.length > 0 && !hasUseClient(v.src) && !importsLiveRefresh(v.src), `${v.name} page has no "use client" and no CleanerLiveRefresh`);
  assert(hasUseClient(`"use client";\n${v.src}`), `negative: a "use client" ${v.name} page is flagged`);
}
assert(TABS.length > 0 && !hasUseClient(TABS), 'PantryAdminTabs exists and has no "use client"');

// b. Guard, active check, AdminNav in both branches.
for (const v of VIEWS) {
  const src = v.src;
  assert(guardsOk(src, ADMIN_G), `${v.name}: first await getVerifiedAdminSession() then redirect("/admin/login"); second await getActiveAdmin() with if (!admin)`);
  assert(flagged(sub(src, "const session = await", "await Promise.resolve();\n  const session = await"), (s) => guardsOk(s, ADMIN_G)), `negative: an await before the ${v.name} session guard is flagged`);
  assert(flagged(sub(src, 'if (!session) redirect("/admin/login");', ""), (s) => guardsOk(s, ADMIN_G)), `negative: an ${v.name} guard without the login redirect is flagged`);
  assert(readsAfterActive8(src), `${v.name}: every listPantry* call and query parser comes after await getActiveAdmin()`);
  const early = v.name === "Audit" ? "await listPantryAudit({ action: null, page: 1 });" : "await listPantryAvailabilityEvents(1);";
  const readFirst = sub(src, "const admin = await getActiveAdmin();", `${early}\n  const admin = await getActiveAdmin();`);
  assert(flagged(readFirst, readsAfterActive8), `negative: an ${v.name} read moved above the active check is flagged`);
  const branch = inactiveBranch(src, "admin");
  assert(branch.length > 0 && inactiveOk8(branch), `${v.name}: the if (!admin) branch shows the inactive alert and reads nothing`);
  const readInBranch = sub(src, "if (!admin) {", "if (!admin) {\n    await listPantryAudit({ action: null, page: 1 });");
  assert(readInBranch !== null && !inactiveOk8(inactiveBranch(readInBranch, "admin")), `negative: an ${v.name} inactive branch calling a reader is flagged`);
  assert(navInBoth(src), `${v.name}: ${NAV} renders in both the inactive branch and the page shell`);
  assert(flagged(sub(src, NAV, "<></>"), navInBoth), `negative: an ${v.name} inactive branch without AdminNav is flagged`);
}

// c. No SMC anything.
for (const v of VIEWS) {
  const leaks = roleLeaks(v.src, "admin");
  assert(leaks.length === 0, `${v.name}: no SMC guard, SMC_NAV_LINKS or "smc" literal (found: ${leaks.join(", ") || "none"})`);
  assert(roleLeaks(`import { SMC_NAV_LINKS } from "@/lib/smc-cleaning";\n${v.src}`, "admin").length === 1, `negative: an ${v.name} page importing SMC_NAV_LINKS is flagged`);
  assert(roleLeaks(`import { getActiveSmcUser } from "@/lib/smc-guard";\n${v.src}`, "admin").length === 1, `negative: an ${v.name} page importing getActiveSmcUser is flagged`);
  assert(roleLeaks(`${v.src}\nconst r = "smc";`, "admin").length === 1, `negative: an ${v.name} page with an "smc" literal is flagged`);
}
assert(roleLeaks(TABS, "admin").length === 0, "PantryAdminTabs mentions nothing of the SMC role");

// d. One try around the single reader call.
for (const v of VIEWS) {
  assert(oneRead8(v.src, v), `${v.name}: the only reader call is ${v.reader} (got: ${readerCalls(v.src).join("; ") || "none"})`);
  assert(flagged(`${v.src}\nvoid listPantryBookingHistory(EMPTY, 1);`, (s) => oneRead8(s, v)), `negative: a second ${v.name} reader call is flagged`);
  assert(errorState8(v.src, v), `${v.name}: one try around the read; its catch logs "${v.log}" and renders H.loadErrorTitle and Try again to ${v.pathConst}`);
  assert(flagged(`${v.src}\nfunction x() { try { a(); } catch (e) {} }`, (s) => errorState8(s, v)), `negative: an ${v.name} page with a second try is flagged`);
  assert(flagged(sub(v.src, `console.error("${v.log}", err);`, ""), (s) => errorState8(s, v)), `negative: an ${v.name} catch without the log is flagged`);
  assert(flagged(sub(v.src, `<a href={${v.pathConst}} className="btn">{H.tryAgain}</a>`, '<a href={PANTRY_STAFF_HISTORY_PATHS.admin} className="btn">{H.tryAgain}</a>'), (s) => errorState8(s, v)), `negative: an ${v.name} Try again to another page is flagged`);
  assert(!redirectInTry(v.src), `${v.name}: no redirect( inside a try`);
}

// e. Query inputs only through the parsers.
assert(availInputsOk(AVAIL), "Availability: the page comes only from parsePageParam((await searchParams).page); no other searchParams, q. or sp. use");
assert(flagged(sub(AVAIL, "listPantryAvailabilityEvents(page)", "listPantryAvailabilityEvents(Number((await searchParams).page))"), availInputsOk), "negative: an availability page reading searchParams a second time is flagged");
assert(flagged(sub(AVAIL, "parsePageParam((await searchParams).page)", "{ page: Number(1), ignored: false }"), availInputsOk), "negative: an availability page without parsePageParam is flagged");
assert(auditInputsOk(AUDIT), "Audit: action only from parsePantryAuditAction(sp.action), page only from parsePageParam(sp.page); sp. is used nowhere else");
const auditRawAction = sub(AUDIT, "listPantryAudit({ action, page })", "listPantryAudit({ action: sp.action as string, page })");
assert(flagged(auditRawAction, auditInputsOk), "negative: listPantryAudit({ action: sp.action as string, page }) is flagged");
assert(flagged(auditRawAction, (s) => oneRead8(s, VIEWS[1])), "negative: a raw sp.action in the reader call breaks the one-read check");
assert(flagged(sub(AUDIT, "parsePantryAuditAction(sp.action)", "(sp.action as string)"), auditInputsOk), "negative: an audit page without parsePantryAuditAction is flagged");
assert(flagged(sub(AUDIT, "{r.target}", "{sp.page}"), auditInputsOk), "negative: an sp. value rendered in the audit page is flagged");
for (const v of VIEWS) {
  const bad = badHrefs8(v.src, v.hrefs);
  assert(hrefExprs(v.src).length >= 3 && bad.length === 0, `${v.name}: every href comes from its own path or href helper (bad: ${bad.join(", ") || "none"})`);
  assert(flagged(sub(v.src, `href={${v.pathConst}}`, 'href="/admin/pantry/x"'), (s) => badHrefs8(s, v.hrefs).length === 0), `negative: an ${v.name} literal href is flagged`);
  assert(flagged(sub(v.src, "pastEnd} <a href={", "pastEnd} <a href={`?page=${page}`} data-x={"), (s) => badHrefs8(s, v.hrefs).length === 0), `negative: an ${v.name} hand-built href is flagged`);
}

// f. Audit details as text only; availability cells.
assert(auditCellsOk(AUDIT), 'Audit: r.detail renders as a text child (or H.none), Target is .mono, no dangerouslySetInnerHTML');
assert(flagged(sub(AUDIT, '<td>{r.detail || <span className="muted">{H.none}</span>}</td>', "<td dangerouslySetInnerHTML={{ __html: r.detail }} />"), auditCellsOk), "negative: a dangerouslySetInnerHTML detail cell is flagged");
assert(flagged(sub(AUDIT, '<td className="mono">{r.target}</td>', "<td>{r.target}</td>"), auditCellsOk), "negative: a Target cell without .mono is flagged");
assert(!/dangerouslySetInnerHTML/.test(AVAIL), "Availability: no dangerouslySetInnerHTML");
assert(availCellsOk(AVAIL), "Availability: the change tag, the reason (or H.none) and who");
assert(flagged(sub(AVAIL, '{r.reason ?? <span className="muted">{H.none}</span>}', "{r.reason}"), availCellsOk), "negative: a reason cell without the None fallback is flagged");
assert(ignoredNoteOk(AVAIL), 'Availability: an ignored page shows a small .alert.alert-error role="status" naming page');
assert(flagged(sub(AVAIL, "{ignored && (", "{false && ("), ignoredNoteOk), "negative: an availability page without the ignored note is flagged");
assert(flagged(sub(AVAIL, 'alert-error small" role="status"', 'alert-error small" role="alert"'), ignoredNoteOk), 'negative: an ignored note with role="alert" is flagged');

// g. States.
for (const v of VIEWS) {
  assert(states8(v.src, v), `${v.name}: title, table under .table-wrap only when rows exist, past the end with a First page link, empty state, pager`);
  assert(flagged(sub(v.src, "{data.rows.length > 0 ? (", "{true ? ("), (s) => states8(s, v)), `negative: an ${v.name} table without the rows guard is flagged`);
  assert(flagged(sub(v.src, ") : pager.pastEnd ? (", ") : false ? ("), (s) => states8(s, v)), `negative: an ${v.name} page without the past-end branch is flagged`);
  assert(flagged(sub(v.src, "<PantryPager ", "<PantryPagerX "), (s) => states8(s, v)), `negative: an ${v.name} page without the pager is flagged`);
}
assert(auditFilterOk(AUDIT), 'Audit: the action filter is "All actions" plus PANTRY_AUDIT_ACTION_LIST as btn-sm links, btn-ink and aria-current="page" only on the current one');
assert(flagged(sub(AUDIT, 'aria-current={v === action ? "page" : undefined}', 'aria-current="page"'), auditFilterOk), "negative: aria-current on every filter link is flagged");
assert(flagged(sub(AUDIT, "href={pantryAuditHref(v)}", "href={`?action=${v}`}"), auditFilterOk), "negative: a hand-built filter link is flagged");
assert(flagged(sub(AUDIT, "{v ? PANTRY_AUDIT_LABELS[v] : H.allActions}", "{v}"), auditFilterOk), "negative: a filter link showing the raw action is flagged");

// h. The section tabs on the three admin sub-pages, and not on the status page.
const TAB_PAGES: [string, string, string][] = [
  ["Availability", AVAIL, "PANTRY_AVAILABILITY_PATH"],
  ["Audit", AUDIT, "PANTRY_AUDIT_PATH"],
  ["Admin history", ADMIN, "PANTRY_STAFF_HISTORY_PATHS.admin"],
];
for (const [name, src, want] of TAB_PAGES) {
  assert(tabsOk(src, want), `${name}: one <PantryAdminTabs current={${want}} />`);
  const wrong = want === "PANTRY_AUDIT_PATH" ? "PANTRY_AVAILABILITY_PATH" : "PANTRY_AUDIT_PATH";
  assert(flagged(sub(src, `current={${want}}`, `current={${wrong}}`), (s) => tabsOk(s, want)), `negative: ${name} tabs with current={${wrong}} are flagged`);
}
assert(flagged(sub(ADMIN, "<PantryAdminTabs current={PANTRY_STAFF_HISTORY_PATHS.admin} />", ""), (s) => tabsOk(s, "PANTRY_STAFF_HISTORY_PATHS.admin")), "negative: an admin history page without the tabs is flagged");
assert(!/\bPantryAdminTabs\b/.test(ADMIN_STATUS), "/admin/pantry itself carries no PantryAdminTabs (byte headroom; its Booking history link leads into the tabs)");
assert(tabsComponentOk(TABS), 'PantryAdminTabs: <nav aria-label="Pantry sections" className="row">, one plain <a> from PANTRY_ADMIN_TABS.map(, href={t.href}');
assert(flagged(sub(TABS, "<a\n", "<Link\n"), tabsComponentOk), "negative: a next/link tab is flagged");
assert(flagged(sub(TABS, "PANTRY_ADMIN_TABS.map(", '[{ href: "/admin/pantry", label: "Status" }].map('), tabsComponentOk), "negative: hard-coded tabs are flagged");
assert(tabsAriaOk(TABS), 'PantryAdminTabs: aria-current="page" and btn-ink only when t.href === current');
assert(flagged(sub(TABS, 'aria-current={t.href === current ? "page" : undefined}', 'aria-current="page"'), tabsAriaOk), 'negative: aria-current="page" on every tab is flagged');
assert(flagged(sub(TABS, '? "btn btn-sm btn-ink" : "btn btn-sm"', '? "btn btn-sm btn-ink" : "btn btn-sm btn-ink"'), tabsAriaOk), "negative: btn-ink on every tab is flagged");
const tabsBad = badHrefs8(TABS, [/^href:t\.href$/]);
assert(hrefExprs(TABS).length === 1 && tabsBad.length === 0, `PantryAdminTabs: the only href is t.href (bad: ${tabsBad.join(", ") || "none"})`);
assert(flagged(sub(TABS, "href={t.href}", 'href="/admin/pantry"'), (s) => hrefExprs(s).length === 1 && badHrefs8(s, [/^href:t\.href$/]).length === 0), "negative: a literal tab href is flagged");

// i. SMC pages never reach the admin-only views.
for (const [name, src] of [["SMC history", SMC], ["SMC status", SMC_STATUS]] as const) {
  const leaks = adminOnlyLeaks(src);
  assert(src.length > 0 && leaks.length === 0, `${name} page does not import PantryAdminTabs, PANTRY_AUDIT_PATH or PANTRY_AVAILABILITY_PATH (found: ${leaks.join(", ") || "none"})`);
  assert(adminOnlyLeaks(`import { PantryAdminTabs } from "@/components/pantry/PantryAdminTabs";\n${src}`).length === 1, `negative: an ${name} page importing PantryAdminTabs is flagged`);
  assert(adminOnlyLeaks(`import { PANTRY_AUDIT_PATH, PANTRY_AVAILABILITY_PATH } from "@/lib/pantry-history";\n${src}`).length === 2, `negative: an ${name} page importing the audit and availability paths is flagged`);
}

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
