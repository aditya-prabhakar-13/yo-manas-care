/**
 * Cleaner Auth & Route Isolation Test Suite (v3.0 Phase 1, Plan 1.3).
 * Verifies the cleaner JWT session, middleware guards on /cleaner and
 * /cleaner/* (login excluded), and isolation between the cleaner session and
 * the boarder / canteen / SMC / admin sessions in both directions.
 * Section 7 (Plan 1.4) reads the /cleaner/login and /cleaner page sources:
 * session checks, the no-redirect inactive-account branch and DESIGN.md rules.
 * Run: npx tsx tests/cleaner-auth.test.ts
 */
import { readFileSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { middleware } from "../src/middleware";
import {
  signToken,
  verifyToken,
  COOKIE_BOARDER,
  COOKIE_CANTEEN,
  COOKIE_ADMIN,
  COOKIE_CLEANER,
  BOARDER_SESSION_TTL,
  CANTEEN_SESSION_TTL,
  ADMIN_SESSION_TTL,
  SMC_SESSION_TTL,
  CLEANER_SESSION_TTL,
  type CleanerSession,
} from "../src/lib/auth";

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

const BASE = "http://localhost:3000";

function isRedirect(status: number): boolean {
  return status === 307 || status === 308;
}

function redirectsTo(res: Response, pathname: string): boolean {
  const location = res.headers.get("location") ?? "";
  return isRedirect(res.status) && new URL(location, BASE).pathname === pathname;
}

function deletesCookie(res: Response, name: string): boolean {
  const setCookie = res.headers.get("set-cookie") ?? "";
  return (
    setCookie.includes(`${name}=`) &&
    (/max-age=0/i.test(setCookie) || /expires=thu, 01 jan 1970/i.test(setCookie))
  );
}

function get(path: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

const ROOT = path.join(__dirname, "..");
function readSrc(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

/** Opening `<button ...>` tags that carry no `type=` attribute. */
function buttonsWithoutType(src: string): string[] {
  return (src.match(/<button\b[^>]*>/g) ?? []).filter((tag) => !/\btype=/.test(tag));
}

/** True when the source contains an em dash or en dash (DESIGN.md: never a dash in copy). */
function hasDash(src: string): boolean {
  return /[\u2014\u2013]/.test(src);
}

/** Inline colours: a #hex colour or an rgb()/rgba() call. */
function hasInlineColour(src: string): boolean {
  return /#[0-9a-fA-F]{3,8}\b/.test(src) || /\brgba?\(/.test(src);
}

function countOf(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

async function runTests() {
  const cleanerToken = await signToken(
    { role: "cleaner", cleanerUserId: 9, username: "cleaner1" },
    CLEANER_SESSION_TTL
  );
  const boarderToken = await signToken(
    {
      role: "boarder",
      studentId: 1,
      rollNumber: "TEST001",
      name: "Test Boarder",
      block: "A",
      roomNumber: "214",
      blockRoom: "A-214",
    },
    BOARDER_SESSION_TTL
  );
  const canteenToken = await signToken(
    { role: "canteen", canteenUserId: 7, username: "canteen1" },
    CANTEEN_SESSION_TTL
  );
  const adminToken = await signToken(
    { role: "admin", adminId: 1, username: "root", isSuperAdmin: true },
    ADMIN_SESSION_TTL
  );
  const smcToken = await signToken({ role: "smc", smcUserId: 3, rollNumber: "SMC001" }, SMC_SESSION_TTL);
  const cleanerCookie = `${COOKIE_CLEANER}=${cleanerToken}`;
  const boarderCookie = `${COOKIE_BOARDER}=${boarderToken}`;

  console.log("\n── 1. Cleaner token round-trip ────────────────────────────────");
  const session = await verifyToken<CleanerSession>(cleanerToken);
  assert(session?.role === "cleaner", `verifyToken returns role "cleaner" (got ${session?.role})`);
  assert(session?.username === "cleaner1", `verifyToken returns username "cleaner1" (got ${session?.username})`);
  assert(session?.cleanerUserId === 9, `verifyToken returns cleanerUserId 9 (got ${session?.cleanerUserId})`);
  const ttl = (session?.exp ?? 0) - (session?.iat ?? 0);
  assert(ttl === CLEANER_SESSION_TTL, `Token lifetime is CLEANER_SESSION_TTL, 7 days (${ttl}s)`);
  assert(CLEANER_SESSION_TTL === 7 * 24 * 60 * 60, "CLEANER_SESSION_TTL is 7 days");

  console.log("\n── 2. No cookie → redirect to /cleaner/login ──────────────────");
  for (const path of ["/cleaner", "/cleaner/slots", "/cleaner/anything/deep"]) {
    const res = await middleware(get(path));
    assert(redirectsTo(res, "/cleaner/login"), `GET ${path} without session redirects to /cleaner/login (status ${res.status})`);
  }
  for (const path of ["/cleanerx", "/cleaners"]) {
    const res = await middleware(get(path));
    assert(!redirectsTo(res, "/cleaner/login"), `${path} is not cleaner-guarded (segment-bound)`);
  }

  console.log("\n── 3. Foreign tokens → no cleaner access ──────────────────────");
  const boarderOnly = await middleware(get("/cleaner", boarderCookie));
  assert(redirectsTo(boarderOnly, "/cleaner/login"), "GET /cleaner with only a boarder token redirects to /cleaner/login");
  const planted: Array<[string, string]> = [
    ["boarder", boarderToken],
    ["canteen", canteenToken],
    ["admin", adminToken],
    ["smc", smcToken],
  ];
  for (const [label, token] of planted) {
    const res = await middleware(get("/cleaner", `${COOKIE_CLEANER}=${token}`));
    assert(redirectsTo(res, "/cleaner/login"), `${label} token in cleaner_session redirects GET /cleaner to /cleaner/login`);
    assert(deletesCookie(res, COOKIE_CLEANER), `${label} token in cleaner_session: cleaner_session is deleted`);
  }

  console.log("\n── 4. Cleaner token → cleaner routes only ─────────────────────");
  for (const path of ["/cleaner", "/cleaner/slots"]) {
    const res = await middleware(get(path, cleanerCookie));
    assert(res.status === 200, `GET ${path} with cleaner token passes (status ${res.status})`);
  }
  const elsewhere: Array<[string, string]> = [
    ["/feedback", "/login"],
    ["/", "/login"],
    ["/canteen/desk", "/canteen/login"],
    ["/admin", "/admin/login"],
    ["/admin/cleaning", "/admin/login"],
    ["/smc/complaints", "/smc"],
  ];
  for (const [path, login] of elsewhere) {
    const res = await middleware(get(path, cleanerCookie));
    assert(redirectsTo(res, login), `GET ${path} with cleaner token redirects to ${login}`);
  }
  const cleanerPlanted: Array<[string, string, string]> = [
    [COOKIE_BOARDER, "/", "/login"],
    [COOKIE_CANTEEN, "/canteen/desk", "/canteen/login"],
    [COOKIE_ADMIN, "/admin", "/admin/login"],
  ];
  for (const [cookieName, path, login] of cleanerPlanted) {
    const res = await middleware(get(path, `${cookieName}=${cleanerToken}`));
    assert(redirectsTo(res, login), `cleaner token in ${cookieName} on ${path} redirects to ${login}`);
    assert(deletesCookie(res, cookieName), `cleaner token in ${cookieName}: ${cookieName} is deleted`);
  }

  console.log("\n── 5. /cleaner/login handling ─────────────────────────────────");
  const loggedInLogin = await middleware(get("/cleaner/login", cleanerCookie));
  assert(redirectsTo(loggedInLogin, "/cleaner"), "GET /cleaner/login with cleaner token redirects to /cleaner");
  const anonLogin = await middleware(get("/cleaner/login"));
  assert(anonLogin.status === 200, `GET /cleaner/login without token passes (status ${anonLogin.status})`);
  const boarderLogin = await middleware(get("/cleaner/login", boarderCookie));
  assert(boarderLogin.status === 200, `GET /cleaner/login with only boarder token passes (status ${boarderLogin.status})`);
  const plantedLogin = await middleware(get("/cleaner/login", `${COOKIE_CLEANER}=${canteenToken}`));
  assert(plantedLogin.status === 200, `GET /cleaner/login with a canteen token in cleaner_session passes (status ${plantedLogin.status})`);

  console.log("\n── 6. Tampered cleaner cookie ─────────────────────────────────");
  const tamperedToken = cleanerToken.slice(0, -4) + (cleanerToken.endsWith("AAAA") ? "BBBB" : "AAAA");
  const tampered = await middleware(get("/cleaner", `${COOKIE_CLEANER}=${tamperedToken}`));
  assert(redirectsTo(tampered, "/cleaner/login"), "Tampered cleaner cookie on /cleaner redirects to /cleaner/login");
  assert(deletesCookie(tampered, COOKIE_CLEANER), "Tampered cleaner cookie is deleted on the redirect response");

  console.log("\n── 7. Cleaner pages ───────────────────────────────────────────");
  const loginPage = readSrc("src/app/cleaner/login/page.tsx");
  const loginForm = readSrc("src/app/cleaner/login/CleanerLoginForm.tsx");
  const landing = readSrc("src/app/cleaner/page.tsx");
  const pages: [string, string][] = [
    ["src/app/cleaner/login/page.tsx", loginPage],
    ["src/app/cleaner/login/CleanerLoginForm.tsx", loginForm],
    ["src/app/cleaner/page.tsx", landing],
  ];

  assert(loginPage.includes("getCleanerSession("), "login page calls getCleanerSession(");
  assert(loginPage.includes('redirect("/cleaner")'), 'login page redirects a signed-in cleaner to /cleaner');

  const sessionAt = landing.indexOf("getCleanerSession(");
  const activeAt = landing.indexOf("getActiveCleaner(");
  assert(sessionAt !== -1 && activeAt !== -1 && sessionAt < activeAt, "landing calls getCleanerSession( then getActiveCleaner(");

  const inactiveAt = landing.indexOf("if (!cleaner)");
  const inactiveReturnAt = landing.indexOf("return (", inactiveAt);
  const mainReturnAt = landing.indexOf("return (", inactiveReturnAt + 1);
  assert(inactiveAt !== -1 && inactiveReturnAt !== -1 && mainReturnAt !== -1, "landing has an if (!cleaner) branch with its own return before the main return");
  const toReturn = landing.slice(inactiveAt, inactiveReturnAt);
  const inactiveBranch = landing.slice(inactiveAt, mainReturnAt);
  assert(!toReturn.includes("redirect("), "inactive branch has no redirect( before its return");
  assert(!inactiveBranch.includes("redirect("), "inactive branch never redirects (no loop with the middleware)");
  assert(inactiveBranch.includes("Account not active"), 'inactive branch renders "Account not active"');

  for (const [file, src] of [pages[0], pages[2]]) {
    assert(/export const dynamic = "force-dynamic";/.test(src), `${file} exports dynamic = "force-dynamic"`);
  }

  for (const [file, src] of pages) {
    const untyped = buttonsWithoutType(src);
    assert(untyped.length === 0, `${file}: every <button has type=${untyped.length ? ` (found: ${untyped.join(" ")})` : ""}`);
    assert(!hasDash(src), `${file}: no em or en dash`);
    assert(!hasInlineColour(src), `${file}: no #hex colour or rgb(`);
    assert(!/rollNumber|roll_number|Roll number/.test(src), `${file}: no roll number fields or labels`);
  }

  const primaries = countOf(loginPage, "btn-primary") + countOf(loginForm, "btn-primary");
  assert(primaries === 1, `exactly one btn-primary across the login page and form (found ${primaries})`);
  assert(countOf(landing, "btn-primary") === 0, "landing has no primary button");

  // Negative sanity samples: the matchers do flag what they should.
  assert(buttonsWithoutType('<button className="btn">Go</button>').length === 1, "sample: untyped <button is flagged");
  assert(buttonsWithoutType('<button type="button" className="btn">Go</button>').length === 0, "sample: typed <button passes");
  assert(hasDash("Slot 11:00 \u2014 11:20"), "sample: em dash is flagged");
  assert(hasDash("11:00\u201311:20"), "sample: en dash is flagged");
  assert(!hasDash("re-enable"), "sample: hyphen is not flagged");
  assert(hasInlineColour('style={{ color: "#ff0066" }}') && hasInlineColour("rgb(0, 0, 0)"), "sample: hex and rgb( colours are flagged");

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME CLEANER AUTH TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL CLEANER AUTH TESTS PASSED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
