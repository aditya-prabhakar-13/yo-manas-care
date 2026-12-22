/**
 * Pure view model for the boarder `/pantry` page, its home tile and its two
 * actions (SPEC v4.0 States, Boarder Rules).
 *
 * No DB and no clock: every function takes `now`. Must not import @/db, next/*,
 * ./pantry-db or ./pantry-sql; ./pantry-runner is imported for types only.
 *
 * ADR-v4-02: a boarder never sees who holds the pantry. The "occupied" state is
 * built field by field from the start time only; the active booking is never
 * spread into it.
 */
import {
  PANTRY_ENDED_STATUS,
  PANTRY_ERROR_MESSAGES,
  closureLabel,
  pantryDurationBetween,
  pantryRef,
  type PantryErrorCode,
} from "./pantry-rules";
import { formatIstTime, istDateOf } from "./cleaning-rules";
import { formatIstDayLabel } from "./cleaning-boarder";
import type { PantryStatus as PantryHostelStatus, PantryWriteResult } from "./pantry-runner";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS, FIELDS, LIMITS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_PATH = "/pantry";

export const PANTRY_FIELDS = { bookingId: "bookingId" } as const;

export const PANTRY_HISTORY_LIMIT = 20;

/** Closure notices: at most this many, read ones only from the last 7 days. */
export const PANTRY_NOTICE_LIMIT = 5;
export const PANTRY_NOTICE_WINDOW_DAYS = 7;

const PG_INT_MAX = 2147483647;

