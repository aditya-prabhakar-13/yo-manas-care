/**
 * Unit tests for pantry-boarder.ts (v4.0 boarder pantry view model, tile tag,
 * history rows, closure notices, redirects, parsers and copy) and source checks on
 * pantry-boarder-db.ts (the session-scoped reads).
 * Run: npx tsx tests/pantry-boarder.test.ts
 *
 * pantry-boarder.ts is pure, so it is imported directly. Instants are fixed:
 * now = 2026-12-22T11:50Z (5:20 PM IST, Tue 22 Dec). Expected values are literals.
 */
import fs from "node:fs";
import path from "node:path";
import {
  PANTRY_COPY,
  PANTRY_FIELDS,
  PANTRY_HISTORY_LIMIT,
  PANTRY_NOTICE_LIMIT,
  PANTRY_NOTICE_WINDOW_DAYS,
  PANTRY_PATH,
  buildPantryBoarderView,
  endedBookingView,
  noticeMarkReadUpTo,
  pantryConfirmOf,
  pantryHistoryLimitNote,
  pantryHistoryRows,
  pantryNoticeRows,
  pantryNoticeSince,
  pantryPageError,
  pantryRedirect,
  pantryTileTag,
  parseBookingIdField,
  writeResultRedirect,
  type OwnPantryBooking,
  type PantryNoticeDbRow,
} from "../src/lib/pantry-boarder";
import { PANTRY_ERROR_CODES, PANTRY_ERROR_MESSAGES } from "../src/lib/pantry-rules";
import type { PantryActiveBooking, PantrySettingsView, PantryStatus } from "../src/lib/pantry-runner";

const ROOT = path.join(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  const ok = actual === expected;
  if (ok) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}\n     expected: ${JSON.stringify(expected)}\n     actual:   ${JSON.stringify(actual)}`);
    failed++;
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}\n     expected: ${e}\n     actual:   ${a}`);
    failed++;
  }
}

function throws(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FIXTURES
// ─────────────────────────────────────────────────────────────────────────────
const NOW = new Date("2026-12-22T11:50:00.000Z"); // 5:20 PM IST, Tue 22 Dec
const STARTED = new Date("2026-12-22T10:45:00.000Z"); // 4:15 PM IST
const ME = 5;
const OTHER = 9;

const OCCUPANT = {
  name: "Ravi Occupant",
  roll: "21BCE9999",
  blockRoom: "C-314",
};

function activeOf(studentId: number, startedAt: Date = STARTED): PantryActiveBooking {
  const own = studentId === ME;
  return {
    id: 12,
    studentId,
    nameSnapshot: own ? "Asha Me" : OCCUPANT.name,
    rollNumberSnapshot: own ? "21BCE0005" : OCCUPANT.roll,
    blockRoomSnapshot: own ? "A-101" : OCCUPANT.blockRoom,
    startedAt,
  };
}

function settingsOf(enabled: boolean, reason: string | null = null): PantrySettingsView {
  return {
    bookingEnabled: enabled,
    disabledReason: enabled ? null : reason,
    disabledByType: enabled ? null : "smc",
    disabledAt: enabled ? null : new Date("2026-12-22T09:00:00.000Z"),
    updatedAt: new Date("2026-12-22T09:00:00.000Z"),
    updatedBy: "smc:21BCE0001",
  };
}

function statusOf({
  settings,
  active,
}: {
  settings: PantrySettingsView | null;
  active: PantryActiveBooking | null;
}): PantryStatus {
  const enabled = settings?.bookingEnabled === true;
  const has = active !== null;
  return {
    availability: has ? "OCCUPIED" : enabled ? "AVAILABLE" : "TEMPORARILY_UNAVAILABLE",
    settings,
    settingsMissing: settings === null,
    activeBooking: active,
    disabledWhileOccupied: !enabled && has,
  };
}

function view(status: PantryStatus, studentActive = true) {
  return buildPantryBoarderView({ status, studentId: ME, studentActive, now: NOW });
}

/** Source with block and line comments removed. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Every import statement: its module and whether it is `import type`. */
function importsOf(src: string): { module: string; typeOnly: boolean; text: string }[] {
  const out: { module: string; typeOnly: boolean; text: string }[] = [];
  for (const m of src.matchAll(/^\s*import\s+([\s\S]*?)\s*from\s*["']([^"']+)["']/gm)) {
    out.push({ module: m[2], typeOnly: /^type\s/.test(m[1]), text: m[0] });
  }
  for (const m of src.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) {
    out.push({ module: m[1], typeOnly: false, text: m[0] });
  }
  return out;
}

const FORBIDDEN_MODULE = /^(@\/db(\/|$)|next\/|\.\/pantry-db$|\.\/pantry-sql$)/;

function forbiddenImports(src: string): string[] {
  return importsOf(src)
    .filter((i) => FORBIDDEN_MODULE.test(i.module))
    .map((i) => i.module);
}

function valueRunnerImports(src: string): string[] {
  return importsOf(src)
    .filter((i) => i.module === "./pantry-runner" && !i.typeOnly)
    .map((i) => i.text.trim());
}

function exportedValues(s: string): string[] {
  const names: string[] = [];
  for (const m of s.matchAll(/export\s+const\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split(":").pop()?.trim();
      if (name) names.push(name);
    }
  }
  for (const m of s.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const name = part.split(/\s+as\s+/).pop()?.trim();
      if (name) names.push(name);
    }
  }
  for (const m of s.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*(\w+)/g)) names.push(m[1]);
  for (const m of s.matchAll(/export\s+(?:const|let|var|class)\s+(\w+)/g)) names.push(m[1]);
  if (/export\s+default\b/.test(s)) names.push("default");
  return names.sort();
}

