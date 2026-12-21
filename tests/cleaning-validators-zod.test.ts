/**
 * Cleaning Validator Oracle Test Suite (Plan 6.2, NFR-11).
 *
 * Five v3.0 mutation inputs were parsed by hand-written code: the slot
 * (parseSlotParam), the cleaner date (parseCleanerDate), "also close"
 * (parseAlsoClose), the cleaner account phone (parseCleanerPhone) and the
 * booking phone normalisation inside parseBookingForm. They move onto
 * exported zod schemas. Their behaviour must NOT change: the legacy*
 * functions below are verbatim copies of the pre-zod implementations, and
 * every input of a large deterministic corpus must give a deep-equal result
 * from both (Dates compared by getTime(), null and undefined distinguished).
 * There is no intentional behaviour change.
 * No database query is ever executed.
 * Run: npx tsx tests/cleaning-validators-zod.test.ts
 */
import { readFileSync, readdirSync } from "fs";
import path from "path";
import { z } from "zod";
import {
  DEFAULT_CLEANING_SCHEDULE,
  horizonDates,
  isIstDateString,
  istDateOf,
  parseSlotParam,
  type CleaningSchedule,
} from "../src/lib/cleaning-rules";
import {
  BookingPhoneSchema,
  CLEANING_FIELDS,
  PHONE_CHOICE,
  PhoneFieldSchema,
  SlotParamSchema,
  parseBookingForm,
  parseSlotField,
  type BookingFormResult,
} from "../src/lib/cleaning-boarder";
import {
  AlsoCloseSchema,
  cleanerDateSchema,
  parseAlsoClose,
  parseCleanerDate,
} from "../src/lib/cleaner-todo";
import {
  CleanerPhoneSchema,
  parseCleanerPhone,
  type CleanerPhoneResult,
} from "../src/lib/cleaner-accounts";
import {
  PHONE_INVALID_MESSAGE,
  isValidIndianMobile,
  normalizeIndianMobile,
} from "../src/lib/canteen-orders-shared";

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
function readSrc(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf-8").replace(/^\uFEFF/, "");
}

