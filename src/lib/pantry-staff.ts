/**
 * Pure view model, copy, notices and write flow for the staff pantry pages
 * (`/smc/pantry`, `/admin/pantry`) and their actions (SPEC v4.0 SMC and Admin
 * Rules, States, Concurrency).
 *
 * No DB and no clock: every function takes `now`. Must not import @/db, next/*,
 * ./pantry-db or ./pantry-sql; ./pantry-runner is imported for types only.
 *
 * ADR-v4-02: SMC and Admin see the full active booking (name, roll, block and
 * room). ADR-v4-03: nothing here ends a booking by itself; the overdue flag is
 * display only. The reason text never goes into a URL.
 */
import {
  PANTRY_ERROR_CODES,
  PANTRY_ERROR_MESSAGES,
  PANTRY_REASON_MAX,
  pantryDurationBetween,
  pantryRef,
  parsePantryRef,
  parseReason,
  type PantryAvailability,
  type PantryErrorCode,
} from "./pantry-rules";
import { formatIstTime, istDateOf } from "./cleaning-rules";
import { formatIstDayLabel } from "./cleaning-boarder";
import { parseBookingIdField } from "./pantry-boarder";
import type {
  PantryStatus as PantryHostelStatus,
  PantryStaffActorRef,
  PantryWriteResult,
} from "./pantry-runner";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS, FIELDS, DIALOGS
// ─────────────────────────────────────────────────────────────────────────────
export type PantryStaffRole = "smc" | "admin";

export const PANTRY_STAFF_PATHS = { smc: "/smc/pantry", admin: "/admin/pantry" } as const;

export const PANTRY_STAFF_HISTORY_PATHS = { smc: "/smc/pantry/history", admin: "/admin/pantry/history" } as const;

export const PANTRY_STAFF_FIELDS = { bookingId: "bookingId", reason: "reason" } as const;

export const PANTRY_STAFF_DIALOGS = ["close", "disable", "enable"] as const;
export type PantryStaffDialogKind = (typeof PANTRY_STAFF_DIALOGS)[number];

/** The `?confirm=` value: exactly "close", "disable" or "enable". */
export function parseStaffConfirm(v: unknown): PantryStaffDialogKind | null {
  return typeof v === "string" && (PANTRY_STAFF_DIALOGS as readonly string[]).includes(v)
    ? (v as PantryStaffDialogKind)
    : null;
}

/** (nice-to-have) A booking open this long is flagged. Display only, never auto-ends. */
export const PANTRY_OVERDUE_AFTER_MS = 3 * 60 * 60 * 1000;

