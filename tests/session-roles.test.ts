/**
 * Session Getter Role-Check Test Suite (Plan 5.1, NFR-08).
 * Every role is signed with the same JWT_SECRET, so the getters in
 * src/lib/auth.ts must reject tokens whose `role` does not match. Uses real
 * signed tokens through the `tokenOverride` argument (outside a request scope
 * `cookies()` throws and `getSession` returns null). No database.
 * Run: npx tsx tests/session-roles.test.ts
 */
import { readFileSync } from "fs";
import path from "path";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import {
  signToken,
  getBoarderSession,
  getSmcSession,
  getAdminSession,
  getCanteenSession,
  getCleanerSession,
  COOKIE_ADMIN,
  COOKIE_SMC,
  ADMIN_SESSION_TTL,
  BOARDER_SESSION_TTL,
  SMC_SESSION_TTL,
  CANTEEN_SESSION_TTL,
  CLEANER_SESSION_TTL,
} from "../src/lib/auth";
import { getVerifiedAdminSession, getActiveAdmin } from "../src/lib/admin-guard";
import { requireSmcRole, getVerifiedSmcSession, getActiveSmcUser } from "../src/lib/smc-guard";
import { middleware } from "../src/middleware";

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

type Role = "boarder" | "smc" | "admin" | "canteen" | "cleaner";
const ROLES: Role[] = ["boarder", "smc", "admin", "canteen", "cleaner"];

const GETTERS: Record<Role, { name: string; fn: (t?: string) => Promise<unknown> }> = {
  boarder: { name: "getBoarderSession", fn: getBoarderSession },
  smc: { name: "getSmcSession", fn: getSmcSession },
  admin: { name: "getAdminSession", fn: getAdminSession },
  canteen: { name: "getCanteenSession", fn: getCanteenSession },
  cleaner: { name: "getCleanerSession", fn: getCleanerSession },
};

// Payloads match what the login actions sign.
const PAYLOADS: Record<Role, Record<string, unknown>> = {
  boarder: {
    role: "boarder",
    studentId: 5,
    rollNumber: "R1",
    name: "Asha",
    block: "A",
    roomNumber: "214",
    blockRoom: "A-214",
  },
  smc: { role: "smc", smcUserId: 3, rollNumber: "SMC001" },
  admin: { role: "admin", adminId: 1, username: "root", isSuperAdmin: true },
  canteen: { role: "canteen", canteenUserId: 7, username: "canteen1" },
  cleaner: { role: "cleaner", cleanerUserId: 9, username: "cleaner1" },
};

const TTL: Record<Role, number> = {
  boarder: BOARDER_SESSION_TTL,
  smc: SMC_SESSION_TTL,
  admin: ADMIN_SESSION_TTL,
  canteen: CANTEEN_SESSION_TTL,
  cleaner: CLEANER_SESSION_TTL,
};

const article = (r: Role) => (r === "admin" ? "an" : "a");

/** Body of `export async function NAME` up to the next top-level export/function. */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  if (start === -1) return "";
  const rest = src.slice(start + 1);
  const next = rest.search(/\n(export |function |async function )/);
  return next === -1 ? rest : rest.slice(0, next);
}

