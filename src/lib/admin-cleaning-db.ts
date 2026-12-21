/**
 * Admin cleaning oversight: reads and the schedule runner (REQ-54, REQ-55,
 * NFR-11).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by the admin cleaning pages and by
 * src/actions/cleaning-schedule.ts only.
 *
 * - Reads use the drizzle query builder, which binds `Date` params through the
 *   timestamp column and returns UTC `Date`s. Every WHERE comes from the pure
 *   `adminBookingWhere` / `adminAuditWhere` (./admin-cleaning-sql).
 * - The single write runs only the pure `buildScheduleUpsertSql` (proven on
 *   PostgreSQL 17 by tests/db/cleaning-booking.pgcheck.ts), which re-checks
 *   in SQL that the admin is active and writes the `audit_log` row in the same
 *   statement. No separate audit insert, no interactive transaction (the
 *   neon-http driver has none). `adminId` comes from the caller, which passes
 *   the verified session's id.
 *
 * Privacy: boarder roll numbers are never selected. The SMC roll number is
 * selected only to name the SMC member who acted (as audit_log already does).
 * Cleaner password hashes are never selected.
 */
import { and, asc, count, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  auditLog,
  cleanerUsers,
  cleaningRequestEvents,
  cleaningRequests,
  cleaningSettings,
  smcUsers,
  students,
} from "@/db/schema";
import { rowsOf } from "./cleaning-sql";
import { DEFAULT_CLEANING_SCHEDULE, resolveCleaningSchedule, type CleaningSchedule } from "./cleaning-rules";
import { adminAuditWhere, adminBookingWhere, buildScheduleUpsertSql } from "./admin-cleaning-sql";
import type { AdminBookingFilters } from "./admin-cleaning";

const CLEANING_SETTINGS_ID = 1;

/** Offset of a 1-based page; a bad page number means page 1. */
function pageOffset(page: number, size: number): number {
  const p = Number.isSafeInteger(page) && page >= 1 ? page : 1;
  return (p - 1) * size;
}

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULE
// ─────────────────────────────────────────────────────────────────────────────
export interface ScheduleSettingsView {
  schedule: CleaningSchedule;
  updatedAt: Date | null;
  updatedBy: string | null;
  /** True when no settings row exists and the code defaults are in force. */
  isDefault: boolean;
}

/** The current schedule with who changed it last and when. */
export async function getScheduleSettings(): Promise<ScheduleSettingsView> {
  const [row] = await db
    .select({
      firstSlotMinute: cleaningSettings.firstSlotMinute,
      dayEndMinute: cleaningSettings.dayEndMinute,
      workingDaysMask: cleaningSettings.workingDaysMask,
      horizonDays: cleaningSettings.horizonDays,
      updatedAt: cleaningSettings.updatedAt,
      updatedBy: cleaningSettings.updatedBy,
    })
    .from(cleaningSettings)
    .where(eq(cleaningSettings.id, CLEANING_SETTINGS_ID))
    .limit(1);
  if (!row) {
    return { schedule: { ...DEFAULT_CLEANING_SCHEDULE }, updatedAt: null, updatedBy: null, isDefault: true };
  }
  return {
    schedule: resolveCleaningSchedule(row),
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    isDefault: false,
  };
}

/**
 * Writes the schedule and its audit row in one statement. True when written;
 * false when the admin account is inactive or unknown (nothing written).
 */
