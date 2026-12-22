/**
 * Pure SQL builders for room-cleaning writes (REQ-45, REQ-46, NFR-10, NFR-11).
 *
 * No DB access here: every function returns a drizzle `SQL` for the caller to
 * run with `db.execute` or inside `db.batch`. Rules (ADR-v3-01, ADR-v3-06):
 * - Every value is a bound parameter with an explicit cast; identifiers are
 *   literal and quoted, as in canteen-orders-db.ts buildInsertOrderSql.
 * - Timestamps are bound as ISO strings with `::timestamp` and compared with a
 *   bound "now" param. Never a raw Date object (stored 5:30 off on an IST
 *   machine) and never the database server clock (session TimeZone dependent).
 * - Status lists come from cleaning-rules.ts, never hardcoded.
 * - The room is derived in SQL from the fresh `students` row, never from the
 *   caller (the boarder JWT snapshots block/room for 14 days).
 * - Each write chains its `cleaning_request_events` row in the same statement.
 * - Cleaner builders (mark Active, Mark as done, Cancel booking, disable and
 *   re-enable a slot) take the cleaner id from the verified session and
 *   re-check in SQL that the cleaner account is still active. They never take
 *   a room, a status or a target cleaner from the caller.
 * - Notifications are chained in the same statement as the transition, with
 *   kinds taken only from `notificationsFor` (cleaning-rules.ts): occupants
 *   are the current active roster rows of the room (fresh, at event time),
 *   cleaners are every active cleaner. They read the transition's RETURNING
 *   rows, so they exist exactly when the transition won.
 * - Approval and SMC resolution never touch `done_at` (the cooldown counts
 *   from the IST Done date); SMC resolution chains its `audit_log` row in the
 *   same statement, so it is audited exactly when the decision took effect.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  CLEANING_NOTE_MAX,
  COOLDOWN_DAYS,
  OPEN_STATUSES,
  SLOT_MINUTES,
  SLOT_RELEASING_STATUSES,
  addDaysIST,
  allowedFromStates,
  istDateOf,
  istInstant,
  notificationsFor,
  type CleaningActor,
  type CleaningStatus,
  type TransitionNotifications,
} from "./cleaning-rules";

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────
/** First key of `pg_advisory_xact_lock(namespace, slot epoch minutes)`. */
export const CLEANING_LOCK_NAMESPACE = 7301;

/** Partial unique indexes on `cleaning_requests` (drizzle/0004_cleaning_v3.sql). */
export const CLEANING_UNIQUE_CONSTRAINTS = {
  slotHeld: "cleaning_requests_slot_held_uq",
  roomOpen: "cleaning_requests_room_open_uq",
} as const;

const MINUTE_MS = 60_000;
const INT4_MAX = 2147483647;

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION HELPERS
// ─────────────────────────────────────────────────────────────────────────────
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

function assertWholeMinute(d: Date, label: string): void {
  assertValidDate(d, label);
  if (d.getTime() % MINUTE_MS !== 0) throw new Error(`Invalid ${label}`);
}

function statusList(list: readonly CleaningStatus[]): SQL {
  if (list.length === 0) throw new Error("Empty status list");
  return sql.join(
    list.map((s) => sql`${s}::varchar`),
    sql`, `
  );
}

