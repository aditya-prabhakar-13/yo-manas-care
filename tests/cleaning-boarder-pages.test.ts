/**
 * Source-level tests for the boarder /cleaning page, /cleaning/notifications
 * and the home tile (REQ-44, REQ-45, REQ-46, REQ-51, REQ-52, NFR-12, DESIGN.md).
 * Run: npx tsx tests/cleaning-boarder-pages.test.ts
 *
 * Reads source files only; renders nothing and runs no DB query. Every check
 * is a named matcher run on the real source AND on a negative sample that
 * must be flagged, so no check can pass vacuously.
 *
 * Walk-through follow-up (Plan 4.12): opening /cleaning/notifications marks
 * what it lists as read (no Mark all as read form), and /cleaning links to it
 * with the shared NotificationBell (a plain <a>, never prefetched).
 */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { APPROVAL_PROMPT } from "../src/lib/cleaning-notifications";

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
  return readFileSync(path.join(ROOT, relPath), "utf-8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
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

const SEG_DIR = "src/app/cleaning";
const SEG_FILES = readdirSync(path.join(ROOT, SEG_DIR))
  .filter((f) => f.endsWith(".tsx"))
  .sort()
  .map((f) => `${SEG_DIR}/${f}`);
const RAW: Record<string, string> = Object.fromEntries(SEG_FILES.map((f) => [f, read(f)]));
const SRC: Record<string, string> = Object.fromEntries(SEG_FILES.map((f) => [f, stripComments(RAW[f])]));
const PAGE = SRC[`${SEG_DIR}/page.tsx`] ?? "";
const ROOM_STATUS = SRC[`${SEG_DIR}/RoomStatus.tsx`] ?? "";
const BOOKING_FORM = SRC[`${SEG_DIR}/BookingForm.tsx`] ?? "";
const HOME_RAW = read("src/app/page.tsx");
const HOME = stripComments(HOME_RAW);
const SEGMENT = SEG_FILES.map((f) => SRC[f]).join("\n");
const NOTES_RAW = read(`${SEG_DIR}/notifications/page.tsx`);
const NOTES = stripComments(NOTES_RAW);

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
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

/** The expiry sweep is called before the first cleaning read. */
function sweepFirstOk(src: string): boolean {
  const sweep = src.indexOf("safeExpirySweep(");
  const student = src.indexOf("getCleaningStudent(");
  const occupants = src.indexOf("listRoomOccupants(");
  return sweep !== -1 && student !== -1 && occupants !== -1 && sweep < student && sweep < occupants;
}

/** The JWT snapshot of the room is never read. */
function sessionRoomReads(src: string): string[] {
  return src.match(/session\.(?:blockRoom|block\b|roomNumber)/g) ?? [];
}

function missingStrings(src: string, wanted: string[]): string[] {
  return wanted.filter((s) => !src.includes(s));
}

/** First tap is a link; the cancel form exists once, inside the `confirmCancel ? (...)` branch. */
function twoStepCancelOk(src: string): boolean {
  if (!src.includes('<a href="/cleaning?confirm=cancel"')) return false;
  const uses = src.match(/action=\{cancelCleaningBookingAction\}/g) ?? [];
  if (uses.length !== 1) return false;
  const m = /confirmCancel\s*\?\s*\(/.exec(src);
  if (!m) return false;
  const branch = balanced(src, m.index + m[0].length - 1) ?? "";
  return branch.includes("<form action={cancelCleaningBookingAction}>");
}

function hasClientBehaviour(src: string): boolean {
  return /\bonClick\b|<script\b/.test(src);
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
  return src.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(/g) ?? [];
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

function hasUseClient(src: string): boolean {
  return /^\s*["']use client["'];?/m.test(src);
}

/** Text of every <button> and .btn link that is written in capitals. */
function allCapsButtons(src: string): string[] {
  const texts = [
    ...Array.from(src.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)).map((m) => m[1]),
    ...Array.from(src.matchAll(/<a\b[^>]*className="btn[^"]*"[^>]*>([\s\S]*?)<\/a>/g)).map((m) => m[1]),
  ].map((t) => t.replace(/<[^>]*>|\{[^}]*\}/g, "").trim());
  return texts.filter((t) => /[A-Z]{2}/.test(t) && t === t.toUpperCase());
}

/** Hidden inputs that would carry a phone number to the client and back. */
function hiddenPhoneInputs(src: string): string[] {
  return Array.from(src.matchAll(/<input\b[^>]*>/g))
    .map((m) => m[0])
    .filter((tag) => /type="hidden"/.test(tag) && /name="(?:phone|phoneChoice)"/.test(tag));
}

/** [open, close] of every `(...)` body opened by `guard` (the guard ends with the opening paren). */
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

/** Every occurrence of `needle` sits inside a block opened by `guard` (and there is at least one). */
function onlyInside(src: string, needle: string, guard: RegExp): boolean {
  const blocks = guardedBlocks(src, guard);
  const hits: number[] = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) hits.push(i);
  return hits.length > 0 && hits.every((h) => blocks.some(([s, e]) => h > s && h < e));
}

const APPROVE_FORM = "action={approveCleaningAction}";
const PENDING_GUARD = /\br\.status\s*===\s*"pending_approval"\s*&&\s*\(/;

/** The <input> tags of the first form posting to `action`. */
function formInputs(src: string, action: string): string[] {
  const start = src.indexOf(`<form action={${action}}`);
  if (start === -1) return [];
  const end = src.indexOf("</form>", start);
  return Array.from(src.slice(start, end === -1 ? undefined : end).matchAll(/<input\b[^>]*>/g)).map((m) => m[0]);
}

/** The approve form carries exactly one input: the hidden requestId. */
function approveInputsOk(src: string): boolean {
  const inputs = formInputs(src, "approveCleaningAction");
  return inputs.length === 1 && /type="hidden"/.test(inputs[0]) && /name="requestId"/.test(inputs[0]);
}

/** Index just past the `{ … }` block whose opening brace is the first `{` at or after `from`; -1 if none. */
function blockEnd(src: string, from: number): number {
  const open = src.indexOf("{", from);
  if (open === -1) return -1;
  const body = balanced(src, open);
  return body === null ? -1 : open + body.length + 2;
}

/** [start, end) of the `{ … }` block of every match of `head` (the head ends before its `{`). */
function blocksOf(src: string, head: RegExp): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of src.matchAll(new RegExp(head.source, "g"))) {
    const end = blockEnd(src, (m.index ?? 0) + m[0].length);
    if (end !== -1) out.push([m.index ?? 0, end]);
  }
  return out;
}

/**
 * Opening the page marks the boarder's listed notifications read: exactly one
 * markNotificationsRead( call, after the single listStudentNotifications(
 * read, inside `if (hasUnread(rows)…) { try { … } }`, for recipient "student"
 * and the fresh student.id, bounded by latestId(rows) (directly or through
 * `const upToId = latestId(rows)`), with the page's `now`; never inside the
 * inactive-student branch, and no second list read after it (the page renders
 * the rows read before the update).
 */
function autoReadOffenders(src: string): string[] {
  const out: string[] = [];
  const calls = Array.from(src.matchAll(/\bmarkNotificationsRead\(/g)).map((m) => m.index ?? 0);
  if (calls.length !== 1) return [`markNotificationsRead( called ${calls.length} times`];
  const at = calls[0];
  const args = balanced(src, at + "markNotificationsRead".length) ?? "";
  if (!/\brecipient:\s*"student"/.test(args)) out.push('recipient is not "student"');
  if (!/\brecipientId:\s*student\.id\b/.test(args)) out.push("recipientId is not student.id");
  if (!/\bnow\b/.test(args)) out.push("now not passed");
  const bound =
    /\bupToId:\s*latestId\(rows\)/.test(args) ||
    (/(?:^|[{,\s])upToId\s*(?:,|\})/.test(args) && /const upToId = latestId\(rows\);/.test(src));
  if (!bound) out.push("upToId is not latestId(rows)");
  const lists = Array.from(src.matchAll(/\blistStudentNotifications\(/g)).map((m) => m.index ?? 0);
  if (lists.length !== 1) out.push(`listStudentNotifications( called ${lists.length} times`);
  else if (lists[0] > at) out.push("marked before the list read");
  if (!blocksOf(src, /\bif \(hasUnread\(rows\)[^{]*/).some(([s, e]) => at > s && at < e)) out.push("not inside if (hasUnread(rows)");
  if (!blocksOf(src, /\btry\s*/).some(([s, e]) => at > s && at < e)) out.push("not inside a try block");
  if (blocksOf(src, /\bif \(!student \|\| !student\.isActive\)\s*/).some(([s, e]) => at > s && at < e)) out.push("inside the inactive branch");
  return out;
}

/** Session guard, then the sweep, then the fresh roster row, then the list. */
function notesOrderOk(src: string): boolean {
  const idx = ["getVerifiedBoarderSession(", "safeExpirySweep(", "getCleaningStudent(", "listStudentNotifications("].map((n) =>
    src.indexOf(n)
  );
  return idx.every((i) => i !== -1) && idx.every((i, k) => k === 0 || idx[k - 1] < i);
}

/** The list is read for the fresh student row, never the session snapshot. */
function freshListOk(src: string): boolean {
  return /listStudentNotifications\(student\.id\b/.test(src) && !/listStudentNotifications\(\s*session\./.test(src);
}

/** The home count is wrapped in .catch( so a failing count never breaks home. */
function homeCountSafe(src: string): boolean {
  return /countStudentUnread\(session\.studentId\)\.catch\(/.test(src);
}

/** The unread badge renders inside the /cleaning tile (between its href and the tile's closing tag). */
function badgeInCleaningTile(src: string): boolean {
  const start = src.indexOf('href="/cleaning"');
  if (start === -1) return false;
  const end = src.indexOf("</Link>", start);
  const tile = src.slice(start, end === -1 ? undefined : end);
  return tile.includes("unreadBadge(unread)") && tile.includes("tag tag-pink");
}

function homeTileOk(src: string): boolean {
  return /href="\/cleaning"[^>]*>\s*<h2>Room cleaning<\/h2>/.test(src);
}

/** Same as acceptance-v2's chooserLinksOk: the two existing tiles stay byte-for-byte. */
function chooserLinksOk(src: string): boolean {
  return (
    /href=["']\/feedback["']/.test(src) &&
    /href=["']\/canteen["']/.test(src) &&
    src.includes("MANAS MESS FEEDBACK") &&
    src.includes("CANTEEN FOOD ORDERING")
  );
}

// ─────────────────────────────────────────────────────────────────────────────
section("0. Segment files");
assert(
  ["BookingForm.tsx", "RoomStatus.tsx", "layout.tsx", "page.tsx"].every((f) => SEG_FILES.includes(`${SEG_DIR}/${f}`)),
  `src/app/cleaning has page, layout, BookingForm and RoomStatus (found: ${SEG_FILES.join(", ")})`
);

section("1. Page guard, sweep and fresh room");
assert(PAGE.includes('export const dynamic = "force-dynamic"'), "page.tsx is force-dynamic");
assert(sessionFirstOk(PAGE), 'first await is getVerifiedBoarderSession(), then if (!session) redirect("/login")');
assert(
  !sessionFirstOk('const q = await searchParams; const session = await getVerifiedBoarderSession(); if (!session) redirect("/login");'),
  "negative: awaiting searchParams first is flagged"
);
assert(sweepFirstOk(PAGE), "safeExpirySweep( runs before getCleaningStudent( and listRoomOccupants(");
assert(
  !sweepFirstOk("await getCleaningStudent(1); await safeExpirySweep(now); await listRoomOccupants(k);"),
  "negative: a read before the sweep is flagged"
);
assert(sessionRoomReads(SEGMENT).length === 0, `no session.blockRoom/block/roomNumber read (found: ${sessionRoomReads(SEGMENT).join(", ") || "none"})`);
assert(sessionRoomReads("<p>{session.blockRoom}</p>").length === 1, "negative: session.blockRoom is flagged");
assert(PAGE.includes("student.roomKey"), "page.tsx uses the fresh student.roomKey");
assert(PAGE.includes("Account not active"), 'page.tsx renders "Account not active" for a missing or inactive student');

section("2. Copy present");
const WANTED = [
  "Room cleaning",
  "Your room",
  "Book a slot",
  "Book slot",
  "Different number",
  "Cancel booking",
  "Confirm cancellation",
  "Keep booking",
  "History",
  "No cleanings for this room yet.",
  "Slot booked",
  "Booking cancelled",
  "Approve cleaning",
  "Cleaning approved",
];
const missing = missingStrings(SEGMENT, WANTED);
assert(missing.length === 0, `segment contains every required string (missing: ${missing.join(", ") || "none"})`);
assert(missingStrings(ROOM_STATUS, ["Current booking"]).length === 0, 'RoomStatus contains "Current booking"');
assert(missingStrings("<h2>History</h2>", WANTED).length > 0, "negative: a sample without the copy is flagged");
assert(
  /<NotificationBell href="\/cleaning\/notifications" count=\{unread\}/.test(PAGE) && NOTES.includes("<h1>Notifications</h1>"),
  "/cleaning links to its notifications with <NotificationBell count={unread}> and the notifications page keeps its h1"
);
assert(!/unreadLabel|>\s*Notifications\s*</.test(PAGE), '/cleaning has no text "Notifications" link (the bell replaces it)');

section("3. Two-step cancel, no JS");
assert(twoStepCancelOk(ROOM_STATUS), 'RoomStatus links to /cleaning?confirm=cancel and renders the cancel form only in the confirmCancel branch');
const formOutside = `{confirmCancel ? (<p>Sure?</p>) : (<a href="/cleaning?confirm=cancel" className="btn btn-danger">Cancel booking</a>)}
<form action={cancelCleaningBookingAction}><button type="submit">Confirm cancellation</button></form>`;
assert(!twoStepCancelOk(formOutside), "negative: a cancel form outside the confirm branch is flagged");
assert(!hasClientBehaviour(SEGMENT), "segment has no onClick and no <script");
assert(hasClientBehaviour('<button type="button" onClick={go}>Go</button>'), "negative: onClick is flagged");

section("4. DESIGN.md rules");
const DESIGN_SRC = `${SEGMENT}\n${HOME}`;
assert(untypedButtons(DESIGN_SRC).length === 0, `every <button has a type (untyped: ${untypedButtons(DESIGN_SRC).join(" ") || "none"})`);
assert(untypedButtons('<button className="btn">Go</button>').length === 1, "negative: an untyped button is flagged");
assert(primaryCount(SEGMENT) === 1, `exactly one btn-primary across the segment (actual: ${primaryCount(SEGMENT)})`);
assert(primaryCount('className="btn btn-primary" className="btn btn-primary"') === 2, "negative: two primaries are counted");
const rawDashes = dashes([...Object.values(RAW), HOME_RAW].join("\n"));
assert(rawDashes.length === 0, `no em or en dash in the segment or home page (found: ${rawDashes.length})`);
assert(dashes("Slot booked — see you").length === 1, "negative: an em dash is flagged");
assert(literalColours(DESIGN_SRC).length === 0, `no #hex, rgb( or rgba( (found: ${literalColours(DESIGN_SRC).join(", ") || "none"})`);
assert(literalColours('style={{ color: "#ff0080" }}').length === 1, "negative: a hex colour is flagged");
assert(badStyles(DESIGN_SRC).length === 0, `every style={{ uses var(-- tokens only (bad: ${badStyles(DESIGN_SRC).join(" ") || "none"})`);
assert(badStyles('style={{ marginTop: "8px" }}').length === 1, "negative: a px inline style is flagged");
assert(badStyles('style={{ gap: "var(--space-sm)" }}').length === 0, 'sanity: style={{ gap: "var(--space-sm)" }} is allowed');
const clientFiles = SEG_FILES.filter((f) => hasUseClient(RAW[f]));
assert(clientFiles.length === 0 && !hasUseClient(HOME_RAW), `no "use client" in the segment or home page (found: ${clientFiles.join(", ") || "none"})`);
assert(hasUseClient('"use client";\nexport function X() {}'), 'negative: "use client" is flagged');
assert(allCapsButtons(DESIGN_SRC).length === 0, `no ALL-CAPS button text (found: ${allCapsButtons(DESIGN_SRC).join(", ") || "none"})`);
assert(allCapsButtons('<button type="submit" className="btn">BOOK SLOT</button>').length === 1, "negative: ALL-CAPS button text is flagged");

section("5. Phone privacy");
assert(hiddenPhoneInputs(SEGMENT).length === 0, `no hidden input carries name="phone" or name="phoneChoice" (found: ${hiddenPhoneInputs(SEGMENT).join(" ") || "none"})`);
assert(hiddenPhoneInputs('<input type="hidden" name="phone" value={savedPhone} />').length === 1, "negative: a hidden phone input is flagged");
assert(BOOKING_FORM.includes('name="phone"') && BOOKING_FORM.includes('name="phoneChoice"'), 'BookingForm has name="phone" and name="phoneChoice"');

section("6. Home tile");
assert(homeTileOk(HOME), 'src/app/page.tsx has an href="/cleaning" tile titled "Room cleaning"');
assert(!homeTileOk('<Link href="/canteen" className="tile"><h2>Canteen</h2></Link>'), "negative: a home page without the tile is flagged");
assert(chooserLinksOk(HOME), "the /feedback and /canteen tiles still exist byte-for-byte");
assert(!chooserLinksOk('<a href="/canteen">Canteen food ordering</a>'), "negative: a changed tile string is flagged");

section("7. Approval");
assert(ROOM_STATUS.includes(APPROVAL_PROMPT), "RoomStatus contains the exact SPEC approval prompt");
assert(!"<p>Please approve.</p>".includes(APPROVAL_PROMPT), "negative: a paraphrased prompt is flagged");
assert(onlyInside(ROOM_STATUS, APPROVE_FORM, PENDING_GUARD), 'the approve form renders only inside the r.status === "pending_approval" branch');
assert(
  !onlyInside(
    `{r.status === "pending_approval" && (<p>Done</p>)}\n<form ${APPROVE_FORM}><button type="submit">Approve cleaning</button></form>`,
    APPROVE_FORM,
    PENDING_GUARD
  ),
  "negative: an approve form outside the pending branch is flagged"
);
assert(
  !onlyInside(`{true && (<form ${APPROVE_FORM}></form>)}`, APPROVE_FORM, PENDING_GUARD),
  "negative: an approve form under an always-true branch is flagged"
);
assert(approveInputsOk(ROOM_STATUS), 'the approve form\'s only input is the hidden name="requestId"');
assert(
  !approveInputsOk(
    `<form ${APPROVE_FORM} className="stack"><input type="hidden" name="requestId" value={r.id} /><input type="hidden" name="studentId" value={s} /></form>`
  ),
  'negative: an extra name="studentId" input is flagged'
);
assert(/<button type="submit"[^>]*>\s*Approve cleaning\s*<\/button>/.test(ROOM_STATUS), '"Approve cleaning" is a typed submit button');
assert(
  /const approved = q\.approved === "1"/.test(PAGE) && /approved && \(\s*<div className="alert alert-success" role="status">\s*<strong>Cleaning approved<\/strong>/.test(PAGE),
  'page.tsx renders the "Cleaning approved" status alert for ?approved=1'
);

section("8. Notifications page");
assert(NOTES.includes('export const dynamic = "force-dynamic"'), "notifications/page.tsx is force-dynamic");
assert(sessionFirstOk(NOTES), 'notifications: first await is getVerifiedBoarderSession(), then if (!session) redirect("/login")');
assert(notesOrderOk(NOTES), "notifications: session, then safeExpirySweep(, then getCleaningStudent(, then listStudentNotifications(");
assert(
  !notesOrderOk("getVerifiedBoarderSession(); getCleaningStudent(1); safeExpirySweep(now); listStudentNotifications(student.id);"),
  "negative: a roster read before the sweep is flagged"
);
assert(NOTES.includes("Account not active"), 'notifications: "Account not active" for a missing or inactive student');
assert(freshListOk(NOTES), "notifications: listStudentNotifications(student.id) uses the fresh roster row");
assert(!freshListOk("listStudentNotifications(session.studentId)"), "negative: listing by session.studentId is flagged");
const autoRead = autoReadOffenders(NOTES);
assert(
  autoRead.length === 0,
  `notifications: opening the page marks the listed rows read (one markNotificationsRead( after the list read, inside if (hasUnread(rows)) and try, student.id, upToId = latestId(rows), not in the inactive branch)${autoRead.length ? ` (${autoRead.join(", ")})` : ""}`
);
const GOOD_READ = `if (!student || !student.isActive) {
  return shell(<p>Account not active</p>);
}
const rows = await listStudentNotifications(student.id);
const upToId = latestId(rows);
if (hasUnread(rows) && upToId !== null) {
  try {
    await markNotificationsRead({ recipient: "student", recipientId: student.id, upToId, now });
  } catch (err) {
    console.error(err);
  }
}`;
assert(autoReadOffenders(GOOD_READ).length === 0, "sanity: the intended auto-read shape passes the matcher");
const MARK_CALL = `await markNotificationsRead({ recipient: "student", recipientId: student.id, upToId, now });`;
const AUTO_READ_NEGATIVES: Array<[string, string, string]> = [
  ["outside the hasUnread branch", GOOD_READ.replace("if (hasUnread(rows) && upToId !== null) {", "if (upToId !== null) {"), "not inside if (hasUnread(rows)"],
  [
    "before the list read",
    GOOD_READ.replace("const rows = await listStudentNotifications(student.id);\n", "") + "\nconst rows = await listStudentNotifications(student.id);",
    "marked before the list read",
  ],
  ["bounded by the query string", GOOD_READ.replace("upToId, now", "upToId: Number(q.upTo), now"), "upToId is not latestId(rows)"],
  ["for an id from the query string", GOOD_READ.replace("recipientId: student.id", "recipientId: Number(q.id)"), "recipientId is not student.id"],
  ["without try", GOOD_READ.replace(/try \{([\s\S]*?)\} catch \(err\) \{\s*console\.error\(err\);\s*\}/, "$1"), "not inside a try block"],
  [
    "inside the inactive branch",
    `if (!student || !student.isActive) {\n  if (hasUnread(rows)) { try { ${MARK_CALL} } catch {} }\n  return shell(<p>Account not active</p>);\n}\nconst rows = await listStudentNotifications(student.id);\nconst upToId = latestId(rows);`,
    "inside the inactive branch",
  ],
  ["followed by a second list read", `${GOOD_READ}\nconst fresh = await listStudentNotifications(student.id);`, "listStudentNotifications( called 2 times"],
];
for (const [name, sample, why] of AUTO_READ_NEGATIVES) {
  const found = autoReadOffenders(sample);
  assert(found.includes(why), `negative: a mark-read ${name} is flagged ("${why}"; got: ${found.join(", ") || "none"})`);
}
assert(!/<form\b/.test(NOTES) && !NOTES.includes("Mark all as read"), "notifications: no form and no Mark all as read button");
assert(NOTES.includes("No notifications yet."), 'notifications: "No notifications yet." for an empty list');
assert(/row\.readAt === null && <span className="tag tag-pink">New<\/span>/.test(NOTES), 'notifications: a "New" tag only for unread rows');
assert(!/\brollNumber\b/.test(NOTES), "notifications: no rollNumber");
assert(!hasUseClient(NOTES_RAW) && !/<script\b/.test(NOTES), 'notifications: no "use client" and no <script');
assert(untypedButtons(NOTES).length === 0, `notifications: every <button has a type (untyped: ${untypedButtons(NOTES).join(" ") || "none"})`);
assert(dashes(NOTES_RAW).length === 0, `notifications: no em or en dash (found: ${dashes(NOTES_RAW).length})`);
assert(literalColours(NOTES).length === 0 && badStyles(NOTES).length === 0, "notifications: no literal colours, no untokened inline styles");
assert(allCapsButtons(NOTES).length === 0, `notifications: no ALL-CAPS button text (found: ${allCapsButtons(NOTES).join(", ") || "none"})`);
assert(primaryCount(NOTES) <= 1, `notifications: at most one btn-primary (actual: ${primaryCount(NOTES)})`);

section("9. Home tile count");
assert(homeCountSafe(HOME), "src/app/page.tsx calls countStudentUnread(session.studentId).catch(, so a failing count never breaks home");
assert(!homeCountSafe("const unread = await countStudentUnread(session.studentId);"), "negative: a count without .catch( is flagged");
assert(badgeInCleaningTile(HOME), "the unread badge sits inside the /cleaning tile");
assert(
  !badgeInCleaningTile(
    '<Link href="/feedback" className="tile"><span className="tag tag-pink">{unreadBadge(unread)}</span></Link><Link href="/cleaning" className="tile"><h2>Room cleaning</h2></Link>'
  ),
  "negative: a badge in another tile is flagged"
);
assert(homeTileOk(HOME) && chooserLinksOk(HOME), "the Room cleaning tile and the /feedback and /canteen tiles still pass");

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
