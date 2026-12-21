/**
 * In-app cleaning notifications: reads and read-state for boarders and
 * cleaners (REQ-51, REQ-52, NFR-11).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by guarded actions and server components
 * with an id taken from the verified session, never from input.
 *
 * - A boarder sees only notifications for the room they live in NOW: every
 *   student read joins the fresh, active `students` row to the request's room
 *   key (ROOM_KEY_SQL), so a boarder who moves loses the old room's
 *   notifications, as they lose its requests. A room is never taken from input.
 * - Cleaner reads carry no booker name and no phone. No read here selects a
 *   roll number or a phone.
 * - The only write is the pure builder buildMarkNotificationsReadSql, run with
 *   the caller's `now`.
 */
import { and, count, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { cleaningRequests, notifications, students } from "@/db/schema";
import { buildMarkNotificationsReadSql, rowsOf, type NotificationRecipient } from "./cleaning-sql";
import { ROOM_KEY_SQL } from "./cleaning-db";
import { NOTIFICATION_LIST_LIMIT, type NotificationView } from "./cleaning-notifications";

export interface NotificationRow extends NotificationView {
  id: number;
}

export type StudentNotificationRow = NotificationRow;
export type CleanerNotificationRow = NotificationRow & { bookerName: null };

/** Join condition: the recipient's fresh, active roster row lives in the request's room. */
const studentCurrentRoom = and(
  eq(students.id, notifications.studentId),
  eq(students.isActive, true),
  eq(cleaningRequests.roomKey, ROOM_KEY_SQL)
);

function studentWhere(studentId: number, extra?: SQL): SQL | undefined {
  return and(
    eq(notifications.recipientType, "student"),
    eq(notifications.studentId, studentId),
    extra
  );
}

function cleanerWhere(cleanerId: number, extra?: SQL): SQL | undefined {
  return and(
    eq(notifications.recipientType, "cleaner"),
    eq(notifications.cleanerId, cleanerId),
    extra
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// BOARDER
// ─────────────────────────────────────────────────────────────────────────────
/** Newest first, current room only. */
export async function listStudentNotifications(
  studentId: number,
  limit = NOTIFICATION_LIST_LIMIT
): Promise<StudentNotificationRow[]> {
  return db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      detail: notifications.detail,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      roomKey: cleaningRequests.roomKey,
      slotStart: cleaningRequests.slotStart,
      bookerName: cleaningRequests.bookerNameSnapshot,
      doneAt: cleaningRequests.doneAt,
    })
    .from(notifications)
    .innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))
    .innerJoin(students, studentCurrentRoom)
    .where(studentWhere(studentId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);
}

/** Unread count for the boarder's current room. */
export async function countStudentUnread(studentId: number): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(notifications)
    .innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))
    .innerJoin(students, studentCurrentRoom)
    .where(studentWhere(studentId, isNull(notifications.readAt)));
  return Number(row?.total ?? 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// CLEANER
// ─────────────────────────────────────────────────────────────────────────────
/** Newest first. No booker name, no phone. */
export async function listCleanerNotifications(
  cleanerId: number,
  limit = NOTIFICATION_LIST_LIMIT
): Promise<CleanerNotificationRow[]> {
  return db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      detail: notifications.detail,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      roomKey: cleaningRequests.roomKey,
      slotStart: cleaningRequests.slotStart,
      doneAt: cleaningRequests.doneAt,
      bookerName: sql<null>`NULL`,
    })
    .from(notifications)
    .innerJoin(cleaningRequests, eq(cleaningRequests.id, notifications.requestId))
    .where(cleanerWhere(cleanerId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);
}

export async function countCleanerUnread(cleanerId: number): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(notifications)
    .where(cleanerWhere(cleanerId, isNull(notifications.readAt)));
  return Number(row?.total ?? 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// READ STATE
// ─────────────────────────────────────────────────────────────────────────────
/** Marks the recipient's unread rows up to `upToId` read; returns how many. */
export async function markNotificationsRead({
  recipient,
  recipientId,
  upToId,
  now,
}: {
  recipient: NotificationRecipient;
  recipientId: number;
  upToId: number;
  now: Date;
}): Promise<number> {
  const result = await db.execute(buildMarkNotificationsReadSql({ recipient, recipientId, upToId, now }));
  return rowsOf(result).length;
}