/** Room key of the fresh, active roster row, derived in SQL. */
function roomKeyOfStudent(studentId: number): SQL {
  return sql`(SELECT upper(trim(s."block")) || '-' || upper(trim(s."room_number")) FROM "students" s WHERE s."id" = ${studentId}::integer AND s."is_active" = true)`;
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATION FAN-OUT
// ─────────────────────────────────────────────────────────────────────────────
/** CTE a fan-out reads: the transition's own RETURNING rows (`id`, `room_key`). */
type NotifySource = "ins" | "upd";
const SOURCE: Record<NotifySource, SQL> = { ins: sql`ins`, upd: sql`upd` };

/** The kinds a transition sends; throws when `notificationsFor` has no entry. */
function transitionNotifications(
  from: CleaningStatus | null,
  to: CleaningStatus,
  actor: CleaningActor
): TransitionNotifications {
  const n = notificationsFor(from, to, actor);
  if (n === null) throw new Error(`No notifications entry for ${from ?? "new"} to ${to} by ${actor}`);
  return n;
}

/** One notification per current active occupant of the source row's room. */
function notifyOccupants({
  source,
  kind,
  detail,
  nowIso,
  excludeStudentId,
}: {
  source: NotifySource;
  kind: string;
  detail: string | null;
  nowIso: string;
  excludeStudentId?: number;
}): SQL {
  const exclude =
    typeof excludeStudentId === "number" ? sql`
    AND s."id" <> ${excludeStudentId}::integer` : sql``;
  return sql`INSERT INTO "notifications" ("recipient_type", "student_id", "request_id", "kind", "detail", "created_at")
  SELECT ${"student"}::varchar, s."id", src."id", ${kind}::varchar, ${detail}::varchar, ${nowIso}::timestamp
  FROM ${SOURCE[source]} src JOIN "students" s ON s."is_active" = true
    AND upper(trim(s."block")) || '-' || upper(trim(s."room_number")) = src."room_key"${exclude}`;
}

/** One notification per active cleaner (shared pool). */
function notifyCleaners({ source, kind, nowIso }: { source: NotifySource; kind: string; nowIso: string }): SQL {
  return sql`INSERT INTO "notifications" ("recipient_type", "cleaner_id", "request_id", "kind", "created_at")
  SELECT ${"cleaner"}::varchar, c."id", src."id", ${kind}::varchar, ${nowIso}::timestamp
  FROM ${SOURCE[source]} src CROSS JOIN "cleaner_users" c WHERE c."is_active" = true`;
}

/**
 * Extra CTEs (`, nb AS (…)`, `, nc AS (…)`) for a transition's notifications;
 * empty for null kinds. The acting student is left out only when
 * `n.excludeActor` is true (then `actorStudentId` is required).
 */
function fanOut(
  n: TransitionNotifications,
  {
    source,
    nowIso,
    detail = null,
    actorStudentId,
  }: { source: NotifySource; nowIso: string; detail?: string | null; actorStudentId?: number }
): SQL {
  const parts: SQL[] = [];
  if (n.student !== null) {
    if (n.excludeActor && actorStudentId === undefined) throw new Error("Acting student required");
    const excludeStudentId = n.excludeActor ? actorStudentId : undefined;
    parts.push(sql`, nb AS (
  ${notifyOccupants({ source, kind: n.student, detail, nowIso, excludeStudentId })}
)`);
  }
  if (n.cleaner !== null) {
    parts.push(sql`, nc AS (
  ${notifyCleaners({ source, kind: n.cleaner, nowIso })}
)`);
  }
  return sql.join(parts, sql``);
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOT LOCK
// ─────────────────────────────────────────────────────────────────────────────
/** Epoch minutes of a slot start: the second advisory-lock key. */
export function slotLockKey(slotStart: Date): number {
  const ms = slotStart instanceof Date ? slotStart.getTime() : Number.NaN;
  if (!Number.isFinite(ms) || ms % MINUTE_MS !== 0) throw new Error("Invalid slot start");
  const key = ms / MINUTE_MS;
  if (key > INT4_MAX) throw new Error("Invalid slot start");
  return key;
}

/**
 * Transaction-scoped slot lock. Run it as the FIRST item of a `db.batch`, so
 * the guarded statement after it takes its snapshot once the lock is held
 * (a lock inside the same statement does not help: its snapshot predates the
 * wait). Booking uses it, and Phase 3's disable-slot statement MUST use this
 * same builder so book and disable serialise on the same key.
 */
export function buildSlotLockSql(slotStart: Date): SQL {
  return sql`SELECT pg_advisory_xact_lock(${CLEANING_LOCK_NAMESPACE}::integer, ${slotLockKey(slotStart)}::integer)`;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Deliberately no room, name or block field: the statement reads them from
 * the fresh `students` row.
 */
export interface BookingInsertInput {
  studentId: number;
  phone: string;
  slotStart: Date;
  expiresAt: Date;
  horizonEnd: Date;
  now: Date;
}

const PHONE_RE = /^[6-9]\d{9}$/;

/**
 * Guarded booking INSERT. Returns `id, room_key` for 1 row when booked, 0 rows
 * when a guard refused (past, outside horizon, disabled, slot held, room has an
 * open request, cooldown), or raises 23505 on a lost race (see bookingConflictOf).
 * Working day and "is a generated slot" are validated by the caller.
 */
export function buildBookingInsertSql(input: BookingInsertInput): SQL {
  const { studentId, phone, slotStart, expiresAt, horizonEnd, now } = input;
  assertPositiveInt4(studentId, "student id");
  if (typeof phone !== "string" || !PHONE_RE.test(phone)) throw new Error("Invalid phone");
  assertWholeMinute(slotStart, "slot start");
  assertValidDate(expiresAt, "expiry");
  assertValidDate(horizonEnd, "horizon end");
  assertValidDate(now, "now");
  if (expiresAt.getTime() < slotStart.getTime() + SLOT_MINUTES * MINUTE_MS) {
    throw new Error("Invalid expiry");
  }
  if (horizonEnd.getTime() <= now.getTime()) throw new Error("Invalid horizon end");

  const slotIso = slotStart.toISOString();
  const slotIstDate = istDateOf(slotStart);
  const expiresIso = expiresAt.toISOString();
  const horizonEndIso = horizonEnd.toISOString();
  const nowIso = now.toISOString();
  const booked: CleaningStatus = "booked";
  const completed: CleaningStatus = "completed";
  const notify = transitionNotifications(null, booked, "boarder");

  return sql`WITH me AS (
  SELECT s."id", s."name", upper(trim(s."block")) || '-' || upper(trim(s."room_number")) AS room_key
  FROM "students" s WHERE s."id" = ${studentId}::integer AND s."is_active" = true
), ins AS (
  INSERT INTO "cleaning_requests" ("room_key", "booked_by_student_id", "booker_name_snapshot", "phone", "slot_start", "slot_end", "expires_at", "status", "created_at", "updated_at")
  SELECT me.room_key, me."id", me."name", ${phone}::varchar, ${slotIso}::timestamp, ${slotIso}::timestamp + interval '20 minutes', ${expiresIso}::timestamp, ${booked}::varchar, ${nowIso}::timestamp, ${nowIso}::timestamp
  FROM me
  WHERE ${slotIso}::timestamp > ${nowIso}::timestamp
    AND ${slotIso}::timestamp < ${horizonEndIso}::timestamp
    AND NOT EXISTS (SELECT 1 FROM "cleaning_slot_blocks" b WHERE b."slot_start" = ${slotIso}::timestamp AND b."enabled_at" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "cleaning_requests" r WHERE r."slot_start" = ${slotIso}::timestamp AND r."status" NOT IN (${statusList(SLOT_RELEASING_STATUSES)}))
    AND NOT EXISTS (SELECT 1 FROM "cleaning_requests" r WHERE r."room_key" = me.room_key AND r."status" IN (${statusList(OPEN_STATUSES)}))
    AND NOT EXISTS (SELECT 1 FROM "cleaning_requests" r WHERE r."room_key" = me.room_key AND r."status" = ${completed}::varchar
      AND ((r."done_at" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date + ${COOLDOWN_DAYS}::integer > ${slotIstDate}::date)
  RETURNING "id", "room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "created_at")
  SELECT ins."id", NULL, ${booked}::varchar, ${"boarder"}::varchar, ${studentId}::integer, ${nowIso}::timestamp FROM ins
)${fanOut(notify, { source: "ins", nowIso, actorStudentId: studentId })}
SELECT "id", "room_key" FROM ins`;
}

// ─────────────────────────────────────────────────────────────────────────────
// BOARDER CANCEL
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Boarder cancels their room's booking before the slot starts. 1 row when
 * cancelled; 0 rows when not theirs, not booked any more, or already started.
 */
export function buildBoarderCancelSql({
  studentId,
  requestId,
  now,
}: {
  studentId: number;
  requestId: number;
  now: Date;
}): SQL {
  const to: CleaningStatus = "cancelled_by_boarder";
  const from = allowedFromStates(to, "boarder");
  if (from.length !== 1) throw new Error("Boarder cancel must have exactly one from-state");
  const notify = transitionNotifications(from[0], to, "boarder");
  assertPositiveInt4(studentId, "student id");
  assertPositiveInt4(requestId, "request id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "ended_at" = ${nowIso}::timestamp, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)}) AND r."slot_start" > ${nowIso}::timestamp
    AND r."room_key" = ${roomKeyOfStudent(studentId)}
  RETURNING r."id", r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"boarder"}::varchar, ${studentId}::integer, ${nowIso}::timestamp FROM upd
)${fanOut(notify, { source: "upd", nowIso, actorStudentId: studentId })}
SELECT "id" FROM upd`;
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPIRY SWEEP
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Lazy sweep: every booked or active request whose `expires_at` has passed
 * becomes `expired` (system actor, no cooldown). Returns `id, old_status`.
 */
export function buildExpirySweepSql(now: Date): SQL {
  const to: CleaningStatus = "expired";
  const from = allowedFromStates(to, "system");
  if (from.length === 0) throw new Error("Expiry sweep has no from-states");
  const notify = transitionNotifications(from[0], to, "system");
  for (const f of from) {
    const other = transitionNotifications(f, to, "system");
    if (
      other.student !== notify.student ||
      other.cleaner !== notify.cleaner ||
      other.excludeActor !== notify.excludeActor
    ) {
      throw new Error("Expiry notifications differ by from-state");
    }
  }
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH cand AS (
  SELECT "id", "status" AS old_status FROM "cleaning_requests"
  WHERE "status" IN (${statusList(from)}) AND "expires_at" <= ${nowIso}::timestamp ORDER BY "id" FOR UPDATE
), upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "ended_at" = ${nowIso}::timestamp, "updated_at" = ${nowIso}::timestamp
  FROM cand WHERE r."id" = cand."id" AND r."status" IN (${statusList(from)})
  RETURNING r."id", cand.old_status, r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "created_at")
  SELECT upd."id", upd.old_status, ${to}::varchar, ${"system"}::varchar, NULL, ${nowIso}::timestamp FROM upd
)${fanOut(notify, { source: "upd", nowIso })}
SELECT "id", old_status FROM upd`;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLEANER TRANSITIONS & AVAILABILITY
// ─────────────────────────────────────────────────────────────────────────────
/** Longest optional reason a cleaner may give when cancelling a booking. */
export const DENY_REASON_MAX = 200;

/** The acting cleaner account still exists and is active (re-checked in SQL). */
function activeCleaner(cleanerId: number): SQL {
  return sql`EXISTS (SELECT 1 FROM "cleaner_users" c WHERE c."id" = ${cleanerId}::integer AND c."is_active" = true)`;
}

/** The single from-state a cleaner may move a request from into `to`. */
function cleanerFromStates(to: CleaningStatus): CleaningStatus[] {
  const from = allowedFromStates(to, "cleaner");
  if (from.length !== 1) throw new Error(`Cleaner ${to} must have exactly one from-state`);
  return from;
}

interface CleanerRequestInput {
  cleanerId: number;
  requestId: number;
  now: Date;
}

function assertCleanerRequestInput({ cleanerId, requestId, now }: CleanerRequestInput): void {
  assertPositiveInt4(cleanerId, "cleaner id");
  assertPositiveInt4(requestId, "request id");
  assertValidDate(now, "now");
}

/**
 * Cleaner marks a booked request Active and becomes its assigned cleaner.
 * 1 row when activated; 0 rows when not booked any more, past its day end,
 * not on today's IST date, or the cleaner account is inactive.
 *
 * Same-IST-day window (planning decision): a booking can be marked Active only
 * on its own slot day (early on that day is fine, a later or earlier day is
 * not), so an Active request can never sit past its own day end.
 *
 * Mark as Active notifies nobody (`notificationsFor` gives null and null).
 */
export function buildCleanerActivateSql(input: CleanerRequestInput): SQL {
  const to: CleaningStatus = "active";
  const from = cleanerFromStates(to);
  const silent = transitionNotifications(from[0], to, "cleaner");
  if (silent.student !== null || silent.cleaner !== null) throw new Error("Mark as Active must notify nobody");
  assertCleanerRequestInput(input);
  const { cleanerId, requestId, now } = input;
  const nowIso = now.toISOString();
  const today = istDateOf(now);
  const dayStartIso = istInstant(today, 0).toISOString();
  const nextDayStartIso = istInstant(addDaysIST(today, 1), 0).toISOString();

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "assigned_cleaner_id" = ${cleanerId}::integer, "activated_at" = ${nowIso}::timestamp, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)}) AND r."expires_at" > ${nowIso}::timestamp
    AND r."slot_start" >= ${dayStartIso}::timestamp AND r."slot_start" < ${nextDayStartIso}::timestamp
    AND ${activeCleaner(cleanerId)}
  RETURNING r."id"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"cleaner"}::varchar, ${cleanerId}::integer, ${nowIso}::timestamp FROM upd
)
SELECT "id" FROM upd`;
}

/**
 * Mark as done: active to pending_approval. ANY active cleaner may do this
 * (2026-12-20 decision); it is recorded as `done_by_cleaner_id`, and the
 * cleaner who marked Active stays assigned. 1 row when done; 0 rows when not
 * active any more, past its day end, or the cleaner account is inactive.
 */
export function buildCleanerDoneSql(input: CleanerRequestInput): SQL {
  const to: CleaningStatus = "pending_approval";
  const from = cleanerFromStates(to);
  const notify = transitionNotifications(from[0], to, "cleaner");
  assertCleanerRequestInput(input);
  const { cleanerId, requestId, now } = input;
  const nowIso = now.toISOString();

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "done_at" = ${nowIso}::timestamp, "done_by_cleaner_id" = ${cleanerId}::integer, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)}) AND r."expires_at" > ${nowIso}::timestamp
    AND ${activeCleaner(cleanerId)}
  RETURNING r."id", r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"cleaner"}::varchar, ${cleanerId}::integer, ${nowIso}::timestamp FROM upd
)${fanOut(notify, { source: "upd", nowIso })}
SELECT "id" FROM upd`;
}

