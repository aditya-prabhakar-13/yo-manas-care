/**
 * Cleaner PWA Test Suite (v3.0 Phase 1, Plan 1.5, REQ-42).
 * 1. public/manifest-cleaner.json identity: id, start_url and scope are all
 *    "/cleaner" (a "/cleaner/" scope would be discarded and widen to "/").
 * 2. Only the cleaner segment layout links that manifest and the cleaning
 *    stylesheet; the root layout keeps /manifest.json.
 * 3. public/sw.js, run in node:vm with stub self/caches/fetch, never answers
 *    (so never caches) GETs to /cleaner or /cleaner/*, and the cache name is
 *    bumped. A negative run without the skip line proves the harness works.
 * Run: npx tsx tests/cleaner-pwa.test.ts
 */
import { existsSync, readFileSync } from "fs";
import path from "path";
import vm from "node:vm";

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

type Manifest = {
  id?: string;
  name?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  icons?: { src: string }[];
};

/** W3C "within scope": same origin and the URL path starts with the scope path. */
function withinScope(startUrl: string, scope: string): boolean {
  const base = "https://x.test/";
  const s = new URL(scope, base);
  const u = new URL(startUrl, base);
  return u.origin === s.origin && u.pathname.startsWith(s.pathname);
}

// ── Service worker harness ──────────────────────────────────
type Handler = (event: unknown) => void;