/** Body of `export function NAME(` up to the first closing brace at column 0. */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export function ${name}(`);
  if (start === -1) return "";
  const rest = src.slice(start);
  const end = rest.search(/\r?\n\}/);
  return end === -1 ? rest : rest.slice(0, end + 3);
}

// ─────────────────────────────────────────────────────────────────────────────
// LEGACY IMPLEMENTATIONS (verbatim copies of the pre-zod src, Plan 6.2 step 1)
// ─────────────────────────────────────────────────────────────────────────────
/** src/lib/cleaning-rules.ts SLOT_PARAM_RE + parseSlotParam (pre-zod). */
const LEGACY_SLOT_PARAM_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;
function legacyParseSlotParam(v: unknown): Date | null {
  if (typeof v !== "string" || !LEGACY_SLOT_PARAM_RE.test(v)) return null;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString() === v ? d : null;
}

/** src/lib/cleaner-todo.ts parseCleanerDate (pre-zod). */
function legacyParseCleanerDate(v: unknown, now: Date, s: CleaningSchedule): string {
  if (isIstDateString(v) && horizonDates(now, s).includes(v)) return v;
  return istDateOf(now);
}

/** src/lib/cleaner-todo.ts parseAlsoClose (pre-zod). */
function legacyParseAlsoClose(v: unknown): boolean {
  return v === "1";
}

/** src/lib/cleaner-accounts.ts parseCleanerPhone (pre-zod). */
function legacyParseCleanerPhone(value: unknown): CleanerPhoneResult {
  if (value === null || value === undefined) return { ok: true, phone: null };
  if (typeof value !== "string") return { ok: false, error: PHONE_INVALID_MESSAGE };
  if (value.trim() === "") return { ok: true, phone: null };
  const phone = normalizeIndianMobile(value.trim());
  if (!isValidIndianMobile(phone)) return { ok: false, error: PHONE_INVALID_MESSAGE };
  return { ok: true, phone };
}

/**
 * The phone branch of src/lib/cleaning-boarder.ts parseBookingForm (pre-zod):
 * `PhoneFieldSchema = z.string().trim().min(1)` then normalise + validate.
 */
type LegacyBookingPhone =
  | { ok: true; phone: string }
  | { ok: false; error: "phone_missing" | "phone_invalid" };
const LegacyPhoneFieldSchema = z.string().trim().min(1);
function legacyBookingPhone(raw: unknown): LegacyBookingPhone {
  const field = LegacyPhoneFieldSchema.safeParse(raw);
  if (!field.success) return { ok: false, error: "phone_missing" };
  const normalized = normalizeIndianMobile(field.data);
  if (!isValidIndianMobile(normalized)) return { ok: false, error: "phone_invalid" };
  return { ok: true, phone: normalized };
}

/** src/lib/cleaning-boarder.ts parseBookingForm (pre-zod), built on the legacy pieces above. */
function legacyParseBookingForm(
  form: { get(name: string): unknown },
  savedPhone: string | null
): BookingFormResult {
  const slotStart = legacyParseSlotParam(form.get(CLEANING_FIELDS.slot));
  if (slotStart === null) return { ok: false, error: "slot_invalid" };

  let phone: string;
  if (savedPhone !== null && form.get(CLEANING_FIELDS.phoneChoice) !== PHONE_CHOICE.other) {
    phone = savedPhone;
  } else {
    const field = legacyBookingPhone(form.get(CLEANING_FIELDS.phone));
    if (!field.ok) return { ok: false, error: field.error };
    phone = field.phone;
  }
  return { ok: true, slotStart, phone, phoneIsNew: phone !== savedPhone };
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPARATOR
// ─────────────────────────────────────────────────────────────────────────────
/** Canonical text of a value: Dates by getTime(), undefined distinct from null. */
function canon(v: unknown): string {
  if (v === undefined) return "<undefined>";
  if (v === null) return "null";
  if (v instanceof Date) return `Date(${v.getTime()})`;
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (typeof v === "object") {
    const keys = Object.keys(v as object).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  if (typeof v === "string") return JSON.stringify(v);
  return `${typeof v}:${String(v)}`;
}

function describe(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…(${v.length})` : v);
  if (v instanceof Date) return `Date(${v.getTime()})`;
  if (typeof v === "object" && v !== null && "get" in v && typeof (v as { get: unknown }).get === "function") {
    return `form(${canon((v as { fields?: unknown }).fields)})`;
  }
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** Compares legacy and real on every input; returns the mismatch count. */
function countMismatches<T>(
  name: string,
  inputs: T[],
  legacy: (v: T) => unknown,
  real: (v: T) => unknown,
  report = true
): number {
  let mismatches = 0;
  for (const input of inputs) {
    const want = canon(legacy(input));
    const got = canon(real(input));
    if (want !== got) {
      mismatches++;
      if (report && mismatches <= 5) {
        console.error(`    mismatch ${name}(${describe(input)}): legacy=${want} real=${got}`);
      }
    }
  }
  if (report) console.log(`    ${name}: ${inputs.length} cases, ${mismatches} mismatches`);
  return mismatches;
}

const MIN_PER_PARSER = 80;
const MIN_TOTAL = 400;