/**
 * Cancel booking (deny): booked to denied_by_cleaner, with an optional reason
 * (callers normalise: trimmed, non-empty, at most DENY_REASON_MAX, else null).
 * When `slotStart` is given the request must also be on that slot (deny and
 * close: the batched disable targets the same slot). 1 row when denied.
 */
export function buildCleanerDenySql(
  input: CleanerRequestInput & { reason: string | null; slotStart?: Date }
): SQL {
  const to: CleaningStatus = "denied_by_cleaner";
  const from = cleanerFromStates(to);
  const notify = transitionNotifications(from[0], to, "cleaner");
  assertCleanerRequestInput(input);
  const { cleanerId, requestId, reason, now, slotStart } = input;
  if (reason !== null) {
    if (typeof reason !== "string" || reason.trim().length === 0 || reason.length > DENY_REASON_MAX) {
      throw new Error("Invalid reason");
    }
  }
  if (slotStart !== undefined) assertWholeMinute(slotStart, "slot start");
  const nowIso = now.toISOString();
  const slotGuard =
    slotStart === undefined ? sql`` : sql` AND r."slot_start" = ${slotStart.toISOString()}::timestamp`;

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "deny_reason" = ${reason}::varchar, "ended_at" = ${nowIso}::timestamp, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)}) AND r."expires_at" > ${nowIso}::timestamp${slotGuard}
    AND ${activeCleaner(cleanerId)}
  RETURNING r."id", r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "reason", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"cleaner"}::varchar, ${cleanerId}::integer, ${reason}::varchar, ${nowIso}::timestamp FROM upd
)${fanOut(notify, { source: "upd", nowIso, detail: reason })}
SELECT "id" FROM upd`;
}

/**
 * Disable a slot hostel-wide. Returns `id` for 1 row when disabled; 0 rows
 * when the slot is past, outside the horizon, already disabled, held by a
 * request, or the cleaner account is inactive.
 *
 * Run ONLY as
 * `db.batch([db.execute(buildSlotLockSql(slot)), db.execute(buildDisableSlotSql(...))])`
 * so disable and book serialise on the same slot lock (write skew, ADR-v3-06).
 * A slot held by any non-releasing request (booked, active, pending_approval,
 * completed, expired, cancelled_by_smc) is refused: bookings are never
 * silently removed and Active or finished requests are never affected.
 */
export function buildDisableSlotSql({
  cleanerId,
  slotStart,
  now,
  horizonEnd,
}: {
  cleanerId: number;
  slotStart: Date;
  now: Date;
  horizonEnd: Date;
}): SQL {
  assertPositiveInt4(cleanerId, "cleaner id");
  assertWholeMinute(slotStart, "slot start");
  assertValidDate(now, "now");
  assertValidDate(horizonEnd, "horizon end");
  if (horizonEnd.getTime() <= now.getTime()) throw new Error("Invalid horizon end");
  const slotIso = slotStart.toISOString();
  const nowIso = now.toISOString();
  const horizonEndIso = horizonEnd.toISOString();

  return sql`INSERT INTO "cleaning_slot_blocks" ("slot_start", "disabled_by_cleaner_id", "disabled_at")
