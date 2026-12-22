/**
 * Pure pantry rules for v4.0 Pantry Booking.
 *
 * This module MUST NOT contain any import statement (not even `import type`),
 * so client components can import it, like cleaning-rules.ts.
 *
 * No DB and no clock: callers pass every instant in. The lists here are the
 * source of truth; tests/pantry-schema.test.ts keeps the migration CHECKs in
 * lock-step with them. The explainers turn fresh reads (taken after a guarded
 * statement wrote 0 rows) into one error code.
 */

// ─────────────────────────────────────────────────────────────────────────────
// STATUSES, CLOSERS, ACTORS, ACTIONS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_STATUSES = ["active", "ended"] as const;
export type PantryStatus = (typeof PANTRY_STATUSES)[number];

export function isPantryStatus(v: unknown): v is PantryStatus {
  return typeof v === "string" && (PANTRY_STATUSES as readonly string[]).includes(v);
}

/** SQL builders use these, never a literal. */
export const PANTRY_ACTIVE_STATUS: PantryStatus = "active";
export const PANTRY_ENDED_STATUS: PantryStatus = "ended";

export const PANTRY_CLOSERS = ["boarder", "smc", "admin"] as const;
export type PantryCloser = (typeof PANTRY_CLOSERS)[number];

export const PANTRY_STAFF_ACTORS = ["smc", "admin"] as const;
export type PantryStaffActor = (typeof PANTRY_STAFF_ACTORS)[number];

export function isPantryStaffActor(v: unknown): v is PantryStaffActor {
  return typeof v === "string" && (PANTRY_STAFF_ACTORS as readonly string[]).includes(v);
}

export const PANTRY_AVAILABILITY_ACTIONS = ["enabled", "disabled"] as const;
export type PantryAvailabilityAction = (typeof PANTRY_AVAILABILITY_ACTIONS)[number];

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_SETTINGS_ID = 1;
export const PANTRY_REASON_MAX = 200;
export const PANTRY_ONE_ACTIVE_INDEX = "pantry_bookings_one_active_uq";
export const PANTRY_NOTIFICATION_KIND = "pantry_closed";

export const PANTRY_AUDIT_ACTIONS = {
  close: "pantry_booking_closed",
  disable: "pantry_booking_disabled",
  enable: "pantry_booking_enabled",
} as const;

export const PANTRY_AUDIT_TARGETS = {
  booking: "pantry_booking",
  settings: "pantry_settings",
} as const;

const MINUTE_MS = 60_000;
const PG_INT_MAX = 2147483647;

// ─────────────────────────────────────────────────────────────────────────────
// AVAILABILITY
// ─────────────────────────────────────────────────────────────────────────────
export type PantryAvailability = "AVAILABLE" | "OCCUPIED" | "TEMPORARILY_UNAVAILABLE";

export interface PantryAvailabilityInput {
  bookingEnabled: boolean;
  hasActiveBooking: boolean;
}

/** An active booking is OCCUPIED whatever the flag says. */
export function deriveAvailability({
  bookingEnabled,
  hasActiveBooking,
}: PantryAvailabilityInput): PantryAvailability {
  if (hasActiveBooking) return "OCCUPIED";
  if (!bookingEnabled) return "TEMPORARILY_UNAVAILABLE";
  return "AVAILABLE";
}

/** True only when booking is disabled while someone holds the pantry. */
export function disabledWhileOccupied({
  bookingEnabled,
  hasActiveBooking,
}: PantryAvailabilityInput): boolean {
  return !bookingEnabled && hasActiveBooking;
}

// ─────────────────────────────────────────────────────────────────────────────
// DURATION (same thresholds as waitLabel in smc-cleaning.ts)
// ─────────────────────────────────────────────────────────────────────────────
/** "5 min", "1 h", "1 h 5 min", "1 day", "2 days 3 h". Negative gives "0 min". */
export function formatPantryDuration(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new Error("formatPantryDuration: ms must be a finite number");
  }
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
  }
  const days = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const dayPart = `${days} ${days === 1 ? "day" : "days"}`;
  return h === 0 ? dayPart : `${dayPart} ${h} h`;
}

function isValidDate(d: unknown): d is Date {
  return d instanceof Date && !Number.isNaN(d.getTime());
}

export function pantryDurationBetween(start: Date, end: Date): string {
  if (!isValidDate(start) || !isValidDate(end)) {
    throw new Error("pantryDurationBetween: start and end must be valid Dates");
  }
  return formatPantryDuration(end.getTime() - start.getTime());
}

// ─────────────────────────────────────────────────────────────────────────────
// REFERENCE
// ─────────────────────────────────────────────────────────────────────────────
export function pantryRef(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1 || id > PG_INT_MAX) {
    throw new Error("pantryRef: id must be an integer from 1 to 2147483647");
  }
  return `P-${id}`;
}

export function parsePantryRef(v: unknown): number | null {
  if (typeof v !== "string" || !/^P-[1-9]\d{0,9}$/.test(v)) return null;
  const n = Number(v.slice(2));
  return n <= PG_INT_MAX ? n : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLOSURE
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_CLOSURE_METHODS = {
  boarder: "closed_by_boarder",
  smc: "closed_by_smc",
  admin: "closed_by_admin",
} as const;
export type PantryClosureMethod = (typeof PANTRY_CLOSURE_METHODS)[PantryCloser];

const PANTRY_CLOSURE_LABELS: Readonly<Record<PantryCloser, string>> = {
  boarder: "Closed by boarder",
  smc: "Closed by SMC",
  admin: "Closed by admin",
};

function isPantryCloser(v: unknown): v is PantryCloser {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PANTRY_CLOSURE_METHODS, v);
}

