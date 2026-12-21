/**
 * Environment Configuration Validator Test Suite.
 * Validates pre-flight production configuration checks and error diagnostics.
 * Run: npx tsx tests/env-validation.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { validateProductionEnv } from "../src/lib/env-check";

const ROOT = path.resolve(__dirname, "..");

// ── Docs-consistency helpers (pure; reading files only) ─────────────────────

/** Every `process.env.NAME` / `process.env["NAME"]` referenced in a source text. */
function collectEnvVarNames(source: string): string[] {
  const names = new Set<string>();
  const re = /process\.env(?:\.([A-Z_][A-Z0-9_]*)|\[\s*["'`]([A-Z_][A-Z0-9_]*)["'`]\s*\])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) names.add(m[1] ?? m[2]);
  return [...names];
}

/** Names not documented in .env.example as an active `NAME=` or commented `# NAME=` line. */
function findUndocumentedEnvVars(names: string[], envExample: string): string[] {
  return names.filter((name) => !new RegExp(`^[ \\t]*(?:#[ \\t]*)?${name}=`, "m").test(envExample));
}

/** Journal tags not mentioned anywhere in the deployment doc. */
function findUnmentionedMigrationTags(tags: string[], doc: string): string[] {
  return tags.filter((tag) => !doc.includes(tag));
}

/** A `## N.` section of the doc, from its heading to the next `## ` heading (or EOF); "" when absent. */
function sliceTopSection(doc: string, num: number): string {
  const start = doc.search(new RegExp(`^## ${num}\\. `, "m"));
  if (start < 0) return "";
  const rest = doc.slice(start);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** Required v3.0 runbook content of §7: [label, ok] pairs. An empty section fails every check. */
function checkV3Runbook(section: string): [string, boolean][] {
  const has = (s: string) => section.includes(s);
  return [
    ["is non-empty", section.trim().length > 0],
    ["names 0004_cleaning_v3", has("0004_cleaning_v3")],
    ["runs npm run db:migrate", has("npm run db:migrate")],
    ["says to migrate before deploying", /before deploying/i.test(section)],
    ["warns about 42P01", has("42P01")],
    ["mentions /admin/cleaning", has("/admin/cleaning")],
    ["mentions /cleaner/login", has("/cleaner/login")],
    ["mentions /manifest-cleaner.json", has("/manifest-cleaner.json")],
    ["mentions /smc/cleaning", has("/smc/cleaning")],
    ["names cache smc-complaint-v7", has("smc-complaint-v7")],
    ["says there is no cron", /no cron/i.test(section)],
    ["says never run npm run db:seed", /never run `?npm run db:seed`?/i.test(section)],
    ["records the 23505 residual risk", has("23505")],
    ["has known limits", /known limits/i.test(section)],
  ];
}

/** True when the first `npm run db:migrate` in §7 comes before the `### 7.3` (deploy) heading. */
function migrateBeforeDeploy(section: string): boolean {
  const migrate = section.indexOf("npm run db:migrate");
  const deploy = section.search(/^### 7\.3/m);
  return migrate >= 0 && deploy >= 0 && migrate < deploy;
}

/** The doc states "all N tables" with N equal to the schema's pgTable count, and never "14 tables". */
function tableCountMatches(doc: string, schemaTables: number): boolean {
  const claims = [...doc.matchAll(/\ball (\d+) tables\b/g)].map((m) => Number(m[1]));
  return claims.length > 0 && claims.every((n) => n === schemaTables) && !doc.includes("14 tables");
}

/** The v3.0 page trees whose routes README.md must list (6e). */
const V3_PAGE_TREES = ["cleaning", "cleaner", "smc/cleaning", "admin/cleaning"];

/**
 * A page file path to its route: drop the leading `src/app`, drop the trailing
 * `/page.tsx`, keep bracket segments as-is. Accepts `\` or `/` separators.
 */
function routeOfPageFile(relPath: string): string {
  const p = relPath.replace(/\\/g, "/").replace(/^src\/app/, "").replace(/\/page\.tsx$/, "");
  return p === "" ? "/" : p;
}

/** Every page.tsx under `dir`, as a path relative to ROOT. */
function walkPageFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkPageFiles(full));
    else if (entry.name === "page.tsx") out.push(path.relative(ROOT, full));
  }
  return out;
}

/** Routes not written as inline code (`/route`) anywhere in the doc. */
function findUnlistedRoutes(routes: string[], doc: string): string[] {
  return routes.filter((r) => !doc.includes("`" + r + "`"));
}

/** The `tsx tests/…` entries of an npm "test" script. */
function suitesOfTestScript(script: string): string[] {
  return [...script.matchAll(/tsx (tests\/[\w.-]+)/g)].map((m) => m[1]);
}

/** Suite paths not mentioned anywhere in the doc. */
function findUnlistedSuites(suites: string[], doc: string): string[] {
  return suites.filter((s) => !doc.includes(s));
}

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function runDocsConsistencyTests() {
  console.log("\n── 6. Docs consistency (v2.0) ─────────────────────────────────");
  const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  const deployment = fs.readFileSync(path.join(ROOT, "DEPLOYMENT.md"), "utf8");

  // 6a. Every env var read under src/ is documented in .env.example
  const used = new Set<string>();
  for (const file of walkSourceFiles(path.join(ROOT, "src"))) {
    for (const name of collectEnvVarNames(fs.readFileSync(file, "utf8"))) used.add(name);
  }
  const usedList = [...used].sort();
  console.log(`  env vars read in src/: ${usedList.join(", ")}`);
  assert(usedList.length > 0, "Collected at least one env var from src/");
  const undocumented = findUndocumentedEnvVars(usedList, envExample);
  assert(
    undocumented.length === 0,
    `Every env var read in src/ is in .env.example${undocumented.length ? ` (missing: ${undocumented.join(", ")})` : ""}`
  );

  // Negative sanity: the matcher reports an undocumented variable
  const sample = 'const x = process.env.NOT_DOCUMENTED_VAR; const y = process.env["DATABASE_URL"];';
  const sampleNames = collectEnvVarNames(sample);
  assert(
    sampleNames.includes("NOT_DOCUMENTED_VAR") && sampleNames.includes("DATABASE_URL"),
    "Matcher collects dotted and bracketed env var references"
  );
  const sampleMissing = findUndocumentedEnvVars(sampleNames, envExample);
  assert(
    sampleMissing.length === 1 && sampleMissing[0] === "NOT_DOCUMENTED_VAR",
    "Negative check: NOT_DOCUMENTED_VAR is reported missing, DATABASE_URL is not"
  );
  assert(
    findUndocumentedEnvVars(["FOO_BAR"], "# FOO_BAR=\n").length === 0 &&
      findUndocumentedEnvVars(["FOO_BAR"], "FOO_BAR=x\n").length === 0 &&
      findUndocumentedEnvVars(["FOO_BAR"], "# mentions FOO_BAR in prose\n").length === 1,
    "Matcher accepts `NAME=` and `# NAME=` lines but not a prose mention"
  );

  // 6b. Every migration in the journal is named in DEPLOYMENT.md
  const journal = JSON.parse(
    fs.readFileSync(path.join(ROOT, "drizzle", "meta", "_journal.json"), "utf8")
  ) as { entries: { tag: string }[] };
  const tags = journal.entries.map((e) => e.tag);
  console.log(`  migration tags in journal: ${tags.join(", ")}`);
  assert(tags.length >= 4, "Journal lists at least 4 migrations (0000–0003)");
  const unmentioned = findUnmentionedMigrationTags(tags, deployment);
  assert(
    unmentioned.length === 0,
    `DEPLOYMENT.md names every journal migration${unmentioned.length ? ` (missing: ${unmentioned.join(", ")})` : ""}`
  );
  const fakeMissing = findUnmentionedMigrationTags([...tags, "9999_fake"], `Applies ${tags.join(", ")}.`);
  assert(
    fakeMissing.length === 1 && fakeMissing[0] === "9999_fake",
    "Negative check: a fake tag 9999_fake is reported missing"
  );

  // 6c. Required v2.0 runbook content
  assert(
    /never run `?npm run db:seed`? (against|in) production/i.test(deployment),
    "DEPLOYMENT.md says never run npm run db:seed against production"
  );
  assert(deployment.includes("/admin/canteen"), "DEPLOYMENT.md mentions /admin/canteen");
  assert(deployment.includes("CANTEEN_SEED_PASSWORD"), "DEPLOYMENT.md mentions CANTEEN_SEED_PASSWORD");
  assert(deployment.includes("ENABLE SOUND"), "DEPLOYMENT.md mentions ENABLE SOUND");
  assert(/closed until/i.test(deployment), "DEPLOYMENT.md states the canteen is Closed until toggled");
  const step2 = deployment.split(/^### Step 2/m)[1]?.split(/^### Step 3/m)[0] ?? "";
  assert(step2.includes("npm run db:migrate"), "DEPLOYMENT.md §3 Step 2 runs npm run db:migrate");
  assert(
    !/^\s*npm run db:(generate|seed)\s*$/m.test(step2),
    "DEPLOYMENT.md §3 Step 2 has no db:generate or db:seed command line"
  );

  // 6d. v3.0 runbook (§7 upgrade v2.0 → v3.0)
  console.log("\n── 6d. v3.0 runbook ───────────────────────────────────────────");
  const section7 = sliceTopSection(deployment, 7);
  for (const [label, ok] of checkV3Runbook(section7)) assert(ok, `DEPLOYMENT.md §7 ${label}`);
  assert(
    migrateBeforeDeploy(section7),
    "DEPLOYMENT.md §7 runs npm run db:migrate before the ### 7.3 deploy step"
  );

  const schemaTables = (
    fs.readFileSync(path.join(ROOT, "src", "db", "schema.ts"), "utf8").match(/pgTable\(/g) ?? []
  ).length;
  console.log(`  pgTable( count in src/db/schema.ts: ${schemaTables}`);
  assert(schemaTables > 0, "Counted the pgTable( definitions in src/db/schema.ts");
  assert(deployment.includes("20 tables"), "DEPLOYMENT.md says 20 tables");
  assert(!deployment.includes("14 tables"), "DEPLOYMENT.md no longer says 14 tables");
  assert(
    tableCountMatches(deployment, schemaTables),
    `DEPLOYMENT.md "all N tables" equals the schema pgTable count (${schemaTables})`
  );

  const section6 = sliceTopSection(deployment, 6);
  assert(section6.trim().length > 0, "DEPLOYMENT.md has a ## 6. section (v1.0 → v2.0)");
  assert(!section6.includes("0004_cleaning_v3"), "DEPLOYMENT.md §6 (v1.0 → v2.0) no longer names 0004_cleaning_v3");
  assert(!section6.includes("## 7."), "The §6 slice stops before the ## 7. heading");

  // Negative sanity
  const noSeven = sliceTopSection("# Doc\n\n## 6. Upgrading\n\nnpm run db:migrate\n", 7);
  assert(noSeven === "", "Negative check: the §7 slicer returns \"\" for a doc without a ## 7. heading");
  assert(
    checkV3Runbook(noSeven).every(([, ok]) => !ok) && !migrateBeforeDeploy(noSeven),
    "Negative check: every §7 check reports an empty section"
  );
  const lateMigrate = sliceTopSection(
    "## 7. Upgrading\n\n### 7.2 Back up\n\n### 7.3 Deploy\n\nnpm run db:migrate before deploying\n\n## 8. Next\n",
    7
  );
  assert(
    lateMigrate.includes("### 7.3") && !lateMigrate.includes("## 8.") && !migrateBeforeDeploy(lateMigrate),
    "Negative check: npm run db:migrate after ### 7.3 fails the order check"
  );
  assert(
    !tableCountMatches("Apply the committed migrations to create all 14 tables:", 20) &&
      !tableCountMatches("create all 21 tables", 20) &&
      tableCountMatches("create all 20 tables", 20),
    "Negative check: the table-count matcher rejects 14 (and 21) tables when the schema count is 20"
  );

  // 6e. README v3.0: routes, suites, table count
  console.log("\n── 6e. README v3.0 ────────────────────────────────────────────");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");

  const v3Routes = V3_PAGE_TREES.flatMap((tree) =>
    walkPageFiles(path.join(ROOT, "src", "app", ...tree.split("/"))).map(routeOfPageFile)
  ).sort();
  const uniqueV3Routes = [...new Set(v3Routes)];
  console.log(`  v3.0 page routes (${uniqueV3Routes.length}): ${uniqueV3Routes.join(", ")}`);
  assert(uniqueV3Routes.length >= 14, `Found at least 14 v3.0 page routes (found ${uniqueV3Routes.length})`);
  const unlistedRoutes = findUnlistedRoutes(uniqueV3Routes, readme);
  assert(
    unlistedRoutes.length === 0,
    `README.md lists every v3.0 page route as \`/route\`${unlistedRoutes.length ? ` (missing: ${unlistedRoutes.join(", ")})` : ""}`
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    scripts: { test: string };
  };
  const suites = suitesOfTestScript(pkg.scripts.test);
  console.log(`  suites in the npm test script: ${suites.length}`);
  assert(suites.length > 0, "Collected the tsx tests/… entries of the package.json test script");
  const unlistedSuites = findUnlistedSuites(suites, readme);
  assert(
    unlistedSuites.length === 0,
    `README.md lists every npm test suite${unlistedSuites.length ? ` (missing: ${unlistedSuites.join(", ")})` : ""}`
  );

  assert(readme.includes("20 PostgreSQL Tables"), "README.md says 20 PostgreSQL Tables");
  assert(
    readme.includes(`${schemaTables} PostgreSQL Tables`),
    `README.md's PostgreSQL Tables count equals the schema pgTable count (${schemaTables})`
  );
  assert(
    !readme.includes("inside PostgreSQL transactions"),
    "README.md no longer claims abuse protection runs inside PostgreSQL transactions"
  );

  // Negative sanity
  assert(
    routeOfPageFile("src/app/admin/cleaning/bookings/[id]/page.tsx") === "/admin/cleaning/bookings/[id]" &&
      routeOfPageFile("src\\app\\cleaner\\page.tsx") === "/cleaner",
    "Negative check: the route converter keeps [id] and handles \\ separators"
  );
  const fakeSuites = findUnlistedSuites([...suites, "tests/zzz-fake.test.ts"], readme);
  assert(
    fakeSuites.length === 1 && fakeSuites[0] === "tests/zzz-fake.test.ts",
    "Negative check: a fake tests/zzz-fake.test.ts is reported missing from README.md"
  );
  const readmeNoSlots = readme.split("/cleaner/slots").join("/cleaner/REMOVED");
  const fakeRoutes = findUnlistedRoutes(uniqueV3Routes, readmeNoSlots);
  assert(
    fakeRoutes.length === 1 && fakeRoutes[0] === "/cleaner/slots",
    "Negative check: a README without /cleaner/slots is reported"
  );
  assert(
    suitesOfTestScript("tsx tests/a.test.ts && tsx tests/b-c.test.ts").join(",") ===
      "tests/a.test.ts,tests/b-c.test.ts",
    "Negative check: the suite extractor reads every tsx tests/… entry"
  );
}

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
  console.log("\n── 1. Valid Production Environment ────────────────────────────");
  const validEnv = {
    DATABASE_URL: "postgresql://user:pass@ep-cool-pooler.aws.neon.tech/neondb?sslmode=require",
    JWT_SECRET: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    SUPER_ADMIN_USERNAME: "hostel_admin",
    SUPER_ADMIN_PASSWORD: "SuperSecureAdminPassword123!",
    NEXT_PUBLIC_APP_URL: "https://manas-mess.iitg.ac.in",
  };

  const validResult = validateProductionEnv(validEnv);
  assert(validResult.valid === true, "Valid environment configuration accepted");
  assert(validResult.errors.length === 0, "Zero validation errors on valid config");

  console.log("\n── 2. Database URL Validation ─────────────────────────────────");
  const missingDb = validateProductionEnv({ ...validEnv, DATABASE_URL: undefined });
  assert(!missingDb.valid, "Missing DATABASE_URL rejected");
  assert(missingDb.errors.some((e) => e.includes("DATABASE_URL is required")), "Error message mentions missing DB");

  const invalidProtoDb = validateProductionEnv({ ...validEnv, DATABASE_URL: "mysql://user:pass@localhost/db" });
  assert(!invalidProtoDb.valid, "Non-Postgres protocol rejected");

  const noSslDb = validateProductionEnv({ ...validEnv, DATABASE_URL: "postgresql://user:pass@host/db" });
  assert(noSslDb.valid, "Missing sslmode produces warning, not fatal error");
  assert(noSslDb.warnings.some((w) => w.includes("sslmode=require")), "Warning suggests sslmode=require for Neon");

  console.log("\n── 3. Cryptographic Secret Validation ─────────────────────────");
  const missingSecret = validateProductionEnv({ ...validEnv, JWT_SECRET: undefined });
  assert(!missingSecret.valid, "Missing JWT_SECRET rejected");

  const shortSecret = validateProductionEnv({ ...validEnv, JWT_SECRET: "tooshort" });
  assert(!shortSecret.valid, "Short JWT_SECRET (<32 chars) rejected");
  assert(shortSecret.errors.some((e) => e.includes("at least 32 characters")), "Error specifies 32-char minimum");

  console.log("\n── 4. Super Admin Credentials Validation ───────────────────────");
  const missingAdmin = validateProductionEnv({ ...validEnv, SUPER_ADMIN_USERNAME: "" });
  assert(!missingAdmin.valid, "Empty SUPER_ADMIN_USERNAME rejected");

  const shortAdminPass = validateProductionEnv({ ...validEnv, SUPER_ADMIN_PASSWORD: "short" });
  assert(!shortAdminPass.valid, "Short SUPER_ADMIN_PASSWORD (<8 chars) rejected");

  console.log("\n── 5. App URL Validation ──────────────────────────────────────");
  const malformedUrl = validateProductionEnv({ ...validEnv, NEXT_PUBLIC_APP_URL: "ftp://invalid-domain.com" });
  assert(!malformedUrl.valid, "Invalid protocol in URL rejected");

  runDocsConsistencyTests();

  console.log("\n═══════════════════════════════════════════════════════");
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("❌ SOME ENV VALIDATION TESTS FAILED");
    process.exit(1);
  } else {
    console.log("✅ ALL ENV CONFIGURATION TESTS PASSED\n");
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
