/**
 * Pure SQL builders for v4.0 Pantry Booking writes (SPEC v4.0 Concurrency,
 * SMC and Admin Rules; RESEARCH v4.0 F1 and F4).
 *
 * No DB access here (no `@/db` import): every function returns a drizzle `SQL`
 * for the caller to run with a single `db.execute`. Rules:
 * - Every value is a bound parameter with an explicit cast (`::integer`,
 *   `::varchar`, `::timestamp`); identifiers are literal and quoted.
 * - "Now" is passed in and bound as an ISO string with `::timestamp`. Never the
 *   database server clock and never a raw Date object (stored 5:30 off on an
 *   IST machine).
 * - Status, closer, notification kind and audit strings come from
 *   pantry-rules.ts (PANTRY_ACTIVE_STATUS, PANTRY_ENDED_STATUS,
 *   PANTRY_NOTIFICATION_KIND, PANTRY_AUDIT_*), never a literal here.
 * - One guarded statement per state change, run with `db.execute` only: no
 *   batch call, no advisory lock (neon-http has no interactive transactions).
 *   Notification and audit rows are CTEs that read the change's RETURNING
 *   rows, so they exist exactly when the change won.
 * - Book takes a plain share row lock on the settings row inside the `cfg`
 *   CTE. Not the key-share mode: it does not conflict with the non-key UPDATE
 *   a Disable runs, so a booking could commit after the Disable did. Not the
 *   update mode: concurrent bookers would queue on the settings row for
 *   nothing. tests/pantry-sql.test.ts pins the mode. The `cfg` CTE must be
 *   referenced in the INSERT's FROM, or it never runs and nothing is locked.
 * - Staff writes (SMC or Admin) re-read the actor fresh with `is_active` in
 *   the same statement, so a deactivated account with a valid cookie writes
 *   nothing.
 */
import { sql, type SQL } from "drizzle-orm";
import { pgErrorOf } from "./cleaning-sql";
import {
  PANTRY_ACTIVE_STATUS,
  PANTRY_AUDIT_ACTIONS,
  PANTRY_AUDIT_TARGETS,
  PANTRY_ENDED_STATUS,
  PANTRY_NOTIFICATION_KIND,
  PANTRY_ONE_ACTIVE_INDEX,
  PANTRY_SETTINGS_ID,
  isPantryStaffActor,
  parseReason,
  type PantryAvailabilityAction,
  type PantryCloser,
  type PantryStaffActor,
} from "./pantry-rules";

