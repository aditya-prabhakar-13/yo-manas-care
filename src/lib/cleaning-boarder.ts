/**
 * Pure decisions for the boarder `/cleaning` page and its two actions
 * (REQ-44, REQ-45, REQ-46, NFR-11).
 *
 * Must not import @/db, next/* or any action module so it stays testable and
 * the page and actions stay thin. Dates are "YYYY-MM-DD" IST calendar strings;
 * instants are UTC `Date`s (see cleaning-rules.ts).
 */
import { z } from "zod";
import {
  SLOT_MINUTES,
  addDaysIST,
  canTransition,
  formatIstTime,
  generateSlots,
  horizonDates,
  isBookableSlot,
  isEligibleOn,
  isGeneratedSlot,
  istDateOf,
  istInstant,
  istWeekday,
  SLOT_PARAM_RE,
  type CleaningSchedule,
} from "./cleaning-rules";
import {
  PHONE_INVALID_MESSAGE,
  isValidIndianMobile,
  normalizeIndianMobile,
} from "./canteen-orders-shared";
import type { BookingConflict } from "./cleaning-sql";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS & FIELDS
// ─────────────────────────────────────────────────────────────────────────────
export const CLEANING_PATH = "/cleaning";

/** Form-field names shared by the booking and cancel forms and the actions. */
export const CLEANING_FIELDS = {
  slot: "slot",
  phoneChoice: "phoneChoice",
  phone: "phone",
  requestId: "requestId",
} as const;

export const PHONE_CHOICE = { saved: "saved", other: "other" } as const;

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS
// ─────────────────────────────────────────────────────────────────────────────
export const CLEANING_ERROR_CODES = [
  "account_inactive",
  "slot_invalid",
  "slot_past",
  "slot_unavailable",
  "slot_taken",
  "room_has_booking",
  "not_eligible",
  "phone_missing",
  "phone_invalid",
  "cancel_failed",
  "approve_failed",
  "failed",
] as const;
export type CleaningErrorCode = (typeof CLEANING_ERROR_CODES)[number];

export const CLEANING_ERROR_MESSAGES: Record<CleaningErrorCode, string> = {
  account_inactive: "Your account is not active. Please contact the hostel office.",
  slot_invalid: "Choose one of the listed slots.",
  slot_past: "That slot has already started. Choose a later slot.",
  slot_unavailable: "That slot is no longer available. Choose another slot.",
  slot_taken: "That slot was just booked by another room. Choose another slot.",
  room_has_booking: "Your room already has a booking.",
  not_eligible: "Your room cannot book that date yet.",
  phone_missing: "Enter your mobile number.",
  phone_invalid: PHONE_INVALID_MESSAGE,
  cancel_failed: "This booking can no longer be cancelled.",
  approve_failed: "This cleaning can no longer be approved. The page shows its current status.",
  failed: "Could not complete that. Please try again.",
};

/** The message for a known code in a query value; anything else gives null. */
export function cleaningErrorMessage(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(CLEANING_ERROR_MESSAGES, v)) return null;
  return CLEANING_ERROR_MESSAGES[v as CleaningErrorCode];
}

/** Redirect target after an action. Never carries a phone number. */
export function cleaningRedirect(
  r:
    | { error: CleaningErrorCode; slot?: Date }
    | { booked: true }
    | { cancelled: true }
    | { approved: true }
): string {
  if ("booked" in r) return `${CLEANING_PATH}?booked=1`;
  if ("cancelled" in r) return `${CLEANING_PATH}?cancelled=1`;
  if ("approved" in r) return `${CLEANING_PATH}?approved=1`;
  const params = new URLSearchParams({ error: r.error });
  if (r.slot !== undefined && Number.isFinite(r.slot.getTime())) {
    params.set("slot", r.slot.toISOString());
  }
  return `${CLEANING_PATH}?${params.toString()}`;
}

export function conflictToError(c: BookingConflict): CleaningErrorCode {
  return c;
}

/**
 * Outcome of an approval that changed no row, from the request's fresh status
 * (null when it is not the boarder's current room). Already "completed" means
 * a roommate or SMC finished it first, so "approved" is still true.
 */
