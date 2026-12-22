/**
 * Server-Action Guard Audit (Plan 5.1, NFR-08).
 * Reads source files only (no database). Server actions can be POSTed to any
 * path, so middleware path checks do not protect them: every exported action
 * that is not a login/logout must start with a role-checked guard whose result
 * is checked. This suite fails when:
 *   - a "use server" directive appears outside src/actions/ (inline actions
 *     would escape the audit),
 *   - a new action file is not classified in ROLE_BY_FILE,
 *   - an action's first `await` is not one of its file's role guards, or the
 *     guard result is never null-checked,
 *   - an action file calls the raw `getSession(` / `verifyToken(`,
 *   - a getter in src/lib/auth.ts stops calling `withRole(`.
 * Run: npx tsx tests/server-action-guards.test.ts
 */
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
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
const SRC = path.join(ROOT, "src");
const ACTIONS_DIR = path.join(SRC, "actions");

function read(abs: string): string {
  return readFileSync(abs, "utf-8").replace(/^﻿/, "");
}

/** Repo-relative path with forward slashes. */
function rel(abs: string): string {
  return path.relative(ROOT, abs).split(path.sep).join("/");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(abs);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT RULES
// ─────────────────────────────────────────────────────────────────────────────
type Role = "admin" | "boarder" | "canteen" | "smc" | "cleaner";

const ROLE_BY_FILE: Record<string, Role> = {
  "admin-auth.ts": "admin",
  "admin-menu.ts": "admin",
  "canteen-manage.ts": "admin",
  "cleaning-manage.ts": "admin",
  "cleaning-schedule.ts": "admin",
  "complaint-moderation.ts": "admin",
  "gala-manage.ts": "admin",
  "lockout-actions.ts": "admin",
  "roster-actions.ts": "admin",
  "smc-manage.ts": "admin",
  "boarder-auth.ts": "boarder",
  "complaints.ts": "boarder",
  "canteen-orders.ts": "boarder",
  "cleaning-boarder.ts": "boarder",
  "pantry-boarder.ts": "boarder",
  "pantry-admin.ts": "admin",
  "canteen-auth.ts": "canteen",
  "canteen-desk.ts": "canteen",
  "canteen-menu.ts": "canteen",
  "smc-auth.ts": "smc",
  "smc-cleaning.ts": "smc",
  "pantry-smc.ts": "smc",
  "cleaner-auth.ts": "cleaner",
  "cleaner-todo.ts": "cleaner",
};

const GUARDS_BY_ROLE: Record<Role, string[]> = {
  admin: ["getAdminSession", "getVerifiedAdminSession", "getActiveAdmin"],
  boarder: ["getBoarderSession", "getVerifiedBoarderSession"],
  canteen: [
    "getCanteenSession",
    "getVerifiedCanteenSession",
    "getActiveCanteenStaff",
    "requireActiveCanteenStaff",
  ],
  smc: ["getSmcSession", "getVerifiedSmcSession", "getActiveSmcUser"],
  cleaner: ["getCleanerSession", "getVerifiedCleanerSession", "getActiveCleaner"],
};

/**
 * Plan 6.1: per-file override that NARROWS GUARDS_BY_ROLE. Every non-public
 * action in these files must start with exactly one of the listed guards. The
 * v3.0 cleaner and SMC mutation files must use the account-active guards (the
 * role getters alone would let a deactivated account with an unexpired session
 * keep mutating).
 */
const REQUIRED_GUARD_BY_FILE: Record<string, string[]> = {
  "cleaner-todo.ts": ["getActiveCleaner"],
  "smc-cleaning.ts": ["getActiveSmcUser"],
  "cleaning-boarder.ts": ["getVerifiedBoarderSession"],
  "pantry-boarder.ts": ["getVerifiedBoarderSession"],
  "pantry-smc.ts": ["getActiveSmcUser"],
  "pantry-admin.ts": ["getActiveAdmin"],
  "cleaning-schedule.ts": ["getVerifiedAdminSession"],
};

const PUBLIC_ACTIONS = new Set([
  "loginAdminAction",
  "logoutAdminAction",
  "loginBoarderAction",
  "logoutBoarderAction",
  "loginCanteenAction",
  "logoutCanteenAction",
  "loginSmcAction",
  "logoutSmcAction",
  "loginCleanerAction",
  "logoutCleanerAction",
]);

/** Strict: the file must begin with the directive (optionally after whitespace). */
const STARTS_WITH_USE_SERVER = /^\s*["']use server["']/;
/** Loose: the directive string anywhere in a file. */
const CONTAINS_USE_SERVER = /["']use server["']/;

/** Files outside src/actions/ that contain a "use server" string. */
function useServerOutsideActions(files: { file: string; src: string }[]): string[] {
  return files
    .filter(({ file }) => !file.startsWith("src/actions/"))
    .filter(({ src }) => CONTAINS_USE_SERVER.test(src))
    .map(({ file }) => file);
}

/**
 * { name → body } for every `export async function NAME`. The body runs to the
 * first top-level closing brace (a `}` at column 0) after the declaration.
 */
function exportedBodies(src: string): Map<string, string> {
  const bodies = new Map<string, string>();
  const re = /export async function (\w+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const rest = src.slice(m.index + m[0].length);
    const end = rest.search(/\n\}/);
    bodies.set(m[1], end === -1 ? rest : rest.slice(0, end + 2));
  }
  return bodies;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Offender messages for one action file; [] when every action is guarded. */
function auditActionFile(file: string, role: Role, src: string): string[] {
  const offenders: string[] = [];
  const guards = REQUIRED_GUARD_BY_FILE[path.posix.basename(file)] ?? GUARDS_BY_ROLE[role];
  const guardAlt = guards.map(escapeRe).join("|");

  for (const [name, body] of exportedBodies(src)) {
    if (PUBLIC_ACTIONS.has(name)) continue;

    const firstAwait = body.search(/\bawait\b/);
    if (firstAwait === -1) {
      offenders.push(`${file}:${name} has no await (no guard)`);
      continue;
    }
    const atFirst = body.slice(firstAwait).match(new RegExp(`^await\\s+(${guardAlt})\\s*\\(`));
    if (!atFirst) {
      const snippet = body.slice(firstAwait, firstAwait + 50).replace(/\s+/g, " ");
      offenders.push(`${file}:${name} first await is not a ${role} guard (${guards.join(" | ")}) ("${snippet}")`);
      continue;
    }

    const assigned = body.match(new RegExp(`const\\s+(\\w+)\\s*=\\s*await\\s+(?:${guardAlt})\\s*\\(`));
    if (!assigned) {
      offenders.push(`${file}:${name} does not assign its guard result (const x = await guard(...))`);
      continue;
    }
    const checked = new RegExp(`if\\s*\\(\\s*!\\s*${escapeRe(assigned[1])}\\b`).test(body);
    if (!checked) {
      offenders.push(`${file}:${name} never checks "if (!${assigned[1]})"`);
    }
  }
  return offenders;
}

/** Body of a (possibly non-exported) function NAME, to its top-level `}`. */
function functionSource(src: string, name: string): string {
  const m = new RegExp(`(?:export\\s+)?async function ${name}\\s*\\(`).exec(src);
  if (!m) return "";
  const rest = src.slice(m.index);
  const end = rest.search(/\n\}/);
  return end === -1 ? rest : rest.slice(0, end + 2);
}

const RAW_GET_SESSION = /(?<![\w$])getSession\s*\(/;
const RAW_VERIFY_TOKEN = /(?<![\w$])verifyToken\s*\(/;

// ─────────────────────────────────────────────────────────────────────────────
// v3.0 PAGE AUDIT (Plan 6.1)
// ─────────────────────────────────────────────────────────────────────────────
/** The trees whose page.tsx files are discovered by walking (never listed by hand). */
const V3_PAGE_TREES = ["src/app/cleaning", "src/app/cleaner", "src/app/smc/cleaning", "src/app/admin/cleaning"];

interface PageRule {
  label: string;
  /** Closed-world: a page under the trees that matches no rule is an offender. */
  match: RegExp;
  /** First await of the default export, assigned and checked, with a redirect. */
  guard: string;
  /** Second await: the account-active guard, assigned and checked, before any sweep. */
  active?: string;
  /** Login page: the guard result redirects when PRESENT (`if (x)`). */
  login?: boolean;
}

const PAGE_RULES: PageRule[] = [
  { label: "boarder", match: /^src\/app\/cleaning\/(?:notifications\/)?page\.tsx$/, guard: "getVerifiedBoarderSession" },
  { label: "cleaner login", match: /^src\/app\/cleaner\/login\/page\.tsx$/, guard: "getCleanerSession", login: true },
  {
    label: "cleaner",
    match: /^src\/app\/cleaner\/(?:(?:slots|notifications)\/)?page\.tsx$/,
    guard: "getCleanerSession",
    active: "getActiveCleaner",
  },
  { label: "smc", match: /^src\/app\/smc\/cleaning\/page\.tsx$/, guard: "getSmcSession", active: "getActiveSmcUser" },
  {
    label: "admin",
    match: /^src\/app\/admin\/cleaning\/(?:(?:schedule|bookings|bookings\/\[id\]|approvals|slots|audit)\/)?page\.tsx$/,
    guard: "getVerifiedAdminSession",
  },
];

/**
 * Body of `export default async function ...` to its top-level closing `}`;
 * "" when absent. The end is a column-0 `}` ALONE on its line, so a multi-line
 * props signature (`}: {` / `}) {` at column 0) does not end the slice early.
 */
function defaultExportBody(src: string): string {
  const start = src.search(/export default async function\b/);
  if (start === -1) return "";
  const rest = src.slice(start);
  const end = rest.search(/\n\}[ \t]*\r?(?:\n|$)/);
  return end === -1 ? rest : rest.slice(0, end + 2);
}

/**
 * Checks `const x = await GUARD(` sits exactly at `awaitAt`, and that the next
 * non-blank line is `if (!x)` (or `if (x)` when `present`). With `redirectWithin`,
 * a `redirect(` must appear in that line or the next `redirectWithin` lines.
 * Returns an offender message or null.
 */
function checkGuardAt(
  body: string,
  awaitAt: number,
  guard: string,
  opts: { present?: boolean; redirectWithin?: number }
): string | null {
  const re = new RegExp(`const\\s+(\\w+)\\s*=\\s*await\\s+${escapeRe(guard)}\\s*\\(`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m.index + m[0].indexOf("await") === awaitAt) break;
  }
  if (!m) return `does not assign ${guard} (const x = await ${guard}(...))`;
  const v = escapeRe(m[1]);
  const afterLine = body.indexOf("\n", m.index);
  const lines = (afterLine === -1 ? "" : body.slice(afterLine + 1)).split("\n").filter((l) => l.trim() !== "");
  const ifRe = opts.present
    ? new RegExp(`^\\s*if\\s*\\(\\s*${v}\\s*\\)`)
    : new RegExp(`^\\s*if\\s*\\(\\s*!\\s*${v}\\s*\\)`);
  if (!lines.length || !ifRe.test(lines[0])) {
    return `never checks "if (${opts.present ? "" : "!"}${m[1]})" right after ${guard}`;
  }
  if (opts.redirectWithin !== undefined) {
    const win = lines.slice(0, opts.redirectWithin + 1).join("\n");
    if (!/\bredirect\s*\(/.test(win)) return `the ${guard} check does not redirect( within ${opts.redirectWithin} lines`;
  }
  return null;
}

/** Offender messages for one v3.0 page; [] when it starts with its tree's guard. */
function auditPage(file: string, src: string): string[] {
  const rule = PAGE_RULES.find((r) => r.match.test(file));
  if (!rule) return [`${file}: unclassified v3.0 page (add a PAGE_RULES entry with its guard)`];
  const body = defaultExportBody(src);
  if (!body) return [`${file}: no \`export default async function\``];

  const awaits: number[] = [];
  const awaitRe = /\bawait\b/g;
  let a: RegExpExecArray | null;
  while ((a = awaitRe.exec(body)) !== null) awaits.push(a.index);

  const startsWith = (at: number | undefined, fn: string) =>
    at !== undefined && new RegExp(`^await\\s+${escapeRe(fn)}\\s*\\(`).test(body.slice(at));
  const snippet = (at: number | undefined) =>
    at === undefined ? "none" : `"${body.slice(at, at + 50).replace(/\s+/g, " ")}"`;

  if (!startsWith(awaits[0], rule.guard)) {
    return [`${file}: first await is not ${rule.guard}( (${rule.label}) (${snippet(awaits[0])})`];
  }
  const guardIssue = checkGuardAt(body, awaits[0], rule.guard, { present: rule.login, redirectWithin: 3 });
  if (guardIssue) return [`${file}: ${guardIssue}`];

  if (rule.active) {
    if (!startsWith(awaits[1], rule.active)) {
      return [`${file}: second await is not ${rule.active}( (${rule.label}) (${snippet(awaits[1])})`];
    }
    const activeIssue = checkGuardAt(body, awaits[1], rule.active, {});
    if (activeIssue) return [`${file}: ${activeIssue}`];
    const sweep = body.search(/\bsafeExpirySweep\s*\(/);
    if (sweep !== -1 && sweep < awaits[1]) return [`${file}: safeExpirySweep( runs before ${rule.active}(`];
  }
  return [];
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────
function runTests() {
  console.log("🧪 Server-action guard audit\n");

  const allFiles = walk(SRC).map((abs) => ({ file: rel(abs), src: read(abs) }));
  const actionFiles = readdirSync(ACTIONS_DIR)
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .sort();
  const actionSrc = new Map(actionFiles.map((f) => [f, read(path.join(ACTIONS_DIR, f))]));

  // ── 1. "use server" placement ─────────────────────────────────────────────
  console.log("1. \"use server\" directive placement");
  const outside = useServerOutsideActions(allFiles);
  assert(outside.length === 0, `no "use server" outside src/actions/${outside.length ? ` (found: ${outside.join(", ")})` : ""}`);
  for (const f of actionFiles) {
    assert(STARTS_WITH_USE_SERVER.test(actionSrc.get(f)!), `src/actions/${f} starts with "use server"`);
  }

  // ── 2. Classification ─────────────────────────────────────────────────────
  console.log("\n2. Every action file is classified");
  assert(actionFiles.length === 24, `24 action files present (found ${actionFiles.length})`);
  const unclassified = actionFiles.filter((f) => !(f in ROLE_BY_FILE));
  assert(unclassified.length === 0, `every action file is in ROLE_BY_FILE${unclassified.length ? ` (missing: ${unclassified.join(", ")})` : ""}`);
  const stale = Object.keys(ROLE_BY_FILE).filter((f) => !actionSrc.has(f));
  assert(stale.length === 0, `ROLE_BY_FILE has no stale entries${stale.length ? ` (stale: ${stale.join(", ")})` : ""}`);

  // ── 3. Public allowlist is not stale ──────────────────────────────────────
  console.log("\n3. PUBLIC_ACTIONS allowlist");
  const allExported = new Set<string>();
  for (const src of actionSrc.values()) for (const name of exportedBodies(src).keys()) allExported.add(name);
  for (const name of PUBLIC_ACTIONS) {
    assert(allExported.has(name), `public action ${name} exists in an action file`);
  }

  // Plan 4.12: opening a notifications page marks it read, so the two POST
  // mark-read actions were removed and must not come back unaudited.
  const RETIRED_ACTIONS = ["markCleaningNotificationsReadAction", "markCleanerNotificationsReadAction"];
  for (const name of RETIRED_ACTIONS) {
    assert(!allExported.has(name), `retired action ${name} is not exported by any action file`);
  }
  assert(
    exportedBodies("export async function markCleanerNotificationsReadAction(formData: FormData) {\n}\n").has(RETIRED_ACTIONS[1]),
    "negative: a re-added retired action would be seen by the export scan"
  );

  // ── 4. Guard as first await, result checked ───────────────────────────────
  console.log("\n4. Every non-public action starts with a role-checked guard");
  const offenders: string[] = [];
  let guardedCount = 0;
  for (const f of actionFiles) {
    const role = ROLE_BY_FILE[f];
    if (!role) continue; // already failed in section 2
    const src = actionSrc.get(f)!;
    for (const name of exportedBodies(src).keys()) if (!PUBLIC_ACTIONS.has(name)) guardedCount++;
    offenders.push(...auditActionFile(`src/actions/${f}`, role, src));
  }
  for (const f of actionFiles) {
    // `export const x = async () => ...` would escape the `export async function` audit.
    assert(
      !/^export\s+(const|let|var|default)\b/m.test(actionSrc.get(f)!),
      `src/actions/${f} exports actions only as \`export async function\``
    );
  }
  // REQUIRED_GUARD_BY_FILE may only narrow a classified file's role guards.
  for (const [f, required] of Object.entries(REQUIRED_GUARD_BY_FILE)) {
    const role = ROLE_BY_FILE[f];
    assert(role !== undefined, `REQUIRED_GUARD_BY_FILE key ${f} is in ROLE_BY_FILE`);
    assert(
      required.length > 0 && role !== undefined && required.every((g) => GUARDS_BY_ROLE[role].includes(g)),
      `REQUIRED_GUARD_BY_FILE ${f} → ${required.join(", ")} is within GUARDS_BY_ROLE.${role ?? "?"}`
    );
  }
  assert(guardedCount > 0, `found ${guardedCount} non-public exported actions to audit`);
  assert(offenders.length === 0, offenders.length ? `guard offenders:\n      ${offenders.join("\n      ")}` : `all ${guardedCount} non-public actions start with a role guard and check its result`);

  // ── 5. canteen-menu local helper ──────────────────────────────────────────
  console.log("\n5. canteen-menu requireActiveCanteenStaff");
  const helper = functionSource(actionSrc.get("canteen-menu.ts") ?? "", "requireActiveCanteenStaff");
  assert(helper.length > 0, "requireActiveCanteenStaff found in src/actions/canteen-menu.ts");
  assert(helper.includes("getCanteenSession("), "requireActiveCanteenStaff calls getCanteenSession(");
  assert(helper.includes("isActive"), "requireActiveCanteenStaff reads isActive");

  // ── 6. No raw session/token calls in actions ──────────────────────────────
  console.log("\n6. No raw getSession( / verifyToken( in action files");
  for (const f of actionFiles) {
    const src = actionSrc.get(f)!;
    assert(!RAW_GET_SESSION.test(src), `src/actions/${f} does not call raw getSession(`);
    assert(!RAW_VERIFY_TOKEN.test(src), `src/actions/${f} does not call verifyToken(`);
  }

  // ── 7. auth.ts getters pinned to withRole ─────────────────────────────────
  console.log("\n7. src/lib/auth.ts getters are role-checked");
  const authSrc = read(path.join(SRC, "lib", "auth.ts"));
  for (const getter of [
    "getBoarderSession",
    "getSmcSession",
    "getAdminSession",
    "getCanteenSession",
    "getCleanerSession",
  ]) {
    const body = functionSource(authSrc, getter);
    assert(body.length > 0 && body.includes("withRole("), `${getter} body contains withRole(`);
  }

  // ── 8. Negative samples: the audit catches violations ─────────────────────
  console.log("\n8. Negative samples are flagged");
  const dbFirst = `"use server";
export async function sneakyAction(formData: FormData): Promise<void> {
  const rows = await db.select().from(admins);
  const session = await getAdminSession();
  if (!session) return;
}
`;
  const wrongRole = `"use server";
export async function wrongRoleAction(formData: FormData): Promise<void> {
  const session = await getBoarderSession();
  if (!session) return;
}
`;
  const unchecked = `"use server";
export async function uncheckedAction(formData: FormData): Promise<void> {
  const session = await getAdminSession();
  await db.delete(admins);
}
`;
  const a = auditActionFile("sample/db-first.ts", "admin", dbFirst);
  const b = auditActionFile("sample/wrong-role.ts", "admin", wrongRole);
  const c = auditActionFile("sample/unchecked.ts", "admin", unchecked);
  assert(a.length === 1 && a[0].includes("first await"), "(a) db.select before the guard is flagged");
  assert(b.length === 1 && b[0].includes("first await"), "(b) getBoarderSession() in an admin file is flagged");
  assert(c.length === 1 && c[0].includes("never checks"), "(c) guard without if (!session) is flagged");
  const d = useServerOutsideActions([
    { file: "src/app/admin/page.tsx", src: `export default function P() {\n  async function act() {\n    "use server";\n  }\n}\n` },
    { file: "src/actions/ok.ts", src: `"use server";\n` },
  ]);
  assert(d.length === 1 && d[0] === "src/app/admin/page.tsx", "(d) \"use server\" in a src/app file is flagged");

  // Plan 6.1: the per-file active-guard override and the v3.0 page audit.
  const cleanerRoleOnly = `"use server";
export async function markCleaningDoneAction(formData: FormData): Promise<void> {
  const session = await getCleanerSession();
  if (!session) return;
}
`;
  const smcRoleOnly = `"use server";
export async function markCleanedAction(formData: FormData): Promise<void> {
  const session = await getSmcSession();
  if (!session) return;
}
`;
  const cleanerActiveOk = cleanerRoleOnly.replace("getCleanerSession", "getActiveCleaner");
  const e = auditActionFile("src/actions/cleaner-todo.ts", "cleaner", cleanerRoleOnly);
  const f = auditActionFile("src/actions/smc-cleaning.ts", "smc", smcRoleOnly);
  assert(e.length === 1 && e[0].includes("first await"), "(e) getCleanerSession() in cleaner-todo.ts is flagged (getActiveCleaner required)");
  assert(f.length === 1 && f[0].includes("first await"), "(f) getSmcSession() in smc-cleaning.ts is flagged (getActiveSmcUser required)");
  assert(
    auditActionFile("src/actions/cleaner-todo.ts", "cleaner", cleanerActiveOk).length === 0 &&
      auditActionFile("sample/other-cleaner.ts", "cleaner", cleanerRoleOnly).length === 0,
    "(e/f sanity) getActiveCleaner passes in cleaner-todo.ts; getCleanerSession still passes in a non-overridden cleaner file"
  );

  // Plan 3.3 (v4.0): pantry-admin.ts writes must use the isActive-checking getActiveAdmin.
  const adminPantryVerifiedOnly = `"use server";
export async function closePantryBookingByAdminAction(formData: FormData): Promise<void> {
  const admin = await getVerifiedAdminSession();
  if (!admin) redirect(PANTRY_STAFF_PATHS.admin);
}
`;
  const k = auditActionFile("src/actions/pantry-admin.ts", "admin", adminPantryVerifiedOnly);
  assert(
    k.length === 1 && k[0].includes("first await is not"),
    `(k) getVerifiedAdminSession() in pantry-admin.ts is flagged (getActiveAdmin required) (${k.join("; ")})`
  );
  assert(
    auditActionFile("src/actions/pantry-admin.ts", "admin", adminPantryVerifiedOnly.replace("getVerifiedAdminSession", "getActiveAdmin")).length === 0,
    "(k sanity) getActiveAdmin passes in pantry-admin.ts"
  );

  const adminParamsFirst = `export default async function AdminCleaningAuditPage({ searchParams }: Props) {
  const sp = await searchParams;
  const session = await getVerifiedAdminSession();
  if (!session) {
    redirect("/admin/login");
  }
}
`;
  const cleanerNoActive = `export default async function CleanerSlotsPage() {
  const session = await getCleanerSession();
  if (!session) redirect("/cleaner/login");

  const now = new Date();
  await safeExpirySweep(now);
}
`;
  const cleanerOk = `export default async function CleanerSlotsPage() {
  const session = await getCleanerSession();
  if (!session) redirect("/cleaner/login");

  const cleaner = await getActiveCleaner();
  if (!cleaner) {
    return null;
  }
  await safeExpirySweep(new Date());
}
`;
  const adminUnchecked = `export default async function AdminCleaningPage() {
  const session = await getVerifiedAdminSession();
  const rows = await db.select().from(cleanerUsers);
}
`;
  const g = auditPage("src/app/admin/cleaning/audit/page.tsx", adminParamsFirst);
  const h = auditPage("src/app/cleaner/slots/page.tsx", cleanerNoActive);
  const i = auditPage("src/app/cleaner/new/page.tsx", cleanerOk);
  const j = auditPage("src/app/admin/cleaning/page.tsx", adminUnchecked);
  assert(g.length === 1 && g[0].includes("first await"), `(g) admin cleaning page awaiting searchParams before its guard is flagged (${g.join("; ")})`);
  assert(h.length === 1 && h[0].includes("getActiveCleaner"), `(h) cleaner page that never calls getActiveCleaner is flagged (${h.join("; ")})`);
  assert(i.length === 1 && i[0].includes("unclassified v3.0 page"), `(i) src/app/cleaner/new/page.tsx is flagged as unclassified (${i.join("; ")})`);
  assert(j.length === 1 && j[0].includes("never checks"), `(j) admin page whose guard result is never checked is flagged (${j.join("; ")})`);
  assert(
    auditPage("src/app/cleaner/slots/page.tsx", cleanerOk).length === 0,
    "(g-j sanity) a well-formed cleaner page passes the page audit"
  );

  // ── 9. v3.0 pages start with their role guard (Plan 6.1) ──────────────────
  console.log("\n9. v3.0 pages start with their role guard");
  const v3Pages = V3_PAGE_TREES.flatMap((t) => {
    const abs = path.join(ROOT, ...t.split("/"));
    return existsSync(abs) ? walk(abs).filter((p) => path.basename(p) === "page.tsx") : [];
  })
    .map(rel)
    .sort();
  console.log(`     Discovered ${v3Pages.length} pages:\n       ${v3Pages.join("\n       ")}`);
  assert(v3Pages.length >= 14, `at least 14 v3.0 pages discovered under ${V3_PAGE_TREES.join(", ")} (found ${v3Pages.length})`);
  const pageOffenders: string[] = [];
  for (const p of v3Pages) pageOffenders.push(...auditPage(p, read(path.join(ROOT, ...p.split("/")))));
  assert(
    pageOffenders.length === 0,
    pageOffenders.length
      ? `page guard offenders:\n      ${pageOffenders.join("\n      ")}`
      : `all ${v3Pages.length} v3.0 pages start with their tree's guard, check it and redirect`
  );

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests();