// ─────────────────────────────────────────────────────────────────────────────
// COPY (sentence case, no dashes: DESIGN.md)
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_COPY = {
  title: "Pantry booking",
  keyInstructions:
    "Book the pantry and show your booking confirmation at the security desk to collect the keys. Enter your details in the physical register. Return the keys and close your booking after use.",
  occupied: PANTRY_ERROR_MESSAGES.occupied,
  activeTitle: "Active pantry booking",
  bookButton: "Book pantry",
  bookQuestion: "Book the pantry now?",
  bookDetail: "Your booking starts now. Show this confirmation at the security desk to collect the keys.",
  bookConfirm: "Confirm booking",
  endButton: "End booking",
  endQuestion: "Have you returned the pantry keys to the security desk?",
  endConfirm: "Confirm and end booking",
  goBack: "Go back",
  bookedTitle: "Pantry booked",
  bookedBody: "Show this confirmation at the security desk to collect the keys.",
  endedTitle: "Booking ended",
  endedNote: "This booking is no longer active. Do not show it at the security desk.",
  unavailableTitle: "Temporarily unavailable",
  historyTitle: "Your bookings",
  historyEmpty: "No pantry bookings yet.",
  loadErrorTitle: "Pantry status unavailable",
  loadErrorBody: "Please try again in a moment.",
  tryAgain: "Try again",
  failed: "Something went wrong. Please try again.",
  inactiveTitle: "Account not active",
  inactiveBody: "Please contact the hostel office.",
  noticesTitle: "Pantry updates",
  noticeNew: "New",
  reasonPrefix: "Reason:",
  historyLimitNote: "Showing your 20 most recent bookings.",
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS AND REDIRECTS
// ─────────────────────────────────────────────────────────────────────────────
export type PantryPageErrorCode = PantryErrorCode | "failed";

/**
 * The message for a known code in a query value; anything else gives null.
 * Unlike pantryErrorMessage, an unknown code is not mapped to state_changed.
 */
export function pantryPageError(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (v === "failed") return PANTRY_COPY.failed;
  if (!Object.prototype.hasOwnProperty.call(PANTRY_ERROR_MESSAGES, v)) return null;
  return PANTRY_ERROR_MESSAGES[v as PantryErrorCode];
}

/** Redirect target after an action. An invalid ended id throws (pantryRef). */
export function pantryRedirect(
  r: { error: PantryPageErrorCode } | { booked: true } | { ended: number }
): string {
  if ("booked" in r) return `${PANTRY_PATH}?booked=1`;
  if ("ended" in r) return `${PANTRY_PATH}?ended=${pantryRef(r.ended)}`;
  const params = new URLSearchParams({ error: r.error });
  return `${PANTRY_PATH}?${params.toString()}`;
}

/** Where an action goes after its runner. null means the runner threw. */
export function writeResultRedirect(action: "book" | "end", result: PantryWriteResult | null): string {
  if (result === null) return pantryRedirect({ error: "failed" });
  if (!result.ok) return pantryRedirect({ error: result.code });
  if (action === "book") return pantryRedirect({ booked: true });
  return pantryRedirect({ ended: result.id });
}

// ─────────────────────────────────────────────────────────────────────────────
// PARSERS
// ─────────────────────────────────────────────────────────────────────────────
/** A positive Postgres integer id written as plain digits; anything else gives null. */
export function parseBookingIdField(v: unknown): number | null {
  if (typeof v !== "string" || !/^[1-9]\d{0,9}$/.test(v)) return null;
  const n = Number(v);
  return n <= PG_INT_MAX ? n : null;
}

/** The `?confirm=` value: exactly "book" or "end". */
export function pantryConfirmOf(v: unknown): "book" | "end" | null {
  return v === "book" || v === "end" ? v : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEW
// ─────────────────────────────────────────────────────────────────────────────
/** One of the session student's own bookings, as pantry-boarder-db.ts returns it. */
export interface OwnPantryBooking {
  id: number;
  status: string;
  startedAt: Date;
  endedAt: Date | null;
  closedByType: string | null;
  closeReason: string | null;
}

export type PantryBoarderState =
  | { kind: "available" }
  | {
      kind: "own";
      booking: {
        id: number;
        ref: string;
        name: string;
        rollNumber: string;
        blockRoom: string;
        dateLabel: string;
        startTime: string;
        duration: string;
      };
    }
  | { kind: "occupied"; dateLabel: string; startTime: string; duration: string }
  | { kind: "unavailable"; reason: string };

export interface PantryBoarderView {
  state: PantryBoarderState;
  disabledNote: string | null;
  canBook: boolean;
}

function dateLabelOf(startedAt: Date, now: Date): string {
  return formatIstDayLabel(istDateOf(startedAt), istDateOf(now));
}

function stateOf(status: PantryHostelStatus, studentId: number, now: Date): PantryBoarderState {
  const b = status.activeBooking;
  if (b !== null) {
    const dateLabel = dateLabelOf(b.startedAt, now);
    const startTime = formatIstTime(b.startedAt);
    const duration = pantryDurationBetween(b.startedAt, now);
    if (b.studentId === studentId) {
      return {
        kind: "own",
        booking: {
          id: b.id,
          ref: pantryRef(b.id),
          name: b.nameSnapshot,
          rollNumber: b.rollNumberSnapshot,
          blockRoom: b.blockRoomSnapshot,
          dateLabel,
          startTime,
          duration,
        },
      };
    }
    // ADR-v4-02: only the timing, never the occupant.
    return { kind: "occupied", dateLabel, startTime, duration };
  }
  if (status.availability === "TEMPORARILY_UNAVAILABLE") {
    const reason = status.settingsMissing ? null : (status.settings?.disabledReason ?? null);
    return { kind: "unavailable", reason: reason ?? PANTRY_ERROR_MESSAGES.settings_missing };
  }
  return { kind: "available" };
}

export function buildPantryBoarderView({
  status,
  studentId,
  studentActive,
  now,
}: {
  status: PantryHostelStatus;
  studentId: number;
  studentActive: boolean;
  now: Date;
}): PantryBoarderView {
  const state = stateOf(status, studentId, now);
  let disabledNote: string | null = null;
  if (status.disabledWhileOccupied) {
    const reason = status.settings?.disabledReason ?? null;
    disabledNote = reason ? `Booking disabled: ${reason}` : "Booking disabled";
  }
  return { state, disabledNote, canBook: state.kind === "available" && studentActive };
}

// ─────────────────────────────────────────────────────────────────────────────
// HOME TILE
// ─────────────────────────────────────────────────────────────────────────────
export function pantryTileTag(
  status: PantryHostelStatus | null,
  studentId: number
): { label: string; className: string } | null {
  if (status === null) return null;
  if (status.activeBooking !== null) {
    return status.activeBooking.studentId === studentId
      ? { label: "Your booking is active", className: "tag tag-pink" }
      : { label: "Occupied", className: "tag tag-ink" };
  }
  if (status.availability === "TEMPORARILY_UNAVAILABLE") {
    return { label: "Temporarily unavailable", className: "tag tag-error" };
  }
  return { label: "Available", className: "tag tag-lime" };
}

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY AND ENDED VIEW
// ─────────────────────────────────────────────────────────────────────────────
export interface PantryHistoryRow {
  id: number;
  ref: string;
  dateLabel: string;
  startTime: string;
  endTime: string;
  duration: string;
  closedBy: string;
  /** The staff close reason; never set for a boarder's own end. */
  reason: string | null;
}

/** A trimmed, non-empty string, else null. */
function trimmedOrNull(v: string | null): string | null {
  const t = v?.trim() ?? "";
  return t === "" ? null : t;
}

function isStaffCloser(v: string | null): boolean {
  return v === "smc" || v === "admin";
}

function historyRowOf(row: OwnPantryBooking, now: Date): PantryHistoryRow | null {
  if (row.status !== PANTRY_ENDED_STATUS || row.endedAt === null) return null;
  const endDay = istDateOf(row.endedAt);
  const endTime =
    endDay === istDateOf(row.startedAt)
      ? formatIstTime(row.endedAt)
      : `${formatIstDayLabel(endDay, istDateOf(now))}, ${formatIstTime(row.endedAt)}`;
  return {
    id: row.id,
    ref: pantryRef(row.id),
    dateLabel: dateLabelOf(row.startedAt, now),
    startTime: formatIstTime(row.startedAt),
    endTime,
    duration: pantryDurationBetween(row.startedAt, row.endedAt),
    closedBy: closureLabel(row.closedByType) ?? "Closed",
    reason: isStaffCloser(row.closedByType) ? trimmedOrNull(row.closeReason) : null,
  };
}

/** Ended bookings only, in input order. */
export function pantryHistoryRows(rows: OwnPantryBooking[], now: Date): PantryHistoryRow[] {
  const out: PantryHistoryRow[] = [];
  for (const row of rows) {
    const h = historyRowOf(row, now);
    if (h !== null) out.push(h);
  }
  return out;
}

/** The `?ended=` card: null unless the booking has ended. */
export function endedBookingView(row: OwnPantryBooking | null, now: Date): PantryHistoryRow | null {
  return row === null ? null : historyRowOf(row, now);
}

/** The note under a history list that was cut at PANTRY_HISTORY_LIMIT, else null. */
export function pantryHistoryLimitNote(count: number): string | null {
  return count >= PANTRY_HISTORY_LIMIT ? PANTRY_COPY.historyLimitNote : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLOSURE NOTICES (SPEC v4.0 SMC and Admin Rules: the boarder is notified with
// the reason). The page passes `now`; this module never reads the clock.
// ─────────────────────────────────────────────────────────────────────────────
/** A pantry notification joined to the recipient's own booking (pantry-boarder-db.ts). */
export interface PantryNoticeDbRow {
  id: number;
  detail: string | null;
  readAt: Date | null;
  createdAt: Date;
  bookingId: number;
  closedByType: string | null;
}

export interface PantryNoticeRow {
  id: number;
  text: string;
  reason: string | null;
  time: string;
  unread: boolean;
}

/** Read notices are listed from this instant on; unread ones always are. */
export function pantryNoticeSince(now: Date): Date {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("Invalid now");
  return new Date(now.getTime() - PANTRY_NOTICE_WINDOW_DAYS * 86_400_000);
}

function closerWord(v: string | null): string {
  if (v === "smc") return "SMC";
  if (v === "admin") return "admin";
  return "staff";
}

/** Notice rows in input order. */
export function pantryNoticeRows(rows: PantryNoticeDbRow[], now: Date): PantryNoticeRow[] {
  const today = istDateOf(now);
  return rows.map((r) => ({
    id: r.id,
    text: `Your pantry booking ${pantryRef(r.bookingId)} was closed by ${closerWord(r.closedByType)}.`,
    reason: trimmedOrNull(r.detail),
    time: `${formatIstDayLabel(istDateOf(r.createdAt), today)}, ${formatIstTime(r.createdAt)}`,
    unread: r.readAt === null,
  }));
}

/**
 * The upper id bound for the mark-read runner: the newest listed id, and only
 * when something listed is unread. A notice that arrives later stays unread.
 */
export function noticeMarkReadUpTo(rows: PantryNoticeDbRow[]): number | null {
  if (!rows.some((r) => r.readAt === null)) return null;
  let max = rows[0].id;
  for (const r of rows) if (r.id > max) max = r.id;
  return max;
}
