/**
 * Pure builders for admin cleaning oversight (REQ-54, REQ-55, NFR-10, NFR-11).
 *
 * No DB access here: must not import @/db (only the @/db/schema table
 * objects). Rules (ADR-v3-01, ADR-v3-08 f):
 * - The schedule write binds every value as a parameter with an explicit cast;
 *   identifiers are literal and quoted. Timestamps are bound as ISO strings
 *   with `::timestamp`; never a raw Date and never the database server clock.
 * - The acting admin account is re-checked in SQL (exists and is active), and
 *   the username written to `updated_by` and `audit_log` is read fresh from
 *   `admins`, never taken from the caller.
 * - The `audit_log` row (before and after values) is chained in the same
 *   statement, so it exists exactly when the change took effect.
 * - `cleaning_requests` is never written: schedule changes never alter
 *   existing requests (ADR-v3-02, frozen `expires_at`).
 * - Read conditions bind through columns (the query-builder style the
 *   `*-db.ts` reads use); dates reach SQL only through `gte`/`lt`/`lte` on
 *   timestamp columns, which bind them as ISO strings.
 */
import { and, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { auditLog, cleaningRequestEvents, cleaningRequests } from "@/db/schema";
import {
  addDaysIST,
  isIstDateString,
  isValidSchedule,
  istInstant,
  type CleaningSchedule,
} from "./cleaning-rules";
import {
  ADMIN_STATUS_FILTERS,
  CLEANING_AUDIT_ACTIONS,
  SCHEDULE_AUDIT_ACTION,
  SCHEDULE_AUDIT_TARGET,
  normalizeRoomFilter,
  type AdminBookingFilters,
} from "./admin-cleaning";

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION HELPERS (as in cleaning-sql.ts)
// ─────────────────────────────────────────────────────────────────────────────
const INT4_MAX = 2147483647;

/** The single `cleaning_settings` row id (CHECK cleaning_settings_singleton). */
const SETTINGS_ROW_ID = 1;

function assertPositiveInt4(v: number, label: string): void {
  if (!Number.isSafeInteger(v) || v <= 0 || v > INT4_MAX) {
    throw new Error(`Invalid ${label}`);
  }
}

function assertValidDate(d: Date, label: string): void {
  if (!(d instanceof Date) || !Number.isFinite(d.getTime())) {
    throw new Error(`Invalid ${label}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULE WRITE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Writes the single `cleaning_settings` row (inserts it when missing, updates
 * it otherwise) and chains its `audit_log` row in one statement.
 *
 * Every CTE sees the snapshot from before the statement, so `prev` holds the
 * old values (NULL `before` when there was no row and the code defaults were
 * in force). An inactive or unknown admin makes `adm` empty: nothing is
 * inserted and nothing is audited (0 rows). Existing requests keep their
 * `expires_at` and slots: `cleaning_requests` is never touched.
 * 1 row (the settings id) when written; 0 rows otherwise.
 */
export function buildScheduleUpsertSql({
  adminId,
  schedule,
  now,
}: {
  adminId: number;
  schedule: CleaningSchedule;
  now: Date;
}): SQL {
  assertPositiveInt4(adminId, "admin id");
  assertValidDate(now, "now");
  if (schedule === null || typeof schedule !== "object" || !isValidSchedule(schedule)) {
    throw new Error("Invalid schedule");
  }
  const { firstSlotMinute: f, dayEndMinute: e, workingDaysMask: m, horizonDays: h } = schedule;
  const nowIso = now.toISOString();
  const kFirst = sql`${"firstSlotMinute"}::text`;
  const kEnd = sql`${"dayEndMinute"}::text`;
  const kMask = sql`${"workingDaysMask"}::text`;
  const kHorizon = sql`${"horizonDays"}::text`;

  return sql`WITH adm AS (
  SELECT a."username" FROM "admins" a WHERE a."id" = ${adminId}::integer AND a."is_active" = true
), prev AS (
  SELECT s."first_slot_minute", s."day_end_minute", s."working_days_mask", s."horizon_days"
  FROM "cleaning_settings" s WHERE s."id" = ${SETTINGS_ROW_ID}::integer
), up AS (
  INSERT INTO "cleaning_settings" ("id", "first_slot_minute", "day_end_minute", "working_days_mask", "horizon_days", "updated_at", "updated_by")
  SELECT ${SETTINGS_ROW_ID}::integer, ${f}::smallint, ${e}::smallint, ${m}::smallint, ${h}::smallint, ${nowIso}::timestamp, adm."username" FROM adm
  ON CONFLICT ("id") DO UPDATE SET "first_slot_minute" = EXCLUDED."first_slot_minute", "day_end_minute" = EXCLUDED."day_end_minute",
    "working_days_mask" = EXCLUDED."working_days_mask", "horizon_days" = EXCLUDED."horizon_days",
    "updated_at" = EXCLUDED."updated_at", "updated_by" = EXCLUDED."updated_by"
  RETURNING "id"
), au AS (
  INSERT INTO "audit_log" ("actor_type", "actor_id", "action", "target_type", "target_id", "details", "created_at")
  SELECT ${"admin"}::varchar, adm."username", ${SCHEDULE_AUDIT_ACTION}::varchar, ${SCHEDULE_AUDIT_TARGET}::varchar, up."id"::text,
    json_build_object(
      ${"before"}::text, (SELECT json_build_object(${kFirst}, p."first_slot_minute", ${kEnd}, p."day_end_minute", ${kMask}, p."working_days_mask", ${kHorizon}, p."horizon_days") FROM prev p),
      ${"after"}::text, json_build_object(${kFirst}, ${f}::smallint, ${kEnd}, ${e}::smallint, ${kMask}, ${m}::smallint, ${kHorizon}, ${h}::smallint)
    )::text,
    ${nowIso}::timestamp
  FROM up CROSS JOIN adm
)
SELECT "id" FROM up`;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKINGS FILTER
// ─────────────────────────────────────────────────────────────────────────────
/**
 * WHERE condition for the admin bookings overview; undefined when no filter is
 * set. Dates are IST and inclusive (to-date runs to the next IST midnight).
 * The cleaner filter matches the assigned cleaner, the cleaner who marked
 * Done, or any cleaner status event (for example a denial). Status "delayed"
 * is a booked request whose slot has started.
 *
 * Callers pass parsed filters (parseBookingFilters); a bad shape throws, which
 * means a bug.
 */
export function adminBookingWhere(filters: AdminBookingFilters, now: Date): SQL | undefined {
  assertValidDate(now, "now");
  const { from, to, room, cleanerId, status } = filters;
  if (from !== null && !isIstDateString(from)) throw new Error("Invalid from date");
  if (to !== null && !isIstDateString(to)) throw new Error("Invalid to date");
  if (room !== null && (typeof room !== "string" || normalizeRoomFilter(room) !== room)) {
    throw new Error("Invalid room");
  }
  if (cleanerId !== null) assertPositiveInt4(cleanerId, "cleaner id");
  if (status !== null && !(ADMIN_STATUS_FILTERS as readonly string[]).includes(status)) {
    throw new Error("Invalid status");
  }

  const conds: SQL[] = [];
  if (from !== null) conds.push(gte(cleaningRequests.slotStart, istInstant(from, 0)));
  if (to !== null) conds.push(lt(cleaningRequests.slotStart, istInstant(addDaysIST(to, 1), 0)));
  if (room !== null) conds.push(eq(cleaningRequests.roomKey, room));
  if (cleanerId !== null) {
    const byEvent = sql`exists (select 1 from ${cleaningRequestEvents} where ${and(
      eq(cleaningRequestEvents.requestId, cleaningRequests.id),
      eq(cleaningRequestEvents.actorType, "cleaner"),
      eq(cleaningRequestEvents.actorId, cleanerId)
    )})`;
    const cond = or(
      eq(cleaningRequests.assignedCleanerId, cleanerId),
      eq(cleaningRequests.doneByCleanerId, cleanerId),
      byEvent
    );
    if (cond !== undefined) conds.push(cond);
  }
  if (status !== null) {
    if (status === "delayed") {
      const cond = and(eq(cleaningRequests.status, "booked"), lte(cleaningRequests.slotStart, now));
      if (cond !== undefined) conds.push(cond);
    } else {
      conds.push(eq(cleaningRequests.status, status));
    }
  }
  return conds.length === 0 ? undefined : and(...conds);
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT FILTER
// ─────────────────────────────────────────────────────────────────────────────
/** `audit_log` rows of the cleaning actions only, optionally one of them (else throws). */
export function adminAuditWhere(action: string | null): SQL {
  const inCleaning = inArray(auditLog.action, [...CLEANING_AUDIT_ACTIONS]);
  if (action === null) return inCleaning;
  if (typeof action !== "string" || !CLEANING_AUDIT_ACTIONS.includes(action)) {
    throw new Error("Invalid audit action");
  }
  const cond = and(inCleaning, eq(auditLog.action, action));
  if (cond === undefined) throw new Error("Invalid audit action");
  return cond;
}
