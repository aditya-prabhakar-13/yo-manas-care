/**
 * Room-cleaning queries and runners for boarders (REQ-44, REQ-45, REQ-46,
 * NFR-10, NFR-11).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by guarded actions and server components,
 * never directly by the client.
 *
 * - Reads use the drizzle query builder, which binds `Date` params through the
 *   timestamp column and returns UTC `Date`s.
 * - Writes run the pure builders in ./cleaning-sql (proven on PostgreSQL 17 by
 *   tests/db/cleaning-booking.pgcheck.ts). The only other raw SQL here is the
 *   column-only ROOM_KEY_SQL fragment.
 * - No write takes a room key: every statement derives the room from the fresh
 *   `students` row (the boarder JWT snapshots block/room for 14 days).
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { cleanerUsers, cleaningRequests, cleaningSettings, cleaningSlotBlocks, students } from "@/db/schema";
import {
  bookingConflictOf,
  buildBoarderApproveSql,
  buildBoarderCancelSql,
  buildBookingInsertSql,
  buildExpirySweepSql,
  buildSlotLockSql,
  rowsOf,
  type BookingConflict,
  type BookingInsertInput,
} from "./cleaning-sql";
import {
  OPEN_STATUSES,
  SLOT_RELEASING_STATUSES,
  eligibleDate,
  resolveCleaningSchedule,
  roomKey,
  type CleaningSchedule,
} from "./cleaning-rules";
import { explainBookingRefusal, type CleaningErrorCode } from "./cleaning-boarder";

const CLEANING_SETTINGS_ID = 1;
const OPEN = [...OPEN_STATUSES];
const SLOT_RELEASING = [...SLOT_RELEASING_STATUSES];

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULE
// ─────────────────────────────────────────────────────────────────────────────
/** The admin schedule, or the code defaults when the row is missing or invalid. */
export async function getCleaningSchedule(): Promise<CleaningSchedule> {
  const [row] = await db
    .select({
      firstSlotMinute: cleaningSettings.firstSlotMinute,
      dayEndMinute: cleaningSettings.dayEndMinute,
      workingDaysMask: cleaningSettings.workingDaysMask,
      horizonDays: cleaningSettings.horizonDays,
    })
    .from(cleaningSettings)
    .where(eq(cleaningSettings.id, CLEANING_SETTINGS_ID))
    .limit(1);
  return resolveCleaningSchedule(row ?? null);
}

// ─────────────────────────────────────────────────────────────────────────────
// STUDENT & ROOM
// ─────────────────────────────────────────────────────────────────────────────
export interface CleaningStudent {
  id: number;
  name: string;
  phone: string | null;
  isActive: boolean;
  roomKey: string;
}

/** Fresh roster row; the room key comes from here, never from the session. */
export async function getCleaningStudent(studentId: number): Promise<CleaningStudent | null> {
  const [row] = await db
    .select({
      id: students.id,
      name: students.name,
      block: students.block,
      roomNumber: students.roomNumber,
      phone: students.phone,
      isActive: students.isActive,
    })
    .from(students)
    .where(eq(students.id, studentId))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    isActive: row.isActive,
    roomKey: roomKey(row.block, row.roomNumber),
  };
}

/** The room key of a `students` row, in SQL. Column references only, no values. */
export const ROOM_KEY_SQL = sql`upper(trim(${students.block})) || '-' || upper(trim(${students.roomNumber}))`;

/** Active roommates by name. Names only: never roll numbers or phones. */
export async function listRoomOccupants(key: string): Promise<Array<{ id: number; name: string }>> {
  return db
    .select({ id: students.id, name: students.name })
    .from(students)
    .where(and(eq(students.isActive, true), sql`${ROOM_KEY_SQL} = ${key}`))
    .orderBy(asc(students.name), asc(students.id));
}

// ─────────────────────────────────────────────────────────────────────────────
// ROOM REQUESTS
// ─────────────────────────────────────────────────────────────────────────────
export interface RoomRequest {
  id: number;
  status: string;
  slotStart: Date;
  slotEnd: Date;
  bookerName: string;
  denyReason: string | null;
  doneAt: Date | null;
  cleanerName: string | null;
}

