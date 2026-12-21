/**
 * Notification bell and auto-read safety (Plan 4.12, REQ-52, NFR-12).
 * Run: npx tsx tests/notification-bell.test.ts
 *
 * Walk-through follow-up: opening /cleaning/notifications or
 * /cleaner/notifications marks what it lists as read, and every link to those
 * pages is the shared NotificationBell. Because a GET now has a side effect,
 * no link may let Next.js prefetch (render) a notifications page in the
 * background.
 *
 * Renders NotificationBell and TopBar with react-dom/server (no DB, no
 * Next.js runtime) and reads every file under src/. Every source matcher is
 * also run on a negative sample that must be flagged.
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "fs";
import path from "path";
import { NotificationBell } from "../src/components/NotificationBell";
import { TopBar } from "../src/components/TopBar";
import { CLEANER_NAV_LINKS } from "../src/lib/cleaner-todo";
import { bellCount, bellLabel } from "../src/lib/cleaning-notifications";

// tsx compiles JSX with the classic runtime, so the components need React in scope.
(globalThis as { React?: unknown }).React = React;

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

function walk(relDir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, relDir))) {
    const rel = `${relDir}/${entry}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(rel);
  }
  return out;
}

const SRC_FILES = walk("src").sort();
const RAW: Record<string, string> = Object.fromEntries(SRC_FILES.map((f) => [f, read(f)]));
const CODE: Record<string, string> = Object.fromEntries(SRC_FILES.map((f) => [f, stripComments(RAW[f])]));

function bell(props: { href: string; count?: number; className?: string; current?: boolean }): string {
  return renderToStaticMarkup(React.createElement(NotificationBell, props));
}

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS
// ─────────────────────────────────────────────────────────────────────────────
/** Problems with one rendered bell for `count` (label, decorative SVG, badge). */
function bellMarkupOffenders(html: string, count: number): string[] {
  const out: string[] = [];
  if (!/^<a\b/.test(html) || !html.endsWith("</a>")) out.push("root is not a plain <a>");
  const label = /^<a\b[^>]*\baria-label="([^"]*)"/.exec(html)?.[1];
  if (label === undefined) out.push("no aria-label on the link");
  else if (count > 0 ? !label.includes(`${count} unread`) : label !== "Notifications") out.push(`aria-label is "${label}"`);
  const svg = /<svg\b[^>]*>/.exec(html)?.[0];
  if (!svg) out.push("no <svg>");
  else {
    if (!/\baria-hidden="true"/.test(svg)) out.push("svg is not aria-hidden");
    if (!/\bfocusable="false"/.test(svg)) out.push("svg is focusable");
    if (!/\bstroke="currentColor"/.test(svg)) out.push("svg is not drawn in currentColor");
  }
  const badge = /<span class="tag tag-pink"[^>]*>([^<]*)<\/span>/.exec(html);
  if (count > 0 && !badge) out.push("no badge for an unread count");
  if (count === 0 && /<span\b/.test(html)) out.push("a badge with nothing unread");
  if (badge && badge[1] !== (count > 99 ? "99+" : String(count))) out.push(`badge reads "${badge[1]}"`);
  if (/Notifications/.test(html.replace(/aria-label="[^"]*"/g, ""))) out.push("visible Notifications text");
  return out;
}

/** JSX opening tags whose href points at a notifications page and that could prefetch it. */
function unsafeNotificationLinks(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/<([A-Za-z][\w.]*)\b((?:[^>"'{}]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})*)>/g)) {
    const [tag, name, attrs] = m;
    const href = /\bhref=(\{(?:[^{}]|\{[^{}]*\})*\}|"[^"]*"|'[^']*')/.exec(attrs)?.[1] ?? "";
    if (!/notification/i.test(href)) continue;
    const safe = name === "a" || name === "NotificationBell" || (name === "Link" && /\bprefetch=\{false\}/.test(attrs));
    if (!safe) out.push(tag.replace(/\s+/g, " ").slice(0, 90));
  }
  return out;
}

/** Nav link objects ({ href: "...notifications", ... }) not rendered as a plain <a> or the bell. */
function unsafeNavObjects(src: string): string[] {
  return Array.from(src.matchAll(/\{\s*href:\s*["'`][^"'`]*notifications[^"'`]*["'`][^{}]*\}/g))
    .map((m) => m[0])
    .filter((o) => !/\b(?:bell|plain):\s*true\b/.test(o));
}

/** Removed names and copy that must not come back anywhere in src/. */
const REMOVED = [
  "Mark all as read",
  "markCleaningNotificationsReadAction",
  "markCleanerNotificationsReadAction",
  "NOTIFICATION_FIELDS",
  "parseUpToId",
  "unreadLabel",
];
function removedNames(src: string): string[] {
  return REMOVED.filter((n) => src.includes(n));
}

// ─────────────────────────────────────────────────────────────────────────────
section("1. Bell label and count (pure)");
assert(bellLabel(0) === "Notifications", 'bellLabel(0) is "Notifications"');
assert(bellLabel(1) === "Notifications, 1 unread", 'bellLabel(1) is "Notifications, 1 unread"');
assert(bellLabel(12) === "Notifications, 12 unread", 'bellLabel(12) is "Notifications, 12 unread"');
assert(bellCount(0) === null && bellCount(1) === "1" && bellCount(12) === "12" && bellCount(150) === "99+", "bellCount: none, 1, 12, 99+");

section("2. NotificationBell renders a labelled plain <a>");
for (const count of [0, 1, 12, 150]) {
  const html = bell({ href: "/cleaning/notifications", count, className: "btn btn-quiet" });
  const found = bellMarkupOffenders(html, count);
  assert(found.length === 0, `count ${count}: plain <a>, aria-label, aria-hidden SVG, badge only when unread${found.length ? ` (${found.join(", ")})` : ""}`);
}
const zero = bell({ href: "/cleaner/notifications" });
assert(!/unread/.test(zero) && !/<span\b/.test(zero), "no count: no 'unread' in the label and no badge");
assert(/^<a href="\/cleaner\/notifications" aria-label="Notifications">/.test(zero), "no count, no class: the nav form of the bell");
assert(/aria-current="page"/.test(bell({ href: "/cleaner/notifications", current: true })), "current: aria-current=\"page\"");
assert(!/aria-current/.test(zero), "not current: no aria-current");
assert(/class="btn btn-quiet"/.test(bell({ href: "/cleaning/notifications", count: 3, className: "btn btn-quiet" })), "className is passed through (48px btn tap target)");
const BELL_NEGATIVES: Array<[string, string, number]> = [
  ["a next/link-style wrapper", '<span><a href="/x" aria-label="Notifications, 2 unread"><svg aria-hidden="true" focusable="false" stroke="currentColor"></svg><span class="tag tag-pink">2</span></a></span>', 2],
  ["a label without the count", '<a href="/x" aria-label="Notifications"><svg aria-hidden="true" focusable="false" stroke="currentColor"></svg><span class="tag tag-pink">2</span></a>', 2],
  ["a non-hidden SVG", '<a href="/x" aria-label="Notifications, 2 unread"><svg focusable="false" stroke="currentColor"></svg><span class="tag tag-pink">2</span></a>', 2],
  ["a badge with nothing unread", '<a href="/x" aria-label="Notifications"><svg aria-hidden="true" focusable="false" stroke="currentColor"></svg><span class="tag tag-pink">0</span></a>', 0],
  ["no badge when unread", '<a href="/x" aria-label="Notifications, 2 unread"><svg aria-hidden="true" focusable="false" stroke="currentColor"></svg></a>', 2],
  ["visible Notifications text", '<a href="/x" aria-label="Notifications">Notifications</a>', 0],
];
for (const [name, html, count] of BELL_NEGATIVES) {
  assert(bellMarkupOffenders(html, count).length > 0, `negative: ${name} is flagged`);
}

section("3. NotificationBell source");
const BELL_FILE = "src/components/NotificationBell.tsx";
const BELL = CODE[BELL_FILE] ?? "";
assert(BELL !== "", `${BELL_FILE} exists`);
assert(!/["']use client["']/.test(BELL), "server component (no \"use client\")");
const bellImports = Array.from(BELL.matchAll(/from\s+["']([^"']+)["']/g)).map((m) => m[1]);
assert(
  JSON.stringify(bellImports) === JSON.stringify(["@/lib/cleaning-notifications"]),
  `imports only @/lib/cleaning-notifications: no next/link, no icon library (imports: ${bellImports.join(", ") || "none"})`
);
assert(!/[^\x00-\x7F]/.test(RAW[BELL_FILE] ?? ""), "ASCII only (no emoji bell)");
assert(!/<Link\b/.test(BELL) && /<a href=\{href\}/.test(BELL), "renders <a href={href}>, never <Link");

section("4. One bell per screen");
assert(
  /<NotificationBell href="\/cleaning\/notifications" count=\{unread\}/.test(CODE["src/app/cleaning/page.tsx"] ?? ""),
  "/cleaning (no nav bell for boarders) renders the page-head bell with its unread count"
);
const TOPBAR = CODE["src/components/TopBar.tsx"] ?? "";
const bellBranch = TOPBAR.indexOf("if (l.bell) return <NotificationBell");
assert(bellBranch !== -1 && bellBranch < TOPBAR.indexOf("<Link key={l.href}"), "TopBar renders a bell link with NotificationBell before any <Link branch");
assert(/<NotificationBell key=\{l\.href\} href=\{l\.href\} count=\{unread\}/.test(TOPBAR), "TopBar passes its unread prop to the nav bell");
const NAV_BELLS = CLEANER_NAV_LINKS.filter((l) => "bell" in l && l.bell === true);
assert(
  NAV_BELLS.length === 1 && NAV_BELLS[0].href === "/cleaner/notifications",
  "the cleaner nav has exactly one bell entry, for /cleaner/notifications"
);

/** Bells a page source renders: its own <NotificationBell tags plus one per bell entry of each TopBar given the cleaner nav. */
function bellsRendered(src: string, navBells: number): number {
  const own = (src.match(/<NotificationBell\b/g) ?? []).length;
  const navBars = Array.from(src.matchAll(/<TopBar\b[\s\S]*?\/>/g)).filter((m) => m[0].includes("links={CLEANER_NAV_LINKS}")).length;
  return own + navBars * navBells;
}
/** The unread prop a page passes to its nav TopBar ("" when it passes none). */
function navUnreadProp(src: string): string {
  const bar = Array.from(src.matchAll(/<TopBar\b[\s\S]*?\/>/g)).find((m) => m[0].includes("links={CLEANER_NAV_LINKS}"))?.[0] ?? "";
  return /\bunread=\{([^}]*)\}/.exec(bar)?.[1] ?? "";
}
const COUNT_READ = /const unread = await countCleanerUnread\(cleaner\.cleanerUserId\)\.catch\(\(\) => 0\);/;
const CLEANER_SCREENS: Array<[string, string, boolean]> = [
  ["/cleaner", "src/app/cleaner/page.tsx", true],
  ["/cleaner/slots", "src/app/cleaner/slots/page.tsx", true],
  ["/cleaner/notifications", "src/app/cleaner/notifications/page.tsx", false],
];
for (const [route, file, counted] of CLEANER_SCREENS) {
  const src = CODE[file] ?? "";
  const n = bellsRendered(src, NAV_BELLS.length);
  assert(n === 1, `${route} renders exactly one NotificationBell (the nav bell) (found ${n})`);
  assert(!/<NotificationBell\b/.test(src), `${route} has no page-head bell`);
  if (counted) {
    assert(COUNT_READ.test(src), `${route} reads countCleanerUnread(cleaner.cleanerUserId).catch(() => 0)`);
    assert(src.indexOf("safeExpirySweep(") < src.search(COUNT_READ), `${route} counts after the expiry sweep`);
    assert(navUnreadProp(src) === "unread", `${route} passes unread={unread} to the nav bell`);
  } else {
    assert(navUnreadProp(src) === "" && !/countCleanerUnread/.test(src), `${route} passes no unread count: the page marks every listed row read and shows them as New`);
  }
}
const DOUBLED = `<TopBar area="Cleaning" links={CLEANER_NAV_LINKS} unread={unread} />\n<NotificationBell href="/cleaner/notifications" count={unread} className="btn btn-quiet" />`;
assert(bellsRendered(DOUBLED, NAV_BELLS.length) === 2, "negative: a page-head bell next to the nav bell counts as two");
assert(navUnreadProp('<TopBar links={CLEANER_NAV_LINKS} current="/cleaner/slots" />') === "", "negative: a nav without unread is detected");
assert(!COUNT_READ.test("const unread = await countCleanerUnread(cleaner.cleanerUserId);"), "negative: a count without .catch( is flagged");

const navAt = (unread: number) =>
  renderToStaticMarkup(
    React.createElement(TopBar, { area: "Cleaning", home: "/cleaner", links: CLEANER_NAV_LINKS, current: "/cleaner/notifications", unread })
  );
const nav = navAt(0);
assert(
  /<a href="\/cleaner\/notifications" aria-label="Notifications" aria-current="page"><svg aria-hidden="true" focusable="false"/.test(nav),
  "the rendered cleaner nav shows the bell (labelled, current) instead of the word Notifications"
);
assert(!/>Notifications</.test(nav) && !/<span\b/.test(nav.replace(/<a class="mark"[\s\S]*?<\/a>/, "")), "unread 0: no visible Notifications text and no badge");
const nav12 = navAt(12);
assert(
  /<a href="\/cleaner\/notifications" aria-label="Notifications, 12 unread"[^>]*>[\s\S]*<span class="tag tag-pink" aria-hidden="true">12<\/span><\/a>/.test(nav12),
  "unread 12: the nav bell reads \"Notifications, 12 unread\" and shows a 12 badge"
);
assert((nav12.match(/aria-label="Notifications/g) ?? []).length === 1, "the rendered nav has exactly one bell");
const users = SRC_FILES.filter((f) => /<NotificationBell\b/.test(CODE[f])).sort();
assert(
  JSON.stringify(users) === JSON.stringify(["src/app/cleaning/page.tsx", "src/components/TopBar.tsx"]),
  `NotificationBell is used only by /cleaning and TopBar (found: ${users.join(", ")})`
);
const svgFiles = SRC_FILES.filter((f) => /<svg\b/.test(CODE[f]));
assert(JSON.stringify(svgFiles) === JSON.stringify([BELL_FILE]), `the bell SVG lives only in NotificationBell (found: ${svgFiles.join(", ")})`);

section("5. Prefetch safety: no background render of a notifications page");
const unsafe = SRC_FILES.flatMap((f) => unsafeNotificationLinks(CODE[f]).map((t) => `${f}: ${t}`));
assert(unsafe.length === 0, `every href to a notifications page is a plain <a>, the bell or <Link prefetch={false}> (unsafe: ${unsafe.join("; ") || "none"})`);
const navUnsafe = SRC_FILES.flatMap((f) => unsafeNavObjects(CODE[f]).map((o) => `${f}: ${o}`));
assert(navUnsafe.length === 0, `every nav link object to a notifications page is bell: true or plain: true (unsafe: ${navUnsafe.join("; ") || "none"})`);
const hrefCount = SRC_FILES.reduce((n, f) => n + (CODE[f].match(/href=(?:"[^"]*notifications"|\{[^}]*notifications[^}]*\})/g) ?? []).length, 0);
assert(hrefCount >= 1, `the sweep found the notification href it guards (${hrefCount})`);
const navObjects = SRC_FILES.reduce((n, f) => n + (CODE[f].match(/\{\s*href:\s*["'`][^"'`]*notifications/g) ?? []).length, 0);
assert(navObjects >= 1, `the sweep found the nav link object it guards (${navObjects})`);
assert(unsafeNotificationLinks('<Link href="/cleaner/notifications" className="btn">Go</Link>').length === 1, "negative: a prefetching <Link> is flagged");
assert(unsafeNotificationLinks("<Link href={NOTIFICATION_PATHS.student}>Go</Link>").length === 1, "negative: a <Link> to NOTIFICATION_PATHS is flagged");
assert(
  unsafeNotificationLinks('<Link\n  href={cleanerHref("notifications", {})}\n  className="btn"\n>').length === 1,
  "negative: a multi-line <Link> to a notifications href is flagged"
);
assert(unsafeNotificationLinks('<Link href="/cleaner/notifications" prefetch={false}>Go</Link>').length === 0, "sanity: <Link prefetch={false}> is allowed");
assert(unsafeNotificationLinks('<a href="/cleaning/notifications" className="btn">Go</a>').length === 0, "sanity: a plain <a> is allowed");
assert(unsafeNavObjects('{ href: "/cleaner/notifications", label: "Notifications" }').length === 1, "negative: a nav object rendered as <Link> is flagged");
const refreshers = SRC_FILES.filter((f) => /router\.(?:refresh|prefetch|push|replace)\(/.test(CODE[f]));
assert(
  refreshers.every((f) => !/notifications/i.test(CODE[f])),
  `no router.refresh/prefetch/push/replace file mentions a notifications page (files: ${refreshers.join(", ") || "none"})`
);
assert(SRC_FILES.every((f) => !/router\.prefetch\(/.test(CODE[f])), "nothing calls router.prefetch(");
const livePages = SRC_FILES.filter((f) => /<CleanerLiveRefresh\b|<DeskLiveUpdates\b/.test(CODE[f]));
assert(
  livePages.every((f) => !/notifications\/page\.tsx$/.test(f)),
  `no notifications page renders a live refresh (live pages: ${livePages.join(", ") || "none"})`
);

section("6. Mark all as read is gone");
const leftovers = SRC_FILES.flatMap((f) => removedNames(RAW[f]).map((n) => `${f}: ${n}`));
assert(leftovers.length === 0, `no ${REMOVED.join(", ")} anywhere in src/ (found: ${leftovers.join("; ") || "none"})`);
assert(removedNames('<button type="submit">Mark all as read</button>').length === 1, "negative: the old button copy is flagged");
assert(removedNames("export async function markCleanerNotificationsReadAction() {}").length === 1, "negative: the old cleaner action is flagged");
const markers = SRC_FILES.filter((f) => /\bmarkNotificationsRead\(/.test(CODE[f])).sort();
assert(
  JSON.stringify(markers) ===
    JSON.stringify(["src/app/cleaner/notifications/page.tsx", "src/app/cleaning/notifications/page.tsx", "src/lib/notifications-db.ts"]),
  `markNotificationsRead( is called only by the two notifications pages (and defined in notifications-db) (found: ${markers.join(", ")})`
);

console.log(`\n═══════════════════════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.error(`\n❌ TESTS FAILED`);
  process.exit(1);
} else {
  console.log(`\n✅ ALL TESTS PASSED`);
}
