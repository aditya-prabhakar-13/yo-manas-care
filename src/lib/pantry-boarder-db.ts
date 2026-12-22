/**
 * Boarder pantry reads for v4.0 Pantry Booking (SPEC v4.0 Boarder Rules,
 * Non-Functional; ADR-v4-01).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by guarded actions and server components
 * with a student id taken from the verified session, never from input. Every
 * read is filtered by that id, so one boarder can never read another's rows.
 * The closure-notice read also joins only the recipient's own booking
 * (pantryNoticeJoinOn), so a notice never shows another boarder's booking.
 *
 * - Reads use the drizzle query builder only (it returns UTC `Date`s). No raw
 *   SQL, no batch call and no interactive transaction helper.
 * - The pantry writes live in ./pantry-db; this module only reads.
 * - The cleaning readers in ./notifications-db inner-join cleaning requests,
 *   so they keep excluding pantry notifications (ADR-v4-01).
 */
import { and, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notifications, pantryBookings, students } from "@/db/schema";
import {
  PANTRY_HISTORY_LIMIT,
  PANTRY_NOTICE_LIMIT,
  type OwnPantryBooking,
  type PantryNoticeDbRow,
} from "./pantry-boarder";
import { pantryNoticeJoinOn, pantryNoticesWhere } from "./pantry-history-sql";
import { PANTRY_NOTIFICATION_KIND } from "./pantry-rules";

const OWN_BOOKING_COLUMNS = {
  id: pantryBookings.id,
  status: pantryBookings.status,
  startedAt: pantryBookings.startedAt,
  endedAt: pantryBookings.endedAt,
  closedByType: pantryBookings.closedByType,
  closeReason: pantryBookings.closeReason,
};

/** The fresh roster flag. A missing row counts as inactive. */
export async function pantryStudentIsActive(studentId: number): Promise<boolean> {
  const [row] = await db
    .select({ isActive: students.isActive })
    .from(students)
    .where(eq(students.id, studentId))
    .limit(1);
  return row?.isActive === true;
}

/** The student's own bookings, newest first. */
export async function listOwnPantryBookings(
  studentId: number,
  limit = PANTRY_HISTORY_LIMIT
): Promise<OwnPantryBooking[]> {
  return db
    .select(OWN_BOOKING_COLUMNS)
    .from(pantryBookings)
    .where(eq(pantryBookings.studentId, studentId))
    .orderBy(desc(pantryBookings.startedAt), desc(pantryBookings.id))
    .limit(limit);
}

/** One of the student's own bookings; another boarder's id gives null. */
export async function getOwnPantryBooking(
  studentId: number,
  bookingId: number
): Promise<OwnPantryBooking | null> {
  const [row] = await db
    .select(OWN_BOOKING_COLUMNS)
    .from(pantryBookings)
    .where(and(eq(pantryBookings.id, bookingId), eq(pantryBookings.studentId, studentId)))
    .limit(1);
  return row ?? null;
}

/**
 * Unread pantry notifications for the student (the home tile badge). Same kind
 * filter and own-booking join (pantryNoticeJoinOn) as listPantryNotices, so the
 * badge counts exactly the unread rows /pantry can list and mark read.
 */
export async function countPantryUnread(studentId: number): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(notifications)
    .innerJoin(pantryBookings, pantryNoticeJoinOn)
    .where(
      and(
        eq(notifications.recipientType, "student"),
        eq(notifications.studentId, studentId),
        eq(notifications.kind, PANTRY_NOTIFICATION_KIND),
        isNotNull(notifications.pantryBookingId),
        isNull(notifications.readAt)
      )
    );
  return Number(row?.count ?? 0);
}

/** The student's pantry closure notices: unread ones, plus read ones from the window. */
export async function listPantryNotices(
  studentId: number,
  since: Date,
  limit = PANTRY_NOTICE_LIMIT
): Promise<PantryNoticeDbRow[]> {
  return db
    .select({
      id: notifications.id,
      detail: notifications.detail,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      bookingId: pantryBookings.id,
      closedByType: pantryBookings.closedByType,
    })
    .from(notifications)
    .innerJoin(pantryBookings, pantryNoticeJoinOn)
    .where(pantryNoticesWhere({ studentId, since }))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);
}