const roomRequestColumns = {
  id: cleaningRequests.id,
  status: cleaningRequests.status,
  slotStart: cleaningRequests.slotStart,
  slotEnd: cleaningRequests.slotEnd,
  bookerName: cleaningRequests.bookerNameSnapshot,
  denyReason: cleaningRequests.denyReason,
  doneAt: cleaningRequests.doneAt,
  cleanerName: cleanerUsers.displayName,
};

/** The room's open request (booked, active or awaiting approval); at most one by index. */
export async function getOpenRoomRequest(key: string): Promise<RoomRequest | null> {
  const [row] = await db
    .select(roomRequestColumns)
    .from(cleaningRequests)
    .leftJoin(cleanerUsers, eq(cleanerUsers.id, cleaningRequests.assignedCleanerId))
    .where(and(eq(cleaningRequests.roomKey, key), inArray(cleaningRequests.status, OPEN)))
    .orderBy(desc(cleaningRequests.id))
    .limit(1);
  return row ?? null;
}

/** The room's finished requests, newest slot first. */
export async function listRoomHistory(key: string, limit = 20): Promise<RoomRequest[]> {
  return db
    .select(roomRequestColumns)
    .from(cleaningRequests)
    .leftJoin(cleanerUsers, eq(cleanerUsers.id, cleaningRequests.assignedCleanerId))
    .where(and(eq(cleaningRequests.roomKey, key), notInArray(cleaningRequests.status, OPEN)))
    .orderBy(desc(cleaningRequests.slotStart), desc(cleaningRequests.id))
    .limit(limit);
}

