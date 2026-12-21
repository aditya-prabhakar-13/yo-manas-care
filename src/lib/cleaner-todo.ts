/**
 * Pure decisions for the cleaner portal: /cleaner (To-do) and /cleaner/slots
 * (REQ-47, REQ-48, REQ-49, NFR-11, NFR-12).
 *
 * Paths and form fields, the day switcher, which actions each request offers,
 * the deny-reason parser, per-occupant call targets, slot availability rows,
 * whitelisted result notices and refusal explanations after a 0-row
 * conditional update. Status decisions are DERIVED from `canTransition` so
 * they cannot drift from the state machine.
 *
 * Privacy: cleaners never see roll numbers. No input type here carries one and
 * no URL built here carries a phone, a name or a room.
 *
 * Must not import the database client, Next.js modules or any action module
 * so it stays testable without a database.
 */
import { z } from "zod";
import {
  canTransition,
  generateSlots,
  horizonDates,
  isIstDateString,
  istDateOf,
  type CleaningDisplayStatus,
  type CleaningSchedule,
} from "./cleaning-rules";
import { formatIstDayLabel, formatSlotRange, parseRequestId } from "./cleaning-boarder";
import { telHref } from "./canteen-desk";
import { DENY_REASON_MAX } from "./cleaning-sql";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS & FIELDS
// ─────────────────────────────────────────────────────────────────────────────
export const CLEANER_PATHS = {
  todo: "/cleaner",
  slots: "/cleaner/slots",
  notifications: "/cleaner/notifications",
} as const;
export type CleanerPathKey = keyof typeof CLEANER_PATHS;

export const CLEANER_NAV_LINKS = [
  { href: "/cleaner", label: "To-do" },
  { href: "/cleaner/slots", label: "Slots" },
  { href: "/cleaner/notifications", label: "Notifications", bell: true },
] as const;

