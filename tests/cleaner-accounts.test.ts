/**
 * Cleaner Accounts Helpers & Guard Test Suite (v3.0 Phase 1, Plan 1.3).
 * Covers src/lib/cleaner-accounts.ts (username, id parser, lockout identifier,
 * one-time password, display name, optional phone, create-form parser, audit
 * names) and the parts of src/lib/cleaner-guard.ts that fail before any DB
 * lookup. No database.
 * Run: npx tsx tests/cleaner-accounts.test.ts
 */
import {
  signToken,
  BOARDER_SESSION_TTL,
  SMC_SESSION_TTL,
  ADMIN_SESSION_TTL,
  CANTEEN_SESSION_TTL,
  CLEANER_SESSION_TTL,
  type CleanerSession,
} from "../src/lib/auth";
import {
  CleanerUsernameSchema,
  parseCleanerUserId,
  cleanerLockoutIdentifier,
  generateOneTimePassword,
  CleanerDisplayNameSchema,
  parseCleanerPhone,
  parseCreateCleanerInput,
  CLEANER_AUDIT_ACTIONS,
  CLEANER_AUDIT_TARGET,
} from "../src/lib/cleaner-accounts";
import { CANTEEN_AUDIT_ACTIONS, lockoutIdentifier } from "../src/lib/canteen-accounts";
import { PHONE_INVALID_MESSAGE } from "../src/lib/canteen-orders-shared";
import {
  requireCleanerRole,
  getVerifiedCleanerSession,
  getActiveCleaner,
} from "../src/lib/cleaner-guard";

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
  console.log("🧪 Cleaner account helpers and guard\n");

  // ── 1. Username ───────────────────────────────────────────────────────────
  console.log("1. CleanerUsernameSchema");
  const normalised = CleanerUsernameSchema.safeParse("Cleaner1 ");
  assert(normalised.success && normalised.data === "cleaner1", `"Cleaner1 " normalises to "cleaner1"`);
  for (const bad of ["ab", "has space", "a".repeat(31), "drop;table"]) {
    assert(!CleanerUsernameSchema.safeParse(bad).success, `username "${bad}" rejected`);
  }
  assert(CleanerUsernameSchema.safeParse("a".repeat(30)).success, "30-char username accepted");

  // ── 2. Id parser ──────────────────────────────────────────────────────────
  console.log("\n2. parseCleanerUserId");
  assert(parseCleanerUserId("12") === 12, `"12" gives 12`);
  assert(parseCleanerUserId("2147483647") === 2147483647, `"2147483647" (int4 max) accepted`);
  for (const bad of ["12abc", "-5", "0", "2147483648", 12, null, undefined, ""] as unknown[]) {
    assert(parseCleanerUserId(bad) === null, `${JSON.stringify(bad)} gives null`);
  }

  // ── 3. Lockout identifier ─────────────────────────────────────────────────
  console.log("\n3. cleanerLockoutIdentifier");
  assert(cleanerLockoutIdentifier("ravi") === "CLEANER:ravi", `"ravi" gives "CLEANER:ravi"`);
  assert(
    cleanerLockoutIdentifier("ravi") !== lockoutIdentifier("ravi"),
    "cleaner lockout key differs from the canteen key for the same username"
  );

  // ── 4. One-time password ──────────────────────────────────────────────────
  console.log("\n4. generateOneTimePassword (reused from canteen)");
  const otp1 = generateOneTimePassword();
  const otp2 = generateOneTimePassword();
  assert(/^[0-9A-F]{10}$/.test(otp1), `OTP is 10 uppercase hex chars (got ${otp1})`);
  assert(otp1 !== otp2, "two OTPs differ");

  // ── 5. Display name ───────────────────────────────────────────────────────
  console.log("\n5. CleanerDisplayNameSchema");
  const collapsed = CleanerDisplayNameSchema.safeParse("  Ravi   Kumar ");
  assert(collapsed.success && collapsed.data === "Ravi Kumar", `"  Ravi   Kumar " gives "Ravi Kumar"`);
  for (const ok of ["O'Neil", "Ramesh K.", "रवि", "Anne-Marie"]) {
    assert(CleanerDisplayNameSchema.safeParse(ok).success, `"${ok}" accepted`);
  }
  const short = CleanerDisplayNameSchema.safeParse("R");
  assert(
    !short.success && short.error.issues[0]?.message === "Name must be at least 2 characters.",
    `"R" rejected with the min-length message`
  );
  const long = CleanerDisplayNameSchema.safeParse("a".repeat(61));
  assert(
    !long.success && long.error.issues[0]?.message === "Name must be at most 60 characters.",
    "61-char name rejected with the max-length message"
  );
  assert(CleanerDisplayNameSchema.safeParse("a".repeat(60)).success, "60-char name accepted");
  for (const bad of ["Ravi<script>", "Ravi1", "   "]) {
    assert(!CleanerDisplayNameSchema.safeParse(bad).success, `"${bad}" rejected`);
  }
  const symbol = CleanerDisplayNameSchema.safeParse("Ravi<script>");
  assert(
    !symbol.success &&
      symbol.error.issues[0]?.message ===
        "Name may only contain letters, spaces, dots, apostrophes and hyphens.",
    "a disallowed character gives the charset message"
  );

  // ── 6. Phone ──────────────────────────────────────────────────────────────
  console.log("\n6. parseCleanerPhone");
  for (const empty of ["", "   ", undefined, null] as unknown[]) {
    const r = parseCleanerPhone(empty);
    assert(r.ok && r.phone === null, `${JSON.stringify(empty)} gives phone null`);
  }
  const plus91 = parseCleanerPhone("+91 98765-43210");
  assert(plus91.ok && plus91.phone === "9876543210", `"+91 98765-43210" gives "9876543210"`);
  const zero = parseCleanerPhone("09876543210");
  assert(zero.ok && zero.phone === "9876543210", `"09876543210" gives "9876543210"`);
  for (const bad of ["12345", "5876543210"]) {
    const r = parseCleanerPhone(bad);
    assert(!r.ok && r.error === PHONE_INVALID_MESSAGE, `"${bad}" gives PHONE_INVALID_MESSAGE`);
  }
  const obj = parseCleanerPhone({ name: "phone.txt" });
  assert(!obj.ok && typeof obj.error === "string" && obj.error.length > 0, "a non-string object gives an error");
  const num = parseCleanerPhone(9876543210);
  assert(!num.ok, "a number (non-string) gives an error");

  // ── 7. Create form ────────────────────────────────────────────────────────
  console.log("\n7. parseCreateCleanerInput");
  const valid = parseCreateCleanerInput({ username: " Ravi.K ", displayName: "Ravi  Kumar", phone: "" });
  assert(
    valid.ok &&
      valid.data.username === "ravi.k" &&
      valid.data.displayName === "Ravi Kumar" &&
      valid.data.phone === null,
    "valid triple with empty phone gives ok, normalised fields and phone null"
  );
  const withPhone = parseCreateCleanerInput({ username: "ravi", displayName: "Ravi", phone: "9876543210" });
  assert(withPhone.ok && withPhone.data.phone === "9876543210", "valid phone is kept");
  const noName = parseCreateCleanerInput({ username: "ravi", displayName: undefined, phone: "" });
  assert(
    !noName.ok && noName.error === "Name must be at least 2 characters.",
    `missing displayName fails with the min-length message (got ${!noName.ok ? noName.error : "ok"})`
  );
  const badPhone = parseCreateCleanerInput({ username: "ravi", displayName: "Ravi", phone: "12345" });
  assert(!badPhone.ok && badPhone.error === PHONE_INVALID_MESSAGE, "bad phone fails with PHONE_INVALID_MESSAGE");
  const nullUser = parseCreateCleanerInput({ username: null, displayName: "Ravi", phone: "" });
  assert(!nullUser.ok, "username null fails");
  const badUser = parseCreateCleanerInput({ username: "drop;table", displayName: "Ravi", phone: "" });
  assert(
    !badUser.ok && badUser.error === "Username may only contain a-z, 0-9, dot, underscore, hyphen",
    "invalid username returns the first zod issue message"
  );
  const fileName = parseCreateCleanerInput({ username: "ravi", displayName: { size: 1 }, phone: "" });
  assert(!fileName.ok, "non-string displayName fails");

  // ── 8. Audit names ────────────────────────────────────────────────────────
  console.log("\n8. CLEANER_AUDIT_ACTIONS");
  const cleanerActions = Object.values(CLEANER_AUDIT_ACTIONS);
  const canteenActions = new Set<string>(Object.values(CANTEEN_AUDIT_ACTIONS));
  assert(cleanerActions.length === 4, "four cleaner audit actions");
  assert(new Set(cleanerActions).size === 4, "cleaner audit action names are distinct");
  assert(
    cleanerActions.every((a) => !canteenActions.has(a)),
    "no cleaner audit action equals a canteen audit action"
  );
  assert(CLEANER_AUDIT_TARGET === "cleaner_user", `audit target is "cleaner_user"`);

  // ── 9. Guard (all cases fail before any DB lookup) ────────────────────────
  console.log("\n9. cleaner-guard");
  const good = { role: "cleaner", cleanerUserId: 9, username: "cleaner1" } as CleanerSession;
  assert(requireCleanerRole(good) === good, "requireCleanerRole accepts a well-formed payload");
  assert(requireCleanerRole(null) === null, "requireCleanerRole rejects null");
  assert(requireCleanerRole(undefined) === null, "requireCleanerRole rejects undefined");
  const badShapes: Array<[string, Record<string, unknown>]> = [
    ['role "canteen"', { ...good, role: "canteen" }],
    ["cleanerUserId 0", { ...good, cleanerUserId: 0 }],
    ["cleanerUserId -1", { ...good, cleanerUserId: -1 }],
    ["cleanerUserId 1.5", { ...good, cleanerUserId: 1.5 }],
    ['cleanerUserId "7"', { ...good, cleanerUserId: "7" }],
    ["empty username", { ...good, username: "" }],
    ["missing username", { role: "cleaner", cleanerUserId: 9 }],
  ];
  for (const [label, payload] of badShapes) {
    assert(
      requireCleanerRole(payload as unknown as CleanerSession) === null,
      `requireCleanerRole rejects ${label}`
    );
  }

  const cleanerToken = await signToken(
    { role: "cleaner", cleanerUserId: 9, username: "cleaner1" },
    CLEANER_SESSION_TTL
  );
  const boarderToken = await signToken(
    {
      role: "boarder",
      studentId: 5,
      rollNumber: "R1",
      name: "Asha",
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
  const malformedCleanerToken = await signToken(
    { role: "cleaner", cleanerUserId: 0, username: "cleaner1" },
    CLEANER_SESSION_TTL
  );

  const verified = await getVerifiedCleanerSession(cleanerToken);
  assert(
    verified !== null && verified.cleanerUserId === 9 && verified.username === "cleaner1",
    "getVerifiedCleanerSession(cleanerToken) returns the session"
  );
  for (const [label, token] of [
    ["boarder", boarderToken],
    ["canteen", canteenToken],
    ["admin", adminToken],
    ["smc", smcToken],
  ] as const) {
    assert((await getVerifiedCleanerSession(token)) === null, `getVerifiedCleanerSession(${label}Token) is null`);
  }
  assert(
    (await getVerifiedCleanerSession(malformedCleanerToken)) === null,
    "getVerifiedCleanerSession rejects a cleaner token with cleanerUserId 0"
  );
  assert((await getActiveCleaner(boarderToken)) === null, "getActiveCleaner(boarderToken) is null (no DB call)");
  assert((await getActiveCleaner("not-a-jwt")) === null, `getActiveCleaner("not-a-jwt") is null (no DB call)`);
  assert(
    (await getActiveCleaner(malformedCleanerToken)) === null,
    "getActiveCleaner(malformed cleaner token) is null (no DB call)"
  );

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});