export function closureMethodOf(v: unknown): PantryClosureMethod | null {
  return isPantryCloser(v) ? PANTRY_CLOSURE_METHODS[v] : null;
}

export function closureLabel(v: unknown): string | null {
  return isPantryCloser(v) ? PANTRY_CLOSURE_LABELS[v] : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// REASON
// ─────────────────────────────────────────────────────────────────────────────
// C0 controls other than tab, LF and CR, plus DEL. Postgres rejects NUL.
const UNSUPPORTED_REASON_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export type ParsedReason = { ok: true; reason: string | null } | { ok: false; error: string };

/**
 * Trims first, then validates. JS length counts UTF-16 units, never fewer than
 * Postgres varchar characters, so 200 here always fits varchar(200).
 */
export function parseReason(v: unknown, opts: { required: boolean }): ParsedReason {
  const reason = (typeof v === "string" ? v : "").trim();
  if (UNSUPPORTED_REASON_CHARS.test(reason)) {
    return { ok: false, error: "Remove unsupported characters from the reason." };
  }
  if (reason.length > PANTRY_REASON_MAX) {
    return { ok: false, error: "Keep the reason to 200 characters or fewer." };
  }
  if (reason === "") {
    return opts.required ? { ok: false, error: "Enter a reason." } : { ok: true, reason: null };
  }
  return { ok: true, reason };
}

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_ERROR_CODES = [
  "pantry_taken",
  "booking_disabled",
  "occupied",
  "already_holding",
  "inactive_roster",
  "already_ended",
  "not_owner",
  "not_found",
  "already_disabled",
  "already_enabled",
  "inactive_account",
  "settings_missing",
  "state_changed",
] as const;
export type PantryErrorCode = (typeof PANTRY_ERROR_CODES)[number];

export const PANTRY_ERROR_MESSAGES: Readonly<Record<PantryErrorCode, string>> = {
  pantry_taken: "Someone just booked the pantry.",
  booking_disabled: "Pantry booking was just disabled.",
  occupied: "The pantry is currently occupied. Please check again later.",
  already_holding: "You already have an active pantry booking.",
  inactive_roster: "Your roster entry is not active, so you cannot book the pantry.",
  already_ended: "This booking has already ended.",
  not_owner: "You can only end your own booking.",
  not_found: "This booking could not be found.",
  already_disabled: "Booking is already disabled.",
  already_enabled: "Booking is already enabled.",
  inactive_account: "Your account is not active.",
  settings_missing: "Pantry booking is temporarily unavailable.",
  state_changed: "The pantry status just changed. Please refresh and try again.",
};

/** An unknown code gives the state_changed message. */
export function pantryErrorMessage(code: unknown): string {
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(PANTRY_ERROR_MESSAGES, code)) {
    return PANTRY_ERROR_MESSAGES[code as PantryErrorCode];
  }
  return PANTRY_ERROR_MESSAGES.state_changed;
}

// ─────────────────────────────────────────────────────────────────────────────
// REFUSAL EXPLAINERS (fed with fresh reads by the DB layer)
// ─────────────────────────────────────────────────────────────────────────────
export function explainBookRefusal({
  studentId,
  studentActive,
  settings,
  activeStudentId,
}: {
  studentId: number;
  studentActive: boolean;
  settings: { bookingEnabled: boolean } | null;
  activeStudentId: number | null;
}): PantryErrorCode {
  if (!studentActive) return "inactive_roster";
  if (activeStudentId === studentId) return "already_holding";
  if (activeStudentId !== null) return "occupied";
  if (settings === null) return "settings_missing";
  if (!settings.bookingEnabled) return "booking_disabled";
  return "state_changed";
}

export function explainEndRefusal({
  studentId,
  booking,
}: {
  studentId: number;
  booking: { studentId: number; status: string } | null;
}): PantryErrorCode {
  if (booking === null) return "not_found";
  if (booking.studentId !== studentId) return "not_owner";
  if (booking.status === PANTRY_ENDED_STATUS) return "already_ended";
  return "state_changed";
}

export function explainCloseRefusal({
  actorActive,
  booking,
}: {
  actorActive: boolean;
  booking: { status: string } | null;
}): PantryErrorCode {
  if (!actorActive) return "inactive_account";
  if (booking === null) return "not_found";
  if (booking.status === PANTRY_ENDED_STATUS) return "already_ended";
  return "state_changed";
}

export function explainAvailabilityRefusal({
  action,
  actorActive,
  settings,
}: {
  action: "disable" | "enable";
  actorActive: boolean;
  settings: { bookingEnabled: boolean } | null;
}): PantryErrorCode {
  if (!actorActive) return "inactive_account";
  if (settings === null) return "settings_missing";
  if (action === "disable" && !settings.bookingEnabled) return "already_disabled";
  if (action === "enable" && settings.bookingEnabled) return "already_enabled";
  return "state_changed";
}