SELECT ${slotIso}::timestamp, c."id", ${nowIso}::timestamp FROM "cleaner_users" c
WHERE c."id" = ${cleanerId}::integer AND c."is_active" = true
  AND ${slotIso}::timestamp > ${nowIso}::timestamp AND ${slotIso}::timestamp < ${horizonEndIso}::timestamp
  AND NOT EXISTS (SELECT 1 FROM "cleaning_requests" r WHERE r."slot_start" = ${slotIso}::timestamp AND r."status" NOT IN (${statusList(SLOT_RELEASING_STATUSES)}))
  AND NOT EXISTS (SELECT 1 FROM "cleaning_slot_blocks" b WHERE b."slot_start" = ${slotIso}::timestamp AND b."enabled_at" IS NULL)
ON CONFLICT ("slot_start") WHERE "enabled_at" IS NULL DO NOTHING
RETURNING "id"`;
}

/**
 * Re-enable a disabled future slot (any active cleaner). History is kept:
 * the block row gets `enabled_at` and `enabled_by_cleaner_id`, never a DELETE.
 * No lock needed: a racing booking can only be refused, never doubled.
 */
export function buildEnableSlotSql({
  cleanerId,
  slotStart,
  now,
}: {
  cleanerId: number;
  slotStart: Date;
  now: Date;
}): SQL {
  assertPositiveInt4(cleanerId, "cleaner id");
  assertWholeMinute(slotStart, "slot start");
  assertValidDate(now, "now");
  const slotIso = slotStart.toISOString();
  const nowIso = now.toISOString();

  return sql`UPDATE "cleaning_slot_blocks" b SET "enabled_at" = ${nowIso}::timestamp, "enabled_by_cleaner_id" = ${cleanerId}::integer
