/**
 * Pantry history reads for the staff views (v4.0 Phase 4): the booking
 * history, the Enable and Disable history and the pantry audit log.
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called only by the guarded SMC and admin pantry
 * history pages.
 *
 * - Reads use the drizzle query builder, which binds `Date` params through the
 *   timestamp column and returns UTC `Date`s. Every WHERE comes from the pure
 *   ./pantry-history-sql conditions.
 * - `closed_by_id` and `actor_id` are polymorphic (a student, SMC or admin id),
 *   so each name join is gated on its type column: SMC id 1 and admin id 1
 *   never both join.
 *
 * Privacy: only the booking snapshots are read; nothing is selected from the
 * boarder accounts table, and no contact number or password hash is selected.
 * The SMC roll number and the admin username only name the staff member who
 * acted.
 */
import { and, count, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { admins, auditLog, pantryAvailabilityEvents, pantryBookings, smcUsers } from "@/db/schema";
import { pantryAuditWhere, pantryHistoryWhere } from "./pantry-history-sql";
import {
  PANTRY_AUDIT_PAGE_SIZE,
  PANTRY_EVENTS_PAGE_SIZE,
  PANTRY_HISTORY_PAGE_SIZE,
  type PantryAuditDbRow,
  type PantryEventDbRow,
  type PantryHistoryDbRow,
  type PantryHistoryFilters,
} from "./pantry-history";

/** Offset of a 1-based page; a bad page number means page 1. */
function pageOffset(page: number, size: number): number {
  const p = Number.isSafeInteger(page) && page >= 1 ? page : 1;
  return (p - 1) * size;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING HISTORY
// ─────────────────────────────────────────────────────────────────────────────
/** Filtered pantry bookings, newest start first, one page plus the total count. */
export async function listPantryBookingHistory(
  filters: PantryHistoryFilters,
  page: number
): Promise<{ rows: PantryHistoryDbRow[]; total: number }> {
  const where = pantryHistoryWhere(filters);

  const [countRow] = await db.select({ total: count() }).from(pantryBookings).where(where);

  const rows = await db
    .select({
      id: pantryBookings.id,
      nameSnapshot: pantryBookings.nameSnapshot,
      rollNumberSnapshot: pantryBookings.rollNumberSnapshot,
      blockRoomSnapshot: pantryBookings.blockRoomSnapshot,
      status: pantryBookings.status,
      startedAt: pantryBookings.startedAt,
      endedAt: pantryBookings.endedAt,
      closedByType: pantryBookings.closedByType,
      closeReason: pantryBookings.closeReason,
      closerSmcRoll: smcUsers.rollNumber,
      closerAdminName: admins.username,
    })
    .from(pantryBookings)
    .leftJoin(smcUsers, and(eq(pantryBookings.closedByType, "smc"), eq(smcUsers.id, pantryBookings.closedById)))
    .leftJoin(admins, and(eq(pantryBookings.closedByType, "admin"), eq(admins.id, pantryBookings.closedById)))
    .where(where)
    .orderBy(desc(pantryBookings.startedAt), desc(pantryBookings.id))
    .limit(PANTRY_HISTORY_PAGE_SIZE)
    .offset(pageOffset(page, PANTRY_HISTORY_PAGE_SIZE));

  return { rows, total: countRow?.total ?? 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// ENABLE AND DISABLE HISTORY
// ─────────────────────────────────────────────────────────────────────────────
/** The Enable and Disable events, newest first, one page plus the total count. */
export async function listPantryAvailabilityEvents(
  page: number
): Promise<{ rows: PantryEventDbRow[]; total: number }> {
  const [countRow] = await db.select({ total: count() }).from(pantryAvailabilityEvents);

  const rows = await db
    .select({
      id: pantryAvailabilityEvents.id,
      action: pantryAvailabilityEvents.action,
      reason: pantryAvailabilityEvents.reason,
      actorType: pantryAvailabilityEvents.actorType,
      createdAt: pantryAvailabilityEvents.createdAt,
      smcRoll: smcUsers.rollNumber,
      adminName: admins.username,
    })
    .from(pantryAvailabilityEvents)
    .leftJoin(
      smcUsers,
      and(eq(pantryAvailabilityEvents.actorType, "smc"), eq(smcUsers.id, pantryAvailabilityEvents.actorId))
    )
    .leftJoin(
      admins,
      and(eq(pantryAvailabilityEvents.actorType, "admin"), eq(admins.id, pantryAvailabilityEvents.actorId))
    )
    .orderBy(desc(pantryAvailabilityEvents.createdAt), desc(pantryAvailabilityEvents.id))
    .limit(PANTRY_EVENTS_PAGE_SIZE)
    .offset(pageOffset(page, PANTRY_EVENTS_PAGE_SIZE));

  return { rows, total: countRow?.total ?? 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// PANTRY AUDIT LOG
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The pantry `audit_log` rows (optionally one action), newest first, one page
 * plus the total. `action` must be null or a pantry audit action
 * (parsePantryAuditAction); anything else throws.
 */
export async function listPantryAudit({
  action,
  page,
}: {
  action: string | null;
  page: number;
}): Promise<{ rows: PantryAuditDbRow[]; total: number }> {
  const where = pantryAuditWhere(action);

  const [countRow] = await db.select({ total: count() }).from(auditLog).where(where);

  const rows = await db
    .select({
      id: auditLog.id,
      createdAt: auditLog.createdAt,
      actorType: auditLog.actorType,
      actorId: auditLog.actorId,
      action: auditLog.action,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      details: auditLog.details,
    })
    .from(auditLog)
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(PANTRY_AUDIT_PAGE_SIZE)
    .offset(pageOffset(page, PANTRY_AUDIT_PAGE_SIZE));

  return { rows, total: countRow?.total ?? 0 };
}