export const CLEANER_FIELDS = {
  requestId: "requestId",
  date: "d",
  reason: "reason",
  alsoClose: "alsoClose",
  slot: "slot",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// NOTICES (whitelisted codes only; never echo request text)
// ─────────────────────────────────────────────────────────────────────────────
export const CLEANER_OK_CODES = [
  "activated",
  "done",
  "denied",
  "denied_closed",
  "denied_not_closed",
  "disabled",
  "enabled",
] as const;
export type CleanerOkCode = (typeof CLEANER_OK_CODES)[number];

export const CLEANER_ERROR_CODES = [
  "invalid",
  "stale",
  "not_today",
  "day_over",
  "slot_booked",
  "slot_past",
  "slot_closed",
  "slot_open",
  "failed",
] as const;
export type CleanerErrorCode = (typeof CLEANER_ERROR_CODES)[number];

export const CLEANER_OK_MESSAGES: Record<CleanerOkCode, string> = {
  activated: "Marked Active. Tap Mark as done when the room is clean.",
  done: "Marked as done. The room will be asked to approve it.",
  denied: "Booking cancelled. The slot is open for other rooms.",
  denied_closed: "Booking cancelled and the slot is closed.",
  denied_not_closed: "Booking cancelled. The slot could not be closed.",
  disabled: "Slot closed for new bookings.",
  enabled: "Slot open for bookings again.",
};

export const CLEANER_ERROR_MESSAGES: Record<CleanerErrorCode, string> = {
  invalid: "That request was not valid. Please try again.",
  stale: "This booking has changed. The list shows its current status.",
  not_today: "Only today's bookings can be marked Active.",
  day_over: "The cleaning day has ended for this booking.",
  slot_booked: "This slot has a booking. Cancel the booking on the To-do list first.",
  slot_past: "That slot has already started.",
  slot_closed: "That slot is already closed.",
  slot_open: "That slot is already open.",
  failed: "Could not complete that. Please try again.",
};

function isOkCode(v: unknown): v is CleanerOkCode {
  return typeof v === "string" && (CLEANER_OK_CODES as readonly string[]).includes(v);
}

function isErrorCode(v: unknown): v is CleanerErrorCode {
  return typeof v === "string" && (CLEANER_ERROR_CODES as readonly string[]).includes(v);
}

type Query = Record<string, string | string[] | undefined>;

/** A known `ok` code wins over `error`; unknown codes and arrays give null. */
export function parseCleanerNotice(
  sp: Query
): { tone: "success" | "error"; text: string } | null {
  const ok = sp.ok;
  if (isOkCode(ok)) return { tone: "success", text: CLEANER_OK_MESSAGES[ok] };
  const error = sp.error;
  if (isErrorCode(error)) return { tone: "error", text: CLEANER_ERROR_MESSAGES[error] };
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// HREFS & DAY SWITCHER
// ─────────────────────────────────────────────────────────────────────────────
/** Fixed param order d, open, deny, ok, error; absent ones omitted; no fragment. */
export function cleanerHref(
  path: CleanerPathKey,
  p: {
    date?: string;
    open?: number;
    deny?: number;
    ok?: CleanerOkCode;
    error?: CleanerErrorCode;
  }
): string {
  const params = new URLSearchParams();
  if (p.date !== undefined) params.set("d", p.date);
  if (p.open !== undefined) params.set("open", String(p.open));
  if (p.deny !== undefined) params.set("deny", String(p.deny));
  if (p.ok !== undefined) params.set("ok", p.ok);
  if (p.error !== undefined) params.set("error", p.error);
  const qs = params.toString();
  return qs === "" ? CLEANER_PATHS[path] : `${CLEANER_PATHS[path]}?${qs}`;
}

/** A strict "YYYY-MM-DD" IST date inside the horizon of `now` under `s`. */
export function cleanerDateSchema(now: Date, s: CleaningSchedule) {
  return z
    .string()
    .refine(isIstDateString)
    .refine((v) => horizonDates(now, s).includes(v));
}

/** A strict IST date inside the horizon, else today (IST). */
export function parseCleanerDate(v: unknown, now: Date, s: CleaningSchedule): string {
  const result = cleanerDateSchema(now, s).safeParse(v);
  return result.success ? result.data : istDateOf(now);
}

export function dayTabs(
  now: Date,
  s: CleaningSchedule,
  selected: string,
  path: CleanerPathKey
): Array<{ date: string; label: string; href: string; current: boolean }> {
  const today = istDateOf(now);
  return horizonDates(now, s).map((date) => ({
    date,
    label: formatIstDayLabel(date, today),
    href: cleanerHref(path, { date }),
    current: date === selected,
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// FORM PARSING
// ─────────────────────────────────────────────────────────────────────────────
export function parseOpenId(v: unknown): number | null {
  return typeof v === "string" ? parseRequestId(v) : null;
}

const DenyReasonSchema = z
  .string()
  .transform((s) => s.replace(/\s+/g, " ").trim())
  .refine((s) => s.length <= DENY_REASON_MAX);

/** Optional reason: whitespace collapsed and trimmed; empty is null; too long fails. */
export function parseDenyReason(
  v: unknown
): { ok: true; reason: string | null } | { ok: false } {
  if (typeof v !== "string") return { ok: true, reason: null };
  const result = DenyReasonSchema.safeParse(v);
  if (!result.success) return { ok: false };
  return { ok: true, reason: result.data === "" ? null : result.data };
}

/** "Also close this slot" is on only for the exact value "1". */
export const AlsoCloseSchema = z.literal("1");

export function parseAlsoClose(v: unknown): boolean {
  return AlsoCloseSchema.safeParse(v).success;
}

// ─────────────────────────────────────────────────────────────────────────────
// ACTIONS PER REQUEST
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Booked offers Cancel booking, and Active only on the slot's own IST day.
 * Active offers Mark as done. Nothing at or after the day end, nothing in any
 * later state.
 */
export function cleanerActionsFor({
  status,
  slotStart,
  expiresAt,
  now,
}: {
  status: string;
  slotStart: Date;
  expiresAt: Date;
  now: Date;
}): { activate: boolean; deny: boolean; done: boolean } {
  if (now.getTime() >= expiresAt.getTime()) {
    return { activate: false, deny: false, done: false };
  }
  return {
    activate:
      canTransition(status, "active", "cleaner") && istDateOf(slotStart) === istDateOf(now),
    deny: canTransition(status, "denied_by_cleaner", "cleaner"),
    done: canTransition(status, "pending_approval", "cleaner"),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CALL TARGETS (names and phones only, never roll numbers)
// ─────────────────────────────────────────────────────────────────────────────
export function callTargets(
  occupants: Array<{ id: number; name: string; phone: string | null }>,
  booking: { bookedByStudentId: number; phone: string | null }
): Array<{ name: string; label: string; tel: string | null }> {
  return occupants.map((o) => {
    const phone = o.id === booking.bookedByStudentId ? (booking.phone ?? o.phone) : o.phone;
    return {
      name: o.name,
      label: `Call ${o.name}`,
      tel: phone === null ? null : telHref(phone),
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// DISPLAY
// ─────────────────────────────────────────────────────────────────────────────
const TAG: Partial<Record<CleaningDisplayStatus, string>> = {
  Booked: "tag tag-pink",
  Delayed: "tag tag-error",
  Active: "tag tag-ink",
  "Awaiting approval": "tag tag-lime",
};

/** Mirrors the boarder RoomStatus tag classes. */
export function statusTagClass(display: CleaningDisplayStatus): string {
  return TAG[display] ?? "tag";
}

export function itemDetail({
  status,
  denyReason,
  assignedName,
  doneByName,
}: {
  status: string;
  denyReason: string | null;
  assignedName: string | null;
  doneByName: string | null;
}): string | null {
  switch (status) {
    case "active":
      return assignedName !== null ? `Started by ${assignedName}.` : "Started by a cleaner.";
    case "pending_approval":
      return doneByName !== null
        ? `Marked done by ${doneByName}. Waiting for the room to approve.`
        : "Marked done. Waiting for the room to approve.";
    case "denied_by_cleaner":
      return denyReason !== null
        ? `Cancelled by a cleaner. Reason: ${denyReason}`
        : "Cancelled by a cleaner.";
    case "cancelled_by_boarder":
      return "Cancelled by the room.";
    case "expired":
      return "Not finished before the day ended.";
    case "completed":
      return "Approved.";
    case "cancelled_by_smc":
      return "Cancelled by SMC.";
    default:
      return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOT AVAILABILITY ROWS
// ─────────────────────────────────────────────────────────────────────────────
export type SlotRowState = "open" | "booked" | "disabled" | "past";

export interface SlotRow {
  iso: string;
  label: string;
  state: SlotRowState;
  roomKey?: string;
  requestId?: number;
  disabledBy?: string;
  action: "disable" | "enable" | null;
}

/**
 * One row per generated slot of `date` ([] on a non-working day). `held` and
 * `disabled` are keyed by the slot start in epoch milliseconds.
 */
export function slotRows({
  date,
  schedule,
  now,
  held,
  disabled,
}: {
  date: string;
  schedule: CleaningSchedule;
  now: Date;
  held: Map<number, { requestId: number; roomKey: string; status: string }>;
  disabled: Map<number, { byName: string }>;
}): SlotRow[] {
  return generateSlots(date, schedule).map(({ start }) => {
    const key = start.getTime();
    const started = key <= now.getTime();
    const h = held.get(key);
    const d = disabled.get(key);
    const row: SlotRow = {
      iso: start.toISOString(),
      label: formatSlotRange(start),
      state: h ? "booked" : d ? "disabled" : started ? "past" : "open",
      action: null,
    };
    if (h) {
      row.roomKey = h.roomKey;
      row.requestId = h.requestId;
    } else if (d) {
      row.disabledBy = d.byName;
    }
    if (!started) {
      if (row.state === "open") row.action = "disable";
      else if (row.state === "disabled") row.action = "enable";
    }
    return row;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// REFUSAL EXPLANATIONS (after a 0-row conditional update)
// ─────────────────────────────────────────────────────────────────────────────
export function explainCleanerRefusal(
  action: "activate" | "done" | "deny",
  snap: { status: string; slotStart: Date; expiresAt: Date } | null,
  now: Date
): CleanerErrorCode {
  if (snap === null) return "invalid";
  if (now.getTime() >= snap.expiresAt.getTime()) return "day_over";
  if (
    action === "activate" &&
    snap.status === "booked" &&
    istDateOf(snap.slotStart) !== istDateOf(now)
  ) {
    return "not_today";
  }
  return "stale";
}

export function explainSlotRefusal(
  action: "disable" | "enable",
  snap: { held: boolean; disabled: boolean },
  slotStart: Date,
  now: Date
): CleanerErrorCode {
  if (slotStart.getTime() <= now.getTime()) return "slot_past";
  if (action === "disable") {
    if (snap.held) return "slot_booked";
    if (snap.disabled) return "slot_closed";
    return "failed";
  }
  return snap.disabled ? "failed" : "slot_open";
}