WHERE b."slot_start" = ${slotIso}::timestamp AND b."enabled_at" IS NULL AND b."slot_start" > ${nowIso}::timestamp
  AND ${activeCleaner(cleanerId)}
RETURNING b."id"`;
}

// ─────────────────────────────────────────────────────────────────────────────
// APPROVAL, SMC RESOLUTION & READ STATE
// ─────────────────────────────────────────────────────────────────────────────
/** `cleaning_request_events.ip_address` is varchar(45). */
export const APPROVAL_IP_MAX = 45;
/** Longest user agent kept on an approval event. */
export const APPROVAL_UA_MAX = 512;

function normaliseMeta(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (t.length === 0 || t.toLowerCase() === "unknown") return null;
  return t.slice(0, max);
}

/**
 * Client IP and user agent for an approval event: trimmed, null for a
 * non-string, empty or "unknown" value, truncated to the column limits.
 * Never throws.
 */
export function approvalClientMeta(
  ip: unknown,
  userAgent: unknown
): { ip: string | null; userAgent: string | null } {
  return { ip: normaliseMeta(ip, APPROVAL_IP_MAX), userAgent: normaliseMeta(userAgent, APPROVAL_UA_MAX) };
}

function assertOptionalText(v: string | null, max: number, label: string): void {
  if (v === null) return;
  if (typeof v !== "string" || v.length > max) throw new Error(`Invalid ${label}`);
}

/**
 * Boarder approval: pending_approval to completed by EITHER current occupant
 * (the room comes from the fresh roster row via `roomKeyOfStudent`, which
 * requires `is_active`; the booker is not required). Never auto-completes.
 * Records the approver, time, IP and user agent, and chains the status event
 * and the notifications (the approving boarder is left out). `done_at` is
 * untouched, so the 14-day cooldown still counts from the IST Done date.
 * 1 row when approved; 0 rows when not pending any more or not their room.
 */
export function buildBoarderApproveSql({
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
}): SQL {
  const to: CleaningStatus = "completed";
  const from = allowedFromStates(to, "boarder");
  if (from.length !== 1 || from[0] !== "pending_approval") {
    throw new Error("Boarder approval must move from pending_approval only");
  }
  const notify = transitionNotifications(from[0], to, "boarder");
  assertPositiveInt4(studentId, "student id");
  assertPositiveInt4(requestId, "request id");
  assertValidDate(now, "now");
  assertOptionalText(ip, APPROVAL_IP_MAX, "ip address");
  assertOptionalText(userAgent, APPROVAL_UA_MAX, "user agent");
  const nowIso = now.toISOString();

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, "approved_at" = ${nowIso}::timestamp, "approved_by_student_id" = ${studentId}::integer, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)})
    AND r."room_key" = ${roomKeyOfStudent(studentId)}
  RETURNING r."id", r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "ip_address", "user_agent", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"boarder"}::varchar, ${studentId}::integer, ${ip}::varchar, ${userAgent}::text, ${nowIso}::timestamp FROM upd
)${fanOut(notify, { source: "upd", nowIso, actorStudentId: studentId })}
SELECT "id" FROM upd`;
}