export async function saveCleaningSchedule({
  adminId,
  schedule,
  now,
}: {
  adminId: number;
  schedule: CleaningSchedule;
  now: Date;
}): Promise<boolean> {
  const result = await db.execute(buildScheduleUpsertSql({ adminId, schedule, now }));
  return rowsOf(result).length === 1;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKINGS OVERVIEW
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_BOOKINGS_PAGE_SIZE = 25;

export interface AdminBookingRow {
  id: number;
  roomKey: string;
  status: string;
  slotStart: Date;
  bookerName: string;
  /** The cleaner who marked Active. */
  assignedName: string | null;
  /** The cleaner who marked Done. */
  doneByName: string | null;
  denyReason: string | null;
  smcNote: string | null;
  createdAt: Date;
}

/** Filtered bookings, newest slot first, one page plus the total count. */
export async function listAdminBookings(
  filters: AdminBookingFilters,
  now: Date,
  page: number
): Promise<{ rows: AdminBookingRow[]; total: number }> {
  const where = adminBookingWhere(filters, now);
  const assigned = alias(cleanerUsers, "assigned_cleaner");
  const doneBy = alias(cleanerUsers, "done_by_cleaner");

  const [countRow] = await db.select({ total: count() }).from(cleaningRequests).where(where);

  const rows = await db
    .select({
      id: cleaningRequests.id,
      roomKey: cleaningRequests.roomKey,
      status: cleaningRequests.status,
      slotStart: cleaningRequests.slotStart,
      bookerName: cleaningRequests.bookerNameSnapshot,
      assignedName: assigned.displayName,
      doneByName: doneBy.displayName,
      denyReason: cleaningRequests.denyReason,
      smcNote: cleaningRequests.smcNote,
      createdAt: cleaningRequests.createdAt,
    })
    .from(cleaningRequests)
    .leftJoin(assigned, eq(assigned.id, cleaningRequests.assignedCleanerId))
    .leftJoin(doneBy, eq(doneBy.id, cleaningRequests.doneByCleanerId))
    .where(where)
    .orderBy(desc(cleaningRequests.slotStart), desc(cleaningRequests.id))
    .limit(ADMIN_BOOKINGS_PAGE_SIZE)
    .offset(pageOffset(page, ADMIN_BOOKINGS_PAGE_SIZE));

  return { rows, total: countRow?.total ?? 0 };
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING DETAIL
// ─────────────────────────────────────────────────────────────────────────────
export interface AdminBookingEvent {
  id: number;
  createdAt: Date;
  fromStatus: string | null;
  toStatus: string;
  actorType: string;
  /** Boarder name, cleaner display name or SMC roll number; null for system. */
  actorName: string | null;
  reason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AdminBookingDetail extends AdminBookingRow {
  phone: string;
  slotEnd: Date;
  expiresAt: Date;
  activatedAt: Date | null;
  doneAt: Date | null;
  approvedAt: Date | null;
  endedAt: Date | null;
  approvedByStudentName: string | null;
  approvedBySmcRoll: string | null;
  events: AdminBookingEvent[];
}

/** One booking with its full status history; null when it does not exist. */
export async function getAdminBookingDetail(id: number): Promise<AdminBookingDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const assigned = alias(cleanerUsers, "assigned_cleaner");
  const doneBy = alias(cleanerUsers, "done_by_cleaner");

  const [req] = await db
    .select({
      id: cleaningRequests.id,
      roomKey: cleaningRequests.roomKey,
      status: cleaningRequests.status,
      slotStart: cleaningRequests.slotStart,
      bookerName: cleaningRequests.bookerNameSnapshot,
      assignedName: assigned.displayName,
      doneByName: doneBy.displayName,
      denyReason: cleaningRequests.denyReason,
      smcNote: cleaningRequests.smcNote,
      createdAt: cleaningRequests.createdAt,
      phone: cleaningRequests.phone,
      slotEnd: cleaningRequests.slotEnd,
      expiresAt: cleaningRequests.expiresAt,
      activatedAt: cleaningRequests.activatedAt,
      doneAt: cleaningRequests.doneAt,
      approvedAt: cleaningRequests.approvedAt,
      endedAt: cleaningRequests.endedAt,
      approvedByStudentName: students.name,
      approvedBySmcRoll: smcUsers.rollNumber,
    })
    .from(cleaningRequests)
    .leftJoin(assigned, eq(assigned.id, cleaningRequests.assignedCleanerId))
    .leftJoin(doneBy, eq(doneBy.id, cleaningRequests.doneByCleanerId))
    .leftJoin(students, eq(students.id, cleaningRequests.approvedByStudentId))
    .leftJoin(smcUsers, eq(smcUsers.id, cleaningRequests.approvedBySmcId))
    .where(eq(cleaningRequests.id, id))
    .limit(1);
  if (!req) return null;

  const e = cleaningRequestEvents;
  const eventRows = await db
    .select({
      id: e.id,
      createdAt: e.createdAt,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      actorType: e.actorType,
      boarderName: students.name,
      cleanerName: cleanerUsers.displayName,
      smcRoll: smcUsers.rollNumber,
      reason: e.reason,
      ipAddress: e.ipAddress,
      userAgent: e.userAgent,
    })
    .from(e)
    .leftJoin(students, and(eq(e.actorType, "boarder"), eq(students.id, e.actorId)))
    .leftJoin(cleanerUsers, and(eq(e.actorType, "cleaner"), eq(cleanerUsers.id, e.actorId)))
    .leftJoin(smcUsers, and(eq(e.actorType, "smc"), eq(smcUsers.id, e.actorId)))
    .where(eq(e.requestId, id))
    .orderBy(asc(e.createdAt), asc(e.id));

  const events: AdminBookingEvent[] = eventRows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    fromStatus: r.fromStatus,
    toStatus: r.toStatus,
    actorType: r.actorType,
    actorName: r.boarderName ?? r.cleanerName ?? r.smcRoll ?? null,
    reason: r.reason,
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
  }));

  return { ...req, events };
}

// ─────────────────────────────────────────────────────────────────────────────
// CLEANER FILTER OPTIONS
// ─────────────────────────────────────────────────────────────────────────────
/** Every cleaner account for the bookings filter. Safe columns only. */
export async function listCleanerOptions(): Promise<
  Array<{ id: number; displayName: string; isActive: boolean }>
> {
  return db
    .select({
      id: cleanerUsers.id,
      displayName: cleanerUsers.displayName,
      isActive: cleanerUsers.isActive,
    })
    .from(cleanerUsers)
    .orderBy(asc(cleanerUsers.displayName), asc(cleanerUsers.id));
}

// ─────────────────────────────────────────────────────────────────────────────
// CLEANING AUDIT LOG
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_AUDIT_PAGE_SIZE = 50;

export interface CleaningAuditRow {
  id: number;
  createdAt: Date;
  actorType: string;
  actorId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: string | null;
}

/**
 * The cleaning `audit_log` rows (optionally one action), newest first, one
 * page plus the total. `action` must be null or a CLEANING_AUDIT_ACTIONS
 * value (parseAuditActionFilter); anything else throws.
 */
export async function listCleaningAudit({
  action,
  page,
}: {
  action: string | null;
  page: number;
}): Promise<{ rows: CleaningAuditRow[]; total: number }> {
  const where = adminAuditWhere(action);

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
    .limit(ADMIN_AUDIT_PAGE_SIZE)
    .offset(pageOffset(page, ADMIN_AUDIT_PAGE_SIZE));

  return { rows, total: countRow?.total ?? 0 };
}
