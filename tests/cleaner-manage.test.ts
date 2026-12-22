/**
 * Admin cleaner account management test (v3.0 Phase 1, Plan 1.6, REQ-43, NFR-11).
 * Source-level checks, no DB:
 * 1. src/actions/cleaning-manage.ts: create validates with parseCreateCleanerInput
 *    and inserts displayName and phone; create/reset/toggle audit with the right
 *    CLEANER_AUDIT_ACTIONS and CLEANER_AUDIT_TARGET and never log a secret;
 *    every action revalidates /admin/cleaning; a 23505 insert error maps to
 *    "Username already exists.".
 * 2. /admin/cleaning page: verified admin guard, force-dynamic, and a select of
 *    exactly the six safe columns (never passwordHash, never a bare .select()).
 * 3. Client components: "use client", no value import from @/db, the modal's
 *    username / displayName (required) / phone (tel, optional) inputs.
 * 4. AdminNav links "Cleaning".
 * 5. DESIGN.md rules over the three new TSX files.
 * 6. Every matcher is shown to fail on a negative sample.
 * Run: npx tsx tests/cleaner-manage.test.ts
 */
import { readFileSync } from "fs";
import path from "path";

let passed = 0;
let failed = 0;

function assert(condition: boolean | undefined | null, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf-8");

// ─────────────────────────────────────────────────────────────────────────────
// MATCHERS (pure, string in, answer out)
// ─────────────────────────────────────────────────────────────────────────────

/** Body of `export async function NAME`, up to the first top-level `}` (column 0). */
function functionBody(src: string, name: string): string | null {
  const m = new RegExp(`export async function ${name}\\b`).exec(src);
  if (!m) return null;
  const rest = src.slice(m.index);
  const end = rest.search(/\n\}/);
  return end === -1 ? rest : rest.slice(0, end + 2);
}

/**
 * The balanced `{ ... }` starting at the first `{` at or after `from`, or null.
 * Quotes and template strings are skipped so braces inside them do not count.
 */