const INT4_MAX = 2147483647;
const BOARDER_CLOSER: PantryCloser = "boarder";
const DISABLED: PantryAvailabilityAction = "disabled";
const ENABLED: PantryAvailabilityAction = "enabled";

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION HELPERS (local copies; cleaning-sql's stay private)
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

/**
 * The reason must already be trimmed and valid: parseReason must accept it and
 * give back exactly the same value. Null only when the reason is optional.
 */
function assertReason(v: string | null, required: boolean): void {
  if (v !== null && typeof v !== "string") throw new Error("Invalid reason");
  const parsed = parseReason(v, { required });
  if (!parsed.ok || parsed.reason !== v) throw new Error("Invalid reason");
}

// ─────────────────────────────────────────────────────────────────────────────
// STAFF ACTOR
// ─────────────────────────────────────────────────────────────────────────────
export type PantryStaffActorRef = { type: PantryStaffActor; id: number };

/**
 * Fixed fragment per actor type: the fresh, active account row as `id` and the
 * audit `label` (v3.0's `smc:<roll>` for SMC, the username for an admin).
 */
const STAFF_ACTOR_FRAGMENTS: Readonly<Record<PantryStaffActor, (id: number) => SQL>> = {
  smc: (id) =>
    sql`SELECT u."id", ${"smc:"}::varchar || u."roll_number" AS "label" FROM "smc_users" u WHERE u."id" = ${id}::integer AND u."is_active" = true`,
  admin: (id) =>
    sql`SELECT a."id", a."username" AS "label" FROM "admins" a WHERE a."id" = ${id}::integer AND a."is_active" = true`,
};

function assertStaffActor(actor: PantryStaffActorRef): void {
  if (
    typeof actor !== "object" ||
    actor === null ||
    !isPantryStaffActor(actor.type) ||
    !Object.prototype.hasOwnProperty.call(STAFF_ACTOR_FRAGMENTS, actor.type)
  ) {
    throw new Error("Invalid actor");
  }
  assertPositiveInt4(actor.id, "actor id");
}

/** The `actor` CTE body. Callers validate with assertStaffActor first. */
function staffActorCte(actor: PantryStaffActorRef): SQL {
  if (!Object.prototype.hasOwnProperty.call(STAFF_ACTOR_FRAGMENTS, actor.type)) {
    throw new Error("Invalid actor");
  }
  return STAFF_ACTOR_FRAGMENTS[actor.type](actor.id);
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOK
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Books the pantry for an active roster row, snapshotting name, roll number
 * and block-room from the fresh `students` row.
 * - 1 row: booked.
 * - 0 rows: refused; fresh reads explain why (inactive roster, disabled,
 *   occupied, already holding it).
 * - 23505 on PANTRY_ONE_ACTIVE_INDEX: another booker won (see pantryConflictOf).
 * Book vs Disable: whichever takes the settings row first decides; EvalPlanQual
 * re-checks `booking_enabled` on the latest committed row.
 */
export function buildPantryBookSql({ studentId, now }: { studentId: number; now: Date }): SQL {
  assertPositiveInt4(studentId, "student id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH cfg AS (
  SELECT ps."id" FROM "pantry_settings" ps WHERE ps."id" = ${PANTRY_SETTINGS_ID}::integer AND ps."booking_enabled" = true FOR SHARE
), me AS (
  SELECT s."id", s."name", s."roll_number", upper(trim(s."block")) || '-' || upper(trim(s."room_number")) AS "block_room"
  FROM "students" s WHERE s."id" = ${studentId}::integer AND s."is_active" = true
), ins AS (
  INSERT INTO "pantry_bookings" ("student_id", "name_snapshot", "roll_number_snapshot", "block_room_snapshot", "status", "started_at", "created_at", "updated_at")
  SELECT me."id", me."name", me."roll_number", me."block_room", ${PANTRY_ACTIVE_STATUS}::varchar, ${nowIso}::timestamp, ${nowIso}::timestamp, ${nowIso}::timestamp
  FROM me CROSS JOIN cfg
  WHERE NOT EXISTS (SELECT 1 FROM "pantry_bookings" b WHERE b."status" = ${PANTRY_ACTIVE_STATUS}::varchar)
  RETURNING "id"
)
SELECT "id" FROM ins`;
}

// ─────────────────────────────────────────────────────────────────────────────
// OWNER END
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The boarder ends their own active booking. `studentId` must come from the
 * verified session, so a stale card or another boarder's id can never end
 * someone else's booking. No `is_active` requirement: a boarder deactivated
 * mid-booking can still end it. Never sets a close reason.
 */
export function buildPantryOwnerEndSql({
  studentId,
  bookingId,
  now,
}: {
  studentId: number;
  bookingId: number;
  now: Date;
}): SQL {
  assertPositiveInt4(studentId, "student id");
  assertPositiveInt4(bookingId, "booking id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`UPDATE "pantry_bookings" b SET "status" = ${PANTRY_ENDED_STATUS}::varchar, "ended_at" = GREATEST(${nowIso}::timestamp, b."started_at"),
  "closed_by_type" = ${BOARDER_CLOSER}::varchar, "closed_by_id" = b."student_id", "updated_at" = ${nowIso}::timestamp
WHERE b."id" = ${bookingId}::integer AND b."student_id" = ${studentId}::integer AND b."status" = ${PANTRY_ACTIVE_STATUS}::varchar
RETURNING b."id"`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAFF CLOSE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * An active SMC user or admin ends the active booking, with an optional reason
 * (already trimmed; null when none). Chains the boarder's pantry_closed
 * notification and the audit row in the same statement. Never writes
 * `request_id`, the snapshots or `started_at`.
 */
export function buildPantryStaffCloseSql({
  actor,
  bookingId,
  reason,
  now,
}: {
  actor: PantryStaffActorRef;
  bookingId: number;
  reason: string | null;
  now: Date;
}): SQL {
  assertStaffActor(actor);
  assertPositiveInt4(bookingId, "booking id");
  assertReason(reason, false);
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH actor AS (
  ${staffActorCte(actor)}
), upd AS (
  UPDATE "pantry_bookings" b SET "status" = ${PANTRY_ENDED_STATUS}::varchar, "ended_at" = GREATEST(${nowIso}::timestamp, b."started_at"),
    "closed_by_type" = ${actor.type}::varchar, "closed_by_id" = actor."id", "close_reason" = ${reason}::varchar, "updated_at" = ${nowIso}::timestamp
  FROM actor WHERE b."id" = ${bookingId}::integer AND b."status" = ${PANTRY_ACTIVE_STATUS}::varchar
  RETURNING b."id", b."student_id"
), nb AS (
  INSERT INTO "notifications" ("recipient_type", "student_id", "pantry_booking_id", "kind", "detail", "created_at")
  SELECT ${"student"}::varchar, upd."student_id", upd."id", ${PANTRY_NOTIFICATION_KIND}::varchar, ${reason}::varchar, ${nowIso}::timestamp FROM upd
), au AS (
  INSERT INTO "audit_log" ("actor_type", "actor_id", "action", "target_type", "target_id", "details", "created_at")
  SELECT ${actor.type}::varchar, actor."label", ${PANTRY_AUDIT_ACTIONS.close}::varchar, ${PANTRY_AUDIT_TARGETS.booking}::varchar, upd."id"::text,
    json_build_object(${"studentId"}::text, upd."student_id", ${"reason"}::text, ${reason}::varchar)::text, ${nowIso}::timestamp
  FROM upd CROSS JOIN actor
)
SELECT "id" FROM upd`;
}

// ─────────────────────────────────────────────────────────────────────────────
// DISABLE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * An active SMC user or admin turns new bookings off, with a required reason
 * (already trimmed). Guarded on `booking_enabled = true`, so a redundant or
 * concurrent second Disable writes nothing (0 rows). Chains the availability
 * event and the audit row in the same statement.
 * - 1 row: disabled.
 * - 0 rows: already disabled or the actor is not active; fresh reads explain.
 * Only the settings row is written: an active booking is never ended here.
 */
export function buildPantryDisableSql({
  actor,
  reason,
  now,
}: {
  actor: PantryStaffActorRef;
  reason: string;
  now: Date;
}): SQL {
  assertStaffActor(actor);
  assertReason(reason, true);
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH actor AS (
  ${staffActorCte(actor)}
), upd AS (
  UPDATE "pantry_settings" ps SET "booking_enabled" = false, "disabled_reason" = ${reason}::varchar, "disabled_by_type" = ${actor.type}::varchar,
    "disabled_by_id" = actor."id", "disabled_at" = ${nowIso}::timestamp, "updated_at" = ${nowIso}::timestamp, "updated_by" = actor."label"
  FROM actor WHERE ps."id" = ${PANTRY_SETTINGS_ID}::integer AND ps."booking_enabled" = true
  RETURNING ps."id"
), ev AS (
  INSERT INTO "pantry_availability_events" ("action", "reason", "actor_type", "actor_id", "created_at")
  SELECT ${DISABLED}::varchar, ${reason}::varchar, ${actor.type}::varchar, actor."id", ${nowIso}::timestamp
  FROM upd CROSS JOIN actor
), au AS (
  INSERT INTO "audit_log" ("actor_type", "actor_id", "action", "target_type", "target_id", "details", "created_at")
  SELECT ${actor.type}::varchar, actor."label", ${PANTRY_AUDIT_ACTIONS.disable}::varchar, ${PANTRY_AUDIT_TARGETS.settings}::varchar, upd."id"::text,
    json_build_object(${"reason"}::text, ${reason}::varchar)::text, ${nowIso}::timestamp
  FROM upd CROSS JOIN actor
)
SELECT "id" FROM upd`;
}

// ─────────────────────────────────────────────────────────────────────────────
// ENABLE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * An active SMC user or admin turns new bookings back on. Guarded on
 * `booking_enabled = false`, so a redundant or concurrent second Enable writes
 * nothing (0 rows).
 * - The settings row's disabled_* fields are cleared: the CHECK
 *   `pantry_settings_disabled_fields` requires it. `updated_at`/`updated_by`
 *   record the enabler.
 * - The previous reason survives in the availability events table and in this
 *   statement's audit row. `prev` is a snapshot read used only for that audit
 *   detail.
 * Only the settings row is written: with an active booking the derived state
 * stays OCCUPIED.
 */
export function buildPantryEnableSql({ actor, now }: { actor: PantryStaffActorRef; now: Date }): SQL {
  assertStaffActor(actor);
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`WITH actor AS (
  ${staffActorCte(actor)}
), prev AS (
  SELECT ps."disabled_reason" FROM "pantry_settings" ps WHERE ps."id" = ${PANTRY_SETTINGS_ID}::integer
), upd AS (
  UPDATE "pantry_settings" ps SET "booking_enabled" = true, "disabled_reason" = NULL, "disabled_by_type" = NULL, "disabled_by_id" = NULL, "disabled_at" = NULL,
    "updated_at" = ${nowIso}::timestamp, "updated_by" = actor."label"
  FROM actor WHERE ps."id" = ${PANTRY_SETTINGS_ID}::integer AND ps."booking_enabled" = false
  RETURNING ps."id"
), ev AS (
  INSERT INTO "pantry_availability_events" ("action", "reason", "actor_type", "actor_id", "created_at")
  SELECT ${ENABLED}::varchar, NULL::varchar, ${actor.type}::varchar, actor."id", ${nowIso}::timestamp
  FROM upd CROSS JOIN actor
), au AS (
  INSERT INTO "audit_log" ("actor_type", "actor_id", "action", "target_type", "target_id", "details", "created_at")
  SELECT ${actor.type}::varchar, actor."label", ${PANTRY_AUDIT_ACTIONS.enable}::varchar, ${PANTRY_AUDIT_TARGETS.settings}::varchar, upd."id"::text,
    json_build_object(${"previousReason"}::text, (SELECT p."disabled_reason" FROM prev p))::text, ${nowIso}::timestamp
  FROM upd CROSS JOIN actor
)
SELECT "id" FROM upd`;
}

// ─────────────────────────────────────────────────────────────────────────────
// PANTRY MARK-READ
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Mark a boarder's unread pantry notifications read, up to and including
 * `upToId`. Scoped to pantry rows, so cleaning notifications are never touched.
 * The student id comes from the verified session; `upToId` is what the page
 * showed. Returns the ids marked.
 */
export function buildMarkPantryNotificationsReadSql({
  studentId,
  upToId,
  now,
}: {
  studentId: number;
  upToId: number;
  now: Date;
}): SQL {
  assertPositiveInt4(studentId, "student id");
  assertPositiveInt4(upToId, "notification id");
  assertValidDate(now, "now");
  const nowIso = now.toISOString();

  return sql`UPDATE "notifications" n SET "read_at" = ${nowIso}::timestamp
WHERE n."recipient_type" = ${"student"}::varchar AND n."student_id" = ${studentId}::integer AND n."pantry_booking_id" IS NOT NULL AND n."read_at" IS NULL AND n."id" <= ${upToId}::integer
RETURNING n."id"`;
}

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS
// ─────────────────────────────────────────────────────────────────────────────
export type PantryConflict = "pantry_taken";

/**
 * Maps the lost two-bookers race (23505 on the one-active index) to a code.
 * Works on a raw error and on the DrizzleQueryError wrapper's `.cause`.
 */
export function pantryConflictOf(err: unknown): PantryConflict | null {
  const { code, constraint } = pgErrorOf(err);
  if (code === "23505" && constraint === PANTRY_ONE_ACTIVE_INDEX) return "pantry_taken";
  return null;
}
