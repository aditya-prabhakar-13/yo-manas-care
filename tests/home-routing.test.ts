/**
 * Home Chooser Routing & Boarder Route Protection Test Suite (Plan 1.3).
 * Verifies middleware guards "/", "/feedback", "/canteen" and the boarder
 * canteen sub-trees, leaves canteen staff routes alone, and CSRF-checks the
 * new boarder routes.
 * Run: npx tsx tests/home-routing.test.ts
 */
import { NextRequest } from "next/server";
import { middleware } from "../src/middleware";
import {
  signToken,
  COOKIE_BOARDER,
  COOKIE_SMC,
  BOARDER_SESSION_TTL,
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

function redirectsToLogin(res: Response): boolean {
  const location = res.headers.get("location") ?? "";
  return isRedirect(res.status) && new URL(location, BASE).pathname === "/login";
}

function get(path: string, cookie?: string): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

async function runTests() {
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
  const smcToken = await signToken({
    role: "smc",
    smcUserId: 1,
    rollNumber: "SMC001",
  });
  const boarderCookie = `${COOKIE_BOARDER}=${boarderToken}`;

  console.log("\n── 1. No cookie → redirect to /login ──────────────────────────");
  for (const path of ["/", "/feedback", "/canteen", "/canteen/orders/5"]) {
    const res = await middleware(get(path));
    assert(redirectsToLogin(res), `GET ${path} without session redirects to /login (status ${res.status})`);
  }
  for (const path of ["/canteen/checkout", "/canteen/orders"]) {
    const res = await middleware(get(path));
    assert(redirectsToLogin(res), `GET ${path} without session redirects to /login`);
  }
  for (const path of ["/cleaning", "/cleaning/anything"]) {
    const res = await middleware(get(path));
    assert(redirectsToLogin(res), `GET ${path} without session redirects to /login (status ${res.status})`);
  }

  console.log("\n── 2. Valid boarder session → allowed ─────────────────────────");
  for (const path of ["/", "/feedback", "/canteen", "/cleaning"]) {
    const res = await middleware(get(path, boarderCookie));
    assert(res.status === 200, `GET ${path} with boarder token passes (status ${res.status})`);
  }

  console.log("\n── 3. Wrong role / bad token ──────────────────────────────────");
  const smcOnly = await middleware(get("/feedback", `${COOKIE_SMC}=${smcToken}`));
  assert(redirectsToLogin(smcOnly), "GET /feedback with only SMC token redirects to /login");

  const smcAsBoarder = await middleware(get("/feedback", `${COOKIE_BOARDER}=${smcToken}`));
  assert(redirectsToLogin(smcAsBoarder), "SMC-role token in boarder cookie redirects to /login");

  const garbage = await middleware(get("/canteen", `${COOKIE_BOARDER}=not-a-real-jwt`));
  assert(redirectsToLogin(garbage), "Garbage boarder cookie redirects to /login");
  const setCookie = garbage.headers.get("set-cookie") ?? "";
  assert(
    setCookie.includes(`${COOKIE_BOARDER}=`) &&
      (/max-age=0/i.test(setCookie) || /expires=thu, 01 jan 1970/i.test(setCookie)),
    "Garbage boarder cookie is deleted on the redirect response"
  );

  console.log("\n── 4. Canteen staff routes NOT boarder-guarded ────────────────");
  for (const path of ["/canteen/login", "/canteen/desk", "/canteen/history", "/canteen/menu"]) {
    const res = await middleware(get(path));
    assert(!redirectsToLogin(res), `GET ${path} without boarder session is NOT redirected to /login`);
  }
  const lookalike = await middleware(get("/canteen/ordersx"));
  assert(!redirectsToLogin(lookalike), "Prefix match is segment-bound (/canteen/ordersx not guarded)");
  for (const path of ["/cleaner/login", "/cleaningx"]) {
    const res = await middleware(get(path));
    assert(!redirectsToLogin(res), `GET ${path} without boarder session is NOT redirected to /login`);
  }
  const cleanerWithBoarder = await middleware(get("/cleaner", boarderCookie));
  const cleanerLocation = cleanerWithBoarder.headers.get("location") ?? "";
  assert(
    !redirectsToLogin(cleanerWithBoarder) &&
      isRedirect(cleanerWithBoarder.status) &&
      new URL(cleanerLocation, BASE).pathname === "/cleaner/login",
    `GET /cleaner with only a boarder cookie goes to /cleaner/login, not /login (location ${cleanerLocation})`
  );

  console.log("\n── 5. CSRF origin check on boarder routes ─────────────────────");
  const crossOrigin = await middleware(
    new NextRequest(`${BASE}/feedback`, {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: boarderCookie },
    })
  );
  assert(crossOrigin.status === 403, "Cross-origin POST /feedback rejected with 403");

  const crossCanteen = await middleware(
    new NextRequest(`${BASE}/canteen/checkout`, {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: boarderCookie },
    })
  );
  assert(crossCanteen.status === 403, "Cross-origin POST /canteen/checkout rejected with 403");

  const crossCleaning = await middleware(
    new NextRequest(`${BASE}/cleaning`, {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: boarderCookie },
    })
  );
  assert(crossCleaning.status === 403, "Cross-origin POST /cleaning rejected with 403");

  const sameOrigin = await middleware(
    new NextRequest(`${BASE}/feedback`, {
      method: "POST",
      headers: { origin: BASE, cookie: boarderCookie },
    })
  );
  assert(sameOrigin.status !== 403, `Same-origin POST /feedback is not 403 (status ${sameOrigin.status})`);
  assert(sameOrigin.status === 200, "Same-origin POST /feedback with boarder session passes");

  console.log("\n── 6. Middleware matcher covers new routes ────────────────────");
  const { config } = await import("../src/middleware");
  for (const m of ["/feedback", "/canteen", "/canteen/:path*", "/cleaning", "/cleaning/:path*"]) {
    assert(config.matcher.includes(m), `config.matcher includes "${m}"`);
  }

  console.log("\n── 7. /pantry boarder protection ──────────────────────────────");
  for (const path of ["/pantry", "/pantry/anything"]) {
    const res = await middleware(get(path));
    assert(redirectsToLogin(res), `GET ${path} without session redirects to /login (status ${res.status})`);
  }
  for (const path of ["/pantry", "/pantry?confirm=book"]) {
    const res = await middleware(get(path, boarderCookie));
    assert(
      res.status === 200 && res.headers.get("location") === null,
      `GET ${path} with boarder token passes with no location header (status ${res.status})`
    );
  }
  const pantrySmc = await middleware(get("/pantry", `${COOKIE_SMC}=${smcToken}`));
  assert(redirectsToLogin(pantrySmc), "GET /pantry with only SMC token redirects to /login");
  const pantryLookalike = await middleware(get("/pantryx"));
  assert(
    pantryLookalike.status === 200 && !redirectsToLogin(pantryLookalike),
    `GET /pantryx without session is NOT redirected (segment bound, status ${pantryLookalike.status})`
  );
  const crossPantry = await middleware(
    new NextRequest(`${BASE}/pantry`, {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: boarderCookie },
    })
  );
  assert(crossPantry.status === 403, "Cross-origin POST /pantry rejected with 403");
  const samePantry = await middleware(
    new NextRequest(`${BASE}/pantry`, {
      method: "POST",
      headers: { origin: BASE, cookie: boarderCookie },
    })
  );
  assert(samePantry.status !== 403, `Same-origin POST /pantry with boarder session is not 403 (status ${samePantry.status})`);
  for (const m of ["/pantry", "/pantry/:path*"]) {
    assert(config.matcher.includes(m), `config.matcher includes "${m}"`);
  }
  const matcherWithoutPantry = config.matcher.filter((m) => m !== "/pantry");
  assert(
    matcherWithoutPantry.length === config.matcher.length - 1 && !matcherWithoutPantry.includes("/pantry"),
    'negative: a matcher list with "/pantry" removed does not include it (the include check can fail)'
  );

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME HOME ROUTING TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL HOME ROUTING TESTS PASSED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