function balancedBraces(src: string, from: number): string | null {
  const start = src.indexOf("{", from);
  if (start === -1) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/** The argument object text of every `recordAuditLog({ ... })` call in `src`. */
function auditCalls(src: string): string[] {
  const out: string[] = [];
  const re = /recordAuditLog\(\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const obj = balancedBraces(src, m.index);
    if (obj) out.push(obj);
  }
  return out;
}

const SECRET_WORDS = /password|passwordHash|generatedPassword|oneTimePassword/i;

/** True when an audit call's `details` object names a secret. */
function auditLeaksSecret(callText: string): boolean {
  const idx = callText.search(/\bdetails\s*:/);
  if (idx === -1) return false;
  const details = balancedBraces(callText, idx);
  // A non-object details value (e.g. `details: secretThing`) is judged on its expression.
  const expr = details ?? callText.slice(idx);
  return SECRET_WORDS.test(expr);
}

/** True when an audit call uses `CLEANER_AUDIT_ACTIONS.<key>` and `CLEANER_AUDIT_TARGET`. */
function auditUses(callText: string, key: string): boolean {
  return (
    new RegExp(`\\baction\\s*:[^,]*CLEANER_AUDIT_ACTIONS\\.${key}\\b`).test(callText) &&
    /\btargetType\s*:\s*CLEANER_AUDIT_TARGET\b/.test(callText)
  );
}

/** True when `.insert(cleanerUsers).values({...})` lists every given field. */
function insertsFields(body: string, fields: string[]): boolean {
  const m = /\.insert\(\s*cleanerUsers\s*\)\s*\.values\(/.exec(body);
  if (!m) return false;
  const values = balancedBraces(body, m.index + m[0].length - 1);
  if (!values) return false;
  return fields.every((f) => new RegExp(`\\b${f}\\b`).test(values));
}

/**
 * True when a `catch` block in `body` checks for 23505 (directly, or through a
 * helper defined in `src` that checks it) and returns "Username already exists."
 * (as a literal or a const of `src` holding that literal).
 */
function catchMapsUniqueViolation(src: string, body: string): boolean {
  const m = /catch\s*\(\s*\w+\s*\)\s*/.exec(body);
  if (!m) return false;
  const block = balancedBraces(body, m.index + m[0].length);
  if (!block) return false;

  let checks23505 = block.includes('"23505"');
  if (!checks23505) {
    for (const call of block.matchAll(/\b(\w+)\(/g)) {
      const def = new RegExp(`function ${call[1]}\\b`).exec(src);
      if (!def) continue;
      const fnBody = balancedBraces(src, def.index);
      if (fnBody && fnBody.includes('"23505"')) checks23505 = true;
    }
  }

  const ret = /return\s*\{\s*error\s*:\s*("[^"]*"|\w+)/.exec(block);
  if (!ret) return false;
  let message = ret[1];
  if (!/^["']/.test(message)) {
    const c = new RegExp(`const ${message}\\s*=\\s*("[^"]*")`).exec(src);
    message = c ? c[1] : "";
  }
  return checks23505 && message === '"Username already exists."';
}

/** The keys of the object passed to the first `.select(` in `src`; null for a bare `.select()`. */
function selectKeys(src: string): string[] | null {
  const m = /\.select\(\s*(\{)?/.exec(src);
  if (!m || !m[1]) return null;
  const obj = balancedBraces(src, m.index);
  if (!obj) return null;
  return [...obj.matchAll(/(\w+)\s*:/g)].map((k) => k[1]);
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");
}

/** True when the file's first statement is the "use client" directive. */
function startsWithUseClient(src: string): boolean {
  return /^\s*["']use client["'];?/.test(src);
}

/** Lines importing a value (not `import type`) from "@/db" or "@/db/...". */
function dbValueImports(src: string): string[] {
  return [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+["']@\/db(?:\/[^"']*)?["'];?/gm)].map(
    (m) => m[0]
  );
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

/** Opening `<button` tags with no `type=` attribute. */
function untypedButtons(src: string): string[] {
  return openingTags(src, "button").filter((t) => !/\stype=/.test(t));
}

/** The `<input>` tag whose name attribute equals `name`, or null. */
function inputNamed(src: string, name: string): string | null {
  return openingTags(src, "input").find((t) => new RegExp(`\\sname="${name}"`).test(t)) ?? null;
}

function hasRequired(tag: string): boolean {
  return /\srequired(?=[\s/>]|=\{true\})/.test(tag);
}

/** True when the text holds an em or en dash. */
function hasDash(text: string): boolean {
  return /[—–]/.test(text);
}

/** `style={{ ... }}` objects that set a colour, background, font or a literal px value. */
function badStyleObjects(src: string): string[] {
  const out: string[] = [];
  const re = /style=\{\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const obj = balancedBraces(src, m.index + "style={".length);
    if (obj && /color|background|font|\d+(\.\d+)?px/i.test(obj)) out.push(obj);
  }
  return out;
}

/** Hex colour literals such as #fff or #f3eee6. */
function hexColours(src: string): string[] {
  return [...src.matchAll(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g)].map((m) => m[0]);
}

function countPrimary(src: string): number {
  return (src.match(/\bbtn-primary\b/g) ?? []).length;
}

/** True when NAV_ITEMS holds `{ href, label }` exactly. */
function navHas(src: string, href: string, label: string): boolean {
  const m = /const NAV_ITEMS\s*=\s*\[([\s\S]*?)\];/.exec(src);
  if (!m) return false;
  return new RegExp(`\\{\\s*href:\\s*"${href.replace(/\//g, "\\/")}",\\s*label:\\s*"${label}"\\s*\\}`).test(
    m[1]
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. ACTIONS
// ─────────────────────────────────────────────────────────────────────────────
const ACTIONS_FILE = "src/actions/cleaning-manage.ts";
const actionsSrc = read(ACTIONS_FILE);
const createBody = functionBody(actionsSrc, "createCleanerUserAction") ?? "";
const resetBody = functionBody(actionsSrc, "resetCleanerPasswordAction") ?? "";
const toggleBody = functionBody(actionsSrc, "toggleCleanerStatusAction") ?? "";

console.log("\n1. Cleaner account actions");
assert(/^\s*"use server";/.test(actionsSrc), `${ACTIONS_FILE} starts with "use server"`);
assert(createBody !== "", "createCleanerUserAction exists");
assert(resetBody !== "", "resetCleanerPasswordAction exists");
assert(toggleBody !== "", "toggleCleanerStatusAction exists");
assert(createBody.includes("parseCreateCleanerInput("), "create validates with parseCreateCleanerInput(");
assert(insertsFields(createBody, ["displayName", "phone"]), "create inserts displayName and phone");
assert(/bcrypt\.hash\(\s*\w+\s*,\s*10\s*\)/.test(createBody), "create hashes with bcrypt, 10 rounds");
assert(/bcrypt\.hash\(\s*\w+\s*,\s*10\s*\)/.test(resetBody), "reset hashes with bcrypt, 10 rounds");

const createAudits = auditCalls(createBody);
const resetAudits = auditCalls(resetBody);
const toggleAudits = auditCalls(toggleBody);
assert(createAudits.length === 1 && auditUses(createAudits[0], "create"), "create audits CLEANER_AUDIT_ACTIONS.create on CLEANER_AUDIT_TARGET");
assert(resetAudits.length === 1 && auditUses(resetAudits[0], "reset"), "reset audits CLEANER_AUDIT_ACTIONS.reset on CLEANER_AUDIT_TARGET");
assert(
  toggleAudits.length === 1 && auditUses(toggleAudits[0], "activate") && auditUses(toggleAudits[0], "deactivate"),
  "toggle audits CLEANER_AUDIT_ACTIONS.activate / .deactivate on CLEANER_AUDIT_TARGET"
);
const allAudits = auditCalls(actionsSrc);
assert(allAudits.length === 3, `three audit calls in the file (found ${allAudits.length})`);
assert(allAudits.every((c) => !auditLeaksSecret(c)), "no audit details mention a password, hash or one-time password");
assert(/hasPhone\s*:/.test(createAudits[0] ?? "") && !/\bphone\s*[,}]/.test(createAudits[0] ?? ""), "create logs hasPhone, not the phone itself");

for (const [name, body] of [
  ["create", createBody],
  ["reset", resetBody],
  ["toggle", toggleBody],
] as const) {
  assert(body.includes('revalidatePath("/admin/cleaning")'), `${name} revalidates "/admin/cleaning"`);
}
assert(catchMapsUniqueViolation(actionsSrc, createBody), 'create maps a 23505 insert error to "Username already exists."');

// ─────────────────────────────────────────────────────────────────────────────
// 2. PAGE
// ─────────────────────────────────────────────────────────────────────────────
const PAGE_FILE = "src/app/admin/cleaning/page.tsx";
const pageSrc = read(PAGE_FILE);
const SAFE_COLUMNS = ["id", "username", "displayName", "phone", "isActive", "createdAt"];

console.log("\n2. /admin/cleaning page");
assert(pageSrc.includes("getVerifiedAdminSession("), "page calls getVerifiedAdminSession(");
assert(/if\s*\(\s*!session\s*\)\s*\{?\s*redirect\(\s*"\/admin\/login"\s*\)/.test(pageSrc), 'page redirects to "/admin/login" without a session');
assert(/export const dynamic\s*=\s*"force-dynamic"/.test(pageSrc), 'page exports dynamic = "force-dynamic"');
const pageKeys = selectKeys(pageSrc);
assert(pageKeys !== null && sameSet(pageKeys, SAFE_COLUMNS), `page selects exactly ${SAFE_COLUMNS.join(", ")} (found ${pageKeys?.join(", ") ?? "bare select"})`);
assert(!pageSrc.includes("passwordHash"), "page never mentions passwordHash");
assert(pageSrc.includes("<CleanerManageList users={rows} />"), "page passes the safe rows to CleanerManageList");
assert(pageSrc.includes("<CreateCleanerModal />"), "page renders CreateCleanerModal");
assert(pageSrc.includes('<AdminNav currentPath="/admin/cleaning"'), "page renders AdminNav for /admin/cleaning");

// ─────────────────────────────────────────────────────────────────────────────
// 3. CLIENT COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────
const MODAL_FILE = "src/app/admin/cleaning/CreateCleanerModal.tsx";
const LIST_FILE = "src/app/admin/cleaning/CleanerManageList.tsx";
const modalSrc = read(MODAL_FILE);
const listSrc = read(LIST_FILE);

console.log("\n3. Client components");
for (const [file, src] of [
  [MODAL_FILE, modalSrc],
  [LIST_FILE, listSrc],
] as const) {
  assert(startsWithUseClient(src), `${file} starts with "use client"`);
  assert(dbValueImports(src).length === 0, `${file} imports no value from "@/db"`);
  assert(!src.includes("passwordHash"), `${file} never mentions passwordHash`);
}
const usernameInput = inputNamed(modalSrc, "username");
const nameInput = inputNamed(modalSrc, "displayName");
const phoneInput = inputNamed(modalSrc, "phone");
assert(usernameInput !== null, "modal has a username input");
assert(nameInput !== null && hasRequired(nameInput), "modal has a required displayName input");
assert(
  phoneInput !== null && /\stype="tel"/.test(phoneInput) && !hasRequired(phoneInput),
  'modal has an optional phone input with type="tel"'
);
assert(modalSrc.includes("/cleaner/login"), "modal success view shows the /cleaner/login page");
assert(/\bisActive\b/.test(listSrc) && listSrc.includes("Not set"), 'list shows status and "Not set" for a missing phone');

// ─────────────────────────────────────────────────────────────────────────────
// 4. NAV
// ─────────────────────────────────────────────────────────────────────────────
const navSrc = read("src/app/admin/AdminNav.tsx");

console.log("\n4. Admin nav");
assert(navHas(navSrc, "/admin/cleaning", "Cleaning"), 'NAV_ITEMS has { href: "/admin/cleaning", label: "Cleaning" }');
assert(navHas(navSrc, "/admin/pantry", "Pantry"), 'NAV_ITEMS has { href: "/admin/pantry", label: "Pantry" }');
assert(
  !navHas('const NAV_ITEMS = [\n  { href: "/admin/cleaning", label: "Cleaning" },\n];', "/admin/pantry", "Pantry"),
  "negative sample: navHas is false for a nav without Pantry"
);
{
  const navSlice = /const NAV_ITEMS\s*=\s*\[([\s\S]*?)\];/.exec(navSrc)?.[1] ?? "";
  const hrefs = [...navSlice.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
  const cleaningAt = hrefs.indexOf("/admin/cleaning");
  assert(
    cleaningAt !== -1 && hrefs[cleaningAt + 1] === "/admin/pantry",
    `NAV_ITEMS has Pantry right after Cleaning (got ${hrefs.join(", ")})`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. DESIGN RULES
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n5. DESIGN.md rules over the new TSX files");
for (const [file, src] of [
  [PAGE_FILE, pageSrc],
  [MODAL_FILE, modalSrc],
  [LIST_FILE, listSrc],
] as const) {
  const untyped = untypedButtons(src);
  assert(untyped.length === 0, `${file}: every <button> has a type${untyped.length ? ` (missing: ${untyped.join(" | ")})` : ""}`);
  assert(!hasDash(src), `${file}: no em or en dash`);
  assert(badStyleObjects(src).length === 0, `${file}: no inline colour, background, font or px style`);
  assert(hexColours(src).length === 0, `${file}: no hex colour`);
}
assert(countPrimary(modalSrc) <= 2, `modal has at most 2 btn-primary (found ${countPrimary(modalSrc)})`);
assert(countPrimary(pageSrc) === 0, "page has no btn-primary");
assert(countPrimary(listSrc) === 0, "list has no btn-primary");
assert(openingTags(modalSrc, "button").length >= 5, "button tag matcher finds the modal's buttons");

// ─────────────────────────────────────────────────────────────────────────────
// 6. NEGATIVE SAMPLES (every matcher can fail)
// ─────────────────────────────────────────────────────────────────────────────
console.log("\n6. Negative samples are flagged");
assert(auditLeaksSecret("{ actorId: a, details: { username, generatedPassword } }"), "details: { username, generatedPassword } is flagged");
assert(auditLeaksSecret("{ details: { username, passwordHash: h } }"), "details with passwordHash is flagged");
assert(!auditLeaksSecret("{ action: CLEANER_AUDIT_ACTIONS.reset, details: { username } }"), "details: { username } is clean");
assert(untypedButtons('<button className="btn">Go</button>').length === 1, '<button className="btn"> is flagged');
assert(untypedButtons('<button onClick={() => x > 1} className="btn">Go</button>').length === 1, "an untyped button with => in a handler is flagged");
assert(untypedButtons('<button type="button" onClick={() => go()}>Go</button>').length === 0, "a typed button passes");
assert(selectKeys("db.select().from(cleanerUsers)") === null, "db.select().from(cleanerUsers) is flagged");
assert(
  !sameSet(selectKeys("db.select({ id: c.id, username: c.username, displayName: c.displayName, phone: c.phone, isActive: c.isActive, passwordHash: c.passwordHash })") ?? [], SAFE_COLUMNS),
  "a select including passwordHash is flagged"
);
assert(hasDash("Name — required"), '"Name — required" is flagged');
assert(hasDash("6 – 9"), "an en dash is flagged");
assert(!hasDash("3 to 30 characters: a-z 0-9 . _ -"), "a plain hyphen is allowed");
assert(!auditUses("{ action: CLEANER_AUDIT_ACTIONS.create, targetType: \"cleaner_user\" }", "create"), "a literal targetType is flagged");
assert(!auditUses("{ action: CLEANER_AUDIT_ACTIONS.reset, targetType: CLEANER_AUDIT_TARGET }", "create"), "the wrong audit action is flagged");
assert(!insertsFields(".insert(cleanerUsers).values({ username, passwordHash })", ["displayName", "phone"]), "an insert without displayName and phone is flagged");
assert(
  !catchMapsUniqueViolation("", "try { x } catch (error) {\n    throw error;\n  }"),
  "a catch that only rethrows is flagged"
);
assert(
  !catchMapsUniqueViolation("", 'try { x } catch (error) {\n    if (error.code === "23505") return { error: "Something went wrong." };\n  }'),
  "a 23505 catch with the wrong message is flagged"
);
assert(
  catchMapsUniqueViolation("", 'try { x } catch (error) {\n    if (error.code === "23505") return { error: "Username already exists." };\n    throw error;\n  }'),
  "an inline 23505 catch with the right message passes"
);
assert(!startsWithUseClient('import x from "y";\n"use client";'), "a late \"use client\" is flagged");
assert(dbValueImports('import { db } from "@/db";').length === 1, 'import { db } from "@/db" is flagged');
assert(dbValueImports('import { cleanerUsers } from "@/db/schema";').length === 1, 'a value import from "@/db/schema" is flagged');
assert(dbValueImports('import type { CleanerUser } from "@/db/schema";').length === 0, "import type from @/db/schema is allowed");
assert(!hasRequired('<input name="phone" type="tel" />'), "an input without required is not required");
assert(hasRequired('<input name="displayName" required />'), "a required input is detected");
assert(badStyleObjects('<div style={{ color: "red" }}>').length === 1, "an inline colour style is flagged");
assert(badStyleObjects('<div style={{ marginTop: "12px" }}>').length === 1, "an inline px style is flagged");
assert(badStyleObjects('<div style={{ justifyContent: "flex-end" }}>').length === 0, "justifyContent style is allowed");
assert(hexColours('className="x" data-c="#f3eee6"').length === 1, "a hex colour is flagged");
assert(countPrimary('"btn btn-primary" "btn btn-primary" "btn btn-primary"') === 3, "btn-primary counter counts");
assert(!navHas('const NAV_ITEMS = [\n  { href: "/admin/canteen", label: "Canteen" },\n];', "/admin/cleaning", "Cleaning"), "a nav without Cleaning is flagged");

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
