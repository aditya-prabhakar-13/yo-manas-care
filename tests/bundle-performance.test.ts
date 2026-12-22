/**
 * Bundle Size & Asset Budget Performance Test Suite.
 * Validates NFR-01 (tokenised design system), NFR-02 (self-hosted VT323 font <20KB),
 * and NFR-03 (boarder route payload transfer <50KB).
 * Run: npx tsx tests/bundle-performance.test.ts
 */
import fs from "fs";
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

async function runTests() {
  console.log("\n── 1. Self-Hosted Font Budget (NFR-02) ────────────────────────");
  const fontPath = path.join(process.cwd(), "public", "fonts", "vt323.woff2");
  assert(fs.existsSync(fontPath), "Self-hosted font file exists at public/fonts/vt323.woff2");

  const fontStats = fs.statSync(fontPath);
  const fontSizeBytes = fontStats.size;
  const fontKb = (fontSizeBytes / 1024).toFixed(2);
  console.log(`     Font file size: ${fontKb} KB (${fontSizeBytes} bytes)`);

  assert(fontSizeBytes < 20 * 1024, `VT323 font is under 20 KB budget (<20,480 bytes, actual: ${fontKb} KB)`);
  assert(fontSizeBytes > 5 * 1024, "Font file contains non-trivial font glyph data (>5 KB)");

  console.log("\n── 2. Tokenised Sticker Design System (NFR-01) ────────────────");
  const cssPath = path.join(process.cwd(), "src", "app", "globals.css");
  assert(fs.existsSync(cssPath), "Global CSS stylesheet exists");

  const cssContent = fs.readFileSync(cssPath, "utf8");
  for (const token of ["--color-paper:", "--color-ink:", "--color-accent:", "--font-display:", "--font-body:"]) {
    assert(cssContent.includes(token), `Design token ${token} is declared in globals.css`);
  }
  assert(!cssContent.includes("fonts.googleapis.com"), "Zero external Google Fonts imports");
  assert(!cssContent.includes("cdnjs.cloudflare.com"), "Zero third-party CDN stylesheet dependencies");

  const borderRadii = cssContent.match(/border-radius:\s*([^;]+);/g) || [];
  const invalidRadii = borderRadii.filter((r) => !/border-radius:\s*(0(px)?|var\(--radius-[a-z]+\))\s*;/.test(r));
  assert(invalidRadii.length === 0, "Every border-radius in globals.css is 0 or a --radius-* token");

  console.log("\n── 3. Boarder Route Transfer Budget (<50 KB, NFR-03) ──────────");
  const formPagePath = path.join(process.cwd(), "src", "app", "feedback", "page.tsx");
  const loginPagePath = path.join(process.cwd(), "src", "app", "login", "page.tsx");
  const complaintFormPath = path.join(process.cwd(), "src", "app", "feedback", "ComplaintForm.tsx");

  assert(fs.existsSync(formPagePath), "Boarder complaint page exists");
  assert(fs.existsSync(loginPagePath), "Boarder login page exists");
  assert(fs.existsSync(complaintFormPath), "ComplaintForm client component exists");

  const complaintFormContent = fs.readFileSync(complaintFormPath, "utf8");
  assert(
    complaintFormContent.includes("setCharCount"),
    "Live character counter logic present in ComplaintForm"
  );

  const cssBytes = fs.statSync(cssPath).size;
  const formPageBytes = fs.statSync(formPagePath).size;
  const loginBytes = fs.statSync(loginPagePath).size;
  const componentBytes = fs.statSync(complaintFormPath).size;

  const totalBoarderPayloadBytes = fontSizeBytes + cssBytes + formPageBytes + componentBytes;
  const totalKb = (totalBoarderPayloadBytes / 1024).toFixed(2);
  console.log(`     Estimated boarder total critical asset weight: ${totalKb} KB`);

  assert(
    totalBoarderPayloadBytes < 50 * 1024,
    `Total boarder critical assets strictly under 50 KB budget (<51,200 bytes, actual: ${totalKb} KB)`
  );

  const hasUseClient = (src: string) => /^\s*["']use client["'];?/m.test(src);

  /** Resolves an `@/` or relative import spec of `fromPath` to a source file, or null. */
  const resolveLocalSpec = (fromPath: string, spec: string): string | null => {
    const base = spec.startsWith("@/")
      ? path.join(process.cwd(), "src", spec.slice(2))
      : path.resolve(path.dirname(fromPath), spec);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
    return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) ?? null;
  };

  /**
   * Collects every `from "…"` spec of a file and returns the project-local specs
   * whose resolved file has a "use client" directive, plus the local specs that
   * do not resolve.
   */
  const clientImportsOf = (pagePath: string): { client: string[]; unresolved: string[] } => {
    const content = fs.readFileSync(pagePath, "utf8");
    const localSpecs = Array.from(content.matchAll(/from\s+["']([^"']+)["']/g))
      .map((m) => m[1])
      .filter((s) => s.startsWith("@/") || s.startsWith("."));
    const client: string[] = [];
    const unresolved: string[] = [];
    for (const spec of localSpecs) {
      const resolved = resolveLocalSpec(pagePath, spec);
      if (resolved === null) unresolved.push(spec);
      else if (hasUseClient(fs.readFileSync(resolved, "utf8")) && !client.includes(spec)) client.push(spec);
    }
    return { client, unresolved };
  };

  /**
   * Asserts a page is a server component, that every project-local import
   * resolves to a non-client module, and that font + CSS + page source stay
   * under the 50 KB boarder budget. Returns the page source for extra checks.
   * Specs in `opts.allowedClientImports` are exempt from the "no client
   * component" assertion, but their resolved file sizes are added to the
   * page's payload for the 50 KB check.
   */
  const checkServerOnlyPage = (
    pagePath: string,
    label: string,
    opts?: { allowedClientImports?: string[] }
  ): string => {
    const allowedClientImports = opts?.allowedClientImports ?? [];
    const content = fs.readFileSync(pagePath, "utf8");
    assert(!hasUseClient(content), `${label} has no "use client" directive (server component)`);

    // Every project-local import of the page must resolve to a non-client module.
    const importSpecs = Array.from(content.matchAll(/from\s+["']([^"']+)["']/g)).map((m) => m[1]);
    const localSpecs = importSpecs.filter((s) => s.startsWith("@/") || s.startsWith("."));
    const resolveLocal = (spec: string): string | null => resolveLocalSpec(pagePath, spec);
    const clientImports = localSpecs.filter((spec) => {
      if (allowedClientImports.includes(spec)) return false;
      const resolved = resolveLocal(spec);
      return resolved !== null && hasUseClient(fs.readFileSync(resolved, "utf8"));
    });
    const unresolved = localSpecs.filter((spec) => resolveLocal(spec) === null);
    const shortLabel = label.replace(/^Home /, "").replace(/^\w/, (c) => c.toLowerCase());
    assert(unresolved.length === 0, `All ${shortLabel} local imports resolve (unresolved: ${unresolved.join(", ") || "none"})`);
    assert(
      clientImports.length === 0,
      `${label} imports no client component (client imports: ${clientImports.join(", ") || "none"})`
    );

    const pageBytes = fs.statSync(pagePath).size;
    const allowedClientBytes = allowedClientImports.reduce((sum, spec) => {
      const resolved = resolveLocal(spec);
      return sum + (resolved !== null ? fs.statSync(resolved).size : 0);
    }, 0);
    const payloadBytes = fontSizeBytes + cssBytes + pageBytes + allowedClientBytes;
    const payloadKb = (payloadBytes / 1024).toFixed(2);
    const budgetLabel = shortLabel.replace(/^\w/, (c) => c.toUpperCase());
    const clientNote =
      allowedClientImports.length > 0
        ? ` (+ allowed client ${allowedClientImports.join(", ")}: ${(allowedClientBytes / 1024).toFixed(2)} KB)`
        : "";
    console.log(
      `     ${budgetLabel} source: ${(pageBytes / 1024).toFixed(2)} KB${clientNote}; ${shortLabel} critical asset weight: ${payloadKb} KB`
    );
    assert(
      payloadBytes < 50 * 1024,
      `${budgetLabel} critical assets strictly under 50 KB budget (<51,200 bytes, actual: ${payloadKb} KB)`
    );
    return content;
  };

  console.log("\n── 4. Home Chooser Stays Server-Only & In Budget (NFR-09) ─────");
  const chooserPath = path.join(process.cwd(), "src", "app", "page.tsx");
  assert(fs.existsSync(chooserPath), "Home chooser page exists at src/app/page.tsx");
  assert(fs.existsSync(formPagePath), "Mess feedback page exists at src/app/feedback/page.tsx");
  checkServerOnlyPage(chooserPath, "Home chooser");

  console.log("\n── 5. Student Canteen Page (Phase 3 cart form) Stays Server-Only & In Budget (NFR-07) ──");
  const canteenPagePath = path.join(process.cwd(), "src", "app", "canteen", "page.tsx");
  assert(fs.existsSync(canteenPagePath), "Student canteen page exists at src/app/canteen/page.tsx");
  const canteenContent = checkServerOnlyPage(canteenPagePath, "Student canteen page");
  assert(
    canteenContent.includes('method="get"') && canteenContent.includes('action="/canteen/checkout"'),
    'Student canteen page cart is a plain GET form (method="get" action="/canteen/checkout")'
  );
  const scriptTagCount = (canteenContent.match(/<script\b/g) ?? []).length;
  assert(scriptTagCount <= 1, `Student canteen page has at most one <script (actual: ${scriptTagCount})`);
  assert(
    !/<script\b[^>]*\bsrc\s*=/.test(canteenContent),
    "Student canteen page loads no external script (no src= on a <script tag)"
  );
  const liveTotalMatch = canteenContent.match(/const\s+LIVE_TOTAL_SCRIPT\s*=\s*(["'`])([\s\S]*?)\1\s*;/);
  assert(liveTotalMatch !== null, "Student canteen page defines the LIVE_TOTAL_SCRIPT string constant");
  const liveTotalLength = liveTotalMatch ? liveTotalMatch[2].length : Infinity;
  assert(
    liveTotalLength < 600,
    `Student canteen inline live-total script is under 600 chars (actual: ${liveTotalLength})`
  );
  assert(
    !/from\s+["']@\/actions\//.test(canteenContent),
    'Student canteen page imports nothing from "@/actions/" (no server action on the menu page)'
  );

  console.log("\n── 6. Student Ordering Pages Stay Lean & In Budget (NFR-07) ───");
  const checkoutPath = path.join(process.cwd(), "src", "app", "canteen", "checkout", "page.tsx");
  const checkoutFormPath = path.join(process.cwd(), "src", "app", "canteen", "checkout", "CheckoutForm.tsx");
  const ordersListPath = path.join(process.cwd(), "src", "app", "canteen", "orders", "page.tsx");
  const orderDetailPath = path.join(process.cwd(), "src", "app", "canteen", "orders", "[id]", "page.tsx");
  const ordersSharedPath = path.join(process.cwd(), "src", "lib", "canteen-orders-shared.ts");
  assert(fs.existsSync(checkoutPath), "Student checkout page exists at src/app/canteen/checkout/page.tsx");
  assert(fs.existsSync(checkoutFormPath), "CheckoutForm client component exists at src/app/canteen/checkout/CheckoutForm.tsx");
  assert(fs.existsSync(ordersListPath), "Student My Orders page exists at src/app/canteen/orders/page.tsx");
  assert(fs.existsSync(orderDetailPath), "Student order detail page exists at src/app/canteen/orders/[id]/page.tsx");

  // Checkout: a server page whose only client import is ./CheckoutForm (its size counts toward the budget).
  const checkoutContent = checkServerOnlyPage(checkoutPath, "Student checkout page", {
    allowedClientImports: ["./CheckoutForm"],
  });
  const checkoutClientSpecs = Array.from(checkoutContent.matchAll(/from\s+["']([^"']+)["']/g))
    .map((m) => m[1])
    .filter((spec) => spec.startsWith("@/") || spec.startsWith("."))
    .filter((spec) => {
      const base = spec.startsWith("@/")
        ? path.join(process.cwd(), "src", spec.slice(2))
        : path.resolve(path.dirname(checkoutPath), spec);
      const resolved = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find(
        (c) => fs.existsSync(c) && fs.statSync(c).isFile()
      );
      return resolved !== undefined && hasUseClient(fs.readFileSync(resolved, "utf8"));
    });
  assert(
    checkoutClientSpecs.length === 1 && checkoutClientSpecs[0] === "./CheckoutForm",
    `Student checkout page's only client import is "./CheckoutForm" (client imports: ${checkoutClientSpecs.join(", ") || "none"})`
  );
  assert(!/<script\b/.test(checkoutContent), "Student checkout page has no <script tag");

  // CheckoutForm: the one client component stays small and imports only the allowed modules.
  const checkoutFormContent = fs.readFileSync(checkoutFormPath, "utf8");
  assert(/^["']use client["']/.test(checkoutFormContent.trimStart()), 'CheckoutForm starts with "use client"');
  const checkoutFormBytes = fs.statSync(checkoutFormPath).size;
  assert(
    checkoutFormBytes < 8 * 1024,
    `CheckoutForm source is under 8 KB (<8,192 bytes, actual: ${(checkoutFormBytes / 1024).toFixed(2)} KB)`
  );
  const allowedFormSpecs = new Set(["react", "@/actions/canteen-orders", "@/lib/canteen-orders-shared"]);
  const formSpecs = Array.from(checkoutFormContent.matchAll(/from\s+["']([^"']+)["']/g)).map((m) => m[1]);
  const disallowedFormSpecs = formSpecs.filter((spec) => !allowedFormSpecs.has(spec));
  assert(
    formSpecs.length > 0 && disallowedFormSpecs.length === 0,
    `CheckoutForm imports only react, @/actions/canteen-orders and @/lib/canteen-orders-shared (disallowed: ${disallowedFormSpecs.join(", ") || "none"})`
  );
  assert(
    checkoutFormContent.includes("PAYMENT: Pay on Delivery (cash)"),
    'CheckoutForm shows "PAYMENT: Pay on Delivery (cash)"'
  );
  assert(checkoutFormContent.includes("disabled={isPending}"), "CheckoutForm disables submit while pending (disabled={isPending})");

  // The shared module CheckoutForm pulls into the client bundle has zero imports.
  const ordersSharedContent = fs.readFileSync(ordersSharedPath, "utf8");
  assert(!/^\s*import\s/m.test(ordersSharedContent), "src/lib/canteen-orders-shared.ts has zero import statements");

  // My Orders and order detail: server-only, no scripts, meta-refresh polling.
  const ordersListContent = checkServerOnlyPage(ordersListPath, "Student My Orders page");
  assert(!/<script\b/.test(ordersListContent), "Student My Orders page has no <script tag");
  assert(ordersListContent.includes('httpEquiv="refresh"'), 'Student My Orders page refreshes via httpEquiv="refresh"');
  const orderDetailContent = checkServerOnlyPage(orderDetailPath, "Student order detail page");
  assert(!/<script\b/.test(orderDetailContent), "Student order detail page has no <script tag");
  assert(orderDetailContent.includes('httpEquiv="refresh"'), 'Student order detail page refreshes via httpEquiv="refresh"');

  console.log("\n── 7. Canteen Staff Desk & History (NFR-07: polling + beep JS only) ──");
  const deskPath = path.join(process.cwd(), "src", "app", "canteen", "desk", "page.tsx");
  const deskLivePath = path.join(process.cwd(), "src", "components", "canteen", "DeskLiveUpdates.tsx");
  const deskLiveLibPath = path.join(process.cwd(), "src", "lib", "desk-live.ts");
  const staffCardPath = path.join(process.cwd(), "src", "components", "canteen", "StaffOrderCard.tsx");
  const staffNavPath = path.join(process.cwd(), "src", "components", "canteen", "CanteenStaffNav.tsx");
  const historyPath = path.join(process.cwd(), "src", "app", "canteen", "history", "page.tsx");

  // Desk: a server page whose only client import is DeskLiveUpdates.
  assert(fs.existsSync(deskPath), "Staff desk page exists at src/app/canteen/desk/page.tsx");
  const deskContent = fs.readFileSync(deskPath, "utf8");
  assert(!hasUseClient(deskContent), 'Staff desk page has no "use client" directive (server component)');
  assert(!/<script\b/.test(deskContent), "Staff desk page has no <script tag");
  assert(!deskContent.includes("httpEquiv"), "Staff desk page has no httpEquiv (polling is DeskLiveUpdates' job)");
  const deskImports = clientImportsOf(deskPath);
  assert(
    deskImports.unresolved.length === 0,
    `All staff desk local imports resolve (unresolved: ${deskImports.unresolved.join(", ") || "none"})`
  );
  assert(
    JSON.stringify(deskImports.client) === JSON.stringify(["@/components/canteen/DeskLiveUpdates"]),
    `Staff desk page's only client import is "@/components/canteen/DeskLiveUpdates" (client imports: ${deskImports.client.join(", ") || "none"})`
  );

  // DeskLiveUpdates: the one small client component (polling + Web Audio beep).
  assert(fs.existsSync(deskLivePath), "DeskLiveUpdates client component exists");
  const deskLiveContent = fs.readFileSync(deskLivePath, "utf8");
  assert(/^["']use client["']/.test(deskLiveContent.trimStart()), 'DeskLiveUpdates starts with "use client"');
  const deskLiveBytes = fs.statSync(deskLivePath).size;
  assert(
    deskLiveBytes < 6 * 1024,
    `DeskLiveUpdates source is under 6 KB (<6,144 bytes, actual: ${(deskLiveBytes / 1024).toFixed(2)} KB)`
  );
  const allowedDeskSpecs = new Set(["react", "next/navigation", "@/lib/desk-live"]);
  const deskLiveSpecs = Array.from(deskLiveContent.matchAll(/from\s+["']([^"']+)["']/g)).map((m) => m[1]);
  const disallowedDeskSpecs = deskLiveSpecs.filter((spec) => !allowedDeskSpecs.has(spec));
  assert(
    deskLiveSpecs.length > 0 && disallowedDeskSpecs.length === 0,
    `DeskLiveUpdates imports only react, next/navigation and @/lib/desk-live (disallowed: ${disallowedDeskSpecs.join(", ") || "none"})`
  );
  const audioAssetHits = ["<audio", "new Audio(", ".mp3", ".wav", ".ogg"].filter((t) => deskLiveContent.includes(t));
  assert(
    audioAssetHits.length === 0,
    `DeskLiveUpdates uses no audio element or sound file (found: ${audioAssetHits.join(", ") || "none"})`
  );

  // desk-live: zero-import pure helpers, small.
  const deskLiveLibContent = fs.readFileSync(deskLiveLibPath, "utf8");
  assert(!/^\s*import\s/m.test(deskLiveLibContent), "src/lib/desk-live.ts has zero import statements");
  const deskLiveLibBytes = fs.statSync(deskLiveLibPath).size;
  assert(
    deskLiveLibBytes < 4 * 1024,
    `src/lib/desk-live.ts is under 4 KB (<4,096 bytes, actual: ${(deskLiveLibBytes / 1024).toFixed(2)} KB)`
  );
  const deskClientTotal = deskLiveBytes + deskLiveLibBytes;
  console.log(`     Staff desk client JS source (DeskLiveUpdates + desk-live): ${(deskClientTotal / 1024).toFixed(2)} KB`);
  assert(
    deskClientTotal < 10 * 1024,
    `DeskLiveUpdates + desk-live together under 10 KB (<10,240 bytes, actual: ${(deskClientTotal / 1024).toFixed(2)} KB)`
  );

  // Order card and staff nav stay server components.
  assert(!hasUseClient(fs.readFileSync(staffCardPath, "utf8")), 'StaffOrderCard has no "use client" directive');
  assert(!hasUseClient(fs.readFileSync(staffNavPath, "utf8")), 'CanteenStaffNav has no "use client" directive');

  // History: server-only, no client JS at all.
  assert(fs.existsSync(historyPath), "Staff history page exists at src/app/canteen/history/page.tsx");
  const historyContent = fs.readFileSync(historyPath, "utf8");
  assert(!hasUseClient(historyContent), 'Staff history page has no "use client" directive (server component)');
  assert(!/<script\b/.test(historyContent), "Staff history page has no <script tag");
  const historyImports = clientImportsOf(historyPath);
  assert(
    historyImports.unresolved.length === 0,
    `All staff history local imports resolve (unresolved: ${historyImports.unresolved.join(", ") || "none"})`
  );
  assert(
    historyImports.client.length === 0,
    `Staff history page imports no client component (client imports: ${historyImports.client.join(", ") || "none"})`
  );

  // Negative sanity: the helper does detect a known client import.
  const checkoutSanity = clientImportsOf(checkoutPath);
  assert(
    JSON.stringify(checkoutSanity.client) === JSON.stringify(["./CheckoutForm"]),
    `clientImportsOf detects the checkout page's client import ["./CheckoutForm"] (got: ${JSON.stringify(checkoutSanity.client)})`
  );

  console.log("\n── 8. v2.0 final budget audit (NFR-07) ────────────────────────");
  const appDir = path.join(process.cwd(), "src", "app");
  const rel = (p: string) => path.relative(process.cwd(), p).split(path.sep).join("/");

  // 8.1 Every boarder page: server-only, explicit client allowlist, < 50 KB critical weight.
  const BOARDER_PAGES: Array<{ route: string; file: string; allowedClientImports: string[] }> = [
    { route: "/", file: "src/app/page.tsx", allowedClientImports: [] },
    { route: "/feedback", file: "src/app/feedback/page.tsx", allowedClientImports: ["./ComplaintForm"] },
    { route: "/login", file: "src/app/login/page.tsx", allowedClientImports: ["./LoginForm"] },
    { route: "/done", file: "src/app/done/page.tsx", allowedClientImports: [] },
    { route: "/canteen", file: "src/app/canteen/page.tsx", allowedClientImports: [] },
    { route: "/canteen/checkout", file: "src/app/canteen/checkout/page.tsx", allowedClientImports: ["./CheckoutForm"] },
    { route: "/canteen/orders", file: "src/app/canteen/orders/page.tsx", allowedClientImports: [] },
    { route: "/canteen/orders/[id]", file: "src/app/canteen/orders/[id]/page.tsx", allowedClientImports: [] },
    { route: "/cleaning", file: "src/app/cleaning/page.tsx", allowedClientImports: [] },
    { route: "/cleaning/notifications", file: "src/app/cleaning/notifications/page.tsx", allowedClientImports: [] },
  ];
  const boarderTable: Array<{ route: string; kb: string }> = [];
  for (const page of BOARDER_PAGES) {
    const pagePath = path.join(process.cwd(), page.file);
    assert(fs.existsSync(pagePath), `Boarder page ${page.route} exists at ${page.file}`);
    if (!fs.existsSync(pagePath)) continue;
    checkServerOnlyPage(pagePath, `Boarder page ${page.route}`, { allowedClientImports: page.allowedClientImports });
    const actual = clientImportsOf(pagePath).client;
    assert(
      JSON.stringify(actual) === JSON.stringify(page.allowedClientImports),
      `Boarder page ${page.route} client imports equal its allowlist ${JSON.stringify(page.allowedClientImports)} (got: ${JSON.stringify(actual)})`
    );
    const allowedBytes = page.allowedClientImports.reduce((sum, spec) => {
      const resolved = resolveLocalSpec(pagePath, spec);
      return sum + (resolved !== null ? fs.statSync(resolved).size : 0);
    }, 0);
    const weight = fontSizeBytes + cssBytes + fs.statSync(pagePath).size + allowedBytes;
    boarderTable.push({ route: page.route, kb: (weight / 1024).toFixed(2) });
  }
  console.log("     ┌───────────────────────────┬──────────────┐");
  console.log("     │ Boarder route             │ Critical KB  │");
  console.log("     ├───────────────────────────┼──────────────┤");
  for (const row of boarderTable) {
    console.log(`     │ ${row.route.padEnd(25)} │ ${row.kb.padStart(9)} KB │`);
  }
  console.log("     └───────────────────────────┴──────────────┘");
  assert(boarderTable.length === BOARDER_PAGES.length, `Budget table covers all ${BOARDER_PAGES.length} boarder pages`);

  // 8.2 Every staff page (canteen, cleaner): client imports pinned to an explicit allowlist.
  const STAFF_PAGES: Array<{ route: string; file: string; allowedClientImports: string[] }> = [
    { route: "/canteen/desk", file: "src/app/canteen/desk/page.tsx", allowedClientImports: ["@/components/canteen/DeskLiveUpdates"] },
    { route: "/canteen/history", file: "src/app/canteen/history/page.tsx", allowedClientImports: [] },
    { route: "/canteen/menu", file: "src/app/canteen/menu/page.tsx", allowedClientImports: ["@/components/canteen/MenuEditor"] },
    { route: "/canteen/login", file: "src/app/canteen/login/page.tsx", allowedClientImports: ["./CanteenLoginForm"] },
    { route: "/cleaner", file: "src/app/cleaner/page.tsx", allowedClientImports: ["@/components/cleaner/CleanerLiveRefresh"] },
    { route: "/cleaner/slots", file: "src/app/cleaner/slots/page.tsx", allowedClientImports: [] },
    { route: "/cleaner/notifications", file: "src/app/cleaner/notifications/page.tsx", allowedClientImports: [] },
    { route: "/cleaner/login", file: "src/app/cleaner/login/page.tsx", allowedClientImports: ["./CleanerLoginForm"] },
  ];
  for (const page of STAFF_PAGES) {
    const pagePath = path.join(process.cwd(), page.file);
    assert(fs.existsSync(pagePath), `Staff page ${page.route} exists at ${page.file}`);
    if (!fs.existsSync(pagePath)) continue;
    const content = fs.readFileSync(pagePath, "utf8");
    assert(!hasUseClient(content), `Staff page ${page.route} has no "use client" directive (server component)`);
    const imports = clientImportsOf(pagePath);
    assert(imports.unresolved.length === 0, `All staff page ${page.route} local imports resolve (unresolved: ${imports.unresolved.join(", ") || "none"})`);
    assert(
      JSON.stringify(imports.client) === JSON.stringify(page.allowedClientImports),
      `Staff page ${page.route} client imports equal its allowlist ${JSON.stringify(page.allowedClientImports)} (got: ${JSON.stringify(imports.client)})`
    );
  }

  // 8.3 Discovery guard: every page.tsx under the boarder/canteen/cleaner trees has a budget decision.
  // ("cleaning" is empty until Phase 2; findPages returns [] for a missing dir.)
  const findPages = (dir: string): string[] => {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...findPages(full));
      else if (entry.isFile() && entry.name === "page.tsx") out.push(full);
    }
    return out;
  };
  const discovered = [
    path.join(appDir, "page.tsx"),
    ...["canteen", "feedback", "login", "done", "cleaner", "cleaning"].flatMap((d) => findPages(path.join(appDir, d))),
  ]
    .filter((p) => fs.existsSync(p))
    .map(rel)
    .sort();
  const audited = new Set([...BOARDER_PAGES, ...STAFF_PAGES].map((p) => p.file));
  const unauditedOf = (pages: string[]) => pages.filter((p) => !audited.has(p));
  console.log(`     Discovered ${discovered.length} pages: ${discovered.join(", ")}`);
  const unaudited = unauditedOf(discovered);
  assert(
    unaudited.length === 0,
    `Every discovered boarder/canteen/cleaner page is in BOARDER_PAGES or STAFF_PAGES (unaudited: ${unaudited.join(", ") || "none"})`
  );
  assert(
    discovered.length === BOARDER_PAGES.length + STAFF_PAGES.length,
    `Discovered page count equals the audited count (${discovered.length} vs ${BOARDER_PAGES.length + STAFF_PAGES.length})`
  );
  const fakeUnaudited = unauditedOf([...discovered, "src/app/canteen/promo/page.tsx"]);
  assert(
    JSON.stringify(fakeUnaudited) === JSON.stringify(["src/app/canteen/promo/page.tsx"]),
    `Negative sanity: a fake src/app/canteen/promo/page.tsx is reported as unaudited (got: ${JSON.stringify(fakeUnaudited)})`
  );

  // 8.4 Student canteen pages: no external scripts, one inline script in total (/canteen live total).
  const studentCanteenPages = BOARDER_PAGES.filter((p) => p.route.startsWith("/canteen"));
  let inlineScriptTotal = 0;
  for (const page of studentCanteenPages) {
    const content = fs.readFileSync(path.join(process.cwd(), page.file), "utf8");
    const scripts = (content.match(/<script\b/g) ?? []).length;
    inlineScriptTotal += scripts;
    assert(!/<script\b[^>]*\bsrc\s*=/.test(content), `Student page ${page.route} has no <script src=`);
    assert(
      page.route === "/canteen" ? scripts <= 1 : scripts === 0,
      `Student page ${page.route} has ${page.route === "/canteen" ? "at most one" : "no"} inline <script (actual: ${scripts})`
    );
  }
  assert(
    inlineScriptTotal <= 1,
    `Student canteen pages have at most one inline <script in total (the /canteen live total; actual: ${inlineScriptTotal})`
  );

  // 9. The /canteen live-total script is an inline <script>. React inserts it
  // without running it on a client-side (<Link>) navigation, so every link to
  // the menu page must be a plain <a> that does a full page load.
  console.log("\n9. Links to /canteen do a full page load (live total runs)");
  const linkSources: string[] = [];
  const walkTsx = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTsx(full);
      else if (entry.name.endsWith(".tsx")) linkSources.push(full);
    }
  };
  walkTsx(path.join(process.cwd(), "src"));
  // <Link ... href="/canteen"> or href="/canteen?..." (not /canteen/...).
  const linkToMenu = /<Link\b[^>]*\bhref=(?:"\/canteen(?:\?[^"]*)?"|\{`\/canteen(?:\?[^`]*)?`\})/;
  let menuAnchors = 0;
  for (const file of linkSources) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(process.cwd(), file).replace(/\\/g, "/");
    assert(!linkToMenu.test(content), `${rel} has no next/link <Link> to the /canteen menu page`);
    menuAnchors += (content.match(/<a\b[^>]*\bhref="\/canteen(?:\?[^"]*)?"/g) ?? []).length;
  }
  const checkoutSrc = fs.readFileSync(path.join(process.cwd(), "src/app/canteen/checkout/page.tsx"), "utf8");
  const editOrderFn = checkoutSrc.match(/function EditOrderLink[\s\S]*?\n\}/)?.[0] ?? "";
  assert(editOrderFn.length > 0, "Checkout defines EditOrderLink");
  assert(
    !/<Link\b/.test(editOrderFn) && /<a\b/.test(editOrderFn),
    "Checkout EDIT ORDER link (back to /canteen with the cart) is a plain <a>"
  );
  const chooserSrc = fs.readFileSync(path.join(process.cwd(), "src/app/page.tsx"), "utf8");
  assert(
    /<a\b[^>]*href="\/canteen"/.test(chooserSrc),
    'Home chooser\'s canteen button is a plain <a href="/canteen">'
  );
  assert(menuAnchors >= 5, `At least 5 plain <a href="/canteen"> links reach the menu (actual: ${menuAnchors})`);

  console.log("\n── 10. Route-scoped cleaning stylesheet (ADR-v3-05, NFR-12) ───");
  // a. Exists and stays small.
  const cleaningCssPath = path.join(process.cwd(), "src", "app", "cleaning.css");
  assert(fs.existsSync(cleaningCssPath), "Route-scoped stylesheet exists at src/app/cleaning.css");
  const cleaningCss = fs.existsSync(cleaningCssPath) ? fs.readFileSync(cleaningCssPath, "utf8") : "";
  const cleaningCssBytes = fs.existsSync(cleaningCssPath) ? fs.statSync(cleaningCssPath).size : Infinity;
  console.log(`     cleaning.css size: ${cleaningCssBytes} bytes`);
  assert(cleaningCssBytes < 6 * 1024, `cleaning.css is under 6 KB (<6,144 bytes, actual: ${cleaningCssBytes})`);

  // b. Tokens only: no @import, no literal colours, radii follow the globals.css rule (section 2).
  assert(!/@import\b/.test(cleaningCss), "cleaning.css has no @import");
  const literalColours = cleaningCss.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g) ?? [];
  assert(literalColours.length === 0, `cleaning.css uses no #hex, rgb(), rgba() or hsl() colour (found: ${literalColours.join(", ") || "none"})`);
  const cleaningRadii = (cleaningCss.match(/border-radius:\s*[^;}]+/g) || []).map((r) => `${r.trim()};`);
  const invalidCleaningRadii = cleaningRadii.filter((r) => !/border-radius:\s*(0(px)?|var\(--radius-[a-z]+\))\s*;/.test(r));
  assert(
    invalidCleaningRadii.length === 0,
    `Every border-radius in cleaning.css is 0 or a --radius-* token (invalid: ${invalidCleaningRadii.join(" ") || "none"})`
  );

  // c. Every selector is .cl- prefixed (a stylesheet loaded on a client navigation stays in the document).
  //    (The prefix is a parameter so section 13 can reuse it for pantry.css's .pa- rule.)
  const nonPrefixedSelectors = (css: string, prefix = ".cl-"): string[] => {
    const flat = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@(?:media|supports)[^{]*\{/g, "");
    const out: string[] = [];
    for (const m of flat.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
      for (const sel of m[1].split(",")) {
        const s = sel.trim();
        if (s && !s.startsWith(prefix)) out.push(s);
      }
    }
    return out;
  };
  const badSelectors = nonPrefixedSelectors(cleaningCss);
  assert(badSelectors.length === 0, `Every cleaning.css selector starts with .cl- (non-prefixed: ${badSelectors.join(", ") || "none"})`);
  const sampleBad = nonPrefixedSelectors("body{color:red}.cl-a,.btn{x:y}");
  assert(
    JSON.stringify(sampleBad) === JSON.stringify(["body", ".btn"]),
    `Negative sanity: nonPrefixedSelectors flags ["body", ".btn"] (got: ${JSON.stringify(sampleBad)})`
  );

  // d. Only cleaning segment layouts import it; never the root layout.
  const cssImporters = (files: Array<{ file: string; src: string }>): string[] =>
    files
      .filter((f) => /\bimport\s+(?:[^"';]*\bfrom\s+)?["'][^"']*cleaning\.css["']/.test(f.src))
      .map((f) => f.file);
  const CLEANING_SEGMENTS = ["src/app/cleaner/", "src/app/cleaning/", "src/app/smc/cleaning/", "src/app/admin/cleaning/"];
  const disallowedImporters = (importers: string[]) =>
    importers.filter((f) => !CLEANING_SEGMENTS.some((seg) => f.startsWith(seg)));
  const srcFiles: Array<{ file: string; src: string }> = [];
  const walkSrc = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkSrc(full);
      else if (/\.tsx?$/.test(entry.name)) srcFiles.push({ file: rel(full), src: fs.readFileSync(full, "utf8") });
    }
  };
  walkSrc(path.join(process.cwd(), "src"));
  const importers = cssImporters(srcFiles);
  console.log(`     cleaning.css importers: ${importers.join(", ") || "none"}`);
  const badImporters = disallowedImporters(importers);
  assert(badImporters.length === 0, `cleaning.css is imported only from cleaning segment layouts (disallowed: ${badImporters.join(", ") || "none"})`);
  assert(importers.includes("src/app/cleaner/layout.tsx"), "src/app/cleaner/layout.tsx imports cleaning.css");
  assert(!importers.includes("src/app/layout.tsx"), "The root layout does not import cleaning.css");
  const fakeBad = disallowedImporters(cssImporters([{ file: "src/app/layout.tsx", src: 'import "./cleaning.css";' }]));
  assert(
    JSON.stringify(fakeBad) === JSON.stringify(["src/app/layout.tsx"]),
    `Negative sanity: a fake root-layout import is reported as disallowed (got: ${JSON.stringify(fakeBad)})`
  );

  // e. globals.css stays inside its budget and holds no cleaning classes.
  assert(cssBytes < 20000, `globals.css is still under 20,000 bytes (actual: ${cssBytes})`);
  assert(!cssContent.includes(".cl-"), "globals.css contains no .cl- cleaning classes");

  console.log("\n── 11. Boarder /cleaning budget, per route (NFR-12, ADR-v3-08) ─");
  // Every file in the segment is checked; each route is weighed separately (same rule as section 12):
  // font + globals.css + cleaning.css + the layouts on its path + its page + the relative imports
  // inside src/app/cleaning that it reaches, followed transitively. Server-only @/ modules never ship.
  const cleaningSegDir = path.join(appDir, "cleaning");
  const listFiles = (dir: string): string[] => {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...listFiles(full));
      else if (entry.isFile()) out.push(full);
    }
    return out;
  };
  const segFiles = listFiles(cleaningSegDir);
  console.log(`     /cleaning segment files: ${segFiles.map(rel).join(", ") || "none"}`);
  assert(segFiles.length >= 2, `The /cleaning segment has a page and a layout (files: ${segFiles.length})`);
  for (const file of segFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert(!hasUseClient(src), `${rel(file)} has no "use client" directive`);
    assert(!/<script\b/.test(src), `${rel(file)} has no <script tag`);
    const imports = clientImportsOf(file);
    assert(imports.unresolved.length === 0, `All ${rel(file)} local imports resolve (unresolved: ${imports.unresolved.join(", ") || "none"})`);
    assert(imports.client.length === 0, `${rel(file)} imports no client module (client imports: ${imports.client.join(", ") || "none"})`);
  }

  /** Every module spec a file imports: `from "x"`, side-effect `import "x"` and `import("x")`. */
  const allImportSpecs = (src: string): string[] =>
    Array.from(src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)).map((m) => m[1]);
  const inCleaningSeg = (file: string) => {
    const r = path.relative(cleaningSegDir, file);
    return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
  };
  /**
   * The files one /cleaning route ships: the layouts from src/app/cleaning down to the page's folder,
   * the page, then every relative import that resolves inside the segment (transitively, once each).
   * `fake` supplies the source of a page that does not exist on disk (negative checks).
   */
  const cleaningRouteFiles = (pagePath: string, fake?: { src: string }): string[] => {
    const readSrc = (f: string) => (fake && f === pagePath ? fake.src : fs.readFileSync(f, "utf8"));
    const layouts: string[] = [];
    const parts = path.relative(cleaningSegDir, path.dirname(pagePath)).split(path.sep).filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      const layout = path.join(cleaningSegDir, ...parts.slice(0, i), "layout.tsx");
      if (fs.existsSync(layout)) layouts.push(layout);
    }
    const out = [...layouts, pagePath];
    const queue = [...out];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      for (const spec of allImportSpecs(readSrc(file))) {
        if (!spec.startsWith(".")) continue;
        const resolved = resolveLocalSpec(file, spec);
        if (resolved !== null && inCleaningSeg(resolved) && !out.includes(resolved)) {
          out.push(resolved);
          queue.push(resolved);
        }
      }
    }
    return out;
  };
  const cleaningWeight = (sizes: number[]) =>
    fontSizeBytes + cssBytes + cleaningCssBytes + sizes.reduce((sum, n) => sum + n, 0);
  const routeOf = (pagePath: string) => {
    const r = path.relative(cleaningSegDir, path.dirname(pagePath)).split(path.sep).filter(Boolean).join("/");
    return r ? `/cleaning/${r}` : "/cleaning";
  };
  const cleaningPages = segFiles.filter((f) => path.basename(f) === "page.tsx");
  const cleaningMain = path.join(cleaningSegDir, "page.tsx");
  assert(cleaningPages.includes(cleaningMain), "src/app/cleaning/page.tsx is one of the discovered /cleaning routes");
  const reached = new Set<string>();
  const cleaningRoutes: Array<{ route: string; bytes: number; files: string[] }> = [];
  for (const pagePath of cleaningPages) {
    const files = cleaningRouteFiles(pagePath);
    files.forEach((f) => reached.add(f));
    const bytes = cleaningWeight(files.map((f) => fs.statSync(f).size));
    const route = routeOf(pagePath);
    cleaningRoutes.push({ route, bytes, files });
    const names = files.map((f) => path.relative(cleaningSegDir, f).split(path.sep).join("/")).join(", ");
    console.log(
      `     ${route} critical weight: ${(bytes / 1024).toFixed(2)} KB (${bytes} bytes; route files ${names} + cleaning.css ${cleaningCssBytes})`
    );
    assert(bytes < 50 * 1024, `${route} font + globals.css + cleaning.css + route files under 50 KB (<51,200 bytes, actual: ${bytes})`);
  }
  const cleaningLayoutPath = path.join(cleaningSegDir, "layout.tsx");
  const cleaningLayout = fs.existsSync(cleaningLayoutPath) ? fs.readFileSync(cleaningLayoutPath, "utf8") : "";
  assert(/\bimport\s+["']\.\.\/cleaning\.css["']/.test(cleaningLayout), "src/app/cleaning/layout.tsx imports cleaning.css");
  assert(cleaningLayout.length > 0 && !/manifest/i.test(cleaningLayout), "src/app/cleaning/layout.tsx sets no manifest (boarders keep /manifest.json)");

  // Every segment file is a page, a layout or reached by some route: nothing ships unmeasured.
  const cleaningOrphans = (files: string[], reachedFiles: Set<string>) =>
    files.filter((f) => !["page.tsx", "layout.tsx"].includes(path.basename(f)) && !reachedFiles.has(f));
  const orphans = cleaningOrphans(segFiles, reached);
  assert(orphans.length === 0, `Every /cleaning segment file is a page, a layout or imported by a route (orphans: ${orphans.map(rel).join(", ") || "none"})`);

  // Negative sanity checks.
  const mainRoute = cleaningRoutes.find((r) => r.route === "/cleaning");
  const fakeHeavy = (mainRoute?.bytes ?? 0) + 14000;
  assert(fakeHeavy >= 50 * 1024, `Negative sanity: the /cleaning weight plus an extra 14,000-byte import exceeds the budget (got: ${fakeHeavy})`);
  const fakePage = path.join(cleaningSegDir, "fake", "page.tsx");
  const fakeFiles = cleaningRouteFiles(fakePage, { src: 'import { BookingForm } from "../BookingForm";\n' }).map(rel);
  assert(
    fakeFiles.includes("src/app/cleaning/BookingForm.tsx") && fakeFiles.includes("src/app/cleaning/layout.tsx"),
    `Negative sanity: a fake route importing ../BookingForm counts BookingForm.tsx and the cleaning layout (got: ${fakeFiles.join(", ")})`
  );
  assert(
    !fakeFiles.includes("src/app/cleaning/RoomStatus.tsx"),
    `Negative sanity: a sibling the fake route does not import (RoomStatus.tsx) is not counted (got: ${fakeFiles.join(", ")})`
  );
  const unusedSibling = path.join(cleaningSegDir, "Unused.tsx");
  assert(
    mainRoute !== undefined && !mainRoute.files.includes(unusedSibling),
    "Negative sanity: a sibling no route imports (Unused.tsx) is not counted in /cleaning"
  );
  const fakeOrphans = cleaningOrphans([...segFiles, unusedSibling], reached).map(rel);
  assert(
    JSON.stringify(fakeOrphans) === JSON.stringify(["src/app/cleaning/Unused.tsx"]),
    `Negative sanity: an unimported sibling is reported as an orphan (got: ${JSON.stringify(fakeOrphans)})`
  );

  console.log("\n── 12. Cleaner app budget (NFR-12) ─────────────────────────────");
  // a. cleaner.css: cleaner-only styles, small, tokens only, .cl- prefixed.
  const cleanerCssPath = path.join(appDir, "cleaner", "cleaner.css");
  assert(fs.existsSync(cleanerCssPath), "Cleaner stylesheet exists at src/app/cleaner/cleaner.css");
  const cleanerCss = fs.existsSync(cleanerCssPath) ? fs.readFileSync(cleanerCssPath, "utf8") : "";
  const cleanerCssBytes = fs.existsSync(cleanerCssPath) ? fs.statSync(cleanerCssPath).size : Infinity;
  console.log(`     cleaner.css size: ${cleanerCssBytes} bytes`);
  assert(cleanerCssBytes < 4096, `cleaner.css is under 4 KB (<4,096 bytes, actual: ${cleanerCssBytes})`);
  assert(!/@import\b/.test(cleanerCss), "cleaner.css has no @import");
  const cleanerColours = cleanerCss.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g) ?? [];
  assert(cleanerColours.length === 0, `cleaner.css uses no #hex, rgb(), rgba() or hsl() colour (found: ${cleanerColours.join(", ") || "none"})`);
  const cleanerRadii = (cleanerCss.match(/border-radius:\s*[^;}]+/g) || []).map((r) => `${r.trim()};`);
  const invalidCleanerRadii = cleanerRadii.filter((r) => !/border-radius:\s*(0(px)?|var\(--radius-[a-z]+\))\s*;/.test(r));
  assert(
    invalidCleanerRadii.length === 0,
    `Every border-radius in cleaner.css is 0 or a --radius-* token (invalid: ${invalidCleanerRadii.join(" ") || "none"})`
  );
  const badCleanerSelectors = nonPrefixedSelectors(cleanerCss);
  assert(
    badCleanerSelectors.length === 0,
    `Every cleaner.css selector starts with .cl- (non-prefixed: ${badCleanerSelectors.join(", ") || "none"})`
  );

  // b. Only the cleaner layout imports cleaner.css; never the root layout.
  const cleanerCssImporters = (files: Array<{ file: string; src: string }>): string[] =>
    files
      .filter((f) => /\bimport\s+(?:[^"';]*\bfrom\s+)?["'][^"']*cleaner\.css["']/.test(f.src))
      .map((f) => f.file);
  const CLEANER_CSS_IMPORTERS = ["src/app/cleaner/layout.tsx"];
  const disallowedCleanerImporters = (found: string[]) => found.filter((f) => !CLEANER_CSS_IMPORTERS.includes(f));
  const cleanerImporters = cleanerCssImporters(srcFiles);
  console.log(`     cleaner.css importers: ${cleanerImporters.join(", ") || "none"}`);
  assert(
    JSON.stringify(cleanerImporters) === JSON.stringify(CLEANER_CSS_IMPORTERS),
    `cleaner.css is imported only by src/app/cleaner/layout.tsx (got: ${JSON.stringify(cleanerImporters)})`
  );
  assert(!cleanerImporters.includes("src/app/layout.tsx"), "The root layout does not import cleaner.css");
  const fakeCleanerBad = disallowedCleanerImporters(
    cleanerCssImporters([{ file: "src/app/layout.tsx", src: 'import "./cleaner/cleaner.css";' }])
  );
  assert(
    JSON.stringify(fakeCleanerBad) === JSON.stringify(["src/app/layout.tsx"]),
    `Negative sanity: a fake root-layout import of cleaner.css is reported as disallowed (got: ${JSON.stringify(fakeCleanerBad)})`
  );

  // c. The only cleaner client JS: CleanerLiveRefresh, small, imports only react and next/navigation.
  const refreshPath = path.join(process.cwd(), "src", "components", "cleaner", "CleanerLiveRefresh.tsx");
  assert(fs.existsSync(refreshPath), "CleanerLiveRefresh exists at src/components/cleaner/CleanerLiveRefresh.tsx");
  const refreshBytes = fs.existsSync(refreshPath) ? fs.statSync(refreshPath).size : Infinity;
  const refreshSrc = fs.existsSync(refreshPath) ? fs.readFileSync(refreshPath, "utf8") : "";
  console.log(`     CleanerLiveRefresh.tsx size: ${refreshBytes} bytes`);
  assert(refreshBytes < 3072, `CleanerLiveRefresh.tsx is under 3 KB (<3,072 bytes, actual: ${refreshBytes})`);
  const REFRESH_IMPORTS = ["react", "next/navigation"];
  const strayImports = (src: string) => allImportSpecs(src).filter((s) => !REFRESH_IMPORTS.includes(s));
  const refreshStray = strayImports(refreshSrc);
  assert(
    refreshSrc.length > 0 && refreshStray.length === 0,
    `CleanerLiveRefresh imports only "react" and "next/navigation" (stray: ${refreshStray.join(", ") || "none"})`
  );
  const fakeStray = strayImports('"use client";\nimport { useEffect } from "react";\nimport "@/lib/cleaner-todo";');
  assert(
    JSON.stringify(fakeStray) === JSON.stringify(["@/lib/cleaner-todo"]),
    `Negative sanity: a side-effect import of @/lib/cleaner-todo is flagged (got: ${JSON.stringify(fakeStray)})`
  );

  // d. Per-route weight for every cleaner route: font + globals.css + cleaning.css + cleaner.css
  //    + the cleaner layout + page.tsx + its segment-local (relative) imports + its allowed client files.
  //    Server-only @/lib and @/actions modules never ship to the browser, so (as in section 11) they do not count.
  const CLEANER_BUDGET = 64 * 1024;
  const cleanerLayoutPath = path.join(appDir, "cleaner", "layout.tsx");
  const cleanerLayoutBytes = fs.existsSync(cleanerLayoutPath) ? fs.statSync(cleanerLayoutPath).size : Infinity;
  const segmentLocalFiles = (entry: string): string[] => {
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      for (const spec of allImportSpecs(fs.readFileSync(file, "utf8"))) {
        if (!spec.startsWith(".")) continue;
        const resolved = resolveLocalSpec(file, spec);
        if (resolved !== null && !seen.has(resolved)) {
          seen.add(resolved);
          queue.push(resolved);
        }
      }
    }
    seen.delete(entry);
    return Array.from(seen);
  };
  const cleanerWeight = (pageBytes: number, extraBytes: number) =>
    fontSizeBytes + cssBytes + cleaningCssBytes + cleanerCssBytes + cleanerLayoutBytes + pageBytes + extraBytes;
  const cleanerPages = STAFF_PAGES.filter((p) => p.route.startsWith("/cleaner"));
  assert(
    ["/cleaner", "/cleaner/slots", "/cleaner/login", "/cleaner/notifications"].every((r) =>
      cleanerPages.some((p) => p.route === r)
    ),
    `STAFF_PAGES lists /cleaner, /cleaner/slots, /cleaner/login and /cleaner/notifications (count: ${cleanerPages.length})`
  );
  const cleanerTable: Array<{ route: string; bytes: number }> = [];
  for (const page of cleanerPages) {
    const pagePath = path.join(process.cwd(), page.file);
    if (!fs.existsSync(pagePath)) continue;
    const files = new Set(segmentLocalFiles(pagePath));
    for (const spec of page.allowedClientImports) {
      const resolved = resolveLocalSpec(pagePath, spec);
      assert(resolved !== null, `Cleaner page ${page.route} allowed client import ${spec} resolves`);
      if (resolved !== null) files.add(resolved);
    }
    const extraBytes = Array.from(files).reduce((sum, f) => sum + fs.statSync(f).size, 0);
    const weight = cleanerWeight(fs.statSync(pagePath).size, extraBytes);
    cleanerTable.push({ route: page.route, bytes: weight });
    assert(
      weight < CLEANER_BUDGET,
      `Cleaner route ${page.route} critical weight under 64 KB (<65,536 bytes, actual: ${weight}; extra files: ${Array.from(files).map(rel).join(", ") || "none"})`
    );
  }
  console.log("     ┌───────────────────────────┬──────────────┐");
  console.log("     │ Cleaner route             │ Critical KB  │");
  console.log("     ├───────────────────────────┼──────────────┤");
  for (const row of cleanerTable) {
    console.log(`     │ ${row.route.padEnd(25)} │ ${(row.bytes / 1024).toFixed(2).padStart(9)} KB │`);
  }
  console.log("     └───────────────────────────┴──────────────┘");
  assert(cleanerTable.length === cleanerPages.length, `Cleaner budget table covers all ${cleanerPages.length} cleaner routes`);
  const cleanerHome = cleanerTable.find((r) => r.route === "/cleaner");
  assert(cleanerHome !== undefined, "The cleaner budget table includes /cleaner");
  const fakeCleanerHeavy = (cleanerHome?.bytes ?? 0) + 24000;
  assert(
    fakeCleanerHeavy >= CLEANER_BUDGET,
    `Negative sanity: the /cleaner weight plus an extra 24,000-byte file exceeds the 64 KB budget (got: ${fakeCleanerHeavy})`
  );

  console.log("\n── 13. Boarder /pantry budget (SPEC v4.0 Non-Functional) ───────");
  // a. pantry.css: route-scoped, small, tokens only, every selector .pa- prefixed.
  const pantrySegDir = path.join(appDir, "pantry");
  const pantryCssPath = path.join(pantrySegDir, "pantry.css");
  assert(fs.existsSync(pantryCssPath), "Route-scoped stylesheet exists at src/app/pantry/pantry.css");
  const pantryCss = fs.existsSync(pantryCssPath) ? fs.readFileSync(pantryCssPath, "utf8") : "";
  const pantryCssBytes = fs.existsSync(pantryCssPath) ? fs.statSync(pantryCssPath).size : Infinity;
  console.log(`     pantry.css size: ${pantryCssBytes} bytes`);
  assert(pantryCssBytes < 2048, `pantry.css is under 2 KB (<2,048 bytes, actual: ${pantryCssBytes})`);
  assert(!/@import\b/.test(pantryCss), "pantry.css has no @import");
  const pantryColours = pantryCss.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsl\(/g) ?? [];
  assert(pantryColours.length === 0, `pantry.css uses no #hex, rgb(), rgba() or hsl() colour (found: ${pantryColours.join(", ") || "none"})`);
  const pantryRadii = (pantryCss.match(/border-radius:\s*[^;}]+/g) || []).map((r) => `${r.trim()};`);
  const invalidPantryRadii = pantryRadii.filter((r) => !/border-radius:\s*(0(px)?|var\(--radius-[a-z]+\))\s*;/.test(r));
  assert(
    invalidPantryRadii.length === 0,
    `Every border-radius in pantry.css is 0 or a --radius-* token (invalid: ${invalidPantryRadii.join(" ") || "none"})`
  );
  const badPantrySelectors = nonPrefixedSelectors(pantryCss, ".pa-");
  assert(
    pantryCss.length > 0 && badPantrySelectors.length === 0,
    `Every pantry.css selector starts with .pa- (non-prefixed: ${badPantrySelectors.join(", ") || "none"})`
  );
  const samplePaBad = nonPrefixedSelectors(".pa-a{x:y}.cl-root,.pa-b{x:y}body{x:y}", ".pa-");
  assert(
    JSON.stringify(samplePaBad) === JSON.stringify([".cl-root", "body"]),
    `Negative sanity: nonPrefixedSelectors(".pa-") flags [".cl-root", "body"] (got: ${JSON.stringify(samplePaBad)})`
  );

  // b. Only the pantry layout imports pantry.css; never the root layout.
  const pantryCssImporters = (files: Array<{ file: string; src: string }>): string[] =>
    files
      .filter((f) => /\bimport\s+(?:[^"';]*\bfrom\s+)?["'][^"']*pantry\.css["']/.test(f.src))
      .map((f) => f.file);
  const PANTRY_CSS_IMPORTERS = ["src/app/pantry/layout.tsx"];
  const disallowedPantryImporters = (found: string[]) => found.filter((f) => !PANTRY_CSS_IMPORTERS.includes(f));
  const pantryImporters = pantryCssImporters(srcFiles);
  console.log(`     pantry.css importers: ${pantryImporters.join(", ") || "none"}`);
  assert(
    JSON.stringify(pantryImporters) === JSON.stringify(PANTRY_CSS_IMPORTERS),
    `pantry.css is imported only by src/app/pantry/layout.tsx (got: ${JSON.stringify(pantryImporters)})`
  );
  assert(!pantryImporters.includes("src/app/layout.tsx"), "The root layout does not import pantry.css");
  const fakePantryBad = disallowedPantryImporters(
    pantryCssImporters([...srcFiles, { file: "src/app/layout.tsx", src: 'import "./pantry/pantry.css";' }])
  );
  assert(
    JSON.stringify(fakePantryBad) === JSON.stringify(["src/app/layout.tsx"]),
    `Negative sanity: a fake root-layout import of pantry.css is reported as disallowed (got: ${JSON.stringify(fakePantryBad)})`
  );

  // c. Server components only; the one client module the segment may import is CleanerLiveRefresh.
  const PANTRY_ALLOWED_CLIENT = path.join(process.cwd(), "src", "components", "cleaner", "CleanerLiveRefresh.tsx");
  const pantryClientImports = (file: string, src: string): { client: string[]; unresolved: string[] } => {
    const client: string[] = [];
    const unresolved: string[] = [];
    for (const spec of allImportSpecs(src)) {
      if (!spec.startsWith("@/") && !spec.startsWith(".")) continue;
      const resolved = resolveLocalSpec(file, spec);
      if (resolved === null) unresolved.push(spec);
      else if (resolved !== PANTRY_ALLOWED_CLIENT && hasUseClient(fs.readFileSync(resolved, "utf8"))) client.push(spec);
    }
    return { client, unresolved };
  };
  const pantrySegFiles = listFiles(pantrySegDir);
  console.log(`     /pantry segment files: ${pantrySegFiles.map(rel).join(", ") || "none"}`);
  assert(pantrySegFiles.length >= 2, `The /pantry segment has a page and a layout (files: ${pantrySegFiles.length})`);
  for (const file of pantrySegFiles.filter((f) => /\.tsx?$/.test(f))) {
    const src = fs.readFileSync(file, "utf8");
    assert(!hasUseClient(src), `${rel(file)} has no "use client" directive`);
    assert(!/<script\b/.test(src), `${rel(file)} has no <script tag`);
    const imports = pantryClientImports(file, src);
    assert(imports.unresolved.length === 0, `All ${rel(file)} local imports resolve (unresolved: ${imports.unresolved.join(", ") || "none"})`);
    assert(
      imports.client.length === 0,
      `${rel(file)} imports no client module but CleanerLiveRefresh (client imports: ${imports.client.join(", ") || "none"})`
    );
  }
  const pantryPagePath = path.join(pantrySegDir, "page.tsx");
  const pantryPageSrc = fs.existsSync(pantryPagePath) ? fs.readFileSync(pantryPagePath, "utf8") : "";
  assert(
    allImportSpecs(pantryPageSrc).includes("@/components/cleaner/CleanerLiveRefresh"),
    'src/app/pantry/page.tsx imports "@/components/cleaner/CleanerLiveRefresh" (the 20 s refresh)'
  );
  const fakeClient = pantryClientImports(
    pantryPagePath,
    'import { CreateCleanerModal } from "@/app/admin/cleaning/CreateCleanerModal";\nimport { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";'
  );
  assert(
    JSON.stringify(fakeClient.client) === JSON.stringify(["@/app/admin/cleaning/CreateCleanerModal"]),
    `Negative sanity: a fake import of the CreateCleanerModal client file is flagged, CleanerLiveRefresh is not (got: ${JSON.stringify(fakeClient.client)})`
  );

  // d. Per-route weight: font + globals.css + pantry.css + CleanerLiveRefresh + the layouts on the
  //    route's path + its page + every relative import inside src/app/pantry it reaches, transitively.
  //    pantry.css is counted once above, so .css specs are not followed. Server-only @/ modules never ship.
  const inPantrySeg = (file: string) => {
    const r = path.relative(pantrySegDir, file);
    return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
  };
  const pantryRouteFiles = (pagePath: string, fake?: { src: string }): string[] => {
    const readSrc = (f: string) => (fake && f === pagePath ? fake.src : fs.readFileSync(f, "utf8"));
    const layouts: string[] = [];
    const parts = path.relative(pantrySegDir, path.dirname(pagePath)).split(path.sep).filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      const layout = path.join(pantrySegDir, ...parts.slice(0, i), "layout.tsx");
      if (fs.existsSync(layout)) layouts.push(layout);
    }
    const out = [...layouts, pagePath];
    const queue = [...out];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      for (const spec of allImportSpecs(readSrc(file))) {
        if (!spec.startsWith(".") || spec.endsWith(".css")) continue;
        const resolved = resolveLocalSpec(file, spec);
        if (resolved !== null && inPantrySeg(resolved) && !out.includes(resolved)) {
          out.push(resolved);
          queue.push(resolved);
        }
      }
    }
    return out;
  };
  const pantryWeight = (sizes: number[]) =>
    fontSizeBytes + cssBytes + pantryCssBytes + refreshBytes + sizes.reduce((sum, n) => sum + n, 0);
  const pantryRouteOf = (pagePath: string) => {
    const r = path.relative(pantrySegDir, path.dirname(pagePath)).split(path.sep).filter(Boolean).join("/");
    return r ? `/pantry/${r}` : "/pantry";
  };
  const pantryPages = pantrySegFiles.filter((f) => path.basename(f) === "page.tsx");
  assert(pantryPages.includes(pantryPagePath), "src/app/pantry/page.tsx is one of the discovered /pantry routes");
  const pantryReached = new Set<string>();
  const pantryRoutes: Array<{ route: string; bytes: number; files: string[] }> = [];
  for (const pagePath of pantryPages) {
    const files = pantryRouteFiles(pagePath);
    files.forEach((f) => pantryReached.add(f));
    const bytes = pantryWeight(files.map((f) => fs.statSync(f).size));
    const route = pantryRouteOf(pagePath);
    pantryRoutes.push({ route, bytes, files });
    const names = files.map((f) => path.relative(pantrySegDir, f).split(path.sep).join("/")).join(", ");
    console.log(
      `     ${route} critical weight: ${(bytes / 1024).toFixed(2)} KB (${bytes} bytes; route files ${names} + pantry.css ${pantryCssBytes} + CleanerLiveRefresh ${refreshBytes})`
    );
    assert(
      bytes < 50 * 1024,
      `${route} font + globals.css + pantry.css + CleanerLiveRefresh + route files under 50 KB (<51,200 bytes, actual: ${bytes})`
    );
  }
  const pantryOrphans = (files: string[], reachedFiles: Set<string>) =>
    files.filter((f) => !["page.tsx", "layout.tsx", "pantry.css"].includes(path.basename(f)) && !reachedFiles.has(f));
  const pantryOrphanList = pantryOrphans(pantrySegFiles, pantryReached);
  assert(
    pantryOrphanList.length === 0,
    `Every /pantry segment file is a page, a layout, pantry.css or imported by a route (orphans: ${pantryOrphanList.map(rel).join(", ") || "none"})`
  );

  // e. Negative sanity checks.
  const pantryMain = pantryRoutes.find((r) => r.route === "/pantry");
  assert(pantryMain !== undefined, "The /pantry route was weighed");
  const fakePantryHeavy = (pantryMain?.bytes ?? 0) + 12000;
  assert(
    fakePantryHeavy >= 50 * 1024,
    `Negative sanity: the /pantry weight plus an extra 12,000-byte import exceeds the budget (got: ${fakePantryHeavy})`
  );
  const pantryUnused = path.join(pantrySegDir, "Unused.tsx");
  const fakePantryOrphans = pantryOrphans([...pantrySegFiles, pantryUnused], pantryReached).map(rel);
  assert(
    JSON.stringify(fakePantryOrphans) === JSON.stringify(["src/app/pantry/Unused.tsx"]),
    `Negative sanity: an unimported sibling is reported as an orphan (got: ${JSON.stringify(fakePantryOrphans)})`
  );
  const fakePantryPage = path.join(pantrySegDir, "fake", "page.tsx");
  const fakePantryFiles = pantryRouteFiles(fakePantryPage, { src: 'import { ConfirmDialog } from "../ConfirmDialog";\n' }).map(rel);
  assert(
    fakePantryFiles.includes("src/app/pantry/ConfirmDialog.tsx") && fakePantryFiles.includes("src/app/pantry/layout.tsx"),
    `Negative sanity: a fake route importing ../ConfirmDialog counts ConfirmDialog.tsx and the pantry layout (got: ${fakePantryFiles.join(", ")})`
  );
  assert(
    !fakePantryFiles.includes("src/app/pantry/PantryHistory.tsx"),
    `Negative sanity: a sibling the fake route does not import (PantryHistory.tsx) is not counted (got: ${fakePantryFiles.join(", ")})`
  );

  // f. globals.css stays inside its budget and holds no pantry classes.
  assert(cssBytes < 20000, `globals.css is still under 20,000 bytes (actual: ${cssBytes})`);
  assert(!cssContent.includes(".pa-"), "globals.css contains no .pa- pantry classes");

  console.log("\n── 14. Staff pantry pages budget (SPEC v4.0 Non-Functional) ────");
  // a. No stylesheet for the staff pages: global classes only. pantry.css stays the boarder segment's.
  const staffPantryDirs = [
    path.join(appDir, "smc", "pantry"),
    path.join(appDir, "admin", "pantry"),
    path.join(process.cwd(), "src", "components", "pantry"),
  ];
  const staffCompDir = staffPantryDirs[2];
  const staffPantryFiles = staffPantryDirs.flatMap((d) => listFiles(d));
  console.log(`     staff pantry files: ${staffPantryFiles.map(rel).join(", ") || "none"}`);
  assert(
    staffPantryFiles.length === 12,
    `The staff pantry folders hold 6 pages (status and history per role, admin availability and audit) and 6 components (files: ${staffPantryFiles.length})`
  );
  const staffCss = staffPantryFiles.filter((f) => f.endsWith(".css")).map(rel);
  assert(staffCss.length === 0, `No stylesheet in src/app/smc/pantry, src/app/admin/pantry or src/components/pantry (found: ${staffCss.join(", ") || "none"})`);
  const staffImporters = pantryCssImporters(srcFiles);
  assert(
    JSON.stringify(staffImporters) === JSON.stringify(["src/app/pantry/layout.tsx"]),
    `pantry.css importers are still exactly ["src/app/pantry/layout.tsx"] (got: ${JSON.stringify(staffImporters)})`
  );
  assert(cssBytes < 20000, `globals.css is still under 20,000 bytes (actual: ${cssBytes})`);
  assert(!cssContent.includes(".pa-") && !cssContent.includes(".ps-"), "globals.css contains no .pa- or .ps- pantry classes");

  // b. Server components only; the one client module the staff pages reach is CleanerLiveRefresh.
  const STAFF_ALLOWED_CLIENT = ["@/components/cleaner/CleanerLiveRefresh"];
  const staffImportsOf = (file: string, src: string): { client: string[]; unresolved: string[] } => {
    const client: string[] = [];
    const unresolved: string[] = [];
    for (const spec of allImportSpecs(src)) {
      if (!spec.startsWith("@/") && !spec.startsWith(".")) continue;
      const resolved = resolveLocalSpec(file, spec);
      if (resolved === null) unresolved.push(spec);
      else if (hasUseClient(fs.readFileSync(resolved, "utf8")) && !client.includes(spec)) client.push(spec);
    }
    return { client, unresolved };
  };
  const staffClientSpecs = new Set<string>();
  for (const file of staffPantryFiles.filter((f) => /\.tsx?$/.test(f))) {
    const src = fs.readFileSync(file, "utf8");
    assert(!hasUseClient(src), `${rel(file)} has no "use client" directive`);
    assert(!/<script\b/.test(src), `${rel(file)} has no <script tag`);
    const imports = staffImportsOf(file, src);
    assert(imports.unresolved.length === 0, `All ${rel(file)} local imports resolve (unresolved: ${imports.unresolved.join(", ") || "none"})`);
    imports.client.forEach((s) => staffClientSpecs.add(s));
  }
  assert(
    JSON.stringify([...staffClientSpecs]) === JSON.stringify(STAFF_ALLOWED_CLIENT),
    `The only client import of the staff pantry files is ${STAFF_ALLOWED_CLIENT[0]} (got: ${JSON.stringify([...staffClientSpecs])})`
  );
  const staffAdminPage = path.join(staffPantryDirs[1], "page.tsx");
  const fakeStaffClient = staffImportsOf(
    staffAdminPage,
    'import { CreateCleanerModal } from "@/app/admin/cleaning/CreateCleanerModal";\nimport { CleanerLiveRefresh } from "@/components/cleaner/CleanerLiveRefresh";'
  ).client.filter((s) => !STAFF_ALLOWED_CLIENT.includes(s));
  assert(
    JSON.stringify(fakeStaffClient) === JSON.stringify(["@/app/admin/cleaning/CreateCleanerModal"]),
    `Negative sanity: a fake import of the CreateCleanerModal client file is flagged (got: ${JSON.stringify(fakeStaffClient)})`
  );

  // c. Per-route weight: font + globals.css + the page + every src/components/pantry file it reaches
  //    (transitively) + CleanerLiveRefresh. Shared navs (TopBar, AdminNav) are not counted, as in section 13.
  const inStaffComp = (file: string) => {
    const r = path.relative(staffCompDir, file);
    return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
  };
  const staffRouteFiles = (pagePath: string, fake?: { src: string }): string[] => {
    const readSrc = (f: string) => (fake && f === pagePath ? fake.src : fs.readFileSync(f, "utf8"));
    const out = [pagePath];
    const queue = [pagePath];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      for (const spec of allImportSpecs(readSrc(file))) {
        if (!spec.startsWith("@/components/pantry/") && !spec.startsWith(".")) continue;
        const resolved = resolveLocalSpec(file, spec);
        if (resolved !== null && inStaffComp(resolved) && !out.includes(resolved)) {
          out.push(resolved);
          queue.push(resolved);
        }
      }
    }
    return out;
  };
  const staffRoutes = [
    { route: "/smc/pantry", page: path.join(staffPantryDirs[0], "page.tsx") },
    { route: "/admin/pantry", page: staffAdminPage },
    { route: "/smc/pantry/history", page: path.join(staffPantryDirs[0], "history", "page.tsx") },
    { route: "/admin/pantry/history", page: path.join(staffPantryDirs[1], "history", "page.tsx") },
    { route: "/admin/pantry/availability", page: path.join(staffPantryDirs[1], "availability", "page.tsx") },
    { route: "/admin/pantry/audit", page: path.join(staffPantryDirs[1], "audit", "page.tsx") },
  ];
  const staffReached = new Set<string>();
  const staffWeights: Record<string, number> = {};
  for (const r of staffRoutes) {
    assert(fs.existsSync(r.page), `${r.route} page exists at ${rel(r.page)}`);
    if (!fs.existsSync(r.page)) continue;
    const files = staffRouteFiles(r.page);
    files.forEach((f) => staffReached.add(f));
    const bytes = fontSizeBytes + cssBytes + refreshBytes + files.reduce((sum, f) => sum + fs.statSync(f).size, 0);
    staffWeights[r.route] = bytes;
    console.log(
      `     ${r.route} critical weight: ${(bytes / 1024).toFixed(2)} KB (${bytes} bytes; route files ${files.map(rel).join(", ")} + CleanerLiveRefresh ${refreshBytes})`
    );
    assert(bytes < 50 * 1024, `${r.route} font + globals.css + CleanerLiveRefresh + route files under 50 KB (<51,200 bytes, actual: ${bytes})`);
  }
  const staffComponents = listFiles(staffCompDir);
  const staffOrphans = (files: string[], reached: Set<string>) => files.filter((f) => !reached.has(f)).map(rel);
  const staffOrphanList = staffOrphans(staffComponents, staffReached);
  assert(
    staffComponents.length > 0 && staffOrphanList.length === 0,
    `Every src/components/pantry file is reached by a staff route (orphans: ${staffOrphanList.join(", ") || "none"})`
  );

  // d. Negative sanity checks.
  const fakeStaffHeavy = (staffWeights["/admin/pantry"] ?? 0) + 12000;
  assert(
    fakeStaffHeavy >= 50 * 1024,
    `Negative sanity: the /admin/pantry weight plus an extra 12,000-byte import exceeds the budget (got: ${fakeStaffHeavy})`
  );
  const fakeStaffOrphans = staffOrphans([...staffComponents, path.join(staffCompDir, "Unused.tsx")], staffReached);
  assert(
    JSON.stringify(fakeStaffOrphans) === JSON.stringify(["src/components/pantry/Unused.tsx"]),
    `Negative sanity: an unimported src/components/pantry/Unused.tsx is reported as an orphan (got: ${JSON.stringify(fakeStaffOrphans)})`
  );
  const fakeStaffFiles = staffRouteFiles(path.join(appDir, "smc", "pantry", "fake", "page.tsx"), {
    src: 'import { PantryStatusPanel } from "@/components/pantry/PantryStatusPanel";\n',
  }).map(rel);
  assert(
    fakeStaffFiles.includes("src/components/pantry/PantryStatusPanel.tsx") && !fakeStaffFiles.includes("src/components/pantry/PantryStaffDialog.tsx"),
    `Negative sanity: a fake page importing only PantryStatusPanel does not count PantryStaffDialog.tsx (got: ${fakeStaffFiles.join(", ")})`
  );
  const fakePagerFiles = staffRouteFiles(path.join(appDir, "smc", "pantry", "history", "fake", "page.tsx"), {
    src: 'import { PantryPager } from "@/components/pantry/PantryPager";\n',
  }).map(rel);
  assert(
    fakePagerFiles.includes("src/components/pantry/PantryPager.tsx") && !fakePagerFiles.includes("src/components/pantry/PantryHistoryTable.tsx"),
    `Negative sanity: a fake page importing only PantryPager does not count PantryHistoryTable.tsx (got: ${fakePagerFiles.join(", ")})`
  );

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME BUNDLE PERFORMANCE TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL BUNDLE PERFORMANCE & ASSET BUDGET TESTS PASSED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