/** (nice-to-have) Suggestions for the Disable reason, offered by a native datalist. */
export const PANTRY_REASON_PRESETS = [
  "Maintenance",
  "Cleaning",
  "Manthan culinary team",
  "Equipment issue",
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// COPY (sentence case, no dashes: DESIGN.md)
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_STAFF_COPY = {
  title: "Pantry",
  intro: "Pantry status and the active booking. Close a forgotten booking, or turn booking off for a while.",
  statusTitle: "Pantry status",
  activeTitle: "Active booking",
  noActive: "No active booking.",
  bookingOn: "Enabled",
  bookingOff: "Disabled",
  closeButton: "Close booking",
  closeQuestion: "Close this pantry booking?",
  closeDetail:
    "Do this only when the keys are back at the security desk. The boarder is notified, with your reason if you give one.",
  reasonOptional: "Reason (optional)",
  reasonRequired: "Reason",
  reasonHint: "Up to 200 characters.",
  closeConfirm: "Confirm and close booking",
  disableButton: "Disable booking",
  disableQuestion: "Disable pantry booking?",
  disableDetail:
    "Boarders cannot book until booking is enabled again. An active booking stays open until it is ended or closed.",
  disableConfirm: "Confirm and disable",
  enableButton: "Enable booking",
  enableQuestion: "Enable pantry booking?",
  enableDetail: "Boarders can book again as soon as no booking is active.",
  enableConfirm: "Confirm and enable",
  currentReason: "Current reason",
  goBack: "Go back",
  dismiss: "Dismiss",
  // (nice-to-have)
  overdueTag: "Open over 3 h",
  loadErrorTitle: "Pantry status unavailable",
  loadErrorBody: "Please try again in a moment.",
  tryAgain: "Try again",
  inactiveTitle: "Account not active",
  inactiveSmc: "Ask the hostel office to reactivate your SMC account.",
  inactiveAdmin: "Ask a super admin to reactivate your admin account.",
  updated: "This page refreshes by itself while open.",
  historyLink: "Booking history",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// RESULT CODES AND MESSAGES
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_STAFF_OK_CODES = ["closed", "disabled", "enabled"] as const;
export type PantryStaffOkCode = (typeof PANTRY_STAFF_OK_CODES)[number];

export const PANTRY_STAFF_OK_MESSAGES: Readonly<Record<PantryStaffOkCode, string>> = {
  closed: "Booking closed. The boarder has been notified.",
  disabled: "Pantry booking is now disabled.",
  enabled: "Pantry booking is now enabled.",
};

export const PANTRY_STAFF_REASON_CODES = ["reason_required", "reason_too_long", "reason_invalid"] as const;
export type PantryStaffReasonCode = (typeof PANTRY_STAFF_REASON_CODES)[number];

export type PantryStaffErrorCode = PantryErrorCode | PantryStaffReasonCode | "failed";

export const PANTRY_STAFF_ERROR_CODES: readonly PantryStaffErrorCode[] = [
  ...PANTRY_ERROR_CODES,
  ...PANTRY_STAFF_REASON_CODES,
  "failed",
];

/** The same texts parseReason returns. */
const PANTRY_STAFF_REASON_MESSAGES: Readonly<Record<PantryStaffReasonCode, string>> = {
  reason_required: "Enter a reason.",
  reason_too_long: "Keep the reason to 200 characters or fewer.",
  reason_invalid: "Remove unsupported characters from the reason.",
};

const PANTRY_STAFF_ERROR_MESSAGES: Readonly<Record<PantryStaffErrorCode, string>> = {
  ...PANTRY_ERROR_MESSAGES,
  ...PANTRY_STAFF_REASON_MESSAGES,
  failed: "Something went wrong. Please try again.",
};

function hasOwn(o: object, k: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, k);
}

/** The message for a known error code; anything else gives null (no fallback). */
export function pantryStaffMessage(code: unknown): string | null {
  if (typeof code !== "string" || !hasOwn(PANTRY_STAFF_ERROR_MESSAGES, code)) return null;
  return PANTRY_STAFF_ERROR_MESSAGES[code as PantryStaffErrorCode];
}

// ─────────────────────────────────────────────────────────────────────────────
// HREFS AND NOTICES
// ─────────────────────────────────────────────────────────────────────────────
/** Fixed param order confirm, booking, ok, error; absent ones omitted. An invalid booking id throws. */
export function pantryStaffHref(
  role: PantryStaffRole,
  p: {
    confirm?: PantryStaffDialogKind;
    booking?: number;
    ok?: PantryStaffOkCode;
    error?: PantryStaffErrorCode;
  } = {}
): string {
  const params = new URLSearchParams();
  if (p.confirm !== undefined) params.set("confirm", p.confirm);
  if (p.booking !== undefined) params.set("booking", pantryRef(p.booking));
  if (p.ok !== undefined) params.set("ok", p.ok);
  if (p.error !== undefined) params.set("error", p.error);
  const qs = params.toString();
  const base = PANTRY_STAFF_PATHS[role];
  return qs === "" ? base : `${base}?${qs}`;
}

/** A whitelisted `?error=` wins over a whitelisted `?ok=`; anything else gives null. */
export function parseStaffNotice(
  q: Record<string, string | string[] | undefined>
): { tone: "success" | "error"; text: string } | null {
  const error = pantryStaffMessage(q.error);
  if (error !== null) return { tone: "error", text: error };
  const ok = q.ok;
  if (typeof ok === "string" && hasOwn(PANTRY_STAFF_OK_MESSAGES, ok)) {
    return { tone: "success", text: PANTRY_STAFF_OK_MESSAGES[ok as PantryStaffOkCode] };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// REASON
// ─────────────────────────────────────────────────────────────────────────────
// Same set as parseReason in pantry-rules.ts (C0 controls other than tab, LF
// and CR, plus DEL); tests/pantry-staff.test.ts keeps the messages in step.
const UNSUPPORTED_REASON_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export function staffReasonOf(
  v: unknown,
  opts: { required: boolean }
): { ok: true; reason: string | null } | { ok: false; code: PantryStaffReasonCode } {
  const parsed = parseReason(v, opts);
  if (parsed.ok) return { ok: true, reason: parsed.reason };
  const reason = (typeof v === "string" ? v : "").trim();
  if (UNSUPPORTED_REASON_CHARS.test(reason)) return { ok: false, code: "reason_invalid" };
  if (reason.length > PANTRY_REASON_MAX) return { ok: false, code: "reason_too_long" };
  return { ok: false, code: "reason_required" };
}

/** "smc:21CS001" gives "SMC 21CS001"; another label gives "Admin <label>". */
export function staffActorLabel(updatedBy: string | null): string | null {
  if (updatedBy === null || updatedBy === "") return null;
  if (updatedBy.startsWith("smc:")) return `SMC ${updatedBy.slice(4)}`;
  return `Admin ${updatedBy}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEW
// ─────────────────────────────────────────────────────────────────────────────
export interface PantryStaffActiveView {
  id: number;
  ref: string;
  name: string;
  rollNumber: string;
  blockRoom: string;
  dateLabel: string;
  startTime: string;
  duration: string;
  overdue: boolean;
}

export interface PantryStaffView {
  availability: PantryAvailability;
  availabilityTag: { label: string; className: string };
  bookingEnabled: boolean;
  settingsMissing: boolean;
  disabledReason: string | null;
  changedBy: string | null;
  changedAt: string | null;
  active: PantryStaffActiveView | null;
  canClose: boolean;
  canDisable: boolean;
  canEnable: boolean;
}

const AVAILABILITY_TAGS: Readonly<Record<PantryAvailability, { label: string; className: string }>> = {
  AVAILABLE: { label: "Available", className: "tag tag-lime" },
  OCCUPIED: { label: "Occupied", className: "tag tag-ink" },
  TEMPORARILY_UNAVAILABLE: { label: "Temporarily unavailable", className: "tag tag-error" },
};

function instantLabel(d: Date, now: Date): string {
  return `${formatIstDayLabel(istDateOf(d), istDateOf(now))}, ${formatIstTime(d)}`;
}

export function buildPantryStaffView({ status, now }: { status: PantryHostelStatus; now: Date }): PantryStaffView {
  const settings = status.settings;
  const settingsMissing = status.settingsMissing;
  const bookingEnabled = settings?.bookingEnabled === true;
  const disabledReason = settings !== null && !settings.bookingEnabled ? settings.disabledReason : null;
  const changedBy = settings === null ? null : staffActorLabel(settings.updatedBy);

  let changedInstant: Date | null = null;
  if (settings !== null) {
    if (!settings.bookingEnabled) changedInstant = settings.disabledAt;
    else if (settings.updatedBy !== null) changedInstant = settings.updatedAt;
  }
  const changedAt = changedInstant === null ? null : instantLabel(changedInstant, now);

  const b = status.activeBooking;
  // ADR-v4-02: staff see the full active booking.
  const active: PantryStaffActiveView | null =
    b === null
      ? null
      : {
          id: b.id,
          ref: pantryRef(b.id),
          name: b.nameSnapshot,
          rollNumber: b.rollNumberSnapshot,
          blockRoom: b.blockRoomSnapshot,
          dateLabel: formatIstDayLabel(istDateOf(b.startedAt), istDateOf(now)),
          startTime: formatIstTime(b.startedAt),
          duration: pantryDurationBetween(b.startedAt, now),
          // (nice-to-have) display only; ADR-v4-03: never auto-ends.
          overdue: now.getTime() - b.startedAt.getTime() >= PANTRY_OVERDUE_AFTER_MS,
        };

  return {
    availability: status.availability,
    availabilityTag: { ...AVAILABILITY_TAGS[status.availability] },
    bookingEnabled,
    settingsMissing,
    disabledReason,
    changedBy,
    changedAt,
    active,
    canClose: active !== null,
    canDisable: !settingsMissing && bookingEnabled,
    canEnable: !settingsMissing && !bookingEnabled,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// DIALOGS
// ─────────────────────────────────────────────────────────────────────────────
export type PantryStaffDialog =
  | { kind: "close"; booking: PantryStaffActiveView }
  | { kind: "disable" }
  | { kind: "enable"; reason: string | null };

/**
 * Which dialog may open for the current state. A close dialog opens only for
 * the exact booking that was tapped, so a stale tab or a 20 s refresh can never
 * offer to close a newer booking.
 */
export function staffDialogOf({
  view,
  confirm,
  bookingRef,
}: {
  view: PantryStaffView;
  confirm: PantryStaffDialogKind | null;
  bookingRef: unknown;
}): { dialog: PantryStaffDialog | null; stale: PantryErrorCode | null } {
  if (confirm === null) return { dialog: null, stale: null };
  if (confirm === "close") {
    if (view.active !== null && parsePantryRef(bookingRef) === view.active.id) {
      return { dialog: { kind: "close", booking: view.active }, stale: null };
    }
    return { dialog: null, stale: "already_ended" };
  }
  if (confirm === "disable") {
    if (view.canDisable) return { dialog: { kind: "disable" }, stale: null };
    return { dialog: null, stale: view.settingsMissing ? "settings_missing" : "already_disabled" };
  }
  if (view.canEnable) return { dialog: { kind: "enable", reason: view.disabledReason }, stale: null };
  return { dialog: null, stale: view.settingsMissing ? "settings_missing" : "already_enabled" };
}

// ─────────────────────────────────────────────────────────────────────────────
// WRITE FLOW (after the guard)
// ─────────────────────────────────────────────────────────────────────────────
export interface PantryStaffRunners {
  closePantryBooking(a: {
    actor: PantryStaffActorRef;
    bookingId: number;
    reason: string | null;
    now: Date;
  }): Promise<PantryWriteResult>;
  disablePantryBooking(a: { actor: PantryStaffActorRef; reason: string; now: Date }): Promise<PantryWriteResult>;
  enablePantryBooking(a: { actor: PantryStaffActorRef; now: Date }): Promise<PantryWriteResult>;
}

const OK_OF: Readonly<Record<PantryStaffDialogKind, PantryStaffOkCode>> = {
  close: "closed",
  disable: "disabled",
  enable: "enabled",
};

/**
 * Close / Disable / Enable after the guard: parse the form, validate the
 * reason, call ONE runner, return the redirect href. The actor comes only from
 * the caller (the verified session); the role is `actor.type`, so the href and
 * the actor always agree. Reads no form field other than bookingId and reason.
 */
export async function runStaffPantryWrite(
  {
    actor,
    kind,
    form,
    now,
  }: {
    actor: PantryStaffActorRef;
    kind: PantryStaffDialogKind;
    form: { get(name: string): unknown };
    now: Date;
  },
  runners: PantryStaffRunners
): Promise<string> {
  const role: PantryStaffRole = actor.type;
  let call: () => Promise<PantryWriteResult>;

  if (kind === "close") {
    const bookingId = parseBookingIdField(form.get(PANTRY_STAFF_FIELDS.bookingId));
    if (bookingId === null) return pantryStaffHref(role, { error: "not_found" });
    const r = staffReasonOf(form.get(PANTRY_STAFF_FIELDS.reason), { required: false });
    if (!r.ok) return pantryStaffHref(role, { confirm: "close", booking: bookingId, error: r.code });
    const reason = r.reason;
    call = () => runners.closePantryBooking({ actor, bookingId, reason, now });
  } else if (kind === "disable") {
    const r = staffReasonOf(form.get(PANTRY_STAFF_FIELDS.reason), { required: true });
    if (!r.ok) return pantryStaffHref(role, { confirm: "disable", error: r.code });
    const reason = r.reason ?? "";
    call = () => runners.disablePantryBooking({ actor, reason, now });
  } else {
    call = () => runners.enablePantryBooking({ actor, now });
  }

  let result: PantryWriteResult;
  try {
    result = await call();
  } catch (err) {
    console.error(`[pantry] staff ${kind} failed:`, err);
    return pantryStaffHref(role, { error: "failed" });
  }
  if (result.ok) return pantryStaffHref(role, { ok: OK_OF[kind] });
  return pantryStaffHref(role, { error: result.code });
}
