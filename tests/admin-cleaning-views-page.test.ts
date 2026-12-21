/**
 * Source-level tests for the read-only admin cleaning views (Plan 5.7,
 * REQ-55, NFR-11, DESIGN.md):
 *   src/app/admin/cleaning/approvals/page.tsx (pending approvals),
 *   src/app/admin/cleaning/slots/page.tsx (slot availability),
 *   src/app/admin/cleaning/audit/page.tsx (cleaning audit log).
 * Run: npx tsx tests/admin-cleaning-views-page.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every
 * matcher is also run on a negative sample that must be flagged, so no check
 * can pass vacuously.
 */
import { readFileSync } from "fs";
import path from "path";
import { adminAuditHref, parseAuditActionFilter } from "../src/lib/admin-cleaning";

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
const APPROVALS_PATH = "src/app/admin/cleaning/approvals/page.tsx";
const SLOTS_PATH = "src/app/admin/cleaning/slots/page.tsx";
const AUDIT_PATH = "src/app/admin/cleaning/audit/page.tsx";

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────

function hasUseClient(src: string): boolean {
  return /["']use client["']/.test(src);
}

/** Source with every import statement removed, so call-order checks see only code. */
function withoutImports(src: string): string {
  return src.replace(/^\s*import\b[^;]*;/gm, "");
}

/** Every module spec: `from "x"`, side-effect `import "x"` and `import("x")`. */
function importSpecs(src: string): string[] {
  return Array.from(src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)).map((m) => m[1]);
}

function actionImports(src: string): string[] {
  return importSpecs(src).filter((s) => s.startsWith("@/actions/"));
}

function importsCleaningCss(src: string): boolean {
  return importSpecs(src).some((s) => /cleaning\.css$/.test(s));
}

