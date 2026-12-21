/**
 * Pure IST rules for room cleaning (REQ-41, NFR-13).
 *
 * This module MUST NOT contain any import statement (not even `import type`),
 * so client components can import it later, like canteen-orders-shared.ts.
 *
 * Fixed +05:30 arithmetic is exact because Asia/Kolkata has no DST.
 * Calendar dates are "YYYY-MM-DD" strings (IST calendar days); instants are
 * UTC `Date`s. Only `Date.UTC` and `getUTC*` are used, never local-time
 * parsing or getters, so results never depend on the machine timezone.
 */

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────
export const SLOT_MINUTES = 20;
export const COOLDOWN_DAYS = 14;
export const IST_OFFSET_MINUTES = 330;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = IST_OFFSET_MINUTES * MINUTE_MS;

// ─────────────────────────────────────────────────────────────────────────────
// STATUSES & ACTORS
// ─────────────────────────────────────────────────────────────────────────────
export const CLEANING_STATUSES = [
  "booked",
  "active",
  "pending_approval",
  "completed",
  "cancelled_by_boarder",
  "denied_by_cleaner",
  "expired",
  "cancelled_by_smc",
] as const;
export type CleaningStatus = (typeof CLEANING_STATUSES)[number];

export function isCleaningStatus(v: unknown): v is CleaningStatus {
  return typeof v === "string" && (CLEANING_STATUSES as readonly string[]).includes(v);
}

/** Must equal the `cleaning_requests_room_open_uq` predicate (a Plan 1.2 test enforces it). */
export const OPEN_STATUSES: readonly CleaningStatus[] = ["booked", "active", "pending_approval"];

/** The `cleaning_requests_slot_held_uq` predicate is `status NOT IN` this list. */
export const SLOT_RELEASING_STATUSES: readonly CleaningStatus[] = [
  "cancelled_by_boarder",
  "denied_by_cleaner",
];

export const TERMINAL_STATUSES: readonly CleaningStatus[] = [
  "completed",
  "cancelled_by_boarder",
  "denied_by_cleaner",
  "expired",
  "cancelled_by_smc",
];

export const CLEANING_ACTORS = ["boarder", "cleaner", "smc", "system"] as const;
export type CleaningActor = (typeof CLEANING_ACTORS)[number];

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULE
// ─────────────────────────────────────────────────────────────────────────────
export interface CleaningSchedule {
  /** IST minute of day of the first slot start (660 = 11:00 AM). */
  firstSlotMinute: number;
  /** IST minute of day the cleaning day ends; the expiry cutoff (1050 = 5:30 PM). */
  dayEndMinute: number;
  /** Bit per weekday, bit 0 = Sunday (127 = all 7 days). */
  workingDaysMask: number;
  /** Calendar days bookable after today (2 = today + next 2 days). */
  horizonDays: number;
}

export const DEFAULT_CLEANING_SCHEDULE: CleaningSchedule = {
  firstSlotMinute: 660,
  dayEndMinute: 1050,
  workingDaysMask: 127,
  horizonDays: 2,
};

/** Same bounds as the DB CHECKs (Plan 1.2). */
export function isValidSchedule(s: CleaningSchedule): boolean {
  const { firstSlotMinute, dayEndMinute, workingDaysMask, horizonDays } = s;
  return (
    Number.isInteger(firstSlotMinute) &&
    Number.isInteger(dayEndMinute) &&
    Number.isInteger(workingDaysMask) &&
    Number.isInteger(horizonDays) &&
    firstSlotMinute >= 0 &&
    firstSlotMinute + SLOT_MINUTES <= dayEndMinute &&
    dayEndMinute <= 1440 &&
    workingDaysMask >= 1 &&
    workingDaysMask <= 127 &&
    horizonDays >= 0 &&
    horizonDays <= 13
  );
}

/** A missing or invalid settings row means the defaults (as resolveCanteenOpen does). */
export function resolveCleaningSchedule(
  row?: Partial<CleaningSchedule> | null
): CleaningSchedule {
  if (row === null || row === undefined) return { ...DEFAULT_CLEANING_SCHEDULE };
  const merged: CleaningSchedule = { ...DEFAULT_CLEANING_SCHEDULE };
  const keys: (keyof CleaningSchedule)[] = [
    "firstSlotMinute",
    "dayEndMinute",
    "workingDaysMask",
    "horizonDays",
  ];
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "number") merged[k] = v;
  }
  return isValidSchedule(merged) ? merged : { ...DEFAULT_CLEANING_SCHEDULE };
}

