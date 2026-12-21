/**
 * Pure notification decisions for /cleaning/notifications,
 * /cleaner/notifications, the Room cleaning home tile and the notification
 * bell (REQ-51, REQ-52, NFR-11).
 *
 * Paths, the SPEC approval prompt, unread badges, the bell's accessible name
 * and the read-time copy for every notification kind. Rows store only the kind, the
 * request link and an optional detail; the sentence is built here when the
 * list is read.
 *
 * Privacy: cleaner copy never includes a booker name (cleaners must not see
 * the occupants of rooms without an open booking) and no copy shows a roll
 * number.
 *
 * Must not import @/db, next/* or any action module so it stays testable
 * without a database.
 */
import {
  eligibleDate,
  formatIstTime,
  isCleanerNotificationKind,
  isStudentNotificationKind,
  istDateOf,
} from "./cleaning-rules";
import {
  formatIstDayLabel,
  formatIstDayMonth,
  formatSlotRange,
} from "./cleaning-boarder";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS
// ─────────────────────────────────────────────────────────────────────────────
export const NOTIFICATION_PATHS = {
  student: "/cleaning/notifications",
  cleaner: "/cleaner/notifications",
} as const;

/** Most recent rows shown on a notifications page. */
export const NOTIFICATION_LIST_LIMIT = 50;

/** SPEC §9 Approval: the exact prompt occupants see. */
export const APPROVAL_PROMPT =
  "Your room cleaning has been marked as completed. Please confirm that your room has been cleaned.";

// ─────────────────────────────────────────────────────────────────────────────
// UNREAD COUNT
// ─────────────────────────────────────────────────────────────────────────────
function validCount(count: unknown): number | null {
  if (typeof count !== "number" || !Number.isInteger(count) || count <= 0) return null;
  return count;
}

/** "1 new" … "99+ new"; null for 0 or an invalid count. */
export function unreadBadge(count: unknown): string | null {
  const n = validCount(count);
  if (n === null) return null;
  return n > 99 ? "99+ new" : `${n} new`;
}

/** The bell's accessible name: "Notifications", "Notifications, 12 unread". */
export function bellLabel(count: unknown): string {
  const n = validCount(count);
  return n === null ? "Notifications" : `Notifications, ${n} unread`;
}

/** The bell's visible count: "1" … "99", "99+"; null (no badge) for 0 or an invalid count. */
export function bellCount(count: unknown): string | null {
  const n = validCount(count);
  if (n === null) return null;
  return n > 99 ? "99+" : String(n);
}

// ─────────────────────────────────────────────────────────────────────────────
// COPY
// ─────────────────────────────────────────────────────────────────────────────
export interface NotificationView {
  kind: string;
  roomKey: string;
  slotStart: Date;
  bookerName: string | null;
  detail: string | null;
  doneAt: Date | null;
  createdAt: Date;
  readAt: Date | null;
}

export type NotificationRecipient = "student" | "cleaner";

function hasText(v: string | null): v is string {
  return v !== null && v.trim() !== "";
}

function bookAgainFrom(doneAt: Date | null): string {
  const date = eligibleDate(doneAt);
  return date === null ? "" : ` Your room can book again from ${formatIstDayMonth(date)}.`;
}

/** The sentence a recipient reads for one notification row. */
export function notificationText(
  n: NotificationView,
  recipient: NotificationRecipient,
  today: string
): string {
  const day = formatIstDayLabel(istDateOf(n.slotStart), today);
  const range = formatSlotRange(n.slotStart);
  const fallback = `Room cleaning update for ${n.roomKey}.`;

  if (recipient === "student") {
    if (!isStudentNotificationKind(n.kind)) return fallback;
    switch (n.kind) {
      case "booking_created":
        return `${hasText(n.bookerName) ? n.bookerName : "A roommate"} booked a cleaning for ${day}, ${range}.`;
      case "denied":
        return (
          `The cleaner cancelled your booking for ${day}, ${range}.` +
          (hasText(n.detail) ? ` Reason: ${n.detail}` : "")
        );
      case "roommate_cancelled":
        return `Your roommate cancelled the cleaning for ${day}, ${range}.`;
      case "marked_done":
        return "The cleaner marked your room cleaning as done. Please approve it on Room cleaning.";
      case "completed":
        return `Your roommate approved the cleaning.${bookAgainFrom(n.doneAt)}`;
      case "smc_completed":
        return `SMC marked your room cleaning as completed.${bookAgainFrom(n.doneAt)}`;
      case "expired":
        return `The cleaning for ${day}, ${range} was not finished in time and has expired. You can book again.`;
      case "smc_cancelled":
        return (
          `SMC cancelled the cleaning for ${day}, ${range}.` +
          (hasText(n.detail) ? ` Note: ${n.detail}` : "")
        );
    }
  }

  if (!isCleanerNotificationKind(n.kind)) return fallback;
  switch (n.kind) {
    case "booking_created":
      return `New booking: ${n.roomKey}, ${day}, ${range}.`;
    case "boarder_cancelled":
      return `${n.roomKey} cancelled the booking for ${day}, ${range}.`;
    case "approved":
      return `${n.roomKey} approved the cleaning for ${day}, ${range}.`;
    case "smc_completed":
      return `SMC marked the cleaning of ${n.roomKey} for ${day}, ${range} as completed.`;
  }
}

/** "Today, Mon 21 Dec, 11:05 AM". */
export function notificationTime(createdAt: Date, today: string): string {
  return `${formatIstDayLabel(istDateOf(createdAt), today)}, ${formatIstTime(createdAt)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// LIST HELPERS
// ─────────────────────────────────────────────────────────────────────────────
/** The mark-read bound when a notifications page opens: the largest listed id, null when empty. */
export function latestId(rows: ReadonlyArray<{ id: number }>): number | null {
  let max: number | null = null;
  for (const r of rows) if (max === null || r.id > max) max = r.id;
  return max;
}

export function hasUnread(rows: ReadonlyArray<{ readAt: Date | null }>): boolean {
  return rows.some((r) => r.readAt === null);
}
