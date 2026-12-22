/**
 * Pure read conditions for the v4.0 pantry history views (staff booking
 * history, the pantry audit log) and the boarder closure notices.
 *
 * No DB access here: imports only drizzle-orm, the table objects from the
 * schema module (never the DB client), ./cleaning-rules, ./pantry-rules and
 * ./pantry-history. Rules:
 * - Conditions bind through columns (the query-builder style the `*-db.ts`
 *   reads use); no raw or string-built SQL. Every user value is a parameter.
 * - Dates reach SQL only through `gte`/`lt` on timestamp columns, which bind
 *   them as ISO strings. IST dates are inclusive: the to-date runs to the
 *   next IST midnight.
 * - Callers pass parsed filters (parsePantryHistoryFilters); a bad shape
 *   throws, which means a bug.
 */
import { and, eq, gte, ilike, inArray, isNotNull, isNull, like, lt, or, type SQL } from "drizzle-orm";
import { auditLog, notifications, pantryBookings } from "@/db/schema";
import { addDaysIST, isIstDateString, istInstant } from "./cleaning-rules";
import { PANTRY_CLOSERS, PANTRY_NOTIFICATION_KIND, isPantryStatus } from "./pantry-rules";
import {
  PANTRY_AUDIT_ACTION_LIST,
  normalizePantryRoom,
  normalizeWho,
  type PantryHistoryFilters,
} from "./pantry-history";

const INT4_MAX = 2147483647;

/** Escapes LIKE wildcards for PostgreSQL's default escape (backslash): `\` first, then `%` and `_`. */
export function escapeLikePattern(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING HISTORY
// ─────────────────────────────────────────────────────────────────────────────
/**
 * WHERE condition for the staff booking history; undefined when no filter is
 * set. Name or roll is a case-insensitive substring of either snapshot; a
 * one-letter room is a whole block ("B-%"), else one exact room ("B-223").
 */
export function pantryHistoryWhere(filters: PantryHistoryFilters): SQL | undefined {
  const { from, to, who, room, status, closedBy } = filters;
  if (from !== null && !isIstDateString(from)) throw new Error("Invalid from date");
  if (to !== null && !isIstDateString(to)) throw new Error("Invalid to date");
  if (who !== null && (typeof who !== "string" || normalizeWho(who) !== who)) {
    throw new Error("Invalid name or roll");
  }
  if (room !== null && (typeof room !== "string" || normalizePantryRoom(room) !== room)) {
    throw new Error("Invalid room");
  }
  if (status !== null && !isPantryStatus(status)) throw new Error("Invalid status");
  if (closedBy !== null && !(PANTRY_CLOSERS as readonly string[]).includes(closedBy)) {
    throw new Error("Invalid closed by");
  }

  const conds: SQL[] = [];
  if (from !== null) conds.push(gte(pantryBookings.startedAt, istInstant(from, 0)));
  if (to !== null) conds.push(lt(pantryBookings.startedAt, istInstant(addDaysIST(to, 1), 0)));
  if (who !== null) {
    const p = `%${escapeLikePattern(who)}%`;
    const cond = or(ilike(pantryBookings.nameSnapshot, p), ilike(pantryBookings.rollNumberSnapshot, p));
    if (cond !== undefined) conds.push(cond);
  }
  if (room !== null) {
    conds.push(
      room.length === 1
        ? like(pantryBookings.blockRoomSnapshot, `${room}-%`)
        : eq(pantryBookings.blockRoomSnapshot, room)
    );
  }
  if (status !== null) conds.push(eq(pantryBookings.status, status));
  if (closedBy !== null) conds.push(eq(pantryBookings.closedByType, closedBy));
  return conds.length === 0 ? undefined : and(...conds);
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT
// ─────────────────────────────────────────────────────────────────────────────
/** `audit_log` rows of the pantry actions only, optionally one of them (else throws). */
export function pantryAuditWhere(action: string | null): SQL {
  const inPantry = inArray(auditLog.action, [...PANTRY_AUDIT_ACTION_LIST]);
  if (action === null) return inPantry;
  if (typeof action !== "string" || !PANTRY_AUDIT_ACTION_LIST.includes(action)) {
    throw new Error("Invalid audit action");
  }
  const cond = and(inPantry, eq(auditLog.action, action));
  if (cond === undefined) throw new Error("Invalid audit action");
  return cond;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOARDER NOTICES
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Join of a pantry notification to its booking. The student match means a
 * notification can only name the recipient's own booking.
 */
export const pantryNoticeJoinOn: SQL = (() => {
  const cond = and(
    eq(pantryBookings.id, notifications.pantryBookingId),
    eq(pantryBookings.studentId, notifications.studentId)
  );
  if (cond === undefined) throw new Error("pantryNoticeJoinOn: empty condition");
  return cond;
})();

/**
 * The boarder's pantry closure notices: unread rows always, read rows only
 * from `since` on, so the home badge never counts a row /pantry does not list.
 */
export function pantryNoticesWhere({ studentId, since }: { studentId: number; since: Date }): SQL {
  if (!Number.isSafeInteger(studentId) || studentId <= 0 || studentId > INT4_MAX) {
    throw new Error("Invalid student id");
  }
  if (!(since instanceof Date) || !Number.isFinite(since.getTime())) throw new Error("Invalid since");
  const cond = and(
    eq(notifications.recipientType, "student"),
    eq(notifications.studentId, studentId),
    isNotNull(notifications.pantryBookingId),
    eq(notifications.kind, PANTRY_NOTIFICATION_KIND),
    or(gte(notifications.createdAt, since), isNull(notifications.readAt))
  );
  if (cond === undefined) throw new Error("pantryNoticesWhere: empty condition");
  return cond;
}
