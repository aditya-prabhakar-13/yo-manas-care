/**
 * Source-level tests for the admin bookings pages (Plan 5.6, REQ-55, NFR-11,
 * DESIGN.md): src/app/admin/cleaning/bookings/page.tsx (overview) and
 * src/app/admin/cleaning/bookings/[id]/page.tsx (detail).
 * Run: npx tsx tests/admin-cleaning-bookings-page.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every
 * matcher is also run on a negative sample that must be flagged, so no check
 * can pass vacuously.
 */
import { readFileSync } from "fs";
import path from "path";
import { BOOKING_FILTER_FIELDS } from "../src/lib/admin-cleaning";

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
const OVERVIEW_PATH = "src/app/admin/cleaning/bookings/page.tsx";
const DETAIL_PATH = "src/app/admin/cleaning/bookings/[id]/page.tsx";

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────

function startsWithUseClient(src: string): boolean {
  return /^["']use client["'];?/.test(src.trimStart());
}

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

function scriptTags(src: string): string[] {
  return src.match(/<script\b/g) ?? [];
}

function formTags(src: string): string[] {
  return src.match(/<form\b/g) ?? [];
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

function rollNumberRefs(src: string): string[] {
  return src.match(/rollNumber/g) ?? [];
}

/** Any phone reference: a `phone` field or the phone formatter. */
function phoneRefs(src: string): string[] {
  return src.match(/\bphone\b|formatPhone/gi) ?? [];
}

function inOrder(src: string, needles: string[]): boolean {
  const at = needles.map((n) => src.indexOf(n));
  return at.every((i) => i !== -1) && at.every((i, k) => k === 0 || at[k - 1] < i);
}

function countOf(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/**
 * Every opening JSX tag `<tag ...>` as text. Braces are tracked so a `>` inside
 * `{() => ...}` does not end the tag.
 */
function openingTags(src: string, tag: string): string[] {
  const out: string[] = [];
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
        out.push(src.slice(m.index, i + 1));
        break;
      }
    }
  }
  return out;
}

/**
 * The submitted field names of every <input> and <select>: a string literal
 * `name="x"` as is, `name={BOOKING_FILTER_FIELDS.k}` resolved through the
 * imported constant, anything else as "<dynamic>".
 */
function fieldNames(src: string): string[] {
  const tags = [...openingTags(src, "input"), ...openingTags(src, "select")];
  return tags.map((t) => {
    const lit = /\bname="([^"]*)"/.exec(t);
    if (lit) return lit[1];
    const ref = /\bname=\{BOOKING_FILTER_FIELDS\.(\w+)\}/.exec(t);
    if (ref && Object.prototype.hasOwnProperty.call(BOOKING_FILTER_FIELDS, ref[1])) {
      return BOOKING_FILTER_FIELDS[ref[1] as keyof typeof BOOKING_FILTER_FIELDS];
    }
    return /\bname=/.test(t) ? "<dynamic>" : "<unnamed>";
  });
}

const EXPECTED_FIELDS = Object.entries(BOOKING_FILTER_FIELDS)
  .filter(([k]) => k !== "page")
  .map(([, v]) => v)
  .sort();

