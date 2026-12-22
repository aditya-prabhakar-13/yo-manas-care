/**
 * Source-level tests for the boarder /pantry segment (SPEC v4.0 Boarder Rules,
 * States, Non-Functional; ADR-v4-02; DESIGN.md).
 * Run: npx tsx tests/pantry-boarder-pages.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every check
 * is a named matcher run on the real source AND on a negative sample that
 * must be flagged, so no check can pass vacuously.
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

const SEG_DIR = "src/app/pantry";
const SEG_LIST = existsSync(path.join(ROOT, SEG_DIR)) ? readdirSync(path.join(ROOT, SEG_DIR)).sort() : [];
const TSX_FILES = SEG_LIST.filter((f) => f.endsWith(".tsx")).map((f) => `${SEG_DIR}/${f}`);
const SRC: Record<string, string> = Object.fromEntries(TSX_FILES.map((f) => [f, stripComments(read(f))]));
const PAGE = SRC[`${SEG_DIR}/page.tsx`] ?? "";
const STATE = SRC[`${SEG_DIR}/PantryState.tsx`] ?? "";
const DIALOG = SRC[`${SEG_DIR}/ConfirmDialog.tsx`] ?? "";
const HISTORY = SRC[`${SEG_DIR}/PantryHistory.tsx`] ?? "";
const NOTICES = SRC[`${SEG_DIR}/PantryNotices.tsx`] ?? "";
const LAYOUT = SRC[`${SEG_DIR}/layout.tsx`] ?? "";
const CSS = read(`${SEG_DIR}/pantry.css`);
const SEGMENT = TSX_FILES.map((f) => SRC[f]).join("\n");

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
const EXPECTED_FILES = [
  "ConfirmDialog.tsx",
  "PantryHistory.tsx",
  "PantryNotices.tsx",
  "PantryState.tsx",
  "layout.tsx",
  "page.tsx",
  "pantry.css",
];

function segmentFilesOk(files: string[]): boolean {
  return JSON.stringify([...files].sort()) === JSON.stringify([...EXPECTED_FILES].sort());
}

function forceDynamic(src: string): boolean {
  return /export const dynamic = "force-dynamic";/.test(src);
}

/** The callee of the first `await` must be the boarder guard, followed by the login redirect. */
function sessionFirstOk(src: string): boolean {
  const first = /\bawait\s+([\w.]+)(\s*\()?/.exec(src);
  return (
    first !== null &&
    first[1] === "getVerifiedBoarderSession" &&
    first[2] !== undefined &&
    /getVerifiedBoarderSession\(\);\s*if \(!session\) redirect\("\/login"\)/.test(src)
  );
}

const SCOPED_READS = [
  "pantryStudentIsActive(session.studentId)",
  "listOwnPantryBookings(session.studentId)",
  "getOwnPantryBooking(session.studentId,",
  "listPantryNotices(session.studentId,",
];
function missingStrings(src: string, wanted: string[]): string[] {
  return wanted.filter((s) => !src.includes(s));
}

/** Session snapshot fields the segment must never read (the card uses server snapshots). */
function sessionSnapshotReads(src: string): string[] {
  return src.match(/session\.(?:blockRoom|name|rollNumber)\b/g) ?? [];
}

/** Bodies of every `try {` block. */
function tryBodies(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\btry\s*\{/g)) {
    out.push(balanced(src, (m.index ?? 0) + m[0].length - 1) ?? "");
  }
  return out;
}