/** Asserts 0 mismatches on at least MIN_PER_PARSER inputs; returns the case count. */
function oracle<T>(name: string, inputs: T[], legacy: (v: T) => unknown, real: (v: T) => unknown): number {
  const mismatches = countMismatches(name, inputs, legacy, real);
  assert(
    mismatches === 0 && inputs.length >= MIN_PER_PARSER,
    `${name} matches the legacy implementation on ${inputs.length} inputs (0 mismatches, >= ${MIN_PER_PARSER})`
  );
  return inputs.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// CORPUS (deterministic: no Math.random)
// ─────────────────────────────────────────────────────────────────────────────
/** Deterministic LCG (Numerical Recipes constants). */
function makeLcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

const FileCtor: typeof Blob = typeof File === "function" ? File : Blob;
const NON_STRINGS: unknown[] = [
  null,
  undefined,
  0,
  1,
  9876543210,
  NaN,
  true,
  false,
  new Date("2026-12-21T05:30:00.000Z"),
  new Date(NaN),
  ["2026-12-21T05:30:00.000Z"],
  [],
  ["1"],
  {},
  { name: "phone.txt" },
  new FileCtor(["1"], "1"),
  JSON.parse('{"__proto__": "1"}'),
  Object.create(null),
  Symbol.for("x"),
  10n,
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

// ── Slot ────────────────────────────────────────────────────────────────────
const SLOT_CORPUS: unknown[] = [];
{
  const dates = ["2026-12-21", "2026-12-31", "2028-02-29"];
  const hours = [5, 6, 11];
  for (const d of dates) {
    for (const h of hours) {
      for (let m = 0; m < 60; m++) SLOT_CORPUS.push(`${d}T${pad2(h)}:${pad2(m)}:00.000Z`);
    }
  }
  const base = "2026-12-21T05:30";
  SLOT_CORPUS.push(
    `${base}:01.000Z`,
    `${base}:59.000Z`,
    `${base}:00.001Z`,
    `${base}:00.999Z`,
    `${base}:00.000`,
    `${base}:00Z`,
    `${base}Z`,
    `${base}:00.000+05:30`,
    "2026-12-21T11:00:00.000+05:30",
    "2026-12-21T11:20:00+05:30",
    "2026-12-21T11:00:00.000+00:00",
    `2026-12-21t05:30:00.000Z`,
    `2026-12-21T05:30:00.000z`,
    "2026-02-30T05:30:00.000Z",
    "2026-02-29T05:30:00.000Z",
    "2028-02-30T05:30:00.000Z",
    "2026-13-01T05:30:00.000Z",
    "2026-12-32T05:30:00.000Z",
    "2026-12-21T24:00:00.000Z",
    "2026-12-21T23:60:00.000Z",
    "2026-12-21T25:00:00.000Z",
    "0000-01-01T00:00:00.000Z",
    "9999-12-31T23:59:00.000Z",
    "+012026-12-21T05:30:00.000Z",
    ` ${base}:00.000Z`,
    `${base}:00.000Z `,
    `\t${base}:00.000Z`,
    `${base}:00.000Z\n`,
    "",
    " ",
    "2026-12-21",
    "2026-12-21 05:30:00.000Z",
    "1766295000000",
    "__proto__",
    "constructor",
    "toString"
  );
  SLOT_CORPUS.push(...NON_STRINGS);
  // Single-character mutations of canonical strings.
  const next = makeLcg(0x51077026);
  const ALPHA = ["0", "1", "9", "T", "Z", ":", ".", "-", " ", "z", "+", "a"];
  for (let i = 0; i < 200; i++) {
    const s = `2026-12-2${next() % 10}T${pad2(next() % 24)}:${pad2(next() % 60)}:00.000Z`;
    const at = next() % s.length;
    const ch = ALPHA[next() % ALPHA.length];
    SLOT_CORPUS.push(s.slice(0, at) + ch + s.slice(at + 1));
  }
}

// ── Cleaner date ────────────────────────────────────────────────────────────
type DateCase = { v: unknown; now: Date; s: CleaningSchedule };
const DATE_NOWS = [
  new Date("2026-12-21T05:30:00.000Z"), // 11:00 IST, 21 Dec
  new Date("2026-12-21T18:29:00.000Z"), // 23:59 IST, 21 Dec
  new Date("2026-12-31T18:30:00.000Z"), // 00:00 IST, 1 Jan 2027
];
const DATE_SCHEDULES: CleaningSchedule[] = [
  { ...DEFAULT_CLEANING_SCHEDULE, horizonDays: 2 },
  { ...DEFAULT_CLEANING_SCHEDULE, horizonDays: 0 },
];
const DATE_MALFORMED: unknown[] = [
  "2026-02-30",
  "2026-13-01",
  "2026-12-32",
  "2026-12-00",
  "21-12-2026",
  "2026/12/21",
  "2026-12-1",
  "20261221",
  " 2026-12-22",
  "2026-12-22 ",
  "2026-12-22T00:00:00.000Z",
  "",
  "today",
  "__proto__",
  ...NON_STRINGS,
];
const DATE_CORPUS: DateCase[] = [];
for (const now of DATE_NOWS) {
  for (const s of DATE_SCHEDULES) {
    const today = istDateOf(now);
    const todayMs = Date.UTC(
      Number(today.slice(0, 4)),
      Number(today.slice(5, 7)) - 1,
      Number(today.slice(8, 10))
    );
    for (let off = -3; off <= 5; off++) {
      const d = new Date(todayMs + off * 86_400_000);
      const v = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
      DATE_CORPUS.push({ v, now, s });
    }
    for (const v of DATE_MALFORMED) DATE_CORPUS.push({ v, now, s });
  }
}

// ── Also close ──────────────────────────────────────────────────────────────
const ALSO_CLOSE_CORPUS: unknown[] = [
  "1",
  "0",
  "",
  "true",
  "on",
  " 1",
  "1 ",
  "01",
  "1.0",
  "١",
  "yes",
  ...NON_STRINGS,
];
{
  const next = makeLcg(0xa15c105e);
  const ALPHA = ["1", "0", " ", "o", "n", "\t", " "];
  for (let i = 0; i < 120; i++) {
    const len = next() % 4;
    let s = "";
    while (s.length < len) s += ALPHA[next() % ALPHA.length];
    ALSO_CLOSE_CORPUS.push(s);
  }
}

// ── Phones ──────────────────────────────────────────────────────────────────
const PHONE_CORPUS: unknown[] = [
  "+91 98765-43210",
  "09876543210",
  "9876543210",
  "6000000000",
  "7999999999",
  "8123456789",
  "5876543210",
  "0123456789",
  "987654321",
  "98765432101",
  "+919876543210",
  "+91-98765-43210",
  "91 9876543210",
  "+91 09876543210",
  "0 9876543210",
  "00 9876543210",
  "98765 43210",
  "98765\t43210",
  "  9876543210  ",
  " 9876543210",
  "9876543210\n",
  "98765abcde",
  "phone",
  "",
  " ",
  "   ",
  "\t\n",
  "-",
  "+91",
  "+",
  "٩٨٧٦٥٤٣٢١٠",
  "9876543210.",
  "(98765) 43210",
  ...NON_STRINGS,
];
{
  const next = makeLcg(0x9876b0b0);
  for (let i = 0; i < 160; i++) {
    let digits = String(next() % 10);
    while (digits.length < 10) digits += String(next() % 10);
    const shapes = [
      digits,
      `+91 ${digits.slice(0, 5)}-${digits.slice(5)}`,
      `0${digits}`,
      ` ${digits} `,
      digits.slice(0, 9),
      `${digits}${next() % 10}`,
      `${digits.slice(0, 5)} ${digits.slice(5)}`,
    ];
    PHONE_CORPUS.push(shapes[next() % shapes.length]);
  }
}

// ── Booking form ────────────────────────────────────────────────────────────
type FakeForm = { fields: Record<string, unknown>; get(name: string): unknown };
function fakeForm(fields: Record<string, unknown>): FakeForm {
  return {
    fields,
    get(name: string) {
      return Object.prototype.hasOwnProperty.call(fields, name) ? fields[name] : null;
    },
  };
}
const VALID_SLOT = "2026-12-22T05:30:00.000Z";
const BOOKING_SLOTS: unknown[] = [
  VALID_SLOT,
  "2026-12-22T05:30:00.000+05:30",
  "2026-02-30T05:30:00.000Z",
  null,
];
/** Each case is a form and a savedPhone. The plan's core cases use savedPhone = null. */
type BookingCase = { form: FakeForm; savedPhone: string | null };
const BOOKING_CORPUS: BookingCase[] = [];
for (const slot of BOOKING_SLOTS) {
  for (const phone of PHONE_CORPUS) {
    BOOKING_CORPUS.push({ form: fakeForm({ slot, phone }), savedPhone: null });
  }
}
for (const savedPhone of ["9876543210", "6000000000"]) {
  for (const choice of [PHONE_CHOICE.saved, PHONE_CHOICE.other, null, "", "OTHER"]) {
    for (const phone of ["9876543210", "+91 70000-00000", "", "123", null]) {
      BOOKING_CORPUS.push({
        form: fakeForm({ slot: VALID_SLOT, phoneChoice: choice, phone }),
        savedPhone,
      });
    }
  }
}
/** The phone branch alone: a valid slot and savedPhone = null. */
function realBookingPhone(raw: unknown): LegacyBookingPhone {
  const r = parseBookingForm(fakeForm({ slot: VALID_SLOT, phone: raw }), null);
  if (!r.ok) return { ok: false, error: r.error as "phone_missing" | "phone_invalid" };
  return { ok: true, phone: r.phone };
}

// ─────────────────────────────────────────────────────────────────────────────
// RUN
// ─────────────────────────────────────────────────────────────────────────────
function run() {
  console.log("\n1. Oracle equivalence: legacy copies vs the current exports");
  let total = 0;
  total += oracle("parseSlotParam", SLOT_CORPUS, legacyParseSlotParam, parseSlotParam);
  total += oracle(
    "parseCleanerDate",
    DATE_CORPUS,
    (c) => legacyParseCleanerDate(c.v, c.now, c.s),
    (c) => parseCleanerDate(c.v, c.now, c.s)
  );
  total += oracle("parseAlsoClose", ALSO_CLOSE_CORPUS, legacyParseAlsoClose, parseAlsoClose);
  total += oracle("parseCleanerPhone", PHONE_CORPUS, legacyParseCleanerPhone, parseCleanerPhone);
  total += oracle("parseBookingForm phone branch", PHONE_CORPUS, legacyBookingPhone, realBookingPhone);
  total += oracle(
    "parseBookingForm",
    BOOKING_CORPUS,
    (c) => legacyParseBookingForm(c.form, c.savedPhone),
    (c) => parseBookingForm(c.form, c.savedPhone)
  );
  console.log(`    total: ${total} cases`);
  assert(total >= MIN_TOTAL, `the corpus has at least ${MIN_TOTAL} inputs in total (${total})`);

  console.log("\n2. Oracle equivalence: legacy copies vs the new zod-backed exports");
  let total2 = 0;
  total2 += oracle("parseSlotField", SLOT_CORPUS, legacyParseSlotParam, parseSlotField);
  total2 += oracle("parseSlotParam (GET page, unchanged)", SLOT_CORPUS, legacyParseSlotParam, parseSlotParam);
  total2 += oracle(
    "parseBookingForm",
    BOOKING_CORPUS,
    (c) => legacyParseBookingForm(c.form, c.savedPhone),
    (c) => parseBookingForm(c.form, c.savedPhone)
  );
  total2 += oracle("parseBookingForm phone branch", PHONE_CORPUS, legacyBookingPhone, realBookingPhone);
  total2 += oracle(
    "parseCleanerDate",
    DATE_CORPUS,
    (c) => legacyParseCleanerDate(c.v, c.now, c.s),
    (c) => parseCleanerDate(c.v, c.now, c.s)
  );
  total2 += oracle("parseAlsoClose", ALSO_CLOSE_CORPUS, legacyParseAlsoClose, parseAlsoClose);
  total2 += oracle("parseCleanerPhone", PHONE_CORPUS, legacyParseCleanerPhone, parseCleanerPhone);
  console.log(`    total: ${total2} cases`);
  assert(total2 >= MIN_TOTAL, `section 2 has at least ${MIN_TOTAL} inputs in total (${total2})`);

  console.log("\n3. Structure: exported zod schemas, wrappers call .safeParse(");
  {
    const schemas: Array<[string, unknown]> = [
      ["SlotParamSchema", SlotParamSchema],
      ["BookingPhoneSchema", BookingPhoneSchema],
      ["PhoneFieldSchema", PhoneFieldSchema],
      ["AlsoCloseSchema", AlsoCloseSchema],
      ["CleanerPhoneSchema", CleanerPhoneSchema],
      ["cleanerDateSchema(now, s)", cleanerDateSchema(DATE_NOWS[0], DEFAULT_CLEANING_SCHEDULE)],
    ];
    for (const [name, schema] of schemas) {
      assert(schema instanceof z.ZodType, `${name} is a z.ZodType`);
    }

    const boarderSrc = readSrc("src/lib/cleaning-boarder.ts");
    const todoSrc = readSrc("src/lib/cleaner-todo.ts");
    const accountsSrc = readSrc("src/lib/cleaner-accounts.ts");
    const wrappers: Array<[string, string, string]> = [
      ["parseSlotField", boarderSrc, "SlotParamSchema.safeParse("],
      ["parseCleanerDate", todoSrc, "cleanerDateSchema(now, s).safeParse("],
      ["parseAlsoClose", todoSrc, "AlsoCloseSchema.safeParse("],
      ["parseCleanerPhone", accountsSrc, "CleanerPhoneSchema.safeParse("],
      ["parseBookingForm", boarderSrc, "BookingPhoneSchema.safeParse("],
      ["parseBookingForm", boarderSrc, "PhoneFieldSchema.safeParse("],
    ];
    for (const [name, src, call] of wrappers) {
      const body = functionBody(src, name);
      assert(body !== "" && body.includes(call), `${name} calls ${call}`);
    }
    const bookingBody = functionBody(boarderSrc, "parseBookingForm");
    assert(bookingBody.includes("parseSlotField("), "parseBookingForm parses the slot with parseSlotField(");
    assert(!bookingBody.includes("parseSlotParam("), "parseBookingForm no longer calls parseSlotParam(");
    assert(
      !/normalizeIndianMobile\(/.test(bookingBody),
      "parseBookingForm no longer normalises the phone by hand"
    );
    assert(
      !/normalizeIndianMobile\(/.test(functionBody(accountsSrc, "parseCleanerPhone")),
      "parseCleanerPhone no longer normalises the phone by hand"
    );
    assert(
      functionBody("export function f() {\n  return 1;\n}", "f").includes("return 1"),
      "sanity: functionBody extracts a body"
    );

    const rulesSrc = readSrc("src/lib/cleaning-rules.ts");
    assert(!/^\s*import\b/m.test(rulesSrc), "src/lib/cleaning-rules.ts still has no import line");
    assert(/^export const SLOT_PARAM_RE = /m.test(rulesSrc), "cleaning-rules.ts exports SLOT_PARAM_RE");
    assert(
      /^export function parseSlotParam\(/m.test(rulesSrc),
      "cleaning-rules.ts keeps parseSlotParam for the /cleaning GET page"
    );
    for (const shared of ["src/lib/canteen-orders-shared.ts"]) {
      assert(!/from\s+["']zod["']/.test(readSrc(shared)), `${shared} does not import zod`);
    }

    const actionsDir = path.join(ROOT, "src", "actions");
    const actionFiles = readdirSync(actionsDir).filter((f) => f.endsWith(".ts"));
    assert(actionFiles.length > 0, `src/actions has .ts files (${actionFiles.length})`);
    const offenders = actionFiles.filter((f) => readSrc(`src/actions/${f}`).includes("parseSlotParam("));
    assert(
      offenders.length === 0,
      `no src/actions/*.ts calls parseSlotParam(${offenders.length ? ` (found: ${offenders.join(", ")})` : ""}`
    );
    for (const f of ["cleaning-boarder.ts", "cleaner-todo.ts"]) {
      assert(
        readSrc(`src/actions/${f}`).includes("parseSlotField(formData.get("),
        `src/actions/${f} parses the slot with parseSlotField(`
      );
    }
  }

  console.log("\n4. Negative sanity: a deliberately different parser is caught");
  {
    const offsetSlot = (v: unknown): Date | null =>
      typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000\+05:30$/.test(v)
        ? new Date(v)
        : legacyParseSlotParam(v);
    const n = countMismatches("slot stub accepting +05:30", SLOT_CORPUS, legacyParseSlotParam, offsetSlot, false);
    console.log(`    slot stub accepting +05:30: ${n} mismatches`);
    assert(n > 0, `a slot parser that accepts a +05:30 offset reports mismatches (${n})`);

    const noHorizon = (c: DateCase): string => (isIstDateString(c.v) ? c.v : istDateOf(c.now));
    const m = countMismatches(
      "date stub ignoring the horizon",
      DATE_CORPUS,
      (c) => legacyParseCleanerDate(c.v, c.now, c.s),
      noHorizon,
      false
    );
    console.log(`    date stub ignoring the horizon: ${m} mismatches`);
    assert(m > 0, `a date parser that ignores the horizon reports mismatches (${m})`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

try {
  run();
} catch (err) {
  console.error("Test run crashed:", err);
  process.exit(1);
}