function isForceDynamic(src: string): boolean {
  return /export const dynamic = ["']force-dynamic["']/.test(src);
}

function tagsOf(src: string, tag: string): string[] {
  return src.match(new RegExp(`<${tag}\\b`, "g")) ?? [];
}

/** Every <form in src opens with method="get" and carries no server action. */
function getFormsOnly(src: string): boolean {
  const forms = Array.from(src.matchAll(/<form\b[^>]*>/g)).map((m) => m[0]);
  return forms.every((f) => /\bmethod="get"/.test(f) && !/action=\{[a-z]\w*Action\b/.test(f));
}

function rawHtml(src: string): string[] {
  return src.match(/dangerouslySetInnerHTML/g) ?? [];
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

function rollNumberRefs(src: string): string[] {
  return src.match(/rollNumber/g) ?? [];
}

function telLinks(src: string): string[] {
  return src.match(/\btel:/g) ?? [];
}

/** Any phone reference: a `phone` field or the phone formatter. */
function phoneRefs(src: string): string[] {
  return src.match(/\bphone\b|formatPhone/gi) ?? [];
}

function occupantRefs(src: string): string[] {
  return src.match(/occupants/gi) ?? [];
}

/** SMC write actions that must never appear on the admin view. */
function smcWriteActions(src: string): string[] {
  return src.match(/\bmarkCleanedAction\b|\bcancelCleaningBySmcAction\b/g) ?? [];
}

function inOrder(src: string, needles: string[]): boolean {
  const at = needles.map((n) => src.indexOf(n));
  return at.every((i) => i !== -1) && at.every((i, k) => k === 0 || at[k - 1] < i);
}

/**
 * The guard comes first: the first `await` calls getVerifiedAdminSession(,
 * and redirect("/admin/login") follows before the next `await`.
 */
function guardFirst(src: string): boolean {
  const body = withoutImports(src);
  const awaits = Array.from(body.matchAll(/\bawait\s+/g)).map((m) => m.index ?? 0);
  if (awaits.length === 0) return false;
  const first = awaits[0];
  if (!body.slice(first).replace(/^await\s+/, "").startsWith("getVerifiedAdminSession(")) return false;
  const nextAwait = awaits.length > 1 ? awaits[1] : body.length;
  const redirectAt = body.indexOf('redirect("/admin/login")', first);
  return redirectAt !== -1 && redirectAt < nextAwait;
}

/**
 * The day passed to getDaySlotStates is a local whose declaration accepts the
 * requested value only through `dates.includes(x) ? x : dates[0]`.
 */
function slotDateGuarded(src: string): boolean {
  const call = /getDaySlotStates\(\s*([A-Za-z_$][\w$]*)\s*\)/.exec(src);
  if (!call) return false;
  const decl = new RegExp(`const\\s+${call[1]}\\s*=([^;]*);`).exec(src);
  if (!decl) return false;
  return /\bdates\.includes\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\?\s*\1\s*:\s*dates\[0\]/.test(decl[1]);
}

/** The pagination block (from `className="pagination"` to its `</nav>`), or "". */
function paginationBlock(src: string): string {
  const start = src.indexOf('className="pagination"');
  if (start === -1) return "";
  const end = src.indexOf("</nav>", start);
  return end === -1 ? "" : src.slice(start, end);
}

/** Every `href=` in the block that is not `href={adminAuditHref(`. */
function strayPaginationHrefs(block: string): string[] {
  return Array.from(block.matchAll(/\bhref=(\{[^}]*\}?|"[^"]*")/g))
    .map((m) => m[1])
    .filter((h) => !h.startsWith("{adminAuditHref("));
}

// ─────────────────────────────────────────────────────────────────────────────
// SOURCES
// ─────────────────────────────────────────────────────────────────────────────
const APPROVALS_RAW = read(APPROVALS_PATH);
const SLOTS_RAW = read(SLOTS_PATH);
const AUDIT_RAW = read(AUDIT_PATH);
const APPROVALS = withoutImports(APPROVALS_RAW);
const SLOTS = withoutImports(SLOTS_RAW);
const AUDIT = withoutImports(AUDIT_RAW);

const PAGES = [
  ["approvals", APPROVALS_RAW, "/admin/cleaning/approvals"],
  ["slots", SLOTS_RAW, "/admin/cleaning/slots"],
  ["audit", AUDIT_RAW, "/admin/cleaning/audit"],
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
section("1. All three pages: server only, guard first, tabs, read only");
for (const [label, raw, own] of PAGES) {
  assert(raw.length > 0, `${label}: file exists`);
  assert(isForceDynamic(raw), `${label}: force-dynamic`);
  assert(guardFirst(raw), `${label}: first await is getVerifiedAdminSession(, then redirect("/admin/login")`);
  assert(raw.includes(`<CleaningTabs current="${own}" />`), `${label}: tab ${own} is current`);
  if (label === "audit") {
    // The audit page has one GET filter form (a read, never a mutation).
    assert(tagsOf(raw, "form").length === 1 && getFormsOnly(raw), `${label}: only one <form, and it is method="get"`);
    assert(tagsOf(raw, "button").length === 1 && raw.includes('<button type="submit"'), `${label}: only the filter's submit <button`);
  } else {
    assert(tagsOf(raw, "form").length === 0, `${label}: no <form`);
    assert(tagsOf(raw, "button").length === 0, `${label}: no <button`);
  }
  assert(!hasUseClient(raw), `${label}: no "use client"`);
  assert(tagsOf(raw, "script").length === 0, `${label}: no <script`);
  assert(rawHtml(raw).length === 0, `${label}: no dangerouslySetInnerHTML`);
  assert(actionImports(raw).length === 0, `${label}: no @/actions/ import`);
}
assert(isForceDynamic('export const dynamic = "force-dynamic";'), "negative check: force-dynamic matcher accepts the export");
assert(!isForceDynamic('export const dynamic = "auto";'), "negative: dynamic auto is flagged");
assert(
  guardFirst('const session = await getVerifiedAdminSession();\nif (!session) {\n  redirect("/admin/login");\n}\nawait safeExpirySweep(now);'),
  "negative check: guard matcher accepts guard then redirect"
);
assert(
  !guardFirst('await safeExpirySweep(now);\nconst session = await getVerifiedAdminSession();\nif (!session) redirect("/admin/login");'),
  "negative: a read before the guard is flagged"
);
assert(
  !guardFirst('const session = await getVerifiedAdminSession();\nconst items = await listPendingApprovals();\nif (!session) redirect("/admin/login");'),
  "negative: a read between the guard and the redirect is flagged"
);
assert(!guardFirst("const session = await getVerifiedAdminSession();\nconst items = await listPendingApprovals();"), "negative: a missing redirect is flagged");
assert(
  !guardFirst('import { getVerifiedAdminSession } from "@/lib/admin-guard";\nawait listPendingApprovals();'),
  "negative: an import line does not count as the guard"
);
assert(tagsOf('<form action={x}><input /></form>', "form").length === 1, "negative: a <form is flagged");
assert(!getFormsOnly('<form action={saveScheduleAction}>'), "negative: a POST form with a server action is flagged");
assert(!getFormsOnly('<form method="get" action={deleteAction}>'), "negative: a server action on a GET form is flagged");
assert(getFormsOnly('<form method="get" action={ADMIN_AUDIT_PATH} className="row">'), "negative check: a plain GET form passes");
assert(tagsOf('<button type="button">x</button>', "button").length === 1, "negative: a <button is flagged");
assert(hasUseClient('"use client";\nexport default 1;'), "negative: use client is detected");
assert(tagsOf("<div><script>alert(1)</script></div>", "script").length === 1, "negative: <script is flagged");
assert(rawHtml("<div dangerouslySetInnerHTML={{ __html: d }} />").length === 1, "negative: dangerouslySetInnerHTML is flagged");
assert(actionImports('import { markCleanedAction } from "@/actions/smc-cleaning";').length === 1, "negative: an @/actions/ import is flagged");

section("2. All three pages: privacy and design rules");
for (const [label, raw] of PAGES) {
  assert(countPrimary(raw) === 0, `${label}: no btn-primary`);
  assert(dashes(raw).length === 0, `${label}: no em or en dash`);
  assert(literalColours(raw).length === 0, `${label}: no literal colours`);
  assert(!importsCleaningCss(raw), `${label}: no cleaning.css import`);
  assert(rollNumberRefs(raw).length === 0, `${label}: no rollNumber`);
}
assert(countPrimary('<a className="btn btn-primary">') === 1, "negative: btn-primary is flagged");
assert(dashes("a — b – c").length === 2, "negative: em and en dashes are flagged");
assert(literalColours('style={{ color: "#fff", background: "rgba(0,0,0,1)" }}').length === 2, "negative: hex and rgba are flagged");
assert(importsCleaningCss('import "../../../cleaning.css";'), "negative: a cleaning.css import is flagged");
assert(rollNumberRefs("<td>{s.rollNumber}</td>").length === 1, "negative: rollNumber is flagged");

section("3. Approvals: sweep, queue, no actions, no call links");
assert(inOrder(APPROVALS, ["safeExpirySweep(", "listPendingApprovals("]), "safeExpirySweep( before listPendingApprovals(");
assert(
  !inOrder("const items = await listPendingApprovals();\nawait safeExpirySweep(now);", ["safeExpirySweep(", "listPendingApprovals("]),
  "negative: a read before the sweep fails the order"
);
assert(
  !inOrder(withoutImports('import { safeExpirySweep } from "@/lib/cleaning-db";\nconst items = await listPendingApprovals();'), ["safeExpirySweep(", "listPendingApprovals("]),
  "negative: a missing sweep (import only) fails the order"
);
assert(smcWriteActions(APPROVALS_RAW).length === 0, "no markCleanedAction and no cancelCleaningBySmcAction");
assert(
  smcWriteActions('import { markCleanedAction } from "@/actions/smc-cleaning";\n<form action={markCleanedAction}>').length === 2,
  "negative: a sample importing markCleanedAction is flagged"
);
assert(smcWriteActions("<form action={cancelCleaningBySmcAction}>").length === 1, "negative: cancelCleaningBySmcAction is flagged");
assert(telLinks(APPROVALS_RAW).length === 0, "no tel: links");
assert(telLinks('<a href={`tel:${p}`}>Call</a>').length === 1, "negative: a tel: link is flagged");
for (const copy of [
  "read only",
  "No cleanings are waiting for approval.",
  "SMC resolves these on their cleaning page.",
  "no saved number",
  "Booked by",
  "Occupants",
  "Started by",
  "Marked done by",
  "Booking history",
]) {
  assert(APPROVALS_RAW.includes(copy), `approvals copy: "${copy}"`);
}
assert(/waitLabel\(item\.doneAt, now\)/.test(APPROVALS), "wait tag via waitLabel(item.doneAt, now)");
assert(/formatPhone\(/.test(APPROVALS), "phones shown through formatPhone");

section("4. Slots: call order, horizon-only date, no contacts");
const SLOTS_ORDER = ["safeExpirySweep(", "getCleaningSchedule(", "horizonDates(", "getDaySlotStates(", "slotOverview("];
assert(inOrder(SLOTS, SLOTS_ORDER), `slots: ${SLOTS_ORDER.join(" then ")}`);
assert(
  !inOrder("await getCleaningSchedule();\nawait safeExpirySweep(now);\nhorizonDates();\ngetDaySlotStates(date);\nslotOverview({});", SLOTS_ORDER),
  "negative: a schedule read before the sweep fails the order"
);
assert(SLOTS.includes("dates.includes("), "the date param is checked with dates.includes(");
assert(slotDateGuarded(SLOTS), "getDaySlotStates gets a date accepted only via membership in dates");
assert(
  slotDateGuarded("const date = requested !== null && dates.includes(requested) ? requested : dates[0];\nawait getDaySlotStates(date);"),
  "negative check: the membership guard is accepted"
);
assert(!slotDateGuarded("const states = await getDaySlotStates(sp.date as string);"), "negative: sp.date passed straight to getDaySlotStates is flagged");
assert(
  !slotDateGuarded('const date = typeof sp.date === "string" ? sp.date : dates[0];\nawait getDaySlotStates(date);'),
  "negative: a date taken from sp.date without the membership check is flagged"
);
assert(
  !slotDateGuarded("const date = dates.includes(requested) ? sp.date : dates[0];\nawait getDaySlotStates(date);"),
  "negative: a membership check on one value but passing another is flagged"
);
for (const copy of [
  "Outside the current schedule",
  "Not a working day.",
  "No slots on this day.",
  "Slot availability for the booking horizon. Cleaners close and reopen slots in their app. This view is read only.",
  '"Free"',
  "Booked",
  "Disabled",
  "Past",
]) {
  assert(SLOTS_RAW.includes(copy.replace(/^"|"$/g, "")), `slots copy: ${copy}`);
}
assert(/className="stats"/.test(SLOTS_RAW) && (SLOTS_RAW.match(/className="stat"/g) ?? []).length === 4, "four stats in dl.stats");
assert(/counts\.free/.test(SLOTS) && /counts\.booked/.test(SLOTS) && /counts\.disabled/.test(SLOTS) && /counts\.past/.test(SLOTS), "counts of free, booked, disabled and past");
assert(/cell\.outsideSchedule &&/.test(SLOTS), "outsideSchedule marks a cell");
assert(/adminStatusLabel\(/.test(SLOTS), "booked status via adminStatusLabel");
assert(/formatIstDayLabel\(d, today\)/.test(SLOTS) && /aria-current=\{isCurrent \? "page" : undefined\}/.test(SLOTS), "day switcher labels and aria-current");
assert(phoneRefs(SLOTS_RAW).length === 0, "slots: no phone");
assert(occupantRefs(SLOTS_RAW).length === 0, "slots: no occupants");
assert(phoneRefs("<td>{c.phone}</td>").length === 1, "negative: {c.phone} is flagged");
assert(phoneRefs('import { formatPhone } from "@/lib/cleaning-boarder";').length === 1, "negative: formatPhone is flagged");
assert(occupantRefs("{item.occupants.map((o) => o.name)}").length === 1, "negative: occupants is flagged");

section("5. Audit: parsed filter, filter links, pagination");
assert(/const action = parseAuditActionFilter\(/.test(AUDIT), "action comes from parseAuditActionFilter(");
assert(/listCleaningAudit\(\{ action, page \}\)/.test(AUDIT), "listCleaningAudit({ action, page })");
assert(inOrder(AUDIT, ["parseAuditActionFilter(", "listCleaningAudit("]), "the filter is parsed before the read");
assert(
  !/const action = parseAuditActionFilter\(/.test("const action = sp.action as string;\nawait listCleaningAudit({ action, page });"),
  "negative: an unparsed action is flagged"
);
assert(/CLEANING_AUDIT_ACTIONS\.map\(/.test(AUDIT), "filter options iterate CLEANING_AUDIT_ACTIONS");
assert(!/CLEANING_AUDIT_ACTIONS\.map\(/.test('["create_cleaner"].map((a) => <option value={a}>)'), "negative: a hand-written action list is flagged");
assert(AUDIT_RAW.includes('label: "All actions"') && /<option key=\{f\.value \?\? "all"\} value=\{f\.value \?\? ""\}>/.test(AUDIT), 'filter options: "All actions" is the empty value, then one option per action');
assert(/<form method="get" action=\{ADMIN_AUDIT_PATH\}/.test(AUDIT), "the filter form GETs the audit path");
assert(/<select[\s\S]*?name="action"[\s\S]*?defaultValue=\{action \?\? ""\}/.test(AUDIT), 'the select is named "action" (adminAuditHref\'s key) and shows the parsed filter');
assert(adminAuditHref("create_cleaner").includes("action=create_cleaner"), "adminAuditHref uses the same action key as the form");
assert(parseAuditActionFilter("") === null, 'the "All actions" option (empty value) parses to no filter');
assert(/action !== null && \([\s\S]*?adminAuditHref\(null\)/.test(AUDIT), "Clear links to adminAuditHref(null), shown only when filtered");
assert(/CLEANING_AUDIT_LABELS\[/.test(AUDIT), "action label from CLEANING_AUDIT_LABELS");
assert(/className="mono small">\{r\.action\}/.test(AUDIT), "raw action in span.mono.small");
assert(/className="small muted"[^>]*>\s*\{r\.details/.test(AUDIT), "details as stored text in span.small.muted");
const pag = paginationBlock(AUDIT_RAW);
assert(pag.length > 0, "pagination block present");
assert(
  pag.includes("adminAuditHref(action, page - 1)") && pag.includes("adminAuditHref(action, page + 1)"),
  "Previous and Next use adminAuditHref("
);
assert(strayPaginationHrefs(pag).length === 0, `no other pagination hrefs (found: ${strayPaginationHrefs(pag).join(", ") || "none"})`);
assert(
  strayPaginationHrefs('className="pagination"><Link href={`/admin/cleaning/audit?page=${page + 1}`}>Next page</Link>').length === 1,
  "negative: a hand-built page href is flagged"
);
assert(/ADMIN_BOOKINGS_PATH/.test(AUDIT) && AUDIT_RAW.includes('"cleaning_request"'), "cleaning_request targets link to the booking history");
for (const copy of [
  "No cleaning audit entries yet.",
  "Changes to cleaner accounts, SMC decisions on cleanings and schedule changes.",
  "Time (IST)",
  "Previous page",
  "Next page",
]) {
  assert(AUDIT_RAW.includes(copy), `audit copy: "${copy}"`);
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