function redirectInTry(src: string): boolean {
  return tryBodies(src).some((b) => /\bredirect\(/.test(b));
}

/** Exactly one try with a catch whose body renders the error state and a Try again link. */
function errorStateOk(src: string): boolean {
  if (tryBodies(src).length !== 1) return false;
  const m = /\bcatch\s*\([^)]*\)\s*\{/.exec(src);
  if (!m) return false;
  const body = balanced(src, m.index + m[0].length - 1) ?? "";
  return (
    body.includes("PANTRY_COPY.loadErrorTitle") &&
    /<a href="\/pantry" className="btn">\s*\{PANTRY_COPY\.tryAgain\}/.test(body) &&
    body.includes('console.error("[pantry] page load failed:", err)')
  );
}

function liveRefreshOk(src: string): boolean {
  return (
    (src.match(/<CleanerLiveRefresh \/>/g) ?? []).length === 1 &&
    /import \{ CleanerLiveRefresh \} from "@\/components\/cleaner\/CleanerLiveRefresh";/.test(src)
  );
}

function count(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/** `needle` appears exactly once in the segment, and only in `owner`. */
function onlyOnceIn(files: Record<string, string>, needle: string, owner: string): boolean {
  const total = Object.values(files).reduce((n, s) => n + count(s, needle), 0);
  return total === 1 && count(files[owner] ?? "", needle) === 1;
}

/** The innermost `{ ... }` JSX expression that encloses `at`. */
function enclosingExpr(src: string, at: number): string {
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    if (src[i] === "}") depth++;
    else if (src[i] === "{") {
      if (depth === 0) return balanced(src, i) ?? "";
      depth--;
    }
  }
  return "";
}

/** Every `needle` sits inside an expression containing all `conds` (and there is at least one). */
function guardedBy(src: string, needle: string, conds: string[]): boolean {
  const hits: number[] = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) hits.push(i);
  return hits.length > 0 && hits.every((h) => conds.every((c) => enclosingExpr(src, h).includes(c)));
}

const DIALOG_MARKUP = ['className="scrim"', 'className="dialog card"', 'role="dialog"', 'aria-modal="true"'];

/** The full text of `function name(...) {...}`: parameters and body. */
function fnText(src: string, name: string): string {
  const m = new RegExp(`function ${name}\\(`).exec(src);
  if (!m) return "";
  const paramsOpen = m.index + m[0].length - 1;
  const params = balanced(src, paramsOpen) ?? "";
  const bodyOpen = src.indexOf("{", paramsOpen + params.length + 2);
  if (bodyOpen === -1) return "";
  return `${params}\n${balanced(src, bodyOpen) ?? ""}`;
}

/** Identity identifiers in a function (ADR-v4-02). */
function identityRefs(fn: string): string[] {
  return fn.match(/\b(?:name|rollNumber|blockRoom|ref|studentId)\b/g) ?? [];
}

/** Names of every hidden input, and every input whose name mentions studentId. */
function hiddenInputNames(src: string): string[] {
  return Array.from(src.matchAll(/<input\b[^>]*>/g))
    .map((m) => m[0])
    .filter((tag) => /type="hidden"/.test(tag))
    .map((tag) => /name=(\{[^}]*\}|"[^"]*")/.exec(tag)?.[1] ?? "?");
}
function studentIdInputs(src: string): string[] {
  return Array.from(src.matchAll(/<input\b[^>]*>/g))
    .map((m) => m[0])
    .filter((tag) => /name=[^>]*studentId/i.test(tag));
}

function hasClientBehaviour(src: string): boolean {
  return /\bonClick\b|<script\b/.test(src);
}

function hasUseClient(src: string): boolean {
  return /^\s*["']use client["'];?/m.test(src);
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

/** Every inline style value is a token string ("var(--...)") with no px. */
function badStyles(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/style=\{\{([^}]*)\}\}/g)) {
    const values = Array.from(m[1].matchAll(/:\s*("[^"]*"|'[^']*'|[^,]+)/g)).map((v) => v[1].trim());
    if (values.length === 0 || values.some((v) => !/^["']var\(--[^"']*\)["']$/.test(v) || /px/.test(v))) out.push(m[0]);
  }
  return out;
}

/** Text of every <button> and .btn link that is written in capitals. */
function allCapsButtons(src: string): string[] {
  const texts = [
    ...Array.from(src.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)).map((m) => m[1]),
    ...Array.from(src.matchAll(/<a\b[^>]*className="btn[^"]*"[^>]*>([\s\S]*?)<\/a>/g)).map((m) => m[1]),
  ].map((t) => t.replace(/<[^>]*>|\{[^}]*\}/g, "").trim());
  return texts.filter((t) => /[A-Z]{2}/.test(t) && t === t.toUpperCase());
}

