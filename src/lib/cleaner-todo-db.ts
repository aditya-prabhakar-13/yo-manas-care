/**
 * Cleaner To-do and slot-availability queries and runners (REQ-47, REQ-48,
 * REQ-49, REQ-50, NFR-10, NFR-11).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by the guarded actions in
 * src/actions/cleaner-todo.ts and by cleaner server components only.
 *
 * - Reads use the drizzle query builder, which binds `Date` params through the
 *   timestamp column and returns UTC `Date`s.
 * - Writes run only the pure builders in ./cleaning-sql (proven on PostgreSQL
 *   17 by tests/db/cleaning-booking.pgcheck.ts). The only raw SQL here is the
 *   column-only ROOM_KEY_SQL fragment.
 * - Every runner takes `cleanerId` from its caller, which passes the verified
 *   session's id; the builders re-check in SQL that the account is active.
 *   No runner takes a room, a status or another cleaner's id.
 * - Disable (and deny-and-close) run as `db.batch` with the slot lock first,
 *   like bookCleaningSlot, so they serialise with bookings (ADR-v3-06). The
 *   neon-http driver has no interactive transactions.
 *
 * Privacy: cleaners never see roll numbers. Occupant names and phones are read
 * only for `booked` requests, so no phone of any other room reaches a page.
 */