export const SMC_DECISIONS = ["cleaned", "cancel"] as const;
export type SmcDecision = (typeof SMC_DECISIONS)[number];

/** `audit_log.action` for each SMC decision. */
export const SMC_AUDIT_ACTIONS = {
  cleaned: "cleaning_smc_cleaned",
  cancel: "cleaning_smc_cancelled",
} as const;

/**
 * SMC resolves a pending approval: Cleaned (completed, approved by SMC; the
 * cooldown counts from `done_at`) or Cancel cleaning (cancelled_by_smc with an
 * optional note; no cooldown). Re-checks in SQL that the SMC account is
 * active, and chains the status event, the notifications and the `audit_log`
 * row (actor id read fresh from `smc_users`), so the audit row exists exactly
 * when the decision took effect. 1 row when resolved; 0 rows otherwise.
 */
export function buildSmcResolveSql({
  smcUserId,
  requestId,
  decision,
  note,
  now,
}: {
  smcUserId: number;
  requestId: number;
  decision: SmcDecision;
  note: string | null;
  now: Date;
}): SQL {
  if (!(SMC_DECISIONS as readonly string[]).includes(decision)) throw new Error("Invalid decision");
  if (decision === "cleaned") {
    if (note !== null) throw new Error("Invalid note");
  } else if (note !== null) {
    if (
      typeof note !== "string" ||
      note.length === 0 ||
      note.trim() !== note ||
      note.length > CLEANING_NOTE_MAX
    ) {
      throw new Error("Invalid note");
    }
  }
  const to: CleaningStatus = decision === "cleaned" ? "completed" : "cancelled_by_smc";
  const from = allowedFromStates(to, "smc");
  if (from.length !== 1 || from[0] !== "pending_approval") {
    throw new Error("SMC resolution must move from pending_approval only");
  }
  const notify = transitionNotifications(from[0], to, "smc");
  assertPositiveInt4(smcUserId, "smc user id");
  assertPositiveInt4(requestId, "request id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();
  const outcome =
    decision === "cleaned"
      ? sql`"approved_at" = ${nowIso}::timestamp, "approved_by_smc_id" = ${smcUserId}::integer`
      : sql`"smc_note" = ${note}::varchar, "ended_at" = ${nowIso}::timestamp`;

  return sql`WITH upd AS (
  UPDATE "cleaning_requests" r SET "status" = ${to}::varchar, ${outcome}, "updated_at" = ${nowIso}::timestamp
  WHERE r."id" = ${requestId}::integer AND r."status" IN (${statusList(from)})
    AND EXISTS (SELECT 1 FROM "smc_users" u WHERE u."id" = ${smcUserId}::integer AND u."is_active" = true)
  RETURNING r."id", r."room_key"
), ev AS (
  INSERT INTO "cleaning_request_events" ("request_id", "from_status", "to_status", "actor_type", "actor_id", "reason", "created_at")
  SELECT upd."id", ${from[0]}::varchar, ${to}::varchar, ${"smc"}::varchar, ${smcUserId}::integer, ${note}::varchar, ${nowIso}::timestamp FROM upd
), au AS (
  INSERT INTO "audit_log" ("actor_type", "actor_id", "action", "target_type", "target_id", "details", "created_at")
  SELECT ${"smc"}::varchar, ${"smc:"}::varchar || u."roll_number", ${SMC_AUDIT_ACTIONS[decision]}::varchar, ${"cleaning_request"}::varchar, upd."id"::text,
    json_build_object(${"roomKey"}::text, upd."room_key", ${"decision"}::text, ${decision}::text, ${"note"}::text, ${note}::varchar)::text, ${nowIso}::timestamp
  FROM upd JOIN "smc_users" u ON u."id" = ${smcUserId}::integer
)${fanOut(notify, { source: "upd", nowIso, detail: note })}
SELECT "id" FROM upd`;
}

export type NotificationRecipient = "student" | "cleaner";

/** Fixed recipient column fragments; never caller text. */
const RECIPIENT_COLUMN: Record<NotificationRecipient, SQL> = {
  student: sql`n."student_id"`,
  cleaner: sql`n."cleaner_id"`,
};

/**
 * Mark one recipient's unread notifications read, up to and including
 * `upToId` (what the page showed). Returns the ids marked.
 * Scoped to cleaning rows so it never marks pantry notifications read (ADR-v4-01, v4.0 Plan 1.4).
 */
export function buildMarkNotificationsReadSql({
  recipient,
  recipientId,
  upToId,
  now,
}: {
  recipient: NotificationRecipient;
  recipientId: number;
  upToId: number;
  now: Date;
}): SQL {
  if (
    typeof recipient !== "string" ||
    !Object.prototype.hasOwnProperty.call(RECIPIENT_COLUMN, recipient)
  ) {
    throw new Error("Invalid recipient");
  }
  assertPositiveInt4(recipientId, "recipient id");
  assertPositiveInt4(upToId, "notification id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`UPDATE "notifications" n SET "read_at" = ${nowIso}::timestamp
WHERE n."recipient_type" = ${recipient}::varchar AND ${RECIPIENT_COLUMN[recipient]} = ${recipientId}::integer AND n."request_id" IS NOT NULL AND n."read_at" IS NULL AND n."id" <= ${upToId}::integer
RETURNING n."id"`;
}

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS & RESULTS
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Postgres error fields from a raw NeonDbError (db.batch) or from the
 * DrizzleQueryError wrapper's `.cause` (db.execute). Only string fields.
 */
export function pgErrorOf(err: unknown): { code?: string; constraint?: string } {
  const e = err as { code?: unknown; constraint?: unknown; cause?: unknown } | null | undefined;
  const src = typeof e?.code === "string" ? e : (e?.cause as typeof e | undefined);
  return {
    code: typeof src?.code === "string" ? src.code : undefined,
    constraint: typeof src?.constraint === "string" ? src.constraint : undefined,
  };
}

export type BookingConflict = "slot_taken" | "room_has_booking";

/** Maps a lost booking race (23505 on a cleaning unique index) to a code. */
export function bookingConflictOf(err: unknown): BookingConflict | null {
  const { code, constraint } = pgErrorOf(err);
  if (code !== "23505") return null;
  if (constraint === CLEANING_UNIQUE_CONSTRAINTS.slotHeld) return "slot_taken";
  if (constraint === CLEANING_UNIQUE_CONSTRAINTS.roomOpen) return "room_has_booking";
  return null;
}

/**
 * Rows of a raw result: an array as is, else its `.rows` (db.execute and the
 * db.batch raw results on neon-http are `{ rows }` objects), else [].
 */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (typeof result === "object" && result !== null) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