// ─────────────────────────────────────────────────────────────────────────────
// IST CALENDAR
// ─────────────────────────────────────────────────────────────────────────────
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymdOfUtcMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** UTC midnight (ms) of the given "YYYY-MM-DD" calendar date. */
function utcMsOfDate(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The IST calendar date ("YYYY-MM-DD") of an instant. */
export function istDateOf(instant: Date): string {
  return ymdOfUtcMs(instant.getTime() + IST_OFFSET_MS);
}

/** Strict "YYYY-MM-DD" that names a real calendar date ("2026-02-30" is false). */
export function isIstDateString(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return ymdOfUtcMs(utcMsOfDate(v)) === v;
}

/** Calendar arithmetic on "YYYY-MM-DD"; handles month, year and leap rollover. */
export function addDaysIST(date: string, n: number): string {
  return ymdOfUtcMs(utcMsOfDate(date) + n * DAY_MS);
}

/** The UTC instant of an IST wall-clock time on an IST date. */
export function istInstant(date: string, minuteOfDay: number): Date {
  return new Date(utcMsOfDate(date) + minuteOfDay * MINUTE_MS - IST_OFFSET_MS);
}

/** 0 = Sunday … 6 = Saturday. */
export function istWeekday(date: string): number {
  return new Date(utcMsOfDate(date)).getUTCDay();
}

export function isWorkingDay(date: string, mask: number): boolean {
  return ((mask >> istWeekday(date)) & 1) === 1;
}

/** "11:00 AM" / "5:20 PM" (12-hour, no leading zero on the hour). */
export function formatIstTime(instant: Date): string {
  const d = new Date(instant.getTime() + IST_OFFSET_MS);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${pad2(m)} ${h < 12 ? "AM" : "PM"}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOTS
// ─────────────────────────────────────────────────────────────────────────────
export interface CleaningSlot {
  start: Date;
  end: Date;
}

function slotStartMinutes(s: CleaningSchedule): number[] {
  const out: number[] = [];
  for (let m = s.firstSlotMinute; m + SLOT_MINUTES <= s.dayEndMinute; m += SLOT_MINUTES) {
    out.push(m);
  }
  return out;
}

/** The day's slots; [] on a non-working day. Defaults: 19 slots, 11:00 to 17:20 IST starts. */
export function generateSlots(date: string, s: CleaningSchedule): CleaningSlot[] {
  if (!isWorkingDay(date, s.workingDaysMask)) return [];
  return slotStartMinutes(s).map((m) => ({
    start: istInstant(date, m),
    end: istInstant(date, m + SLOT_MINUTES),
  }));
}

/** Today (IST) plus the next `horizonDays` calendar days, non-working days included. */
export function horizonDates(now: Date, s: CleaningSchedule): string[] {
  const today = istDateOf(now);
  const out: string[] = [];
  for (let i = 0; i <= s.horizonDays; i++) out.push(addDaysIST(today, i));
  return out;
}

/** True when `start` is exactly a slot start the schedule generates. */
export function isGeneratedSlot(start: Date, s: CleaningSchedule): boolean {
  const ms = start.getTime();
  if (!Number.isFinite(ms) || ms % MINUTE_MS !== 0) return false;
  const date = istDateOf(start);
  if (!isWorkingDay(date, s.workingDaysMask)) return false;
  const minuteOfDay = (ms - istInstant(date, 0).getTime()) / MINUTE_MS;
  return slotStartMinutes(s).includes(minuteOfDay);
}

export const SLOT_PARAM_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;

/** Strict canonical ISO slot start ("…T05:30:00.000Z"); anything else null. */
export function parseSlotParam(v: unknown): Date | null {
  if (typeof v !== "string" || !SLOT_PARAM_RE.test(v)) return null;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toISOString() === v ? d : null;
}

/** The expiry cutoff of an IST date. */
export function dayEndInstant(date: string, s: CleaningSchedule): Date {
  return istInstant(date, s.dayEndMinute);
}

export function expiresAtFor(slotStart: Date, s: CleaningSchedule): Date {
  return dayEndInstant(istDateOf(slotStart), s);
}

export function isBookableSlot({
  start,
  now,
  schedule,
  disabled,
  held,
}: {
  start: Date;
  now: Date;
  schedule: CleaningSchedule;
  disabled: ReadonlySet<number>;
  held: ReadonlySet<number>;
}): boolean {
  if (!isGeneratedSlot(start, schedule)) return false;
  if (!horizonDates(now, schedule).includes(istDateOf(start))) return false;
  if (start.getTime() <= now.getTime()) return false;
  const t = start.getTime();
  return !disabled.has(t) && !held.has(t);
}

// ─────────────────────────────────────────────────────────────────────────────
// ROOM & ELIGIBILITY
// ─────────────────────────────────────────────────────────────────────────────
function sqlTrimUpper(v: string): string {
  return v.replace(/^ +| +$/g, "").replace(/[a-z]/g, (c) => c.toUpperCase());
}

/**
 * "B-223A". Mirrors SQL upper(trim(x)): trims SPACES only, ASCII uppercase.
 * Writes derive the key in SQL; this is for display and lookups.
 */
export function roomKey(block: string, roomNumber: string): string {
  return `${sqlTrimUpper(block)}-${sqlTrimUpper(roomNumber)}`;
}

/** First IST date a room may be cleaned again: IST date of Done + 14 days. */
export function eligibleDate(lastDoneAt: Date | null): string | null {
  if (lastDoneAt === null) return null;
  return addDaysIST(istDateOf(lastDoneAt), COOLDOWN_DAYS);
}

export function isEligibleOn(slotDate: string, eligible: string | null): boolean {
  return eligible === null || slotDate >= eligible;
}

// ─────────────────────────────────────────────────────────────────────────────
// STATUS MACHINE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The only allowed transitions, keyed "from>to" → the actor types allowed.
 * Time guards (cancel before slot start, activate/done before `expires_at`,
 * expire at/after `expires_at`) live in SQL, not here.
 */
const TRANSITIONS: Readonly<Record<string, readonly CleaningActor[]>> = {
  "booked>active": ["cleaner"],
  "booked>cancelled_by_boarder": ["boarder"],
  "booked>denied_by_cleaner": ["cleaner"],
  // Actor TYPE only. Per the 2026-12-20 decision ANY active cleaner may mark an
  // Active job Done, so the Phase 3 Done statement must not filter on
  // `assigned_cleaner_id` and must record `done_by_cleaner_id`.
  "active>pending_approval": ["cleaner"],
  "booked>expired": ["system"],
  "active>expired": ["system"],
  "pending_approval>completed": ["boarder", "smc"],
  "pending_approval>cancelled_by_smc": ["smc"],
};

export function canTransition(from: string, to: string, actor: CleaningActor): boolean {
  const key = `${from}>${to}`;
  if (!Object.prototype.hasOwnProperty.call(TRANSITIONS, key)) return false;
  return TRANSITIONS[key].includes(actor);
}

/** Every status `actor` may move a request from into `to`. */
export function allowedFromStates(to: string, actor: CleaningActor): CleaningStatus[] {
  return CLEANING_STATUSES.filter((from) => canTransition(from, to, actor));
}

// ─────────────────────────────────────────────────────────────────────────────
// DERIVED
// ─────────────────────────────────────────────────────────────────────────────
/** A booked request whose slot has started without being marked Active. */
export function isDelayed(status: string, slotStart: Date, now: Date): boolean {
  return status === "booked" && now.getTime() >= slotStart.getTime();
}

export type CleaningDisplayStatus =
  | "Booked"
  | "Delayed"
  | "Active"
  | "Awaiting approval"
  | "Completed"
  | "Cancelled"
  | "Expired";

export function displayStatus(
  status: CleaningStatus,
  slotStart: Date,
  now: Date
): CleaningDisplayStatus {
  switch (status) {
    case "booked":
      return isDelayed(status, slotStart, now) ? "Delayed" : "Booked";
    case "active":
      return "Active";
    case "pending_approval":
      return "Awaiting approval";
    case "completed":
      return "Completed";
    case "cancelled_by_boarder":
    case "denied_by_cleaner":
    case "cancelled_by_smc":
      return "Cancelled";
    case "expired":
      return "Expired";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
export const STUDENT_NOTIFICATION_KINDS = [
  "booking_created",
  "denied",
  "roommate_cancelled",
  "marked_done",
  "completed",
  "smc_completed",
  "expired",
  "smc_cancelled",
] as const;
export type StudentNotificationKind = (typeof STUDENT_NOTIFICATION_KINDS)[number];

export const CLEANER_NOTIFICATION_KINDS = [
  "booking_created",
  "boarder_cancelled",
  "approved",
  "smc_completed",
] as const;
export type CleanerNotificationKind = (typeof CLEANER_NOTIFICATION_KINDS)[number];

export type NotificationKind = StudentNotificationKind | CleanerNotificationKind;

export function isStudentNotificationKind(v: unknown): v is StudentNotificationKind {
  return typeof v === "string" && (STUDENT_NOTIFICATION_KINDS as readonly string[]).includes(v);
}

export function isCleanerNotificationKind(v: unknown): v is CleanerNotificationKind {
  return typeof v === "string" && (CLEANER_NOTIFICATION_KINDS as readonly string[]).includes(v);
}

/** SMC note limit: `cleaning_requests.smc_note` and `cleaning_request_events.reason` are varchar(200). */
export const CLEANING_NOTE_MAX = 200;

export interface TransitionNotifications {
  /** Kind sent to the room's current occupants, or null for none. */
  student: StudentNotificationKind | null;
  /** Kind sent to every active cleaner (shared pool), or null for none. */
  cleaner: CleanerNotificationKind | null;
  /** True when the acting boarder is left out of the student fan-out. */
  excludeActor: boolean;
}

const CREATION_NOTIFICATIONS: TransitionNotifications = {
  student: "booking_created",
  cleaner: "booking_created",
  excludeActor: true,
};

/** Keyed "from>to>actor"; every key is an allowed `TRANSITIONS` triple. */
const NOTIFICATIONS: Readonly<Record<string, TransitionNotifications>> = {
  "booked>active>cleaner": { student: null, cleaner: null, excludeActor: false },
  "booked>cancelled_by_boarder>boarder": {
    student: "roommate_cancelled",
    cleaner: "boarder_cancelled",
    excludeActor: true,
  },
  "booked>denied_by_cleaner>cleaner": { student: "denied", cleaner: null, excludeActor: false },
  "active>pending_approval>cleaner": { student: "marked_done", cleaner: null, excludeActor: false },
  "booked>expired>system": { student: "expired", cleaner: null, excludeActor: false },
  "active>expired>system": { student: "expired", cleaner: null, excludeActor: false },
  "pending_approval>completed>boarder": {
    student: "completed",
    cleaner: "approved",
    excludeActor: true,
  },
  "pending_approval>completed>smc": {
    student: "smc_completed",
    cleaner: "smc_completed",
    excludeActor: false,
  },
  "pending_approval>cancelled_by_smc>smc": {
    student: "smc_cancelled",
    cleaner: null,
    excludeActor: false,
  },
};

/**
 * Who a transition notifies (SPEC §9 Notifications list). `from === null` is
 * creation (booked, by a boarder). A boarder is never notified of their own
 * action (`excludeActor`); cleaner, system and SMC events reach every current
 * occupant. Mark as Active notifies nobody. Returns null for any transition
 * `canTransition` does not allow.
 */
export function notificationsFor(
  from: CleaningStatus | null,
  to: CleaningStatus,
  actor: CleaningActor
): TransitionNotifications | null {
  if (from === null) {
    return to === "booked" && actor === "boarder" ? { ...CREATION_NOTIFICATIONS } : null;
  }
  if (!canTransition(from, to, actor)) return null;
  const key = `${from}>${to}>${actor}`;
  if (!Object.prototype.hasOwnProperty.call(NOTIFICATIONS, key)) return null;
  return { ...NOTIFICATIONS[key] };
}
