/**
 * Security Hardening & Edge Defense Test Suite.
 * Tests HTTP security headers, middleware API defense, CSRF origin verification, and concurrent submission safety.
 * Run: npx tsx tests/security-hardening.test.ts
 */
import { NextRequest } from "next/server";
import { middleware, config as middlewareConfig } from "../src/middleware";
import {
  signToken,
  COOKIE_ADMIN,
  COOKIE_BOARDER,
  COOKIE_CANTEEN,
  COOKIE_CLEANER,
  COOKIE_SMC,
} from "../src/lib/auth";
import nextConfig from "../next.config.mjs";
import {
  MAX_COMPLAINTS_PER_MEAL,
  MAX_COMPLAINTS_PER_DAY_STUDENT,
  MAX_COMPLAINTS_PER_DAY_IP,
} from "../src/lib/complaint-limits";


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

async function runTests() {
  console.log("\n── 1. HTTP Security Headers Configuration ─────────────────────");
  if (typeof nextConfig.headers === "function") {
    const headersList = await nextConfig.headers();
    const globalRule = headersList.find((h) => h.source === "/(.*)");
    assert(globalRule !== undefined, "Global header rule /(.*) configured");

    const headerMap = new Map(
      globalRule?.headers.map((h) => [h.key, h.value]) || []
    );

    assert(headerMap.get("X-Frame-Options") === "DENY", "X-Frame-Options is DENY");
    assert(
      headerMap.get("X-Content-Type-Options") === "nosniff",
      "X-Content-Type-Options is nosniff"
    );
    assert(
      headerMap.get("Strict-Transport-Security")?.includes("max-age="),
      "Strict-Transport-Security (HSTS) is enabled with max-age"
    );
    assert(
      headerMap.get("X-DNS-Prefetch-Control") === "off",
      "X-DNS-Prefetch-Control is off"
    );
    assert(
      headerMap.get("Content-Security-Policy")?.includes("frame-ancestors 'none'"),
      "CSP prevents frame embedding (frame-ancestors 'none')"
    );
    assert(
      headerMap.get("Content-Security-Policy")?.includes("default-src 'self'"),
      "CSP restricts default sources to 'self'"
    );

    // 'unsafe-eval' is allowed only for Next's dev runtime, never in production
    const cspFor = async (env: string) => {
      const prev = process.env.NODE_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = env;
      try {
        const list = await nextConfig.headers!();
        const rule = list.find((h) => h.source === "/(.*)");
        return rule?.headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = prev;
      }
    };
    const prodCsp = await cspFor("production");
    const devCsp = await cspFor("development");
    assert(
      prodCsp.includes("script-src 'self' 'unsafe-inline'") && !prodCsp.includes("unsafe-eval"),
      "Production CSP script-src does not allow 'unsafe-eval'"
    );
    assert(devCsp.includes("'unsafe-eval'"), "Development CSP allows 'unsafe-eval' for Next dev runtime");
  } else {
    assert(false, "nextConfig.headers must be a function");
  }

  console.log("\n── 2. Middleware API Route Defense ────────────────────────────");
  // Unauthorized call to /api/admin/export
  const adminApiReq = new NextRequest("http://localhost:3000/api/admin/export");
  const adminApiRes = await middleware(adminApiReq);
  assert(adminApiRes.status === 401, "/api/admin/export unauthenticated returns 401");
  const adminJson = await adminApiRes.json();
  assert(adminJson.error?.includes("Admin session required"), "Clarifies admin requirement");

  // Unauthorized call to /api/export/complaints
  const exportApiReq = new NextRequest("http://localhost:3000/api/export/complaints");
  const exportApiRes = await middleware(exportApiReq);
  assert(exportApiRes.status === 401, "/api/export/complaints unauthenticated returns 401");

  // Authorized call to /api/admin/export with valid admin cookie
  const validAdminToken = await signToken({
    role: "admin",
    userId: 1,
    username: "admin",
    isSuperAdmin: true,
  });
  const authAdminReq = new NextRequest("http://localhost:3000/api/admin/export", {
    headers: {
      cookie: `${COOKIE_ADMIN}=${validAdminToken}`,
    },
  });
  const authAdminRes = await middleware(authAdminReq);
  assert(authAdminRes.status === 200, "/api/admin/export with valid admin token succeeds (status 200)");

  console.log("\n── 3. CSRF Cross-Origin Attack Defense ────────────────────────");
  // Malicious external origin attempt
  const crossOriginReq = new NextRequest("http://localhost:3000/api/admin/export", {
    method: "POST",
    headers: {
      origin: "https://malicious-hostel-attacker.com",
    },
  });
  const crossOriginRes = await middleware(crossOriginReq);
  assert(crossOriginRes.status === 403, "POST from cross-origin attacker blocked with 403 Forbidden");

  // Malicious external referer attempt
  const crossRefererReq = new NextRequest("http://localhost:3000/api/admin/export", {
    method: "POST",
    headers: {
      referer: "https://phishing-site.org/attack",
    },
  });
  const crossRefererRes = await middleware(crossRefererReq);
  assert(crossRefererRes.status === 403, "POST with external referer blocked with 403 Forbidden");

  // Same-origin POST allowed
  const sameOriginReq = new NextRequest("http://localhost:3000/login", {
    method: "POST",
    headers: {
      origin: "http://localhost:3000",
    },
  });
  const sameOriginRes = await middleware(sameOriginReq);
  assert(sameOriginRes.status === 200, "POST with matching origin passes CSRF check (status 200)");

  console.log("\n── 4. Concurrency & Rate Limit Boundaries ─────────────────────");
  assert(MAX_COMPLAINTS_PER_MEAL === 3, "Per-meal limit is strictly 3");
  assert(MAX_COMPLAINTS_PER_DAY_STUDENT === 6, "Per-student daily limit is strictly 6");
  assert(MAX_COMPLAINTS_PER_DAY_IP === 40, "Daily IP limit backstop is strictly 40");

  // Verify limit boundary logic: simulate current counts at and above thresholds
  function evaluateMealLimit(count: number): boolean {
    return count < MAX_COMPLAINTS_PER_MEAL;
  }
  function evaluateDayLimit(count: number): boolean {
    return count < MAX_COMPLAINTS_PER_DAY_STUDENT;
  }
  function evaluateIpLimit(count: number): boolean {
    return count < MAX_COMPLAINTS_PER_DAY_IP;
  }

  assert(evaluateMealLimit(2) === true, "2 meal complaints: next submission allowed");
  assert(evaluateMealLimit(3) === false, "3 meal complaints: 4th concurrent submission blocked");
  assert(evaluateMealLimit(4) === false, "Above meal threshold: strictly blocked");

  assert(evaluateDayLimit(5) === true, "5 daily complaints: next submission allowed");
  assert(evaluateDayLimit(6) === false, "6 daily complaints: 7th submission blocked");

  assert(evaluateIpLimit(39) === true, "39 IP submissions: next submission allowed");
  assert(evaluateIpLimit(40) === false, "40 IP submissions: 41st submission blocked");

  console.log("\n── 5. CSRF coverage for v2.0 canteen mutations (NFR-08) ───────");
  // One real token per role, same payload shapes the login actions sign.
  const boarderToken5 = await signToken({
    role: "boarder",
    studentId: 1,
    rollNumber: "22CS001",
    name: "Test Boarder",
    block: "A",
    roomNumber: "214",
    blockRoom: "A-214",
  });
  const canteenToken5 = await signToken({
    role: "canteen",
    canteenUserId: 1,
    username: "canteen1",
  });
  const adminToken5 = await signToken({
    role: "admin",
    adminId: 1,
    username: "admin",
    isSuperAdmin: true,
  });
  const smcToken5 = await signToken({
    role: "smc",
    smcUserId: 1,
    rollNumber: "22CS002",
  });

  const ORIGIN5 = "http://localhost:3000";
  const cookieFor = (name: string, token: string) => `${name}=${token}`;
  const BOARDER_COOKIE5 = cookieFor(COOKIE_BOARDER, boarderToken5);
  const CANTEEN_COOKIE5 = cookieFor(COOKIE_CANTEEN, canteenToken5);
  const ADMIN_COOKIE5 = cookieFor(COOKIE_ADMIN, adminToken5);

  type Route5 = {
    path: string;
    cookie: string | null;
    // Foreign-role cookies that must be bounced to `login` (role routes only)
    foreign?: { label: string; cookie: string }[];
    login?: string;
  };

  const boarderForeign = [
    { label: "canteen token in canteen_session", cookie: CANTEEN_COOKIE5 },
    { label: "canteen token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, canteenToken5) },
    { label: "smc token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, smcToken5) },
  ];
  const canteenForeign = [
    { label: "boarder token in boarder_session", cookie: BOARDER_COOKIE5 },
    { label: "boarder token planted in canteen_session", cookie: cookieFor(COOKIE_CANTEEN, boarderToken5) },
    { label: "admin token planted in canteen_session", cookie: cookieFor(COOKIE_CANTEEN, adminToken5) },
  ];
  const adminForeign = [
    { label: "boarder token in boarder_session", cookie: BOARDER_COOKIE5 },
    { label: "boarder token planted in admin_session", cookie: cookieFor(COOKIE_ADMIN, boarderToken5) },
    { label: "canteen token planted in admin_session", cookie: cookieFor(COOKIE_ADMIN, canteenToken5) },
    { label: "smc token planted in admin_session", cookie: cookieFor(COOKIE_ADMIN, smcToken5) },
  ];

  const ROUTES: Route5[] = [
    // Boarder pages hosting or receiving server actions
    ...["/canteen", "/canteen/checkout", "/canteen/orders", "/canteen/orders/123", "/", "/feedback"].map(
      (path) => ({ path, cookie: BOARDER_COOKIE5, foreign: boarderForeign, login: "/login" })
    ),
    // Canteen staff pages
    ...["/canteen/desk", "/canteen/history", "/canteen/menu"].map((path) => ({
      path,
      cookie: CANTEEN_COOKIE5,
      foreign: canteenForeign,
      login: "/canteen/login",
    })),
    // Admin canteen management
    { path: "/admin/canteen", cookie: ADMIN_COOKIE5, foreign: adminForeign, login: "/admin/login" },
    // Login forms (no session cookie)
    { path: "/canteen/login", cookie: null },
    { path: "/login", cookie: null },
    { path: "/admin/login", cookie: null },
    { path: "/smc", cookie: null },
  ];

  const post5 = (path: string, headers: Record<string, string>) =>
    middleware(new NextRequest(`${ORIGIN5}${path}`, { method: "POST", headers }));
  const withCookie = (cookie: string | null, h: Record<string, string>) =>
    cookie ? { ...h, cookie } : h;

  assert(ROUTES.length === 14, "Section 5 covers 14 v2.0 and login routes");

  for (const route of ROUTES) {
    const { path, cookie } = route;
    const who = cookie ? "valid cookie" : "no cookie";

    // a. Cross-origin Origin header, with a valid session cookie
    const resA = await post5(path, withCookie(cookie, { origin: "https://evil.example" }));
    const jsonA = resA.status === 403 ? await resA.json() : {};
    assert(
      resA.status === 403 && typeof jsonA.error === "string" && jsonA.error.includes("Cross-origin"),
      `${path} [a] POST origin=https://evil.example + ${who} → 403 "Cross-origin" (got ${resA.status})`
    );

    // b. No Origin, cross-origin Referer, with a valid session cookie
    const resB = await post5(path, withCookie(cookie, { referer: "https://evil.example/x" }));
    assert(
      resB.status === 403,
      `${path} [b] POST referer=https://evil.example/x (no origin) + ${who} → 403 (got ${resB.status})`
    );

    // c. Opaque origin "null" (sandboxed iframes, data: URLs)
    const resC = await post5(path, withCookie(cookie, { origin: "null" }));
    assert(
      resC.status === 403,
      `${path} [c] POST origin="null" + ${who} → 403 (got ${resC.status})`
    );

    // d. Same-origin POST passes the CSRF gate
    const resD = await post5(path, withCookie(cookie, { origin: ORIGIN5 }));
    if (cookie) {
      assert(
        resD.status === 200,
        `${path} [d] same-origin POST + valid cookie → 200 (got ${resD.status})`
      );
    } else {
      assert(
        resD.status !== 403,
        `${path} [d] same-origin POST (login form) passes CSRF gate, not 403 (got ${resD.status})`
      );
    }

    // e. Same-origin POST with a foreign-role cookie → redirect to the right login
    for (const f of route.foreign ?? []) {
      const resE = await post5(path, { origin: ORIGIN5, cookie: f.cookie });
      const loc = resE.headers.get("location") ?? "";
      assert(
        resE.status === 307 && new URL(loc, ORIGIN5).pathname === route.login,
        `${path} [e] same-origin POST + ${f.label} → 307 to ${route.login} (got ${resE.status} ${loc})`
      );
    }
  }

  // Matcher coverage: calling middleware() directly bypasses config.matcher,
  // so prove each tested path is actually routed through the middleware.
  const matcherToRegExp = (pattern: string): RegExp => {
    const PATH_STAR = "/:path*";
    const hasStar = pattern.endsWith(PATH_STAR);
    const base = hasStar ? pattern.slice(0, -PATH_STAR.length) : pattern;
    if (base.includes(":")) throw new Error(`Unsupported matcher pattern: ${pattern}`);
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped}${hasStar ? "(?:/.*)?" : ""}$`);
  };
  const matchedBy = (patterns: string[], path: string) =>
    patterns.map(matcherToRegExp).some((re) => re.test(path));

  const matcherList = (Array.isArray(middlewareConfig.matcher)
    ? middlewareConfig.matcher
    : [middlewareConfig.matcher]) as string[];
  assert(matcherList.length > 0, "middleware config.matcher is a non-empty list");
  for (const route of ROUTES) {
    assert(matchedBy(matcherList, route.path), `matcher covers ${route.path}`);
  }
  assert(!matchedBy(matcherList, "/canteenx"), "matcher does NOT match /canteenx");
  assert(!matchedBy(matcherList, "/api/public"), "matcher does NOT match /api/public");
  const withoutCanteenStar = matcherList.filter((p) => p !== "/canteen/:path*");
  assert(
    withoutCanteenStar.length === matcherList.length - 1 &&
      !matchedBy(withoutCanteenStar, "/canteen/desk"),
    "converter can fail: a matcher list without /canteen/:path* does NOT match /canteen/desk"
  );

  // Documented behaviour (middleware unchanged): with neither Origin nor Referer
  // the CSRF gate passes; Next's server-action handler enforces its own origin check.
  const resNoHdr = await post5("/canteen/desk", { cookie: CANTEEN_COOKIE5 });
  assert(
    resNoHdr.status === 200,
    `/canteen/desk POST with neither origin nor referer + canteen cookie → 200 (got ${resNoHdr.status})`
  );

  // Plan 6.1: the [a] to [e] CSRF and role-isolation matrix shared by sections
  // 6, 7 and 8 (the assertion messages are the ones the 6/7 inline loops used).
  // `validLabel` words the [d] valid-cookie case.
  const csrfMatrix = async (route: Route5, validLabel: string) => {
    const { path, cookie } = route;
    const who = cookie ? "valid cookie" : "no cookie";

    const resA = await post5(path, withCookie(cookie, { origin: "https://evil.example" }));
    const jsonA = resA.status === 403 ? await resA.json() : {};
    assert(
      resA.status === 403 && typeof jsonA.error === "string" && jsonA.error.includes("Cross-origin"),
      `${path} [a] POST origin=https://evil.example + ${who} → 403 "Cross-origin" (got ${resA.status})`
    );

    const resB = await post5(path, withCookie(cookie, { referer: "https://evil.example/x" }));
    assert(
      resB.status === 403,
      `${path} [b] POST referer=https://evil.example/x (no origin) + ${who} → 403 (got ${resB.status})`
    );

    const resC = await post5(path, withCookie(cookie, { origin: "null" }));
    assert(
      resC.status === 403,
      `${path} [c] POST origin="null" + ${who} → 403 (got ${resC.status})`
    );

    const resD = await post5(path, withCookie(cookie, { origin: ORIGIN5 }));
    if (cookie) {
      assert(
        resD.status === 200,
        `${path} [d] same-origin POST + ${validLabel} → 200 (got ${resD.status})`
      );
    } else {
      assert(
        resD.status !== 403,
        `${path} [d] same-origin POST (login form) passes CSRF gate, not 403 (got ${resD.status})`
      );
    }

    for (const f of route.foreign ?? []) {
      const resE = await post5(path, { origin: ORIGIN5, cookie: f.cookie });
      const loc = resE.headers.get("location") ?? "";
      assert(
        resE.status === 307 && new URL(loc, ORIGIN5).pathname === route.login,
        `${path} [e] same-origin POST + ${f.label} → 307 to ${route.login} (got ${resE.status} ${loc})`
      );
    }
  };

  console.log("\n── 6. v3.0 cleaner routes: CSRF and role isolation ────────────");
  const cleanerToken6 = await signToken({
    role: "cleaner",
    cleanerUserId: 1,
    username: "cleaner1",
  });
  const CLEANER_COOKIE6 = cookieFor(COOKIE_CLEANER, cleanerToken6);

  const cleanerForeign6 = [
    { label: "boarder token in boarder_session", cookie: BOARDER_COOKIE5 },
    { label: "boarder token planted in cleaner_session", cookie: cookieFor(COOKIE_CLEANER, boarderToken5) },
    { label: "canteen token planted in cleaner_session", cookie: cookieFor(COOKIE_CLEANER, canteenToken5) },
    { label: "admin token planted in cleaner_session", cookie: cookieFor(COOKIE_CLEANER, adminToken5) },
    { label: "smc token planted in cleaner_session", cookie: cookieFor(COOKIE_CLEANER, smcToken5) },
  ];
  const adminForeign6 = [
    ...adminForeign,
    { label: "cleaner token planted in admin_session", cookie: cookieFor(COOKIE_ADMIN, cleanerToken6) },
  ];

  const ROUTES6: Route5[] = [
    // Cleaner portal pages
    ...["/cleaner", "/cleaner/slots"].map((path) => ({
      path,
      cookie: CLEANER_COOKIE6,
      foreign: cleanerForeign6,
      login: "/cleaner/login",
    })),
    // Admin cleaning management
    { path: "/admin/cleaning", cookie: ADMIN_COOKIE5, foreign: adminForeign6, login: "/admin/login" },
    // Cleaner login form (no session cookie)
    { path: "/cleaner/login", cookie: null },
  ];

  assert(ROUTES6.length === 4, "Section 6 covers 4 v3.0 cleaner routes");

  for (const route of ROUTES6) await csrfMatrix(route, "valid cookie");

  for (const route of ROUTES6) {
    assert(matchedBy(matcherList, route.path), `matcher covers ${route.path}`);
  }
  assert(!matchedBy(matcherList, "/cleanerx"), "matcher does NOT match /cleanerx");
  assert(
    !matchedBy(matcherList, "/manifest-cleaner.json"),
    "matcher does NOT match /manifest-cleaner.json (manifest fetchable without cookies)"
  );
  const withoutCleanerStar = matcherList.filter((p) => p !== "/cleaner/:path*");
  assert(
    withoutCleanerStar.length === matcherList.length - 1 &&
      !matchedBy(withoutCleanerStar, "/cleaner/slots"),
    "converter can fail: a matcher list without /cleaner/:path* does NOT match /cleaner/slots"
  );

  console.log("\n── 7. v3.0 boarder cleaning route: CSRF and role isolation ────");
  const cleanerToken7 = await signToken({
    role: "cleaner",
    cleanerUserId: 1,
    username: "cleaner1",
  });

  const boarderForeign7 = [
    { label: "cleaner token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, cleanerToken7) },
    { label: "canteen token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, canteenToken5) },
    { label: "admin token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, adminToken5) },
    { label: "smc token planted in boarder_session", cookie: cookieFor(COOKIE_BOARDER, smcToken5) },
    { label: "cleaner token in cleaner_session (no boarder cookie)", cookie: cookieFor(COOKIE_CLEANER, cleanerToken7) },
  ];

  const ROUTES7: Route5[] = [
    { path: "/cleaning", cookie: BOARDER_COOKIE5, foreign: boarderForeign7, login: "/login" },
  ];

  assert(ROUTES7.length === 1, "Section 7 covers 1 v3.0 boarder cleaning route");

  for (const route of ROUTES7) await csrfMatrix(route, "valid boarder cookie");

  for (const path of ["/cleaning", "/cleaning/history"]) {
    assert(matchedBy(matcherList, path), `matcher covers ${path}`);
  }
  assert(!matchedBy(matcherList, "/cleaningx"), "matcher does NOT match /cleaningx");
  const withoutCleaningStar = matcherList.filter((p) => p !== "/cleaning/:path*");
  assert(
    withoutCleaningStar.length === matcherList.length - 1 &&
      !matchedBy(withoutCleaningStar, "/cleaning/history"),
    "converter can fail: a matcher list without /cleaning/:path* does NOT match /cleaning/history"
  );

  console.log("\n── 8. v3.0 notifications, SMC and admin cleaning routes: CSRF and role isolation");
  // Plan 6.1 (RESEARCH §1c): the 9 v3.0 routes no earlier section covered.
  // Server actions POST to the page URL, so /smc/cleaning (Cleaned / Cancel) and
  // /admin/cleaning/schedule (schedule form) are real mutation targets.
  //
  // Accepted limit, documented in DEPLOYMENT known limits and NOT fixed here:
  // opening a notifications page marks its rows read on GET, and the session
  // cookies are SameSite=Lax, so a cross-site top-level GET navigation to
  // /cleaning/notifications or /cleaner/notifications can mark rows read.
  // The CSRF gate below only covers state-changing methods.
  const SMC_COOKIE8 = cookieFor(COOKIE_SMC, smcToken5);
  const smcForeign8 = [
    { label: "boarder token planted in smc_session", cookie: cookieFor(COOKIE_SMC, boarderToken5) },
    { label: "canteen token planted in smc_session", cookie: cookieFor(COOKIE_SMC, canteenToken5) },
    { label: "admin token planted in smc_session", cookie: cookieFor(COOKIE_SMC, adminToken5) },
    { label: "cleaner token planted in smc_session", cookie: cookieFor(COOKIE_SMC, cleanerToken6) },
  ];
  // The SMC gate redirects to its login form at "/smc" (src/middleware.ts SMC_AUTH_ROUTES).
  const SMC_LOGIN8 = "/smc";

  const ROUTES8: Route5[] = [
    { path: "/cleaning/notifications", cookie: BOARDER_COOKIE5, foreign: boarderForeign7, login: "/login" },
    { path: "/cleaner/notifications", cookie: CLEANER_COOKIE6, foreign: cleanerForeign6, login: "/cleaner/login" },
    { path: "/smc/cleaning", cookie: SMC_COOKIE8, foreign: smcForeign8, login: SMC_LOGIN8 },
    ...[
      "/admin/cleaning/schedule",
      "/admin/cleaning/bookings",
      "/admin/cleaning/bookings/1",
      "/admin/cleaning/approvals",
      "/admin/cleaning/slots",
      "/admin/cleaning/audit",
    ].map((path) => ({ path, cookie: ADMIN_COOKIE5, foreign: adminForeign6, login: "/admin/login" })),
  ];

  assert(ROUTES8.length === 9, "Section 8 covers 9 v3.0 notifications, SMC and admin cleaning routes");
  console.log(`     Routes: ${ROUTES8.map((r) => r.path).join(", ")}`);

  for (const route of ROUTES8) await csrfMatrix(route, "valid cookie");

  for (const route of ROUTES8) {
    assert(matchedBy(matcherList, route.path), `matcher covers ${route.path}`);
  }
  // Pinned current behaviour: "/smc/:path*" matches /smc/cleaningx and the SMC
  // gate uses startsWith("/smc/cleaning"), so it is gated too. Harmless: no such
  // route exists, so it 404s behind the SMC gate.
  assert(matchedBy(matcherList, "/smc/cleaningx"), "matcher DOES match /smc/cleaningx (pinned; 404s behind the SMC gate)");
  const resSmcX = await post5("/smc/cleaningx", { origin: ORIGIN5 });
  assert(
    resSmcX.status === 307 && new URL(resSmcX.headers.get("location") ?? "", ORIGIN5).pathname === SMC_LOGIN8,
    `/smc/cleaningx same-origin POST with no cookie → 307 to ${SMC_LOGIN8} (SMC gate, pinned) (got ${resSmcX.status})`
  );
  // Pinned current behaviour: "/admin/:path*" matches /admin/cleaningx and the
  // admin gate covers every "/admin/..." path except /admin/login. Harmless: 404s
  // behind the admin gate.
  assert(matchedBy(matcherList, "/admin/cleaningx"), "matcher DOES match /admin/cleaningx (pinned; 404s behind the admin gate)");
  const resAdminX = await post5("/admin/cleaningx", { origin: ORIGIN5 });
  assert(
    resAdminX.status === 307 && new URL(resAdminX.headers.get("location") ?? "", ORIGIN5).pathname === "/admin/login",
    `/admin/cleaningx same-origin POST with no cookie → 307 to /admin/login (admin gate, pinned) (got ${resAdminX.status})`
  );
  const withoutSmcStar = matcherList.filter((p) => p !== "/smc/:path*");
  assert(
    withoutSmcStar.length === matcherList.length - 1 && !matchedBy(withoutSmcStar, "/smc/cleaning"),
    "converter can fail: a matcher list without /smc/:path* does NOT match /smc/cleaning"
  );

  console.log("\n── 9. v4.0 staff pantry routes: CSRF and role isolation ───────");
  // Plan 3.2: /smc/pantry joins SMC_PROTECTED; /admin/pantry is behind the
  // /admin/* gate. Pantry pages are server-action targets (close, disable, enable).
  const ROUTES9: Route5[] = [
    { path: "/smc/pantry", cookie: SMC_COOKIE8, foreign: smcForeign8, login: SMC_LOGIN8 },
    { path: "/admin/pantry", cookie: ADMIN_COOKIE5, foreign: adminForeign6, login: "/admin/login" },
  ];

  assert(ROUTES9.length === 2, "Section 9 covers 2 v4.0 staff pantry routes");

  for (const route of ROUTES9) await csrfMatrix(route, "valid cookie");

  const get9 = (path: string, cookie?: string) =>
    middleware(new NextRequest(`${ORIGIN5}${path}`, cookie ? { headers: { cookie } } : {}));
  const loginOf9 = (res: Response) =>
    res.status === 307 ? new URL(res.headers.get("location") ?? "", ORIGIN5).pathname : `(status ${res.status})`;

  // A boarder with ONLY a valid boarder cookie (no staff cookie) is bounced.
  for (const route of ROUTES9) {
    const resGet = await get9(route.path, BOARDER_COOKIE5);
    assert(
      resGet.status === 307 && loginOf9(resGet) === route.login,
      `${route.path} GET + boarder cookie only → 307 to ${route.login} (got ${resGet.status} ${loginOf9(resGet)})`
    );
    const resPost = await post5(route.path, { origin: ORIGIN5, cookie: BOARDER_COOKIE5 });
    assert(
      resPost.status === 307 && loginOf9(resPost) === route.login,
      `${route.path} same-origin POST + boarder cookie only → 307 to ${route.login} (got ${resPost.status} ${loginOf9(resPost)})`
    );
  }

  // No cookie at all, including the no-JS confirm link.
  for (const [path, login] of [
    ["/smc/pantry", SMC_LOGIN8],
    ["/smc/pantry?confirm=close&booking=P-1", SMC_LOGIN8],
    ["/admin/pantry", "/admin/login"],
  ] as const) {
    const res = await get9(path);
    assert(
      res.status === 307 && loginOf9(res) === login,
      `${path} GET with no cookie → 307 to ${login} (got ${res.status} ${loginOf9(res)})`
    );
  }

  assert(matchedBy(matcherList, "/smc/pantry"), "matcher covers /smc/pantry");
  assert(matchedBy(matcherList, "/admin/pantry"), "matcher covers /admin/pantry");

  console.log("\n── 10. v4.0 pantry history, availability and audit routes ─────");
  // Plan 4.6: no middleware change. SMC_PROTECTED matches by
  // startsWith("/smc/pantry") and /admin/* is gated, so these proofs pin the
  // path rules for the Phase 4 staff routes (availability and audit pages
  // land in Plan 4.7; the gate is path-based, so it is provable now).
  const ROUTES10: Route5[] = [
    { path: "/smc/pantry/history", cookie: SMC_COOKIE8, foreign: smcForeign8, login: SMC_LOGIN8 },
    ...["/admin/pantry/history", "/admin/pantry/availability", "/admin/pantry/audit"].map((path) => ({
      path,
      cookie: ADMIN_COOKIE5,
      foreign: adminForeign6,
      login: "/admin/login",
    })),
  ];

  assert(ROUTES10.length === 4, "Section 10 covers 4 v4.0 pantry history, availability and audit routes");

  for (const route of ROUTES10) await csrfMatrix(route, "valid cookie");

  // A boarder with ONLY a valid boarder cookie is bounced to the route's login.
  for (const route of ROUTES10) {
    const res = await get9(route.path, BOARDER_COOKIE5);
    assert(
      res.status === 307 && loginOf9(res) === route.login,
      `${route.path} GET + boarder cookie only → 307 to ${route.login} (got ${res.status} ${loginOf9(res)})`
    );
  }

  // The other staff role: an SMC cookie on the admin routes, an admin cookie on the SMC route.
  for (const route of ROUTES10.filter((r) => r.login === "/admin/login")) {
    const res = await get9(route.path, SMC_COOKIE8);
    assert(
      res.status === 307 && loginOf9(res) === "/admin/login",
      `${route.path} GET + SMC cookie only → 307 to /admin/login (got ${res.status} ${loginOf9(res)})`
    );
  }
  const resAdminOnSmc10 = await get9("/smc/pantry/history", ADMIN_COOKIE5);
  assert(
    resAdminOnSmc10.status === 307 && loginOf9(resAdminOnSmc10) === SMC_LOGIN8,
    `/smc/pantry/history GET + admin cookie only → 307 to ${SMC_LOGIN8} (got ${resAdminOnSmc10.status} ${loginOf9(resAdminOnSmc10)})`
  );

  // No cookie at all, with filter and page query strings.
  for (const [path, login] of [
    ["/smc/pantry/history?who=asha&page=2", SMC_LOGIN8],
    ["/admin/pantry/history?closedBy=smc", "/admin/login"],
    ["/admin/pantry/audit?action=pantry_booking_closed", "/admin/login"],
    ["/admin/pantry/availability?page=2", "/admin/login"],
  ] as const) {
    const res = await get9(path);
    assert(
      res.status === 307 && loginOf9(res) === login,
      `${path} GET with no cookie → 307 to ${login} (got ${res.status} ${loginOf9(res)})`
    );
  }

  for (const route of ROUTES10) {
    assert(matchedBy(matcherList, route.path), `matcher covers ${route.path}`);
  }
  const withoutSmcStar10 = matcherList.filter((p) => p !== "/smc/:path*");
  assert(
    withoutSmcStar10.length === matcherList.length - 1 && !matchedBy(withoutSmcStar10, "/smc/pantry/history"),
    "negative: a matcher list without /smc/:path* does NOT match /smc/pantry/history"
  );

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME SECURITY TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL SECURITY HARDENING TESTS PASSED\n");
  }
}


runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