/** Done time of the room's latest completed cleaning (the cooldown reference). */
export async function getLastCompletedDoneAt(key: string): Promise<Date | null> {
  const [row] = await db
    .select({ doneAt: cleaningRequests.doneAt })
    .from(cleaningRequests)
    .where(
      and(
        eq(cleaningRequests.roomKey, key),
        eq(cleaningRequests.status, "completed"),
        isNotNull(cleaningRequests.doneAt)
      )
    )
    .orderBy(desc(cleaningRequests.doneAt))
    .limit(1);
  return row?.doneAt ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOTS
// ─────────────────────────────────────────────────────────────────────────────
/** Held and disabled slot starts in [from, to), as `getTime()` values. */
export async function getSlotOccupancy(
  from: Date,
  to: Date
): Promise<{ held: Set<number>; disabled: Set<number> }> {
  const [heldRows, blockRows] = await Promise.all([
    db
      .select({ slotStart: cleaningRequests.slotStart })
      .from(cleaningRequests)
      .where(
        and(
          gte(cleaningRequests.slotStart, from),
          lt(cleaningRequests.slotStart, to),
          notInArray(cleaningRequests.status, SLOT_RELEASING)
        )
      ),
    db
      .select({ slotStart: cleaningSlotBlocks.slotStart })
      .from(cleaningSlotBlocks)
      .where(
        and(
          gte(cleaningSlotBlocks.slotStart, from),
          lt(cleaningSlotBlocks.slotStart, to),
          isNull(cleaningSlotBlocks.enabledAt)
        )
      ),
  ]);
  return {
    held: new Set(heldRows.map((r) => r.slotStart.getTime())),
    disabled: new Set(blockRows.map((r) => r.slotStart.getTime())),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPIRY SWEEP
// ─────────────────────────────────────────────────────────────────────────────
/** Expires every booked or active request past its day end; returns how many. */
export async function runExpirySweep(now: Date): Promise<number> {
  const result = await db.execute(buildExpirySweepSql(now));
  return rowsOf(result).length;
}

/** The sweep, but a failure is logged and never stops the page or action. */
export async function safeExpirySweep(now: Date): Promise<number> {
  try {
    return await runExpirySweep(now);
  } catch (err) {
    console.error("[cleaning] expiry sweep failed:", err);
    return 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOK
// ─────────────────────────────────────────────────────────────────────────────
export type BookResult =
  | { ok: true; id: number }
  | { ok: false; conflict: BookingConflict }
  | { ok: false; refused: true };

/**
 * Books a slot as one non-interactive batch: the slot lock first, then the
 * guarded INSERT, so the INSERT's snapshot is taken once the lock is held.
 * The lock serialises against Phase 3's disable-slot batch (ADR-v3-06), which
 * must use the same buildSlotLockSql. The neon-http driver has no interactive
 * transactions, so a batch is the only multi-statement tool.
 * A lost race raises 23505 (raw NeonDbError from the batch), mapped here.
 */
export async function bookCleaningSlot(input: BookingInsertInput): Promise<BookResult> {
  let res: unknown;
  try {
    [, res] = await db.batch([
      db.execute(buildSlotLockSql(input.slotStart)),
      db.execute(buildBookingInsertSql(input)),
    ]);
  } catch (err) {
    const c = bookingConflictOf(err);
    if (c) return { ok: false, conflict: c };
    throw err;
  }
  const rows = rowsOf<{ id: unknown }>(res);
  if (rows.length === 0) return { ok: false, refused: true };
  const id = Number(rows[0]?.id);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Booking insert returned no id");
  return { ok: true, id };
}

/**
 * Why the guarded INSERT wrote nothing, from fresh reads. The room-dependent
 * reads join the fresh `students` row, so they never trust a room from input.
 */
export async function explainRefusal(input: BookingInsertInput): Promise<CleaningErrorCode> {
  const [student, held, blocked, open, lastDone] = await Promise.all([
    getCleaningStudent(input.studentId),
    db
      .select({ id: cleaningRequests.id })
      .from(cleaningRequests)
      .where(
        and(
          eq(cleaningRequests.slotStart, input.slotStart),
          notInArray(cleaningRequests.status, SLOT_RELEASING)
        )
      )
      .limit(1),
    db
      .select({ id: cleaningSlotBlocks.id })
      .from(cleaningSlotBlocks)
      .where(and(eq(cleaningSlotBlocks.slotStart, input.slotStart), isNull(cleaningSlotBlocks.enabledAt)))
      .limit(1),
    db
      .select({ id: cleaningRequests.id })
      .from(cleaningRequests)
      .innerJoin(
        students,
        and(eq(students.id, input.studentId), eq(cleaningRequests.roomKey, ROOM_KEY_SQL))
      )
      .where(inArray(cleaningRequests.status, OPEN))
      .limit(1),
    db
      .select({ doneAt: cleaningRequests.doneAt })
      .from(cleaningRequests)
      .innerJoin(
        students,
        and(eq(students.id, input.studentId), eq(cleaningRequests.roomKey, ROOM_KEY_SQL))
      )
      .where(and(eq(cleaningRequests.status, "completed"), isNotNull(cleaningRequests.doneAt)))
      .orderBy(desc(cleaningRequests.doneAt))
      .limit(1),
  ]);

  return explainBookingRefusal({
    studentActive: student?.isActive === true,
    now: input.now,
    slotStart: input.slotStart,
    horizonEnd: input.horizonEnd,
    slotDisabled: blocked.length > 0,
    slotHeld: held.length > 0,
    roomHasOpenRequest: open.length > 0,
    eligible: eligibleDate(lastDone[0]?.doneAt ?? null),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// CANCEL
// ─────────────────────────────────────────────────────────────────────────────
/** Boarder cancel of their room's booking before the slot starts; true when cancelled. */
export async function cancelRoomRequest({
  studentId,
  requestId,
  now,
}: {
  studentId: number;
  requestId: number;
  now: Date;
}): Promise<boolean> {
  const result = await db.execute(buildBoarderCancelSql({ studentId, requestId, now }));
  return rowsOf(result).length === 1;
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Boarder approval of their room's cleaning awaiting approval: one guarded
 * CTE (status, event with IP and user agent, notifications). The room comes
 * from the fresh `students` row inside the statement. True when approved.
 */
export async function approveRoomRequest({
  studentId,
  requestId,
  now,
  ip,
  userAgent,
}: {
  studentId: number;
  requestId: number;
  now: Date;
  ip: string | null;
  userAgent: string | null;
}): Promise<boolean> {
  const result = await db.execute(buildBoarderApproveSql({ studentId, requestId, now, ip, userAgent }));
  return rowsOf(result).length === 1;
}

/**
 * Fresh status of a request, only when it belongs to the boarder's CURRENT
 * room (active roster row); null otherwise. Explains a refused approval.
 */
export async function getRoomRequestStatus(studentId: number, requestId: number): Promise<string | null> {
  const [row] = await db
    .select({ status: cleaningRequests.status })
    .from(cleaningRequests)
    .innerJoin(
      students,
      and(
        eq(students.id, studentId),
        eq(students.isActive, true),
        eq(cleaningRequests.roomKey, ROOM_KEY_SQL)
      )
    )
    .where(eq(cleaningRequests.id, requestId))
    .limit(1);
  return row?.status ?? null;
}