/** The text between an opener and its balanced closer, starting at `from`. */
function balanced(s: string, from: number, open: string, close: string): { start: number; end: number } | null {
  const start = s.indexOf(open, from);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) {
      depth--;
      if (depth === 0) return { start, end: i };
    }
  }
  return null;
}

/** The body of `export async function name(...)`, sliced by balanced braces. */
function functionBody(src: string, name: string): string | null {
  const m = new RegExp(`export\\s+async\\s+function\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  const params = balanced(src, m.index + m[0].length - 1, "(", ")");
  if (!params) return null;
  const body = balanced(src, params.end + 1, "{", "}");
  return body ? src.slice(body.start + 1, body.end) : null;
}

/** The argument text of every `and(...)` call. */
function andCalls(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\band\(/g)) {
    const r = balanced(src, m.index! + 3, "(", ")");
    if (r) out.push(src.slice(r.start + 1, r.end));
  }
  return out;
}

const OWN_SCOPES = ["eq(pantryBookings.studentId, studentId)", "eq(notifications.studentId, studentId)"];
const scoped = (body: string | null) => body !== null && OWN_SCOPES.some((s) => body.includes(s));

// ─────────────────────────────────────────────────────────────────────────────
function runTests() {
  console.log("\n── 1. View ────────────────────────────────────────────────────");
  {
    const available = view(statusOf({ settings: settingsOf(true), active: null }));
    assertDeepEqual(available.state, { kind: "available" }, "Available: state is available");
    assertEqual(available.canBook, true, "Available + active roster: canBook true");
    assertEqual(available.disabledNote, null, "Available: no disabled note");
    const availableInactive = view(statusOf({ settings: settingsOf(true), active: null }), false);
    assertEqual(availableInactive.canBook, false, "Available + inactive roster: canBook false");
    assertEqual(availableInactive.state.kind, "available", "Available + inactive roster: state still available");

    const own = view(statusOf({ settings: settingsOf(true), active: activeOf(ME) }));
    assertDeepEqual(
      own.state,
      {
        kind: "own",
        booking: {
          id: 12,
          ref: "P-12",
          name: "Asha Me",
          rollNumber: "21BCE0005",
          blockRoom: "A-101",
          dateLabel: "Today, Tue 22 Dec",
          startTime: "4:15 PM",
          duration: "1 h 5 min",
        },
      },
      "Own: every field literal"
    );
    assertEqual(own.canBook, false, "Own: canBook false");
    assertEqual(own.disabledNote, null, "Own while enabled: no disabled note");

    const occupied = view(statusOf({ settings: settingsOf(true), active: activeOf(OTHER) }));
    assertDeepEqual(
      occupied.state,
      { kind: "occupied", dateLabel: "Today, Tue 22 Dec", startTime: "4:15 PM", duration: "1 h 5 min" },
      "Occupied: date, start time and duration only"
    );
    assertDeepEqual(
      Object.keys(occupied.state).sort(),
      ["dateLabel", "duration", "kind", "startTime"],
      "Occupied: key set is exactly dateLabel, duration, kind, startTime (ADR-v4-02)"
    );
    const serialised = JSON.stringify(occupied);
    for (const secret of [OCCUPANT.name, OCCUPANT.roll, OCCUPANT.blockRoom, "P-12", `"studentId"`, `"id"`]) {
      assert(!serialised.includes(secret), `Occupied: serialised view does not contain ${secret}`);
    }
    assertEqual(occupied.canBook, false, "Occupied: canBook false");
    assertEqual(occupied.disabledNote, null, "Occupied while enabled: no disabled note");

    const unavailable = view(statusOf({ settings: settingsOf(false, "Maintenance"), active: null }));
    assertDeepEqual(unavailable.state, { kind: "unavailable", reason: "Maintenance" }, "Unavailable: reason shown");
    assertEqual(unavailable.canBook, false, "Unavailable: canBook false");
    assertEqual(unavailable.disabledNote, null, "Unavailable: no disabled note");

    const missing = view(statusOf({ settings: null, active: null }));
    assertDeepEqual(
      missing.state,
      { kind: "unavailable", reason: "Pantry booking is temporarily unavailable." },
      "Settings missing: the settings_missing message"
    );
    assertEqual(missing.disabledNote, null, "Settings missing: no disabled note");
    const noReason = view(statusOf({ settings: settingsOf(false, null), active: null }));
    assertDeepEqual(
      noReason.state,
      { kind: "unavailable", reason: "Pantry booking is temporarily unavailable." },
      "Disabled with a null reason: the settings_missing message"
    );

    const occupiedDisabled = view(statusOf({ settings: settingsOf(false, "Maintenance"), active: activeOf(OTHER) }));
    assertEqual(occupiedDisabled.state.kind, "occupied", "Occupied while disabled: still occupied");
    assertEqual(occupiedDisabled.disabledNote, "Booking disabled: Maintenance", "Occupied while disabled: note");
    const ownDisabled = view(statusOf({ settings: settingsOf(false, "Maintenance"), active: activeOf(ME) }));
    assertEqual(ownDisabled.state.kind, "own", "Own while disabled: still own");
    assertEqual(ownDisabled.disabledNote, "Booking disabled: Maintenance", "Own while disabled: note");
    const ownDisabledNoReason = view(statusOf({ settings: settingsOf(false, null), active: activeOf(ME) }));
    assertEqual(ownDisabledNoReason.disabledNote, "Booking disabled", "Disabled while occupied, no reason: plain note");

    const yesterday = view(
      statusOf({ settings: settingsOf(true), active: activeOf(OTHER, new Date("2026-12-21T10:45:00.000Z")) })
    );
    assertDeepEqual(
      yesterday.state,
      { kind: "occupied", dateLabel: "Mon 21 Dec", startTime: "4:15 PM", duration: "1 day 1 h" },
      "Started yesterday: dateLabel without Today"
    );
    assert(
      yesterday.state.kind === "occupied" && !yesterday.state.dateLabel.includes("Today"),
      "Started yesterday: no Today in the label"
    );
  }

  console.log("\n── 2. Tile tag ────────────────────────────────────────────────");
  {
    assertEqual(pantryTileTag(null, ME), null, "Null status gives null");
    assertDeepEqual(
      pantryTileTag(statusOf({ settings: settingsOf(true), active: activeOf(ME) }), ME),
      { label: "Your booking is active", className: "tag tag-pink" },
      "Own active booking"
    );
    assertDeepEqual(
      pantryTileTag(statusOf({ settings: settingsOf(true), active: activeOf(OTHER) }), ME),
      { label: "Occupied", className: "tag tag-ink" },
      "Another boarder's booking"
    );
    assertDeepEqual(
      pantryTileTag(statusOf({ settings: settingsOf(false, "Maintenance"), active: null }), ME),
      { label: "Temporarily unavailable", className: "tag tag-error" },
      "Temporarily unavailable"
    );
    assertDeepEqual(
      pantryTileTag(statusOf({ settings: settingsOf(true), active: null }), ME),
      { label: "Available", className: "tag tag-lime" },
      "Available"
    );
  }

  console.log("\n── 3. History and ended view ───────────────────────────────────");
  {
    const activeRow: OwnPantryBooking = {
      id: 13,
      status: "active",
      startedAt: STARTED,
      endedAt: null,
      closedByType: null,
      closeReason: null,
    };
    const endedToday: OwnPantryBooking = {
      id: 12,
      status: "ended",
      startedAt: STARTED,
      endedAt: new Date("2026-12-22T11:40:00.000Z"),
      closedByType: "boarder",
      closeReason: null,
    };
    const endedSunday: OwnPantryBooking = {
      id: 7,
      status: "ended",
      startedAt: new Date("2026-12-20T14:30:00.000Z"),
      endedAt: new Date("2026-12-20T15:15:00.000Z"),
      closedByType: "smc",
      closeReason: null,
    };
    const endedOdd: OwnPantryBooking = {
      id: 3,
      status: "ended",
      startedAt: new Date("2026-12-20T14:30:00.000Z"),
      endedAt: new Date("2026-12-20T14:35:00.000Z"),
      closedByType: "robot",
      closeReason: null,
    };
    const rows = pantryHistoryRows([activeRow, endedToday, endedSunday, endedOdd], NOW);
    assertDeepEqual(
      rows.map((r) => r.id),
      [12, 7, 3],
      "Active row dropped; ended rows kept in input order"
    );
    assertDeepEqual(
      rows[0],
      {
        id: 12,
        ref: "P-12",
        dateLabel: "Today, Tue 22 Dec",
        startTime: "4:15 PM",
        endTime: "5:10 PM",
        duration: "55 min",
        closedBy: "Closed by boarder",
        reason: null,
      },
      "Ended today: literal fields"
    );
    assertDeepEqual(
      rows[1],
      {
        id: 7,
        ref: "P-7",
        dateLabel: "Sun 20 Dec",
        startTime: "8:00 PM",
        endTime: "8:45 PM",
        duration: "45 min",
        closedBy: "Closed by SMC",
        reason: null,
      },
      "Ended Sunday, closed by smc: literal fields"
    );
    assertEqual(rows[2]?.closedBy, "Closed", "Unknown closedByType gives Closed");
    assertDeepEqual(
      pantryHistoryRows([{ ...endedToday, endedAt: null }], NOW),
      [],
      "Ended status without endedAt is dropped"
    );
    assertDeepEqual(pantryHistoryRows([], NOW), [], "No rows gives []");

    assertEqual(endedBookingView(activeRow, NOW), null, "endedBookingView(active row) is null");
    assertEqual(endedBookingView(null, NOW), null, "endedBookingView(null) is null");
    assertDeepEqual(endedBookingView(endedToday, NOW), rows[0], "endedBookingView(ended row) equals its history row");

    // Staff close reasons.
    const [smcReason] = pantryHistoryRows([{ ...endedSunday, closeReason: "  Keys returned at desk " }], NOW);
    assertEqual(smcReason?.reason, "Keys returned at desk", "SMC close: the trimmed close reason is shown");
    const [boarderReason] = pantryHistoryRows([{ ...endedToday, closeReason: "Corrupt reason" }], NOW);
    assertEqual(boarderReason?.reason, null, "Boarder close with a (corrupt) close reason: reason null");
    const [adminBlank] = pantryHistoryRows([{ ...endedSunday, closedByType: "admin", closeReason: "" }], NOW);
    assertEqual(adminBlank?.reason, null, "Admin close with an empty reason: reason null");
    const [adminReason] = pantryHistoryRows([{ ...endedSunday, closedByType: "admin", closeReason: "Overdue" }], NOW);
    assertEqual(adminReason?.reason, "Overdue", "Admin close with a reason: reason shown");
    assertEqual(adminReason?.closedBy, "Closed by admin", "Admin close: closedBy label");

    // An end on a different IST day carries its day label.
    const crossMidnight: OwnPantryBooking = {
      id: 11,
      status: "ended",
      startedAt: new Date("2026-12-21T18:20:00.000Z"), // 11:50 PM IST, Mon 21 Dec
      endedAt: new Date("2026-12-21T18:50:00.000Z"), // 12:20 AM IST, Tue 22 Dec
      closedByType: "boarder",
      closeReason: null,
    };
    assertDeepEqual(
      pantryHistoryRows([crossMidnight], NOW)[0],
      {
        id: 11,
        ref: "P-11",
        dateLabel: "Mon 21 Dec",
        startTime: "11:50 PM",
        endTime: "Today, Tue 22 Dec, 12:20 AM",
        duration: "30 min",
        closedBy: "Closed by boarder",
        reason: null,
      },
      "Cross-midnight row: endTime has the end day prefix"
    );
    assertEqual(rows[0]?.endTime, "5:10 PM", "Same-day row: endTime is the bare time");

    assertEqual(pantryHistoryLimitNote(0), null, "pantryHistoryLimitNote(0) is null");
    assertEqual(pantryHistoryLimitNote(19), null, "pantryHistoryLimitNote(19) is null");
    assertEqual(pantryHistoryLimitNote(20), "Showing your 20 most recent bookings.", "pantryHistoryLimitNote(20)");
    assertEqual(pantryHistoryLimitNote(21), "Showing your 20 most recent bookings.", "pantryHistoryLimitNote(21)");
  }

  console.log("\n── 4. Parsers and redirects ────────────────────────────────────");
  {
    for (const code of PANTRY_ERROR_CODES) {
      assertEqual(pantryPageError(code), PANTRY_ERROR_MESSAGES[code], `pantryPageError("${code}")`);
    }
    assertEqual(pantryPageError("failed"), "Something went wrong. Please try again.", 'pantryPageError("failed")');
    for (const bad of ["boom", "__proto__", "toString", ["pantry_taken"], undefined, null, 1] as unknown[]) {
      assertEqual(pantryPageError(bad), null, `pantryPageError(${JSON.stringify(bad)}) is null`);
    }

    assertEqual(pantryRedirect({ booked: true }), "/pantry?booked=1", "Redirect booked");
    assertEqual(pantryRedirect({ ended: 12 }), "/pantry?ended=P-12", "Redirect ended");
    assertEqual(pantryRedirect({ error: "pantry_taken" }), "/pantry?error=pantry_taken", "Redirect error");
    assert(throws(() => pantryRedirect({ ended: 0 })), "pantryRedirect({ ended: 0 }) throws");

    assertEqual(writeResultRedirect("book", null), "/pantry?error=failed", "writeResultRedirect(book, null)");
    assertEqual(writeResultRedirect("end", null), "/pantry?error=failed", "writeResultRedirect(end, null)");
    assertEqual(writeResultRedirect("book", { ok: true, id: 12 }), "/pantry?booked=1", "Book ok");
    assertEqual(writeResultRedirect("end", { ok: true, id: 12 }), "/pantry?ended=P-12", "End ok id 12");
    assertEqual(
      writeResultRedirect("end", { ok: false, code: "already_ended" }),
      "/pantry?error=already_ended",
      "Refusal carries its code"
    );

    assertEqual(parseBookingIdField("12"), 12, 'parseBookingIdField("12")');
    assertEqual(parseBookingIdField("2147483647"), 2147483647, 'parseBookingIdField("2147483647")');
    for (const bad of ["012", "0", "-1", "1.5", " 12", "2147483648", "", "P-12", 12, null, undefined] as unknown[]) {
      assertEqual(parseBookingIdField(bad), null, `parseBookingIdField(${JSON.stringify(bad)}) is null`);
    }

    assertEqual(pantryConfirmOf("book"), "book", 'pantryConfirmOf("book")');
    assertEqual(pantryConfirmOf("end"), "end", 'pantryConfirmOf("end")');
    for (const bad of ["Book", ["book"], undefined, "", "end "] as unknown[]) {
      assertEqual(pantryConfirmOf(bad), null, `pantryConfirmOf(${JSON.stringify(bad)}) is null`);
    }

    assertEqual(PANTRY_PATH, "/pantry", "PANTRY_PATH");
    assertDeepEqual(PANTRY_FIELDS, { bookingId: "bookingId" }, "PANTRY_FIELDS");
    assertEqual(PANTRY_HISTORY_LIMIT, 20, "PANTRY_HISTORY_LIMIT");
  }

  console.log("\n── 5. Copy ────────────────────────────────────────────────────");
  {
    assertEqual(
      PANTRY_COPY.keyInstructions,
      "Book the pantry and show your booking confirmation at the security desk to collect the keys. Enter your details in the physical register. Return the keys and close your booking after use.",
      "keyInstructions matches SPEC byte for byte"
    );
    assertEqual(
      PANTRY_COPY.endQuestion,
      "Have you returned the pantry keys to the security desk?",
      "endQuestion matches SPEC"
    );
    assertEqual(PANTRY_COPY.endConfirm, "Confirm and end booking", "endConfirm matches SPEC");
    assertEqual(PANTRY_COPY.goBack, "Go back", "goBack matches SPEC");
    assertEqual(
      PANTRY_COPY.occupied,
      "The pantry is currently occupied. Please check again later.",
      "occupied is the occupied error message"
    );
    const values = Object.values(PANTRY_COPY) as string[];
    const dashed = values.filter((v) => /[\u2013\u2014]/.test(v));
    assertDeepEqual(dashed, [], "No PANTRY_COPY value contains an em or en dash");
    const shouting = values.filter((v) => /[A-Z]/.test(v) && v === v.toUpperCase());
    assertDeepEqual(shouting, [], "No PANTRY_COPY value is ALL CAPS");
    assert(/[\u2014]/.test("a \u2014 b") && "ABC" === "ABC".toUpperCase(), "Negative check: the dash and caps matchers flag samples");
  }

  console.log("\n── 6. Source checks ───────────────────────────────────────────");
  {
    const viewSrc = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-boarder.ts"), "utf8"));
    const dbSrc = stripComments(fs.readFileSync(path.join(ROOT, "src", "lib", "pantry-boarder-db.ts"), "utf8"));

    // pantry-boarder.ts: pure.
    assertDeepEqual(forbiddenImports(viewSrc), [], "pantry-boarder.ts imports nothing from @/db, next/, ./pantry-db, ./pantry-sql");
    assert(
      importsOf(viewSrc).some((i) => i.module === "./pantry-runner"),
      "pantry-boarder.ts does import ./pantry-runner (types)"
    );
    assertDeepEqual(valueRunnerImports(viewSrc), [], "pantry-boarder.ts imports ./pantry-runner only as import type");
    assert(!/\brequire\(|\bimport\(/.test(viewSrc), "pantry-boarder.ts has no require( or dynamic import(");
    assert(!/new Date\(\s*\)|Date\.now\(/.test(viewSrc), "pantry-boarder.ts never reads the clock");

    assertDeepEqual(forbiddenImports('import { db } from "@/db";'), ["@/db"], "Negative check: an @/db import is flagged");
    assertDeepEqual(
      forbiddenImports('import { students } from "@/db/schema";'),
      ["@/db/schema"],
      "Negative check: an @/db/schema import is flagged"
    );
    assertDeepEqual(
      forbiddenImports('import { redirect } from "next/navigation";'),
      ["next/navigation"],
      "Negative check: a next/ import is flagged"
    );
    assertDeepEqual(
      forbiddenImports('import { getPantryStatus } from "./pantry-db";'),
      ["./pantry-db"],
      "Negative check: a ./pantry-db import is flagged"
    );
    assertDeepEqual(
      forbiddenImports('import {\n  buildPantryBookSql,\n} from "./pantry-sql";'),
      ["./pantry-sql"],
      "Negative check: a multi-line ./pantry-sql import is flagged"
    );
    assertEqual(
      valueRunnerImports('import { makePantryRunners } from "./pantry-runner";').length,
      1,
      "Negative check: a value import of ./pantry-runner is flagged"
    );
    assertEqual(
      valueRunnerImports('import { type PantryStatus } from "./pantry-runner";').length,
      1,
      "Negative check: an inline-type import of ./pantry-runner is flagged (must be import type)"
    );
    assert(/new Date\(\s*\)|Date\.now\(/.test("const t = new Date();"), "Negative check: new Date() is flagged");

    // pantry-boarder-db.ts: session-scoped reads.
    const EXPECTED = [
      "countPantryUnread",
      "getOwnPantryBooking",
      "listOwnPantryBookings",
      "listPantryNotices",
      "pantryStudentIsActive",
    ];
    assertDeepEqual(exportedValues(dbSrc), EXPECTED, "pantry-boarder-db.ts exports exactly the 5 readers");
    assert(
      JSON.stringify(exportedValues(dbSrc + "\nexport async function sneaky() {}")) !== JSON.stringify(EXPECTED),
      "Negative check: an extra exported function breaks the closed world"
    );
    assert(
      JSON.stringify(exportedValues(dbSrc + "\nexport { rawRead };")) !== JSON.stringify(EXPECTED),
      "Negative check: an extra export list breaks the closed world"
    );

    const forbiddenDb = /db\.execute\b|sql\.raw\b|db\.batch\b|db\.transaction\b|["']use server["']/;
    assert(!forbiddenDb.test(dbSrc), "pantry-boarder-db.ts has no db.execute, sql.raw, db.batch, db.transaction or use server");
    for (const sample of ["await db.execute(q)", "sql.raw(t)", "db.batch([a])", "db.transaction(fn)", '"use server";']) {
      assert(forbiddenDb.test(sample), `Negative check: \`${sample}\` is flagged`);
    }

    const bodies = Object.fromEntries(EXPECTED.map((n) => [n, functionBody(dbSrc, n)]));
    for (const n of EXPECTED) assert(bodies[n] !== null, `Found the body of ${n}`);
    for (const n of ["listOwnPantryBookings", "getOwnPantryBooking", "countPantryUnread"]) {
      assert(scoped(bodies[n]), `${n} filters by the passed student id`);
    }
    assert(
      bodies.pantryStudentIsActive?.includes("eq(students.id, studentId)") === true,
      "pantryStudentIsActive reads the passed student id's row"
    );
    assert(
      andCalls(bodies.getOwnPantryBooking ?? "").some(
        (a) => a.includes("eq(pantryBookings.id, bookingId)") && a.includes("eq(pantryBookings.studentId, studentId)")
      ),
      "getOwnPantryBooking has the id and the studentId condition inside one and("
    );
    const unread = bodies.countPantryUnread ?? "";
    assert(unread.includes("isNotNull(notifications.pantryBookingId)"), "countPantryUnread counts pantry notifications only");
    assert(unread.includes("isNull(notifications.readAt)"), "countPantryUnread counts unread only");
    assert(unread.includes('eq(notifications.recipientType, "student")'), "countPantryUnread counts student recipients only");
    // The home badge counts exactly the rows the notice list can show: same kind
    // filter and same own-booking join as listPantryNotices.
    const UNREAD_JOIN = ".innerJoin(pantryBookings, pantryNoticeJoinOn)";
    const UNREAD_KIND = "eq(notifications.kind, PANTRY_NOTIFICATION_KIND)";
    const unreadLikeList = (body: string) =>
      body.includes(UNREAD_JOIN) && andCalls(body).some((a) => a.includes(UNREAD_KIND) && a.includes("eq(notifications.studentId, studentId)"));
    assert(unreadLikeList(unread), "countPantryUnread joins pantryNoticeJoinOn and filters kind = PANTRY_NOTIFICATION_KIND inside its and(");
    const unreadNoJoin = unread.replace(UNREAD_JOIN, "");
    assert(unreadNoJoin !== unread && !unreadLikeList(unreadNoJoin), "Negative check: countPantryUnread without the own-booking join is flagged");
    const unreadNoKind = unread.replace(UNREAD_KIND + ",", "");
    assert(unreadNoKind !== unread && !unreadLikeList(unreadNoKind), "Negative check: countPantryUnread without the kind filter is flagged");
    assert(
      importsOf(dbSrc).some((i) => i.module === "./pantry-rules" && i.text.includes("PANTRY_NOTIFICATION_KIND")),
      "pantry-boarder-db.ts imports PANTRY_NOTIFICATION_KIND from ./pantry-rules"
    );

    const unscoped = functionBody(
      "export async function getOwnPantryBooking(studentId: number, bookingId: number): Promise<X> { return db.select().where(eq(pantryBookings.id, bookingId)); }",
      "getOwnPantryBooking"
    );
    assert(unscoped !== null && !scoped(unscoped), "Negative check: a body without the studentId condition is flagged");
    assert(
      !andCalls("and(eq(pantryBookings.id, bookingId)), eq(pantryBookings.studentId, studentId)").some(
        (a) => a.includes("eq(pantryBookings.id, bookingId)") && a.includes("eq(pantryBookings.studentId, studentId)")
      ),
      "Negative check: the two conditions outside one and( are flagged"
    );

    // Closure notices: scoped by the where (session student) and the join (own booking).
    const noticeScoped = (body: string | null) =>
      body !== null &&
      body.includes(".innerJoin(pantryBookings, pantryNoticeJoinOn)") &&
      body.includes("pantryNoticesWhere({ studentId, since })");
    assert(noticeScoped(bodies.listPantryNotices), "listPantryNotices joins pantryNoticeJoinOn and filters pantryNoticesWhere({ studentId, since })");
    assert(
      importsOf(dbSrc).some(
        (i) => i.module === "./pantry-history-sql" && i.text.includes("pantryNoticeJoinOn") && i.text.includes("pantryNoticesWhere")
      ),
      "pantry-boarder-db.ts imports pantryNoticeJoinOn and pantryNoticesWhere from ./pantry-history-sql"
    );
    const noticeBody = bodies.listPantryNotices ?? "";
    const wrongStudent = noticeBody.replace("pantryNoticesWhere({ studentId, since })", "pantryNoticesWhere({ studentId: 1, since })");
    assert(wrongStudent !== noticeBody && !noticeScoped(wrongStudent), "Negative check: pantryNoticesWhere({ studentId: 1, since }) is flagged");
    const looseJoin = noticeBody.replace(
      ".innerJoin(pantryBookings, pantryNoticeJoinOn)",
      ".innerJoin(pantryBookings, eq(pantryBookings.id, notifications.pantryBookingId))"
    );
    assert(looseJoin !== noticeBody && !noticeScoped(looseJoin), "Negative check: a join on the booking id only is flagged");
    assert(dbSrc.includes("closeReason: pantryBookings.closeReason"), "OWN_BOOKING_COLUMNS selects closeReason");
  }

  console.log("\n── 7. Home tile ───────────────────────────────────────────────");
  {
    const home = stripComments(fs.readFileSync(path.join(ROOT, "src", "app", "page.tsx"), "utf8"));

    // The tile is the slice from its href to the next </Link>.
    const tileSlice = (src: string, href: string): string | null => {
      const start = src.indexOf(`href="${href}"`);
      if (start < 0) return null;
      const end = src.indexOf("</Link>", start);
      return end < 0 ? null : src.slice(start, end);
    };
    const pantryTileOk = (src: string) => tileSlice(src, "/pantry")?.includes("<h2>Pantry booking</h2>") === true;
    const pantryReadsSafe = (src: string) =>
      src.includes("getPantryStatus().catch(") && src.includes("countPantryUnread(session.studentId).catch(");
    const pantryBadgeInTile = (src: string) => {
      const tile = tileSlice(src, "/pantry");
      return (
        tile !== null &&
        ["unreadBadge(pantryUnread)", "tag tag-pink", "pantryTag.className", "pantryTag.label"].every((t) =>
          tile.includes(t)
        ) &&
        !tile.includes("unreadBadge(unread)")
      );
    };
    const cleaningTileSeparate = (src: string) => {
      const tile = tileSlice(src, "/cleaning");
      return tile !== null && !tile.includes("pantryUnread");
    };
    const noUseClient = (src: string) => !/["']use client["']/.test(src);

    assert(pantryTileOk(home), 'Home has the href="/pantry" tile with <h2>Pantry booking</h2>');
    assert(pantryReadsSafe(home), "Home catches getPantryStatus() and countPantryUnread(session.studentId) separately");
    assert(pantryBadgeInTile(home), "The pantry tile shows pantryTileTag output and unreadBadge(pantryUnread) as tag tag-pink");
    assert(cleaningTileSeparate(home), "The /cleaning tile does not mention pantryUnread (the counts stay separate)");
    assert(home.includes("pantryTileTag(pantry, session.studentId)"), "The tag comes from pantryTileTag(pantry, session.studentId)");
    assert(noUseClient(home), 'Home has no "use client"');

    // Negative samples.
    const pantryTile = tileSlice(home, "/pantry") ?? "";
    const withoutTile = home.replace(pantryTile, "");
    assert(!pantryTileOk(withoutTile), "Negative check: a page without the pantry tile is flagged");
    assert(
      !pantryReadsSafe(home.replace("getPantryStatus().catch(() => null)", "getPantryStatus()")),
      "Negative check: getPantryStatus() without .catch( is flagged"
    );
    assert(
      !pantryReadsSafe(home.replace("countPantryUnread(session.studentId).catch(() => 0)", "countPantryUnread(session.studentId)")),
      "Negative check: countPantryUnread(session.studentId) without .catch( is flagged"
    );
    const badgeLine = '{unreadBadge(pantryUnread) && <span className="tag tag-pink">{unreadBadge(pantryUnread)}</span>}';
    const cleaningTile = tileSlice(home, "/cleaning") ?? "";
    const badgeMoved = home
      .replace(pantryTile, pantryTile.replace(badgeLine, ""))
      .replace(cleaningTile, cleaningTile + badgeLine);
    assert(badgeMoved !== home, "Negative sample: the moved-badge page differs from the real page");
    assert(!pantryBadgeInTile(badgeMoved), "Negative check: the pantry badge placed in the /cleaning tile is flagged");
    assert(!cleaningTileSeparate(badgeMoved), "Negative check: pantryUnread inside the /cleaning tile is flagged");
    const sharedCount = home.replace(pantryTile, pantryTile.split("unreadBadge(pantryUnread)").join("unreadBadge(unread)"));
    assert(sharedCount !== home, "Negative sample: the shared-count page differs from the real page");
    assert(!pantryBadgeInTile(sharedCount), "Negative check: a pantry tile using unreadBadge(unread) is flagged");
    assert(
      !pantryBadgeInTile(home.replace(pantryTile, pantryTile.replace("{pantryTag.label}", ""))),
      "Negative check: a pantry tile without pantryTag.label is flagged"
    );
    assert(!noUseClient('"use client";\n' + home), 'Negative check: a "use client" home is flagged');
  }

  console.log("\n── 8. Closure notices ─────────────────────────────────────────");
  {
    const smcRow: PantryNoticeDbRow = {
      id: 41,
      detail: "  Keys not returned ",
      readAt: null,
      createdAt: new Date("2026-12-22T11:00:00.000Z"), // 4:30 PM IST, Tue 22 Dec
      bookingId: 12,
      closedByType: "smc",
    };
    const adminRow: PantryNoticeDbRow = {
      id: 40,
      detail: "   ",
      readAt: null,
      createdAt: new Date("2026-12-21T04:30:00.000Z"), // 10:00 AM IST, Mon 21 Dec
      bookingId: 11,
      closedByType: "admin",
    };
    const staffRow: PantryNoticeDbRow = {
      id: 39,
      detail: null,
      readAt: null,
      createdAt: new Date("2026-12-20T14:30:00.000Z"), // 8:00 PM IST, Sun 20 Dec
      bookingId: 7,
      closedByType: "staff",
    };
    const readRow: PantryNoticeDbRow = {
      id: 38,
      detail: "Left open",
      readAt: new Date("2026-12-20T15:00:00.000Z"),
      createdAt: new Date("2026-12-19T06:30:00.000Z"), // 12:00 PM IST, Sat 19 Dec
      bookingId: 5,
      closedByType: "smc",
    };
    assertDeepEqual(
      pantryNoticeRows([smcRow, adminRow, staffRow, readRow], NOW),
      [
        {
          id: 41,
          text: "Your pantry booking P-12 was closed by SMC.",
          reason: "Keys not returned",
          time: "Today, Tue 22 Dec, 4:30 PM",
          unread: true,
        },
        {
          id: 40,
          text: "Your pantry booking P-11 was closed by admin.",
          reason: null,
          time: "Mon 21 Dec, 10:00 AM",
          unread: true,
        },
        {
          id: 39,
          text: "Your pantry booking P-7 was closed by staff.",
          reason: null,
          time: "Sun 20 Dec, 8:00 PM",
          unread: true,
        },
        {
          id: 38,
          text: "Your pantry booking P-5 was closed by SMC.",
          reason: "Left open",
          time: "Sat 19 Dec, 12:00 PM",
          unread: false,
        },
      ],
      "pantryNoticeRows: literal text, reason, time and unread, in input order"
    );
    assertEqual(
      pantryNoticeRows([{ ...staffRow, closedByType: null }], NOW)[0]?.text,
      "Your pantry booking P-7 was closed by staff.",
      "A null closer reads as staff"
    );
    assertDeepEqual(pantryNoticeRows([], NOW), [], "No notices gives []");

    const read = (id: number): PantryNoticeDbRow => ({ ...readRow, id });
    const unread = (id: number): PantryNoticeDbRow => ({ ...smcRow, id });
    assertEqual(noticeMarkReadUpTo([]), null, "noticeMarkReadUpTo([]) is null");
    assertEqual(noticeMarkReadUpTo([read(7), read(9)]), null, "noticeMarkReadUpTo(all read) is null");
    assertEqual(noticeMarkReadUpTo([read(7), unread(9), read(8)]), 9, "noticeMarkReadUpTo: the largest listed id");
    assertEqual(noticeMarkReadUpTo([read(12), read(10), unread(9)]), 12, "noticeMarkReadUpTo: the largest id even when it is read");
    assertEqual(noticeMarkReadUpTo([unread(41)]), 41, "noticeMarkReadUpTo: one unread row gives its id");

    assertEqual(
      pantryNoticeSince(new Date("2026-12-22T11:50:00.000Z")).toISOString(),
      "2026-12-15T11:50:00.000Z",
      "pantryNoticeSince is 7 days earlier"
    );
    assert(throws(() => pantryNoticeSince(new Date("nope"))), "pantryNoticeSince(Invalid Date) throws");
    assertEqual(PANTRY_NOTICE_LIMIT, 5, "PANTRY_NOTICE_LIMIT");
    assertEqual(PANTRY_NOTICE_WINDOW_DAYS, 7, "PANTRY_NOTICE_WINDOW_DAYS");

    const added = [PANTRY_COPY.noticesTitle, PANTRY_COPY.noticeNew, PANTRY_COPY.reasonPrefix, PANTRY_COPY.historyLimitNote];
    assertDeepEqual(added, ["Pantry updates", "New", "Reason:", "Showing your 20 most recent bookings."], "New copy values");
    assertDeepEqual(added.filter((v) => /[\u2013\u2014]/.test(v)), [], "New copy values have no em or en dash");
    assertDeepEqual(added.filter((v) => /[A-Z]/.test(v) && v === v.toUpperCase()), [], "New copy values are not ALL CAPS");
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

try {
  runTests();
} catch (err) {
  console.error(err);
  process.exit(1);
}