import { and, asc, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { cleanerUsers, cleaningRequests, cleaningSlotBlocks, students } from "@/db/schema";
import {
  buildCleanerActivateSql,
  buildCleanerDenySql,
  buildCleanerDoneSql,
  buildDisableSlotSql,
  buildEnableSlotSql,
  buildSlotLockSql,
  rowsOf,
} from "./cleaning-sql";
import { SLOT_RELEASING_STATUSES, addDaysIST, istInstant } from "./cleaning-rules";
import { ROOM_KEY_SQL } from "./cleaning-db";
import { explainCleanerRefusal, explainSlotRefusal, type CleanerErrorCode } from "./cleaner-todo";

const SLOT_RELEASING = [...SLOT_RELEASING_STATUSES];
const DAY_ITEM_LIMIT = 100;

// ─────────────────────────────────────────────────────────────────────────────
// DAY WINDOW
// ─────────────────────────────────────────────────────────────────────────────
/** 00:00 IST of `date` to 00:00 IST of the next day (exclusive). */
export function dayWindow(date: string): { from: Date; to: Date } {
  return { from: istInstant(date, 0), to: istInstant(addDaysIST(date, 1), 0) };
}

// ─────────────────────────────────────────────────────────────────────────────
// TO-DO LIST
// ─────────────────────────────────────────────────────────────────────────────
export interface CleanerOccupant {
  id: number;
  name: string;
  phone: string | null;
}

export interface CleanerDayItem {
  id: number;
  status: string;
  slotStart: Date;
  slotEnd: Date;
  expiresAt: Date;
  roomKey: string;
  bookedByStudentId: number;
  bookerName: string;
  denyReason: string | null;
  assignedName: string | null;
  doneByName: string | null;
  /** The booking's phone; null unless the request is `booked`. */
  bookingPhone: string | null;
  /** Active roommates (names and phones); empty unless the request is `booked`. */
  occupants: CleanerOccupant[];
}

/** Active students of the given rooms: id, name, phone and room key only. */
async function listBookedRoomOccupants(
  keys: string[]
): Promise<Map<string, CleanerOccupant[]>> {
  const byRoom = new Map<string, CleanerOccupant[]>();
  if (keys.length === 0) return byRoom;
  const rows = await db
    .select({
      id: students.id,
      name: students.name,
      phone: students.phone,
      roomKey: sql<string>`${ROOM_KEY_SQL}`,
    })
    .from(students)
    .where(and(eq(students.isActive, true), inArray(ROOM_KEY_SQL, keys)))
    .orderBy(asc(students.name), asc(students.id));
  for (const r of rows) {
    const list = byRoom.get(r.roomKey) ?? [];
    list.push({ id: r.id, name: r.name, phone: r.phone });
    byRoom.set(r.roomKey, list);
  }
  return byRoom;
}

/** Every request of the IST day `date`, in slot order, any status. */
export async function listCleanerDay(date: string): Promise<CleanerDayItem[]> {
  const { from, to } = dayWindow(date);
  const assigned = alias(cleanerUsers, "assigned_cleaner");
  const doneBy = alias(cleanerUsers, "done_by_cleaner");

  const rows = await db
    .select({
      id: cleaningRequests.id,
      status: cleaningRequests.status,
      slotStart: cleaningRequests.slotStart,
      slotEnd: cleaningRequests.slotEnd,
      expiresAt: cleaningRequests.expiresAt,
      roomKey: cleaningRequests.roomKey,
      bookedByStudentId: cleaningRequests.bookedByStudentId,
      bookerName: cleaningRequests.bookerNameSnapshot,
      phone: cleaningRequests.phone,
      denyReason: cleaningRequests.denyReason,
      assignedName: assigned.displayName,
      doneByName: doneBy.displayName,
    })
    .from(cleaningRequests)
    .leftJoin(assigned, eq(assigned.id, cleaningRequests.assignedCleanerId))
    .leftJoin(doneBy, eq(doneBy.id, cleaningRequests.doneByCleanerId))
    .where(and(gte(cleaningRequests.slotStart, from), lt(cleaningRequests.slotStart, to)))
    .orderBy(asc(cleaningRequests.slotStart), asc(cleaningRequests.id))
    .limit(DAY_ITEM_LIMIT);

  const bookedKeys = [...new Set(rows.filter((r) => r.status === "booked").map((r) => r.roomKey))];
  const occupants = await listBookedRoomOccupants(bookedKeys);

  return rows.map(({ phone, ...r }) => {
    const booked = r.status === "booked";
    return {
      ...r,
      bookingPhone: booked ? phone : null,
      occupants: booked ? (occupants.get(r.roomKey) ?? []) : [],
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOT STATES
// ─────────────────────────────────────────────────────────────────────────────
/** Held and disabled slots of the IST day `date`, keyed by slot start epoch ms. */
export async function getDaySlotStates(date: string): Promise<{
  held: Map<number, { requestId: number; roomKey: string; status: string }>;
  disabled: Map<number, { byName: string }>;
}> {
  const { from, to } = dayWindow(date);
  const [heldRows, blockRows] = await Promise.all([
    db
      .select({
        requestId: cleaningRequests.id,
        slotStart: cleaningRequests.slotStart,
        roomKey: cleaningRequests.roomKey,
        status: cleaningRequests.status,
      })
      .from(cleaningRequests)
      .where(
        and(
          gte(cleaningRequests.slotStart, from),
          lt(cleaningRequests.slotStart, to),
          notInArray(cleaningRequests.status, SLOT_RELEASING)
        )
      ),
    db
      .select({ slotStart: cleaningSlotBlocks.slotStart, byName: cleanerUsers.displayName })
      .from(cleaningSlotBlocks)
      .innerJoin(cleanerUsers, eq(cleanerUsers.id, cleaningSlotBlocks.disabledByCleanerId))
      .where(
        and(
          gte(cleaningSlotBlocks.slotStart, from),
          lt(cleaningSlotBlocks.slotStart, to),
          isNull(cleaningSlotBlocks.enabledAt)
        )
      ),
  ]);
  return {
    held: new Map(
      heldRows.map((r) => [
        r.slotStart.getTime(),
        { requestId: r.requestId, roomKey: r.roomKey, status: r.status },
      ])
    ),
    disabled: new Map(blockRows.map((r) => [r.slotStart.getTime(), { byName: r.byName }])),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// FRESH SNAPSHOTS (to explain a 0-row write)
// ─────────────────────────────────────────────────────────────────────────────
export async function getCleanerRequestState(
  id: number
): Promise<{ status: string; slotStart: Date; expiresAt: Date } | null> {
  const [row] = await db
    .select({
      status: cleaningRequests.status,
      slotStart: cleaningRequests.slotStart,
      expiresAt: cleaningRequests.expiresAt,
    })
    .from(cleaningRequests)
    .where(eq(cleaningRequests.id, id))
    .limit(1);
  return row ?? null;
}

export async function getSlotState(slot: Date): Promise<{ held: boolean; disabled: boolean }> {
  const [held, blocked] = await Promise.all([
    db
      .select({ id: cleaningRequests.id })
      .from(cleaningRequests)
      .where(and(eq(cleaningRequests.slotStart, slot), notInArray(cleaningRequests.status, SLOT_RELEASING)))
      .limit(1),
    db
      .select({ id: cleaningSlotBlocks.id })
      .from(cleaningSlotBlocks)
      .where(and(eq(cleaningSlotBlocks.slotStart, slot), isNull(cleaningSlotBlocks.enabledAt)))
      .limit(1),
  ]);
  return { held: held.length > 0, disabled: blocked.length > 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// RUNNERS
// ─────────────────────────────────────────────────────────────────────────────
export type CleanerRunResult = { ok: true } | { ok: false; code: CleanerErrorCode };
export type CleanerDenyResult = { ok: true; closed: boolean | null } | { ok: false; code: CleanerErrorCode };

interface CleanerRequestRun {
  cleanerId: number;
  requestId: number;
  now: Date;
}

/** Booked to active; the acting cleaner becomes the assigned cleaner. */
export async function activateCleaningRequest({
  cleanerId,
  requestId,
  now,
}: CleanerRequestRun): Promise<CleanerRunResult> {
  const result = await db.execute(buildCleanerActivateSql({ cleanerId, requestId, now }));
  if (rowsOf(result).length === 1) return { ok: true };
  return { ok: false, code: explainCleanerRefusal("activate", await getCleanerRequestState(requestId), now) };
}

/** Active to pending_approval by ANY active cleaner (recorded as done_by). */
export async function markCleaningRequestDone({
  cleanerId,
  requestId,
  now,
}: CleanerRequestRun): Promise<CleanerRunResult> {
  const result = await db.execute(buildCleanerDoneSql({ cleanerId, requestId, now }));
  if (rowsOf(result).length === 1) return { ok: true };
  return { ok: false, code: explainCleanerRefusal("done", await getCleanerRequestState(requestId), now) };
}

/**
 * Cancel booking (deny). With `alsoClose`, and when the slot is still in the
 * future, the deny and the hostel-wide disable run in one lock-first batch on
 * the request's own slot. `closed` is null when no close was asked, false when
 * it was asked but the slot could not be closed.
 */
export async function denyCleaningRequest({
  cleanerId,
  requestId,
  reason,
  alsoClose,
  now,
  horizonEnd,
}: CleanerRequestRun & {
  reason: string | null;
  alsoClose: boolean;
  horizonEnd: Date;
}): Promise<CleanerDenyResult> {
  const refused = async (): Promise<CleanerDenyResult> => ({
    ok: false,
    code: explainCleanerRefusal("deny", await getCleanerRequestState(requestId), now),
  });

  if (!alsoClose) {
    const result = await db.execute(buildCleanerDenySql({ cleanerId, requestId, reason, now }));
    return rowsOf(result).length === 1 ? { ok: true, closed: null } : refused();
  }

  const snap = await getCleanerRequestState(requestId);
  if (snap === null) return { ok: false, code: "invalid" };
  const slot = snap.slotStart;

  if (slot.getTime() <= now.getTime()) {
    const result = await db.execute(buildCleanerDenySql({ cleanerId, requestId, reason, now }));
    return rowsOf(result).length === 1 ? { ok: true, closed: false } : refused();
  }

  const [, denyRes, disableRes] = await db.batch([
    db.execute(buildSlotLockSql(slot)),
    db.execute(buildCleanerDenySql({ cleanerId, requestId, reason, now, slotStart: slot })),
    db.execute(buildDisableSlotSql({ cleanerId, slotStart: slot, now, horizonEnd })),
  ]);
  if (rowsOf(denyRes).length !== 1) return refused();
  return { ok: true, closed: rowsOf(disableRes).length === 1 };
}

/** Disable a future slot hostel-wide, lock first (serialises with bookings). */
export async function disableCleaningSlot({
  cleanerId,
  slotStart,
  now,
  horizonEnd,
}: {
  cleanerId: number;
  slotStart: Date;
  now: Date;
  horizonEnd: Date;
}): Promise<CleanerRunResult> {
  const [, res] = await db.batch([
    db.execute(buildSlotLockSql(slotStart)),
    db.execute(buildDisableSlotSql({ cleanerId, slotStart, now, horizonEnd })),
  ]);
  if (rowsOf(res).length === 1) return { ok: true };
  return { ok: false, code: explainSlotRefusal("disable", await getSlotState(slotStart), slotStart, now) };
}

/** Re-enable a disabled future slot (any active cleaner). */
export async function enableCleaningSlot({
  cleanerId,
  slotStart,
  now,
}: {
  cleanerId: number;
  slotStart: Date;
  now: Date;
}): Promise<CleanerRunResult> {
  const result = await db.execute(buildEnableSlotSql({ cleanerId, slotStart, now }));
  if (rowsOf(result).length === 1) return { ok: true };
  return { ok: false, code: explainSlotRefusal("enable", await getSlotState(slotStart), slotStart, now) };
}