export function explainApproval(status: string | null): "approved" | "approve_failed" {
  return status === "completed" ? "approved" : "approve_failed";
}

// ─────────────────────────────────────────────────────────────────────────────
// REQUEST ID
// ─────────────────────────────────────────────────────────────────────────────
const MAX_INT4 = 2147483647;

/** Digits only, 1 to 10 characters, within the positive int4 range. */
export const RequestIdSchema = z
  .string()
  .regex(/^\d{1,10}$/)
  .transform(Number)
  .refine((id) => id >= 1 && id <= MAX_INT4);

export function parseRequestId(v: unknown): number | null {
  const result = RequestIdSchema.safeParse(v);
  return result.success ? result.data : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// HORIZON & SLOT CHOICE
// ─────────────────────────────────────────────────────────────────────────────
/** 00:00 IST today to 00:00 IST of the day after the horizon (exclusive). */
export function horizonWindow(now: Date, s: CleaningSchedule): { from: Date; to: Date } {
  const today = istDateOf(now);
  return {
    from: istInstant(today, 0),
    to: istInstant(addDaysIST(today, s.horizonDays + 1), 0),
  };
}

export function validateSlotChoice(
  slotStart: Date,
  now: Date,
  s: CleaningSchedule
): CleaningErrorCode | null {
  if (!isGeneratedSlot(slotStart, s)) return "slot_invalid";
  const { from, to } = horizonWindow(now, s);
  const t = slotStart.getTime();
  if (t < from.getTime() || t >= to.getTime()) return "slot_invalid";
  if (t <= now.getTime()) return "slot_past";
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING FORM
// ─────────────────────────────────────────────────────────────────────────────
/** The booking phone field must be present and non-blank ("phone_missing" otherwise). */
export const PhoneFieldSchema = z.string().trim().min(1);

/** A booking phone: normalised to 10 digits, then a valid Indian mobile ("phone_invalid" otherwise). */
export const BookingPhoneSchema = z
  .string()
  .transform(normalizeIndianMobile)
  .refine(isValidIndianMobile);

/** Strict canonical ISO slot start ("…T05:30:00.000Z") that round-trips through Date. */
export const SlotParamSchema = z
  .string()
  .regex(SLOT_PARAM_RE)
  .refine((v) => {
    const d = new Date(v);
    return Number.isFinite(d.getTime()) && d.toISOString() === v;
  })
  .transform((v) => new Date(v));

/**
 * The zod slot parser for mutations (NFR-11): equivalent to parseSlotParam in
 * cleaning-rules.ts, which stays import-free for the /cleaning GET page.
 */
export function parseSlotField(v: unknown): Date | null {
  const result = SlotParamSchema.safeParse(v);
  return result.success ? result.data : null;
}

export type BookingFormResult =
  | { ok: true; slotStart: Date; phone: string; phoneIsNew: boolean }
  | { ok: false; error: CleaningErrorCode };

/**
 * `savedPhone` is the server's fresh `students.phone`. The client never
 * supplies it: choosing the saved number only means "use what the server has".
 */
export function parseBookingForm(
  form: { get(name: string): unknown },
  savedPhone: string | null
): BookingFormResult {
  const slotStart = parseSlotField(form.get(CLEANING_FIELDS.slot));
  if (slotStart === null) return { ok: false, error: "slot_invalid" };

  let phone: string;
  if (savedPhone !== null && form.get(CLEANING_FIELDS.phoneChoice) !== PHONE_CHOICE.other) {
    phone = savedPhone;
  } else {
    const field = PhoneFieldSchema.safeParse(form.get(CLEANING_FIELDS.phone));
    if (!field.success) return { ok: false, error: "phone_missing" };
    const valid = BookingPhoneSchema.safeParse(field.data);
    if (!valid.success) return { ok: false, error: "phone_invalid" };
    phone = valid.data;
  }
  return { ok: true, slotStart, phone, phoneIsNew: phone !== savedPhone };
}

// ─────────────────────────────────────────────────────────────────────────────
// LABELS
// ─────────────────────────────────────────────────────────────────────────────
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "2027-01-02" gives "2 Jan". */
export function formatIstDayMonth(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** "Today, Sun 20 Dec", "Tomorrow, Mon 21 Dec", else "Tue 22 Dec". */
export function formatIstDayLabel(date: string, today: string): string {
  const base = `${WEEKDAYS[istWeekday(date)]} ${formatIstDayMonth(date)}`;
  if (date === today) return `Today, ${base}`;
  if (date === addDaysIST(today, 1)) return `Tomorrow, ${base}`;
  return base;
}

/** "11:00 AM to 11:20 AM". */
export function formatSlotRange(start: Date): string {
  const end = new Date(start.getTime() + SLOT_MINUTES * 60_000);
  return `${formatIstTime(start)} to ${formatIstTime(end)}`;
}

/** "9876543210" gives "98765 43210". */
export function formatPhone(phone: string): string {
  return /^\d{10}$/.test(phone) ? `${phone.slice(0, 5)} ${phone.slice(5)}` : phone;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKABLE DAYS & ELIGIBILITY
// ─────────────────────────────────────────────────────────────────────────────
export interface BookableDay {
  date: string;
  label: string;
  slots: Array<{ iso: string; label: string }>;
}

export function bookableDays({
  now,
  schedule,
  disabled,
  held,
  eligible,
}: {
  now: Date;
  schedule: CleaningSchedule;
  disabled: ReadonlySet<number>;
  held: ReadonlySet<number>;
  eligible: string | null;
}): BookableDay[] {
  const today = istDateOf(now);
  const out: BookableDay[] = [];
  for (const date of horizonDates(now, schedule)) {
    if (!isEligibleOn(date, eligible)) continue;
    const slots = generateSlots(date, schedule)
      .filter(({ start }) => isBookableSlot({ start, now, schedule, disabled, held }))
      .map(({ start }) => ({ iso: start.toISOString(), label: formatIstTime(start) }));
    if (slots.length > 0) out.push({ date, label: formatIstDayLabel(date, today), slots });
  }
  return out;
}

export function eligibilityView(
  eligible: string | null,
  today: string,
  hasOpenRequest = false
): { eligibleNow: boolean; text: string } {
  // A booked, active or awaiting-approval request blocks new bookings until it resolves.
  if (hasOpenRequest) return { eligibleNow: false, text: "In progress" };
  if (eligible === null || eligible <= today) return { eligibleNow: true, text: "Eligible now" };
  return { eligibleNow: false, text: `Eligible from ${formatIstDayMonth(eligible)}` };
}

// ─────────────────────────────────────────────────────────────────────────────
// CANCEL & REFUSAL
// ─────────────────────────────────────────────────────────────────────────────
export function canBoarderCancel(status: string, slotStart: Date, now: Date): boolean {
  return (
    canTransition(status, "cancelled_by_boarder", "boarder") &&
    now.getTime() < slotStart.getTime()
  );
}

/** Why a guarded booking insert returned zero rows; first match wins. */
export function explainBookingRefusal(snap: {
  studentActive: boolean;
  now: Date;
  slotStart: Date;
  horizonEnd: Date;
  slotDisabled: boolean;
  slotHeld: boolean;
  roomHasOpenRequest: boolean;
  eligible: string | null;
}): CleaningErrorCode {
  if (!snap.studentActive) return "account_inactive";
  if (snap.slotStart.getTime() <= snap.now.getTime()) return "slot_past";
  if (snap.slotStart.getTime() >= snap.horizonEnd.getTime()) return "slot_invalid";
  if (snap.roomHasOpenRequest) return "room_has_booking";
  if (!isEligibleOn(istDateOf(snap.slotStart), snap.eligible)) return "not_eligible";
  if (snap.slotDisabled) return "slot_unavailable";
  if (snap.slotHeld) return "slot_taken";
  return "slot_unavailable";
}

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY
// ─────────────────────────────────────────────────────────────────────────────
export function historyDetail(status: string, denyReason: string | null): string | null {
  switch (status) {
    case "denied_by_cleaner":
      return denyReason !== null
        ? `Declined by the cleaner. Reason: ${denyReason}`
        : "Declined by the cleaner";
    case "cancelled_by_boarder":
      return "Cancelled by your room";
    case "cancelled_by_smc":
      return "Cancelled by SMC";
    case "expired":
      return "Not cleaned before the day ended";
    default:
      return null;
  }
}