/** `src` with `from` replaced once by `to`, or null when the anchor is missing (a failed assert). */
function sub(src: string | null, from: string | RegExp, to: string): string | null {
  if (src === null) return null;
  const hit = typeof from === "string" ? src.includes(from) : from.test(src);
  return hit ? src.replace(from, to) : null;
}

/** Index just past the catch block of the page's single try, or -1. */
function catchEnd(src: string): number {
  const m = /\bcatch\s*\([^)]*\)\s*\{/.exec(src);
  if (!m) return -1;
  const open = m.index + m[0].length - 1;
  const body = balanced(src, open);
  return body === null ? -1 : open + body.length + 2;
}

/** A negative sample is flagged: it was built (anchor found) and the matcher rejects it. */
function flagged(sample: string | null, ok: (s: string) => boolean): boolean {
  return sample !== null && !ok(sample);
}

const MARK_CALL = "markPantryNotificationsRead(";

/**
 * Exactly one mark-read call: scoped to the session student, bounded by `upTo`
 * from noticeMarkReadUpTo(notices), guarded by `upTo !== null`, chained with
 * `.catch(`, and placed after the catch block (never inside a try, never
 * before the reads).
 */
function markReadOk(src: string | null): boolean {
  if (src === null || count(src, MARK_CALL) !== 1) return false;
  const at = src.indexOf(MARK_CALL);
  const open = at + MARK_CALL.length - 1;
  const arg = balanced(src, open);
  if (arg === null) return false;
  const after = src.slice(open + arg.length + 2);
  const upToDecl = src.indexOf("const upTo = noticeMarkReadUpTo(notices);");
  const end = catchEnd(src);
  const all = src.indexOf("Promise.all(");
  return (
    arg.includes("studentId: session.studentId") &&
    arg.includes("upToId: upTo") &&
    after.startsWith(".catch(") &&
    end !== -1 &&
    at > end &&
    all !== -1 &&
    at > all &&
    tryBodies(src).every((b) => !b.includes(MARK_CALL)) &&
    /if \(upTo !== null\)\s*(?:\{\s*)?await markPantryNotificationsRead\(/.test(src) &&
    upToDecl !== -1 &&
    upToDecl < at
  );
}

const NOTICES_TAG = "<PantryNotices rows={pantryNoticeRows(notices, now)} />";

/** The notices card is rendered once, from the listed rows, before the booking state. */
function noticesRenderedOk(src: string | null): boolean {
  if (src === null || count(src, NOTICES_TAG) !== 1) return false;
  const state = src.indexOf("<PantryState");
  return state !== -1 && src.indexOf(NOTICES_TAG) < state;
}

/** PantryNotices: null for no rows, copy from PANTRY_COPY, the New tag only for unread rows. */
function noticesCardOk(src: string | null): boolean {
  return (
    src !== null &&
    /if \(rows\.length === 0\) return null;/.test(src) &&
    missingStrings(src, ["PANTRY_COPY.noticesTitle", "PANTRY_COPY.reasonPrefix", "PANTRY_COPY.noticeNew"]).length === 0 &&
    guardedBy(src, "tag tag-pink", ["r.unread &&"])
  );
}

/** PantryHistory prints the staff reason and the limit note; the page passes the note. */
function historyNoteOk(history: string | null, page: string | null): boolean {
  return (
    history !== null &&
    page !== null &&
    /\{note && <p className="pa-note">\{note\}<\/p>\}/.test(history) &&
    history.includes("r.reason &&") &&
    page.includes("note={pantryHistoryLimitNote(history.length)}")
  );
}

function layoutOk(src: string): boolean {
  return /^import "\.\/pantry\.css";/m.test(src) && /className="pa-root"/.test(src) && !/manifest/i.test(src);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. SEGMENT SHAPE
// ─────────────────────────────────────────────────────────────────────────────
section("1. Segment shape");
assert(segmentFilesOk(SEG_LIST), `src/app/pantry holds exactly ${EXPECTED_FILES.join(", ")} (got: ${SEG_LIST.join(", ") || "none"})`);
assert(!segmentFilesOk([...SEG_LIST, "Extra.tsx"]), "negative: an extra segment file is flagged");
assert(!segmentFilesOk(SEG_LIST.filter((f) => f !== "PantryHistory.tsx")), "negative: a missing segment file is flagged");
assert(layoutOk(LAYOUT), 'layout imports "./pantry.css", renders pa-root and sets no manifest');
assert(!layoutOk(LAYOUT.replace('import "./pantry.css";', "")), "negative: a layout without the stylesheet import is flagged");
assert(!layoutOk(`${LAYOUT}\nexport const metadata = { manifest: "/x.json" };`), "negative: a layout with a manifest is flagged");
assert(existsSync(path.join(ROOT, "src/app/loading.tsx")), "src/app/loading.tsx exists (the loading state for /pantry)");

// ─────────────────────────────────────────────────────────────────────────────
// 2. PAGE: GUARD, READS, ERROR STATE, REFRESH
// ─────────────────────────────────────────────────────────────────────────────
section("2. Page: guard, reads, error state, refresh");
assert(forceDynamic(PAGE), 'page exports dynamic = "force-dynamic"');
assert(!forceDynamic(PAGE.replace('export const dynamic = "force-dynamic";', "")), "negative: a page without force-dynamic is flagged");
assert(sessionFirstOk(PAGE), "the first await is getVerifiedBoarderSession(), then the /login redirect");
assert(
  !sessionFirstOk(PAGE.replace("const session = await", "await Promise.resolve();\n  const session = await")),
  "negative: an await before the guard is flagged"
);
assert(!sessionFirstOk(PAGE.replace('if (!session) redirect("/login");', "")), "negative: a guard without the redirect is flagged");

const missingReads = missingStrings(PAGE, SCOPED_READS);
assert(missingReads.length === 0, `the page reads are scoped by session.studentId (missing: ${missingReads.join(", ") || "none"})`);
assert(
  missingStrings(PAGE.replace("listOwnPantryBookings(session.studentId)", "listOwnPantryBookings(Number(q.id))"), SCOPED_READS).length === 1,
  "negative: a history read keyed by the query is flagged"
);
assert(
  missingStrings(PAGE.replace("listPantryNotices(session.studentId,", "listPantryNotices(Number(q.id),"), SCOPED_READS).length === 1,
  "negative: a notices read keyed by the query is flagged"
);
const snapshotReads = sessionSnapshotReads(SEGMENT);
assert(snapshotReads.length === 0, `no session.blockRoom, session.name or session.rollNumber in the segment (found: ${snapshotReads.join(", ") || "none"})`);
assert(sessionSnapshotReads("<dd>{session.name}</dd><dd>{session.blockRoom}</dd>").length === 2, "negative: session snapshot reads are flagged");

assert(!redirectInTry(PAGE), "no redirect( inside a try block");
assert(redirectInTry('try {\n  redirect("/login");\n} catch (e) {}'), "negative: a redirect inside try is flagged");
assert(errorStateOk(PAGE), "one try with a catch that logs and renders loadErrorTitle and a Try again link to /pantry");
const noCatch = PAGE.replace(/\bcatch\s*\(err\)\s*\{/, "finally {");
assert(!errorStateOk(noCatch), "negative: a page without the catch is flagged");
assert(!errorStateOk(`${PAGE}\nfunction x() { try { a(); } catch (e) {} }`), "negative: a second try is flagged");
assert(liveRefreshOk(PAGE), '<CleanerLiveRefresh /> rendered once, imported from "@/components/cleaner/CleanerLiveRefresh"');
assert(
  !liveRefreshOk(PAGE.replace('from "@/components/cleaner/CleanerLiveRefresh"', 'from "./CleanerLiveRefresh"')),
  "negative: a refresh imported from elsewhere is flagged"
);
assert(!liveRefreshOk(PAGE.replace("<CleanerLiveRefresh />", "")), "negative: a page without the refresh is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 3. DIALOGS
// ─────────────────────────────────────────────────────────────────────────────
section("3. Confirm dialogs (no JS, two taps)");
const DIALOG_FILE = `${SEG_DIR}/ConfirmDialog.tsx`;
for (const form of ["action={bookPantryAction}", "action={endPantryBookingAction}"]) {
  assert(onlyOnceIn(SRC, form, DIALOG_FILE), `${form} appears exactly once in the segment, in ConfirmDialog.tsx`);
  assert(
    !onlyOnceIn({ ...SRC, [`${SEG_DIR}/page.tsx`]: `${PAGE}\n<form ${form}></form>` }, form, DIALOG_FILE),
    `negative: a second ${form} in the page is flagged`
  );
}
const BOOK_CONDS = ['confirm === "book"', "view.canBook"];
const END_CONDS = ['confirm === "end"', 'view.state.kind === "own"'];
assert(guardedBy(PAGE, 'kind="book"', BOOK_CONDS), 'kind="book" renders only inside confirm === "book" && view.canBook');
assert(
  !guardedBy(PAGE.replace('confirm === "book" && view.canBook &&', 'confirm === "book" &&'), 'kind="book"', BOOK_CONDS),
  "negative: a book dialog without view.canBook is flagged"
);
assert(guardedBy(PAGE, 'kind="end"', END_CONDS), 'kind="end" renders only inside confirm === "end" && view.state.kind === "own"');
assert(
  !guardedBy(`${PAGE}\n{confirm === "end" && <ConfirmDialog kind="end" bookingId={1} />}`, 'kind="end"', END_CONDS),
  "negative: an end dialog without the own-state check is flagged"
);
assert(!guardedBy("<div></div>", 'kind="book"', BOOK_CONDS), "negative: a page with no book dialog is flagged");
const firstTaps = ['href="/pantry?confirm=book"', 'href="/pantry?confirm=end"'];
assert(missingStrings(SEGMENT, firstTaps).length === 0, "the first taps are links to /pantry?confirm=book and /pantry?confirm=end");
assert(missingStrings(SEGMENT.replace('href="/pantry?confirm=end"', 'href="/pantry"'), firstTaps).length === 1, "negative: a missing End link is flagged");
assert(missingStrings(DIALOG, DIALOG_MARKUP).length === 0, "ConfirmDialog is .scrim > .dialog.card with role=dialog and aria-modal");
assert(missingStrings(DIALOG.replace('aria-modal="true"', ""), DIALOG_MARKUP).length === 1, "negative: a dialog without aria-modal is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 4. PRIVACY, COPY, CARDS, INPUTS
// ─────────────────────────────────────────────────────────────────────────────
section("4. Privacy (ADR-v4-02), copy, cards and inputs");
const occupied = fnText(STATE, "OccupiedCard");
assert(occupied.length > 0, "PantryState.tsx defines OccupiedCard");
const idRefs = identityRefs(occupied);
assert(idRefs.length === 0, `OccupiedCard names no name, rollNumber, blockRoom, ref or studentId (found: ${idRefs.join(", ") || "none"})`);
const leaky = fnText(STATE.replace("<p>{PANTRY_COPY.occupied}</p>", "<p>{PANTRY_COPY.occupied}</p><dd>{state.name}</dd>"), "OccupiedCard");
assert(identityRefs(leaky).length > 0, "negative: an OccupiedCard showing state.name is flagged");

const copyChecks: Array<[string, string, string[]]> = [
  ["PantryState.tsx", STATE, ["PANTRY_COPY.keyInstructions", "PANTRY_COPY.occupied", "PANTRY_COPY.activeTitle", "PANTRY_COPY.endedNote"]],
  ["ConfirmDialog.tsx", DIALOG, ["PANTRY_COPY.endQuestion", "PANTRY_COPY.endConfirm", "PANTRY_COPY.goBack"]],
  ["PantryHistory.tsx", HISTORY, ['<div className="empty">{PANTRY_COPY.historyEmpty}</div>']],
];
for (const [file, src, wanted] of copyChecks) {
  const missing = missingStrings(src, wanted);
  assert(missing.length === 0, `${file} uses ${wanted.join(", ")} (missing: ${missing.join(", ") || "none"})`);
}
assert(missingStrings(DIALOG.replace("PANTRY_COPY.endQuestion", '"Sure?"'), ["PANTRY_COPY.endQuestion"]).length === 1, "negative: a literal end question is flagged");

const ownCard = fnText(STATE, "OwnCard");
const endedCard = fnText(STATE, "EndedCard");
const cardClassOk = (fn: string, cls: string) => new RegExp(`className="card ${cls}\\b`).test(fn);
assert(cardClassOk(ownCard, "pa-live"), "OwnCard is a .card.pa-live");
assert(cardClassOk(endedCard, "pa-ended"), "EndedCard is a .card.pa-ended (visually different)");
assert(!cardClassOk(endedCard.replace("pa-ended", "pa-live"), "pa-ended"), "negative: an ended card styled as live is flagged");
assert(/export function EndedCard\(/.test(STATE), "EndedCard is exported from PantryState.tsx");

const hiddenNames = hiddenInputNames(SEGMENT);
assert(
  JSON.stringify(hiddenNames) === JSON.stringify(["{PANTRY_FIELDS.bookingId}"]),
  `the only hidden input is name={PANTRY_FIELDS.bookingId} (got: ${JSON.stringify(hiddenNames)})`
);
assert(studentIdInputs(SEGMENT).length === 0, "no input is named studentId");
const extraInput = `${SEGMENT}\n<input type="hidden" name="studentId" value={1} />`;
assert(hiddenInputNames(extraInput).length === 2 && studentIdInputs(extraInput).length === 1, "negative: a studentId hidden input is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 5. DESIGN RULES
// ─────────────────────────────────────────────────────────────────────────────
section("5. DESIGN.md rules across the segment");
for (const f of TSX_FILES) {
  assert(!hasUseClient(SRC[f]), `${f} has no "use client"`);
}
assert(hasUseClient(`"use client";\n${PAGE}`), 'negative: a "use client" directive is flagged');
assert(!hasClientBehaviour(SEGMENT), "no <script or onClick in the segment");
assert(hasClientBehaviour('<a onClick={() => 1}>x</a>') && hasClientBehaviour("<script>1</script>"), "negative: onClick and <script are flagged");
const untyped = untypedButtons(SEGMENT);
assert(untyped.length === 0, `every <button> has a type (untyped: ${untyped.join(" ") || "none"})`);
assert(untypedButtons('<button className="btn">Go</button>').length === 1, "negative: an untyped button is flagged");
assert(primaryCount(SEGMENT) === 1, `exactly one btn-primary in the segment (found: ${primaryCount(SEGMENT)})`);
assert(primaryCount(SEGMENT.replace('className="btn btn-ink">', 'className="btn btn-primary">')) !== 1, "negative: a second btn-primary is flagged");
assert(/href="\/pantry\?confirm=book" className="btn btn-primary btn-block"/.test(STATE), "the one btn-primary is the Book pantry link");
assert(dashes(SEGMENT + CSS).length === 0, "no em or en dash in the segment");
assert(dashes("Book now — today").length === 1, "negative: an em dash is flagged");
assert(literalColours(SEGMENT + CSS).length === 0, "no literal colours in the segment or pantry.css");
assert(literalColours('<p style={{ color: "#fff" }}>x</p> .a{color:rgb(0,0,0)}').length === 2, "negative: literal colours are flagged");
assert(badStyles(SEGMENT).length === 0, "inline styles use tokens only");
assert(badStyles('<div style={{ gap: "8px" }}>x</div>').length === 1, "negative: a px inline style is flagged");
const caps = allCapsButtons(SEGMENT);
assert(caps.length === 0, `no ALL-CAPS button text (found: ${caps.join(", ") || "none"})`);
assert(allCapsButtons('<button type="submit" className="btn">BOOK NOW</button>').length === 1, "negative: ALL-CAPS button text is flagged");

// ─────────────────────────────────────────────────────────────────────────────
// 6. CLOSURE NOTICES, MARK-READ AND HISTORY POLISH
// ─────────────────────────────────────────────────────────────────────────────
section("6. Closure notices, mark-read and history polish");
assert(
  TSX_FILES.length === 6 && TSX_FILES.includes(`${SEG_DIR}/PantryNotices.tsx`),
  `section 5 covers PantryNotices.tsx: 6 segment TSX files (got: ${TSX_FILES.length})`
);

assert(markReadOk(PAGE), "one mark-read after the catch block: session student, upToId: upTo, guarded by upTo !== null, chained with .catch(");
const MARK_STMT = /^.*markPantryNotificationsRead\(.*$/m.exec(PAGE)?.[0] ?? null;
assert(MARK_STMT !== null, "the mark-read statement is found on one line");
assert(
  flagged(sub(PAGE, "{ studentId: session.studentId, upToId: upTo", "{ studentId: Number(q.sid), upToId: upTo"), markReadOk),
  "negative: a mark-read keyed by the query is flagged"
);
assert(
  flagged(MARK_STMT === null ? null : sub(sub(PAGE, MARK_STMT, ""), "let data;", `${MARK_STMT}\n  let data;`), markReadOk),
  "negative: a mark-read moved above the try is flagged"
);
assert(
  flagged(MARK_STMT === null ? null : sub(PAGE, MARK_STMT, MARK_STMT.replace(/\.catch\([\s\S]*\);\s*$/, ";")), markReadOk),
  "negative: a mark-read without .catch( is flagged"
);
assert(flagged(sub(PAGE, "if (upTo !== null) await", "await"), markReadOk), "negative: a mark-read without the upTo !== null guard is flagged");
assert(
  flagged(MARK_STMT === null ? null : sub(sub(PAGE, MARK_STMT, ""), "data = await Promise.all([", `${MARK_STMT}\n    data = await Promise.all([`), markReadOk),
  "negative: a mark-read inside the try before Promise.all is flagged"
);
assert(errorStateOk(PAGE), "the page still has exactly one try (the read)");

assert(noticesRenderedOk(PAGE), `the page renders ${NOTICES_TAG} once, before <PantryState`);
assert(
  flagged(sub(sub(PAGE, NOTICES_TAG, ""), /<PantryHistory [^>]*\/>/, (/<PantryHistory [^>]*\/>/.exec(PAGE)?.[0] ?? "") + NOTICES_TAG), noticesRenderedOk),
  "negative: notices rendered after PantryHistory are flagged"
);

assert(noticesCardOk(NOTICES), "PantryNotices returns null for no rows, uses noticesTitle, reasonPrefix and noticeNew, and tags only r.unread rows");
assert(
  flagged(sub(NOTICES, "{r.unread && <span className=\"tag tag-pink\">{PANTRY_COPY.noticeNew}</span>}", "<span className=\"tag tag-pink\">{PANTRY_COPY.noticeNew}</span>"), noticesCardOk),
  "negative: a New tag without the r.unread && guard is flagged"
);
assert(flagged(sub(NOTICES, "if (rows.length === 0) return null;", ""), noticesCardOk), "negative: a card without the empty-rows null is flagged");

assert(historyNoteOk(HISTORY, PAGE), "PantryHistory prints r.reason && and note && in .pa-note; the page passes pantryHistoryLimitNote(history.length)");
assert(
  flagged(sub(PAGE, "note={pantryHistoryLimitNote(history.length)}", "note={null}"), (p) => historyNoteOk(HISTORY, p)),
  "negative: a page that does not pass the limit note is flagged"
);
assert(flagged(sub(HISTORY, "r.reason &&", "false &&"), (h) => historyNoteOk(h, PAGE)), "negative: a history without the staff reason is flagged");

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