async function runTests() {
  console.log("🧪 Session getter role checks\n");

  const tokens = {} as Record<Role, string>;
  for (const role of ROLES) tokens[role] = await signToken(PAYLOADS[role], TTL[role]);

  // ── 1. 5×5 matrix ─────────────────────────────────────────────────────────
  console.log("1. Getter × token role matrix");
  for (const getterRole of ROLES) {
    const { name, fn } = GETTERS[getterRole];
    for (const tokenRole of ROLES) {
      const session = (await fn(tokens[tokenRole])) as { role?: string } | null;
      if (getterRole === tokenRole) {
        assert(
          session !== null && session.role === tokenRole,
          `${name} accepts ${article(tokenRole)} ${tokenRole} token`
        );
      } else {
        assert(session === null, `${name} rejects ${article(tokenRole)} ${tokenRole} token`);
      }
    }
  }

  // ── 2. Malformed / expired / foreign tokens ───────────────────────────────
  console.log("\n2. Malformed, expired and foreign-secret tokens");
  const foreignKey = new TextEncoder().encode("a-completely-different-secret-key-0123456789");
  for (const role of ROLES) {
    const { name, fn } = GETTERS[role];
    const base = { ...PAYLOADS[role] };
    const noRole = { ...base };
    delete noRole.role;
    const capitalised = role.charAt(0).toUpperCase() + role.slice(1);

    const noRoleToken = await signToken(noRole, TTL[role]);
    const wrongCaseToken = await signToken({ ...base, role: capitalised }, TTL[role]);
    const arrayRoleToken = await signToken({ ...base, role: [role] }, TTL[role]);
    const expiredToken = await signToken(base, -10);
    const foreignToken = await new SignJWT(base)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
      .sign(foreignKey);

    assert((await fn(noRoleToken)) === null, `${name} rejects a token with no role`);
    assert((await fn(wrongCaseToken)) === null, `${name} rejects role "${capitalised}" (wrong case)`);
    assert((await fn(arrayRoleToken)) === null, `${name} rejects role ["${role}"] (array)`);
    assert((await fn(expiredToken)) === null, `${name} rejects an expired token`);
    assert((await fn("not-a-jwt")) === null, `${name} rejects "not-a-jwt"`);
    assert((await fn(foreignToken)) === null, `${name} rejects a token signed with a different secret`);
  }

  // ── 3. Cookie-attack regression ───────────────────────────────────────────
  console.log("\n3. Non-admin token presented as the admin session");
  assert((await getAdminSession(tokens.boarder)) === null, "getAdminSession(boarderToken) is null");
  assert((await getVerifiedAdminSession(tokens.boarder)) === null, "getVerifiedAdminSession(boarderToken) is null");
  assert((await getAdminSession(tokens.canteen)) === null, "getAdminSession(canteenToken) is null");
  assert((await getAdminSession(tokens.smc)) === null, "getAdminSession(smcToken) is null");
  assert((await getAdminSession(tokens.cleaner)) === null, "getAdminSession(cleanerToken) is null");

  const res = await middleware(
    new NextRequest("http://localhost:3000/admin", {
      headers: { cookie: `${COOKIE_ADMIN}=${tokens.boarder}` },
    })
  );
  const location = res.headers.get("location") ?? "";
  assert(res.status === 307, `middleware GET /admin with a boarder token in admin_session → 307 (got ${res.status})`);
  assert(location.endsWith("/admin/login"), `middleware redirects to /admin/login (got "${location}")`);

  // ── 4. Source pin on src/lib/auth.ts ──────────────────────────────────────
  console.log("\n4. Source check: every getter is role-checked");
  const authSrc = readFileSync(path.join(__dirname, "..", "src", "lib", "auth.ts"), "utf-8");
  for (const role of ROLES) {
    const { name } = GETTERS[role];
    const body = functionBody(authSrc, name);
    assert(body.length > 0, `${name} found in src/lib/auth.ts`);
    assert(body.includes("withRole("), `${name} body calls withRole(`);
    assert(body.includes(`"${role}"`), `${name} body contains the "${role}" role literal`);
  }

  // ── 5. SMC guard and /smc/cleaning (Plan 4.2, REQ-53, NFR-11) ──────────────
  console.log("\n5. SMC guard and /smc/cleaning");
  const goodSmc = { role: "smc", smcUserId: 3, rollNumber: "SMC001" } as never;
  assert(requireSmcRole(goodSmc) !== null, "requireSmcRole accepts a well-formed SMC session");
  assert(requireSmcRole(null) === null, "requireSmcRole(null) is null");
  assert(requireSmcRole(undefined) === null, "requireSmcRole(undefined) is null");
  const badSmc: Array<[string, Record<string, unknown>]> = [
    ['role "admin"', { role: "admin", smcUserId: 3, rollNumber: "SMC001" }],
    ["smcUserId 0", { role: "smc", smcUserId: 0, rollNumber: "SMC001" }],
    ["smcUserId -1", { role: "smc", smcUserId: -1, rollNumber: "SMC001" }],
    ["smcUserId 1.5", { role: "smc", smcUserId: 1.5, rollNumber: "SMC001" }],
    ['smcUserId "3"', { role: "smc", smcUserId: "3", rollNumber: "SMC001" }],
    ['rollNumber ""', { role: "smc", smcUserId: 3, rollNumber: "" }],
    ["missing rollNumber", { role: "smc", smcUserId: 3 }],
  ];
  for (const [label, payload] of badSmc) {
    assert(requireSmcRole(payload as never) === null, `requireSmcRole rejects ${label}`);
  }

  assert((await getVerifiedSmcSession(tokens.smc)) !== null, "getVerifiedSmcSession(smcToken) is non-null");
  for (const role of ["boarder", "cleaner", "canteen", "admin"] as const) {
    assert(
      (await getVerifiedSmcSession(tokens[role])) === null,
      `getVerifiedSmcSession(${role}Token) is null`
    );
  }

  // Must return before any DB call: the placeholder DATABASE_URL would throw.
  for (const [label, token] of [
    ["a garbage token", "not-a-jwt"],
    ["a boarder token", tokens.boarder],
  ] as const) {
    let result: unknown = "threw";
    try {
      result = await getActiveSmcUser(token);
    } catch {
      result = "threw";
    }
    assert(result === null, `getActiveSmcUser(${label}) is null without touching the DB`);
  }

  const guardSrc = readFileSync(path.join(__dirname, "..", "src", "lib", "smc-guard.ts"), "utf-8");
  const activeBody = functionBody(guardSrc, "getActiveSmcUser");
  const verifiedAt = activeBody.indexOf("getVerifiedSmcSession(");
  const dbAt = activeBody.indexOf("await db");
  assert(activeBody.length > 0, "getActiveSmcUser found in src/lib/smc-guard.ts");
  assert(verifiedAt !== -1 && dbAt !== -1 && verifiedAt < dbAt, "getActiveSmcUser calls getVerifiedSmcSession( before db");
  assert(activeBody.includes("smcUsers.isActive"), "getActiveSmcUser selects smcUsers.isActive");

  const BASE = "http://localhost:3000";
  const smcGet = (p: string, token?: string) =>
    middleware(
      new NextRequest(`${BASE}${p}`, token ? { headers: { cookie: `${COOKIE_SMC}=${token}` } } : {})
    );
  const redirectPath = (r: Response) => new URL(r.headers.get("location") ?? "", BASE).pathname;
  const isRedirect = (r: Response) => r.status === 307 || r.status === 308;

  const noCookie = await smcGet("/smc/cleaning");
  assert(
    isRedirect(noCookie) && redirectPath(noCookie) === "/smc",
    `GET /smc/cleaning without a cookie redirects to /smc (got ${noCookie.status})`
  );
  const wrongRole = await smcGet("/smc/cleaning", tokens.boarder);
  const wrongRoleCookie = wrongRole.headers.get("set-cookie") ?? "";
  assert(
    isRedirect(wrongRole) && redirectPath(wrongRole) === "/smc",
    `GET /smc/cleaning with a boarder token in smc_session redirects to /smc (got ${wrongRole.status})`
  );
  assert(
    wrongRoleCookie.includes(`${COOKIE_SMC}=`) &&
      (/max-age=0/i.test(wrongRoleCookie) || /expires=thu, 01 jan 1970/i.test(wrongRoleCookie)),
    "GET /smc/cleaning with a boarder token deletes the smc_session cookie"
  );
  const smcOk = await smcGet("/smc/cleaning", tokens.smc);
  assert(smcOk.status === 200 && !isRedirect(smcOk), `GET /smc/cleaning with the SMC token passes (status ${smcOk.status})`);
  const smcCsrf = await middleware(
    new NextRequest(`${BASE}/smc/cleaning`, {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: `${COOKIE_SMC}=${tokens.smc}` },
    })
  );
  assert(smcCsrf.status === 403, `Cross-origin POST /smc/cleaning is rejected with 403 (got ${smcCsrf.status})`);
  const complaintsOk = await smcGet("/smc/complaints", tokens.smc);
  assert(complaintsOk.status === 200, `GET /smc/complaints with the SMC token still passes (status ${complaintsOk.status})`);

  // ── 6. Admin active guard (v4.0 pantry) ───────────────────────────────────
  console.log("\n6. Admin active guard (v4.0 pantry)");
  // Every case must return null before any DB call: the placeholder
  // DATABASE_URL would throw, and a throw FAILS the assert (same as section 5).
  const badAdminTokens: Array<[string, string]> = [
    ["a garbage token", "not-a-jwt"],
    ["a boarder token", tokens.boarder],
    ["an smc token", tokens.smc],
    ["a canteen token", tokens.canteen],
    ["a cleaner token", tokens.cleaner],
  ];
  for (const [label, adminId] of [
    ["adminId 0", 0],
    ["adminId -1", -1],
    ["adminId 1.5", 1.5],
    ['adminId "1"', "1"],
  ] as const) {
    badAdminTokens.push([
      `an admin-role token with ${label}`,
      await signToken({ ...PAYLOADS.admin, adminId }, ADMIN_SESSION_TTL),
    ]);
  }
  for (const [label, token] of badAdminTokens) {
    let result: unknown = "threw";
    try {
      result = await getActiveAdmin(token);
    } catch {
      result = "threw";
    }
    assert(result === null, `getActiveAdmin(${label}) is null without touching the DB`);
  }

  const adminGuardSrc = readFileSync(path.join(__dirname, "..", "src", "lib", "admin-guard.ts"), "utf-8");
  /** True when `first` appears and comes before the first `await db`. */
  const beforeDb = (body: string, first: string) => {
    const at = body.indexOf(first);
    const dbAt = body.indexOf("await db");
    return at !== -1 && dbAt !== -1 && at < dbAt;
  };
  const activeAdminBody = functionBody(adminGuardSrc, "getActiveAdmin");
  assert(activeAdminBody.length > 0, "getActiveAdmin found in src/lib/admin-guard.ts");
  assert(
    beforeDb(activeAdminBody, "getVerifiedAdminSession("),
    "getActiveAdmin calls getVerifiedAdminSession( before await db"
  );
  assert(
    beforeDb(activeAdminBody, "Number.isInteger(session.adminId)"),
    "getActiveAdmin checks Number.isInteger(session.adminId) before await db"
  );
  assert(activeAdminBody.includes("admins.isActive"), "getActiveAdmin selects admins.isActive");
  assert(
    activeAdminBody.includes("eq(admins.id, session.adminId)"),
    "getActiveAdmin filters eq(admins.id, session.adminId)"
  );

  const verifiedAdminBody = functionBody(adminGuardSrc, "getVerifiedAdminSession");
  assert(
    verifiedAdminBody.includes("requireAdminRole(await getAdminSession(tokenOverride))"),
    "getVerifiedAdminSession still returns requireAdminRole(await getAdminSession(tokenOverride))"
  );
  assert(!/\bdb\b/.test(verifiedAdminBody), "getVerifiedAdminSession body does not touch db");
  const requireStart = adminGuardSrc.indexOf("export function requireAdminRole(");
  const requireEnd = adminGuardSrc.indexOf("\nexport ", requireStart + 1);
  const requireBody = requireStart === -1 ? "" : adminGuardSrc.slice(requireStart, requireEnd === -1 ? undefined : requireEnd);
  assert(requireBody.length > 0, "requireAdminRole found in src/lib/admin-guard.ts");
  assert(
    requireBody.includes('session.role !== "admin"') &&
      requireBody.includes('typeof session.adminId !== "number"') &&
      requireBody.includes("session.username.length === 0"),
    "requireAdminRole keeps its role, username and adminId checks"
  );
  assert(!/\bdb\b/.test(requireBody), "requireAdminRole body does not touch db");

  // Negative samples: the matchers must flag a broken guard.
  const dbFirst =
    "export async function getActiveAdmin(t?: string) {\n  const [row] = await db.select({ isActive: admins.isActive }).from(admins);\n  const session = await getVerifiedAdminSession(t);\n}";
  assert(
    !beforeDb(functionBody(dbFirst, "getActiveAdmin"), "getVerifiedAdminSession("),
    "negative sample: await db before getVerifiedAdminSession( is flagged"
  );
  const noActive =
    "export async function getActiveAdmin(t?: string) {\n  const session = await getVerifiedAdminSession(t);\n  const [row] = await db.select({ username: admins.username }).from(admins).where(eq(admins.id, session.adminId));\n}";
  assert(
    !functionBody(noActive, "getActiveAdmin").includes("admins.isActive"),
    "negative sample: a body without admins.isActive is flagged"
  );

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