function loadServiceWorker(source: string) {
  const handlers: Record<string, Handler> = {};
  const cacheLog: string[] = [];
  const cache = {
    addAll: async () => undefined,
    put: async (req: { url?: string }) => {
      cacheLog.push(`put ${req?.url ?? String(req)}`);
    },
  };
  const self = {
    addEventListener: (type: string, fn: Handler) => {
      handlers[type] = fn;
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const caches = {
    open: async (name: string) => {
      cacheLog.push(`open ${name}`);
      return cache;
    },
    match: async () => undefined,
    keys: async () => [] as string[],
    delete: async (name: string) => {
      cacheLog.push(`delete ${name}`);
      return true;
    },
  };
  const fetchStub = async () => ({
    ok: true,
    clone() {
      return this;
    },
  });
  const context = vm.createContext({
    self,
    caches,
    fetch: fetchStub,
    URL,
    Response,
    Promise,
  });
  // A top-level const is not a context property; the last expression is returned.
  const cacheName = vm.runInContext(`${source}\n;CACHE_NAME`, context) as string;

  function respondsTo(method: string, url: string): boolean {
    let called = false;
    handlers.fetch({
      request: { method, url, mode: "navigate" },
      respondWith(p: Promise<unknown>) {
        called = true;
        Promise.resolve(p).catch(() => undefined);
      },
    });
    return called;
  }

  return { handlers, cacheName, respondsTo, cacheLog };
}

function runTests() {
  console.log("\n═══════════════════════════════════════════════════════");
  console.log("  Cleaner PWA (manifest, layout, service worker)");
  console.log("═══════════════════════════════════════════════════════\n");

  // ── 1. Manifest ───────────────────────────────────────────
  console.log("1. Cleaner manifest identity");
  const cleaner = JSON.parse(read("public/manifest-cleaner.json")) as Manifest;
  assert(cleaner.id === "/cleaner", 'id is "/cleaner"');
  assert(cleaner.start_url === "/cleaner", 'start_url is "/cleaner"');
  assert(cleaner.scope === "/cleaner", 'scope is "/cleaner" (not "/cleaner/")');
  assert(
    !!cleaner.start_url && !!cleaner.scope && withinScope(cleaner.start_url, cleaner.scope),
    "start_url is within scope (so the scope is not discarded)",
  );
  assert(!withinScope("/cleaner", "/cleaner/"), 'sanity: "/cleaner" is NOT within scope "/cleaner/"');
  assert(cleaner.display === "standalone", 'display is "standalone"');
  assert(!!cleaner.name && cleaner.name.includes("Cleaning"), `name contains "Cleaning" (${cleaner.name})`);
  const icons = cleaner.icons ?? [];
  assert(icons.length > 0, `manifest lists icons (${icons.length})`);
  for (const icon of icons) {
    assert(existsSync(path.join(ROOT, "public", icon.src.replace(/^\//, ""))), `icon exists: public${icon.src}`);
  }
  const boarder = JSON.parse(read("public/manifest.json")) as Manifest;
  assert(boarder.scope === "/" && boarder.start_url === "/", 'boarder manifest unchanged (scope and start_url "/")');

  // ── 2. Layout linking ─────────────────────────────────────
  console.log("\n2. Manifest and stylesheet linking");
  const cleanerLayout = read("src/app/cleaner/layout.tsx");
  assert(cleanerLayout.includes('manifest: "/manifest-cleaner.json"'), "cleaner layout links /manifest-cleaner.json");
  assert(/import\s+["']\.\.\/cleaning\.css["']/.test(cleanerLayout), 'cleaner layout imports "../cleaning.css"');
  assert(cleanerLayout.includes("cl-root"), "cleaner layout renders cl-root");
  const rootLayout = read("src/app/layout.tsx");
  assert(rootLayout.includes('manifest: "/manifest.json"'), "root layout still links /manifest.json");
  assert(!rootLayout.includes("cleaning.css"), "root layout does not mention cleaning.css");

  // ── 3. Service worker behaviour ───────────────────────────
  console.log("\n3. Service worker never caches cleaner pages");
  const swSource = read("public/sw.js");
  const sw = loadServiceWorker(swSource);
  assert(typeof sw.handlers.fetch === "function", "sw.js registers a fetch handler");
  assert(typeof sw.cacheName === "string" && sw.cacheName.length > 0, `CACHE_NAME readable (${sw.cacheName})`);
  assert(sw.cacheName !== "smc-complaint-v3", "CACHE_NAME bumped from smc-complaint-v3");
  assert(sw.cacheName !== "smc-complaint-v4", "CACHE_NAME bumped from smc-complaint-v4 (/cleaning added)");

  for (const url of [
    "https://x.test/cleaner",
    "https://x.test/cleaner/login",
    "https://x.test/cleaner/slots?d=1",
    "https://x.test/cleaning",
    "https://x.test/cleaning?error=slot_taken",
  ]) {
    assert(!sw.respondsTo("GET", url), `GET ${url} is not intercepted (never cached)`);
  }
  for (const url of ["https://x.test/", "https://x.test/feedback"]) {
    assert(sw.respondsTo("GET", url), `GET ${url} is still intercepted (cached)`);
  }
  assert(sw.respondsTo("GET", "https://x.test/cleanerx"), "GET /cleanerx is intercepted (segment bound, not a prefix match)");
  assert(sw.respondsTo("GET", "https://x.test/cleaningx"), "GET /cleaningx is intercepted (segment bound, not a prefix match)");
  assert(!sw.respondsTo("POST", "https://x.test/cleaner"), "POST /cleaner is not intercepted");

  // Negative sanity: without the skip line the harness sees /cleaner cached.
  const skipLine = /^.*NO_CACHE_PREFIXES\.some\(.*$/m;
  assert(skipLine.test(swSource), "sw.js has the NO_CACHE_PREFIXES skip line");
  const unsafeSource = swSource.replace(skipLine, "");
  assert(unsafeSource !== swSource, "negative copy differs from the real source");
  const unsafe = loadServiceWorker(unsafeSource);
  assert(unsafe.respondsTo("GET", "https://x.test/cleaner"), "negative: without the skip, GET /cleaner IS intercepted");

  // Negative sanity: with "/cleaning" dropped from the list, /cleaning is cached.
  const prefixLine = /^.*const NO_CACHE_PREFIXES = .*$/m;
  const prefixMatch = swSource.match(prefixLine);
  assert(!!prefixMatch && prefixMatch[0].includes('"/cleaning"'), "NO_CACHE_PREFIXES line lists \"/cleaning\"");
  const noCleaningSource = swSource.replace(
    prefixLine,
    (line) => line.replace(/,\s*"\/cleaning"/, "").replace(/"\/cleaning",\s*/, "")
  );
  assert(noCleaningSource !== swSource, "negative copy without \"/cleaning\" differs from the real source");
  const noCleaning = loadServiceWorker(noCleaningSource);
  assert(
    noCleaning.respondsTo("GET", "https://x.test/cleaning"),
    "negative: without \"/cleaning\" in NO_CACHE_PREFIXES, GET /cleaning IS intercepted"
  );
  assert(
    !noCleaning.respondsTo("GET", "https://x.test/cleaner"),
    "negative copy still skips /cleaner (only \"/cleaning\" was removed)"
  );

  // ── /smc/cleaning (Phase 4): occupant names and phones, never cached ──
  assert(sw.cacheName !== "smc-complaint-v5", "CACHE_NAME bumped from smc-complaint-v5 (/smc/cleaning added)");
  assert(!!prefixMatch && prefixMatch[0].includes('"/smc/cleaning"'), "NO_CACHE_PREFIXES line lists \"/smc/cleaning\"");
  for (const url of ["https://x.test/smc/cleaning", "https://x.test/smc/cleaning?cancel=4"]) {
    assert(!sw.respondsTo("GET", url), `GET ${url} is not intercepted (never cached)`);
  }
  assert(
    sw.respondsTo("GET", "https://x.test/smc/complaints"),
    "GET /smc/complaints is still intercepted (the prefix is exact, not \"/smc\")"
  );
  const noSmcCleaningSource = swSource.replace(
    prefixLine,
    (line) => line.replace(/,\s*"\/smc\/cleaning"/, "").replace(/"\/smc\/cleaning",\s*/, "")
  );
  assert(noSmcCleaningSource !== swSource, "negative copy without \"/smc/cleaning\" differs from the real source");
  const noSmcCleaning = loadServiceWorker(noSmcCleaningSource);
  assert(
    noSmcCleaning.respondsTo("GET", "https://x.test/smc/cleaning"),
    "negative: without \"/smc/cleaning\" in NO_CACHE_PREFIXES, GET /smc/cleaning IS intercepted"
  );
  assert(
    !noSmcCleaning.respondsTo("GET", "https://x.test/cleaning"),
    "negative copy still skips /cleaning (only \"/smc/cleaning\" was removed)"
  );

  // ── /admin/cleaning (Phase 5): occupant names, phones and approval IPs, never cached ──
  assert(sw.cacheName !== "smc-complaint-v6", "CACHE_NAME bumped from smc-complaint-v6 (/admin/cleaning added)");
  assert(!!prefixMatch && prefixMatch[0].includes('"/admin/cleaning"'), "NO_CACHE_PREFIXES line lists \"/admin/cleaning\"");
  for (const url of [
    "https://x.test/admin/cleaning",
    "https://x.test/admin/cleaning/bookings?room=B-223",
    "https://x.test/admin/cleaning/bookings/5",
    "https://x.test/admin/cleaning/approvals",
  ]) {
    assert(!sw.respondsTo("GET", url), `GET ${url} is not intercepted (never cached)`);
  }
  assert(
    sw.respondsTo("GET", "https://x.test/admin/logs"),
    "GET /admin/logs is still intercepted (the prefix is exact, not \"/admin\")"
  );
  assert(
    sw.respondsTo("GET", "https://x.test/admin/cleaningx"),
    "GET /admin/cleaningx is intercepted (segment bound, not a prefix match)"
  );
  const noAdminCleaningSource = swSource.replace(
    prefixLine,
    (line) => line.replace(/,\s*"\/admin\/cleaning"/, "").replace(/"\/admin\/cleaning",\s*/, "")
  );
  assert(noAdminCleaningSource !== swSource, "negative copy without \"/admin/cleaning\" differs from the real source");
  const noAdminCleaning = loadServiceWorker(noAdminCleaningSource);
  assert(
    noAdminCleaning.respondsTo("GET", "https://x.test/admin/cleaning/approvals"),
    "negative: without \"/admin/cleaning\" in NO_CACHE_PREFIXES, GET /admin/cleaning/approvals IS intercepted"
  );
  assert(
    !noAdminCleaning.respondsTo("GET", "https://x.test/smc/cleaning"),
    "negative copy still skips /smc/cleaning (only \"/admin/cleaning\" was removed)"
  );

  // ── Pantry (v4.0): booking names, roll numbers and rooms, never cached ──
  assert(sw.cacheName !== "smc-complaint-v7", "CACHE_NAME bumped from smc-complaint-v7 (pantry added)");
  for (const p of ["/pantry", "/smc/pantry", "/admin/pantry"]) {
    assert(!!prefixMatch && prefixMatch[0].includes(`"${p}"`), `NO_CACHE_PREFIXES line lists "${p}"`);
  }
  for (const url of [
    "https://x.test/pantry",
    "https://x.test/pantry?confirm=book",
    "https://x.test/pantry?ended=P-3",
    "https://x.test/smc/pantry",
    "https://x.test/admin/pantry",
    "https://x.test/admin/pantry/history",
    "https://x.test/smc/pantry/history",
    "https://x.test/smc/pantry/history?who=asha&page=2",
    "https://x.test/admin/pantry/availability",
    "https://x.test/admin/pantry/audit?action=pantry_booking_closed",
  ]) {
    assert(!sw.respondsTo("GET", url), `GET ${url} is not intercepted (never cached)`);
  }
  assert(
    sw.respondsTo("GET", "https://x.test/pantryx"),
    "GET /pantryx is intercepted (segment bound, not a prefix match)"
  );
  assert(
    sw.respondsTo("GET", "https://x.test/smc/pantryx/history"),
    "GET /smc/pantryx/history is intercepted (segment bound, not a prefix match)"
  );
  assert(
    sw.respondsTo("GET", "https://x.test/smc/complaints"),
    "GET /smc/complaints is still intercepted (the prefix is exact, not \"/smc\")"
  );
  // Remove only the exact "/pantry" entry: both patterns need a quote right
  // before "/pantry", so "/smc/pantry" and "/admin/pantry" stay.
  const noPantrySource = swSource.replace(
    prefixLine,
    (line) => line.replace(/,\s*"\/pantry"/, "").replace(/"\/pantry",\s*/, "")
  );
  assert(noPantrySource !== swSource, "negative copy without \"/pantry\" differs from the real source");
  const noPantryLine = noPantrySource.match(prefixLine)?.[0] ?? "";
  assert(
    !noPantryLine.includes('"/pantry"') &&
      noPantryLine.includes('"/smc/pantry"') &&
      noPantryLine.includes('"/admin/pantry"'),
    "negative copy dropped only the exact \"/pantry\" entry"
  );
  const noPantry = loadServiceWorker(noPantrySource);
  assert(
    noPantry.respondsTo("GET", "https://x.test/pantry"),
    "negative: without \"/pantry\" in NO_CACHE_PREFIXES, GET /pantry IS intercepted"
  );
  assert(
    !noPantry.respondsTo("GET", "https://x.test/cleaning"),
    "negative copy still skips /cleaning (only \"/pantry\" was removed)"
  );
  assert(
    !noPantry.respondsTo("GET", "https://x.test/smc/pantry"),
    "negative copy still skips /smc/pantry (only \"/pantry\" was removed)"
  );

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME CLEANER PWA TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL CLEANER PWA TESTS PASSED\n");
  }
}

runTests();