function sameSet(a: string[], b: string[]): boolean {
  const x = [...a].sort();
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/**
 * Query reads that bypass parseBookingFilters: `await searchParams` outside
 * `parseBookingFilters(await searchParams)`, member access on searchParams,
 * or member access on a local `sp` / `query` copy.
 */
function directQueryReads(src: string): string[] {
  const out: string[] = [];
  const awaits = countOf(src, "await searchParams");
  const parsed = countOf(src, "parseBookingFilters(await searchParams)");
  if (awaits !== parsed) out.push(`await searchParams outside parseBookingFilters (${awaits - parsed})`);
  for (const m of src.matchAll(/\b(?:searchParams|sp|query)\s*(?:\.|\?\.|\[)\s*\w*/g)) out.push(m[0]);
  return out;
}

/** The pagination block (from `className="pagination"` to its `</nav>`), or "". */
function paginationBlock(src: string): string {
  const start = src.indexOf('className="pagination"');
  if (start === -1) return "";
  const end = src.indexOf("</nav>", start);
  return end === -1 ? "" : src.slice(start, end);
}

/** Every `href=` in the block that is not `href={adminBookingsHref(`. */
function strayPaginationHrefs(block: string): string[] {
  return Array.from(block.matchAll(/\bhref=(\{[^}]*\}?|"[^"]*")/g))
    .map((m) => m[1])
    .filter((h) => !h.startsWith("{adminBookingsHref("));
}

const ID_GUARD = /if\s*\(\s*id\s*===\s*null\s*\)\s*notFound\(\);/;
const DETAIL_GUARD = /if\s*\(\s*!b\s*\)\s*notFound\(\);/;

// ─────────────────────────────────────────────────────────────────────────────
// SOURCES
// ─────────────────────────────────────────────────────────────────────────────
const OVERVIEW_RAW = read(OVERVIEW_PATH);
const DETAIL_RAW = read(DETAIL_PATH);
const OVERVIEW = withoutImports(OVERVIEW_RAW);
const DETAIL = withoutImports(DETAIL_RAW);

const OVERVIEW_ORDER = ["getVerifiedAdminSession(", 'redirect("/admin/login")', "safeExpirySweep(", "listAdminBookings("];
const DETAIL_ORDER = ["getVerifiedAdminSession(", 'redirect("/admin/login")', "safeExpirySweep(", "getAdminBookingDetail("];

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
section("1. Both pages: server only, guard, sweep, tabs");
for (const [label, raw, body, order] of [
  ["overview", OVERVIEW_RAW, OVERVIEW, OVERVIEW_ORDER],
  ["detail", DETAIL_RAW, DETAIL, DETAIL_ORDER],
] as const) {
  assert(raw.length > 0, `${label}: file exists`);
  assert(isForceDynamic(raw), `${label}: force-dynamic`);
  assert(!hasUseClient(raw), `${label}: no "use client"`);
  assert(scriptTags(raw).length === 0, `${label}: no <script`);
  assert(inOrder(body, order), `${label}: ${order.join(" then ")}`);
  assert(raw.includes('<CleaningTabs current="/admin/cleaning/bookings" />'), `${label}: bookings tab is current`);
}
assert(isForceDynamic('export const dynamic = "force-dynamic";'), "negative check: force-dynamic matcher accepts the export");
assert(!isForceDynamic('export const dynamic = "auto";'), "negative: dynamic auto is flagged");
assert(startsWithUseClient('"use client";\nexport default 1;'), "negative: a leading use client is detected");
assert(hasUseClient('import x from "y";\n"use client";'), "negative: a late use client is detected");
assert(scriptTags("<div><script>alert(1)</script></div>").length === 1, "negative: <script is flagged");
const SWEEP_LATE = `const session = await getVerifiedAdminSession();
if (!session) { redirect("/admin/login"); }
const { rows } = await listAdminBookings(filters, now, page);
await safeExpirySweep(now);`;
assert(!inOrder(SWEEP_LATE, OVERVIEW_ORDER), "negative: a read before the sweep fails the order");
const DETAIL_LATE = `const session = await getVerifiedAdminSession();
if (!session) { redirect("/admin/login"); }
const b = await getAdminBookingDetail(id);
await safeExpirySweep(now);`;
assert(!inOrder(DETAIL_LATE, DETAIL_ORDER), "negative: a detail read before the sweep fails the order");
const NO_SWEEP = `const session = await getVerifiedAdminSession();
if (!session) { redirect("/admin/login"); }
const { rows } = await listAdminBookings(filters, now, page);`;
assert(!inOrder(NO_SWEEP, OVERVIEW_ORDER), "negative: a missing sweep fails the order");
assert(
  !inOrder(withoutImports('import { safeExpirySweep } from "@/lib/cleaning-db";\nlistAdminBookings();'), ["safeExpirySweep(", "listAdminBookings("]),
  "negative: an import line does not count as the sweep call"
);

section("2. Overview: filter form");
const forms = openingTags(OVERVIEW_RAW, "form");
assert(forms.length === 1, `overview has exactly one form (found ${forms.length})`);
assert(forms.length === 1 && /\bmethod="get"/.test(forms[0]), 'the form has method="get"');
assert(forms.length === 1 && /\baction=\{ADMIN_BOOKINGS_PATH\}/.test(forms[0]), "the form submits to ADMIN_BOOKINGS_PATH");
assert(!/\bmethod="get"/.test('<form method="post" action="/x">'), "negative: a post form is flagged");
const names = fieldNames(OVERVIEW_RAW);
assert(
  sameSet(names, EXPECTED_FIELDS),
  `input and select names are exactly ${EXPECTED_FIELDS.join(", ")} (found ${names.join(", ")})`
);
assert(openingTags(OVERVIEW_RAW, "select").length === 2, "two selects (cleaner and status)");
assert(
  !sameSet(fieldNames('<input name={BOOKING_FILTER_FIELDS.from} /><input name="page" /><select name={BOOKING_FILTER_FIELDS.status}>'), EXPECTED_FIELDS),
  "negative: a page input and missing fields are flagged"
);
assert(
  !sameSet(
    fieldNames(
      '<input name={BOOKING_FILTER_FIELDS.from} /><input name={BOOKING_FILTER_FIELDS.to} /><input name="roomKey" /><select name={BOOKING_FILTER_FIELDS.cleaner}><select name={BOOKING_FILTER_FIELDS.status}>'
    ),
    EXPECTED_FIELDS
  ),
  "negative: a renamed field is flagged"
);
assert(
  sameSet(
    fieldNames(
      '<input name={BOOKING_FILTER_FIELDS.from} /><input name="to" /><input name={BOOKING_FILTER_FIELDS.room} /><select name={BOOKING_FILTER_FIELDS.cleaner}><select name="status">'
    ),
    EXPECTED_FIELDS
  ),
  "negative check: literal and constant names resolve alike"
);
assert(/<button type="submit" className="btn btn-ink">\s*Apply filters\s*<\/button>/.test(OVERVIEW_RAW), "Apply filters submit button (btn-ink)");
assert(/Any cleaner/.test(OVERVIEW_RAW) && /\(inactive\)/.test(OVERVIEW_RAW), "cleaner select: Any cleaner and inactive marker");
assert(/Any status/.test(OVERVIEW_RAW) && /ADMIN_STATUS_FILTERS\.map\(/.test(OVERVIEW_RAW), "status select: Any status and every ADMIN_STATUS_FILTERS value");
assert(OVERVIEW_RAW.includes('"Delayed"'), "status select labels delayed as Delayed");
assert(/hasBookingFilters\(filters\)/.test(OVERVIEW) && OVERVIEW_RAW.includes("Clear filters"), "Clear filters shown only with filters");

section("3. Overview: parseBookingFilters is the only query reader");
assert(OVERVIEW.includes("parseBookingFilters(await searchParams)"), "parseBookingFilters(await searchParams)");
assert(
  directQueryReads(OVERVIEW).length === 0,
  `no direct searchParams reads (found: ${directQueryReads(OVERVIEW).join(", ") || "none"})`
);
assert(
  directQueryReads("const sp = await searchParams;\nconst { filters } = parseBookingFilters(sp);\nconst room = sp.room;").length >= 2,
  "negative: sp.room and a bare await searchParams are flagged"
);
assert(directQueryReads("const r = (await searchParams).room;").length >= 1, "negative: (await searchParams).room is flagged");
assert(directQueryReads('const r = searchParams["room"];').length >= 1, "negative: searchParams[...] is flagged");
assert(/listAdminBookings\(filters, now, page\)/.test(OVERVIEW), "listAdminBookings gets the parsed filters");

section("4. Overview: pagination, copy, rows");
const pag = paginationBlock(OVERVIEW_RAW);
assert(pag.length > 0, "pagination block present");
assert(/totalPages > 1 &&/.test(OVERVIEW_RAW), "pagination only when totalPages > 1");
assert(
  pag.includes("adminBookingsHref(filters, page - 1)") && pag.includes("adminBookingsHref(filters, page + 1)"),
  "Previous and Next use adminBookingsHref"
);
assert(strayPaginationHrefs(pag).length === 0, `no other pagination hrefs (found: ${strayPaginationHrefs(pag).join(", ") || "none"})`);
assert(
  strayPaginationHrefs('className="pagination"><Link href={`/admin/cleaning/bookings?page=${page + 1}`}>Next page</Link>').length === 1,
  "negative: a hand-built page href is flagged"
);
assert(pag.includes("Previous page") && pag.includes("Next page") && pag.includes('aria-disabled="true"'), "Previous page / Next page with disabled ends");
for (const copy of [
  "Apply filters",
  "Some filters were ignored",
  "No bookings match these filters.",
  "No bookings yet.",
  "All room cleaning bookings and their history.",
  "found. Page",
]) {
  assert(OVERVIEW_RAW.includes(copy), `copy: "${copy}"`);
}
/** "1 booking found", "N bookings found": singular for exactly one result. */
function foundCountOk(src: string): boolean {
  return src.includes('{total} {total === 1 ? "booking" : "bookings"} found. Page {page} of {totalPages}.');
}
assert(foundCountOk(OVERVIEW_RAW), 'found line says "1 booking found" for one result and "N bookings found" otherwise');
assert(
  !foundCountOk(OVERVIEW_RAW.replace('{total} {total === 1 ? "booking" : "bookings"} found.', "{total} bookings found.")),
  'negative: the old "{total} bookings found." literal is flagged'
);
assert(/alert alert-error" role="status"/.test(OVERVIEW_RAW) && /ignored\.join\(", "\)/.test(OVERVIEW_RAW), "ignored notice lists the field names");
assert(/adminStatusLabel\(r\.status, r\.slotStart, now\)/.test(OVERVIEW), "row status via adminStatusLabel (Delayed derived)");
assert(/tag tag-lime/.test(OVERVIEW_RAW) && /tag tag-error/.test(OVERVIEW_RAW), "status tags: lime for completed, error for ended badly");
assert(OVERVIEW_RAW.includes("Started by") && OVERVIEW_RAW.includes("Done by"), "cleaner column: Started by and Done by");
assert(/r\.denyReason \?\? r\.smcNote/.test(OVERVIEW), "reason column: denyReason, else smcNote");
assert(/href=\{`\$\{ADMIN_BOOKINGS_PATH\}\/\$\{r\.id\}`\}/.test(OVERVIEW_RAW) && OVERVIEW_RAW.includes("Details"), "Details link per row");

section("5. Detail: id parse, 404s, events, read-only");
assert(/parseRequestId\(\(await params\)\.id\)/.test(DETAIL), "id via parseRequestId");
assert(ID_GUARD.test(DETAIL), "notFound() for a null id");
assert(DETAIL_GUARD.test(DETAIL), "notFound() for a null detail");
assert(countOf(DETAIL, "notFound()") === 2, `notFound() reached twice (found ${countOf(DETAIL, "notFound()")})`);
assert(
  inOrder(DETAIL, ["parseRequestId(", "notFound()", "getAdminBookingDetail("]) &&
    DETAIL.lastIndexOf("notFound()") > DETAIL.indexOf("getAdminBookingDetail("),
  "the id is checked before the read, the detail after it"
);
const NO_DETAIL_GUARD = "const id = parseRequestId((await params).id);\nif (id === null) notFound();\nconst b = await getAdminBookingDetail(id);";
assert(!DETAIL_GUARD.test(NO_DETAIL_GUARD) && countOf(NO_DETAIL_GUARD, "notFound()") === 1, "negative: a missing detail guard is flagged");
assert(!ID_GUARD.test("const id = Number((await params).id);\nconst b = await getAdminBookingDetail(id);"), "negative: a missing id guard is flagged");
assert(/eventChangeLabel\(e\.fromStatus, e\.toStatus\)/.test(DETAIL), "change via eventChangeLabel");
assert(/eventActorLabel\(e\.actorType, e\.actorName\)/.test(DETAIL), "actor via eventActorLabel");
assert(DETAIL.includes("e.ipAddress") && DETAIL.includes("e.userAgent") && /className="mono">\{e\.ipAddress\}/.test(DETAIL), "client column: IP (mono) and user agent");
assert(formTags(DETAIL_RAW).length === 0, "detail has no <form");
assert(formTags('<form action={x}><button type="submit">x</button></form>').length === 1, "negative: a <form is flagged");
for (const copy of ["Back to bookings", "Status history", "No status events recorded.", "Booking phone", "Approved by", "Expires at", "Denial reason", "SMC note"]) {
  assert(DETAIL_RAW.includes(copy), `copy: "${copy}"`);
}
assert(/`Boarder \$\{b\.approvedByStudentName\}`/.test(DETAIL) && /`SMC \$\{b\.approvedBySmcRoll\}`/.test(DETAIL), "approver: Boarder <name> or SMC <roll>");
assert(/\.filter\(\(f\) => f\.value !== null\)/.test(DETAIL), "rows with a null value are left out");

section("6. Both files: privacy and design rules");
for (const [label, raw] of [
  ["overview", OVERVIEW_RAW],
  ["detail", DETAIL_RAW],
] as const) {
  assert(rollNumberRefs(raw).length === 0, `${label}: no rollNumber`);
  assert(countPrimary(raw) === 0, `${label}: no btn-primary`);
  assert(untypedButtons(raw).length === 0, `${label}: every <button is typed`);
  assert(dashes(raw).length === 0, `${label}: no em or en dash`);
  assert(literalColours(raw).length === 0, `${label}: no literal colours`);
  assert(!importsCleaningCss(raw), `${label}: no cleaning.css import`);
  assert(actionImports(raw).length === 0, `${label}: no @/actions/ import`);
}
assert(phoneRefs(OVERVIEW_RAW).length === 0, "overview never renders a phone");
assert(phoneRefs("<td>{r.phone}</td>").length === 1, "negative: {r.phone} in the overview is flagged");
assert(phoneRefs('import { formatPhone } from "@/lib/cleaning-boarder";').length === 1, "negative: formatPhone in the overview is flagged");
assert(rollNumberRefs("<td>{b.rollNumber}</td>").length === 1, "negative: rollNumber is flagged");
assert(rollNumberRefs("{b.approvedBySmcRoll}").length === 0, "negative check: approvedBySmcRoll is allowed");
assert(countPrimary('<button type="submit" className="btn btn-primary">') === 1, "negative: btn-primary is flagged");
assert(untypedButtons('<button className="btn">x</button>').length === 1, "negative: an untyped button is flagged");
assert(dashes("a — b – c").length === 2, "negative: em and en dashes are flagged");
assert(literalColours('style={{ color: "#fff", background: "rgba(0,0,0,1)" }}').length === 2, "negative: hex and rgba are flagged");
assert(importsCleaningCss('import "../../../cleaning.css";'), "negative: a cleaning.css import is flagged");
assert(actionImports('import { x } from "@/actions/cleaning-schedule";').length === 1, "negative: an @/actions/ import is flagged");

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
