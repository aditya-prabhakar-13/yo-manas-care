/**
 * Pantry runners for v4.0 Pantry Booking (SPEC v4.0 Concurrency, SMC and
 * Admin Rules; RESEARCH v4.0 F4).
 *
 * No DB access here: `makePantryRunners` takes an executor and a set of fresh
 * reads, so tests/pantry-runner.test.ts can drive the real orchestration with
 * a scripted executor. src/lib/pantry-db.ts binds it to the real database.
 *
 * - Every write runs ONE pure builder from ./pantry-sql through `exec`.
 * - Only Book can lose the one-active race: a 23505 on the pantry index maps
 *   to `pantry_taken`; every other error is rethrown unchanged.
 * - A guarded statement that wrote 0 rows is explained by fresh reads fed to
 *   the pure explainers in ./pantry-rules, so the caller gets a specific code.
 * - No clock here: callers pass `now`. Ids come from verified sessions.
 */
import type { SQL } from "drizzle-orm";
import { rowsOf } from "./cleaning-sql";
import {
  buildMarkPantryNotificationsReadSql,
  buildPantryBookSql,
  buildPantryDisableSql,
  buildPantryEnableSql,
  buildPantryOwnerEndSql,
  buildPantryStaffCloseSql,
  pantryConflictOf,
  type PantryStaffActorRef,
} from "./pantry-sql";
import {
  deriveAvailability,
  disabledWhileOccupied,
  explainAvailabilityRefusal,
  explainBookRefusal,
  explainCloseRefusal,
  explainEndRefusal,
  type PantryAvailability,
  type PantryErrorCode,
} from "./pantry-rules";

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────
export interface PantrySettingsView {
  bookingEnabled: boolean;
  disabledReason: string | null;
  disabledByType: string | null;
  disabledAt: Date | null;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface PantryActiveBooking {
  id: number;
  studentId: number;
  nameSnapshot: string;
  rollNumberSnapshot: string;
  blockRoomSnapshot: string;
  startedAt: Date;
}

export interface PantryBookingFacts {
  id: number;
  studentId: number;
  status: string;
}

export interface PantryReads {
  settings(): Promise<PantrySettingsView | null>;
  activeBooking(): Promise<PantryActiveBooking | null>;
  bookingById(id: number): Promise<PantryBookingFacts | null>;
  studentIsActive(studentId: number): Promise<boolean>;
  staffIsActive(actor: PantryStaffActorRef): Promise<boolean>;
}

export interface PantryDeps {
  exec(q: SQL): Promise<unknown>;
  reads: PantryReads;
}

export type PantryWriteResult = { ok: true; id: number } | { ok: false; code: PantryErrorCode };

export interface PantryStatus {
  availability: PantryAvailability;
  settings: PantrySettingsView | null;
  settingsMissing: boolean;
  activeBooking: PantryActiveBooking | null;
  disabledWhileOccupied: boolean;
}

export type { PantryStaffActorRef };

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
/** The id the guarded statement returned, or null when it wrote 0 rows. */
function firstId(result: unknown): number | null {
  const rows = rowsOf<{ id: unknown }>(result);
  if (rows.length === 0) return null;
  const id = Number(rows[0]?.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Pantry statement returned no id");
  }
  return id;
}

// ─────────────────────────────────────────────────────────────────────────────
// RUNNERS
// ─────────────────────────────────────────────────────────────────────────────
export function makePantryRunners(deps: PantryDeps) {
  const { exec, reads } = deps;

  /** Hostel-wide pantry state. A missing settings row counts as disabled. */
  async function getPantryStatus(): Promise<PantryStatus> {
    const [settings, activeBooking] = await Promise.all([reads.settings(), reads.activeBooking()]);
    const settingsMissing = settings === null;
    if (settingsMissing) {
      console.error(
        "[pantry] The pantry_settings row is missing; run migration 0005_pantry_v4. Booking is treated as disabled."
      );
    }
    const facts = {
      bookingEnabled: settings?.bookingEnabled === true,
      hasActiveBooking: activeBooking !== null,
    };
    return {
      availability: deriveAvailability(facts),
      settings,
      settingsMissing,
      activeBooking,
      disabledWhileOccupied: disabledWhileOccupied(facts),
    };
  }

  /** A boarder books the pantry. `studentId` comes from the verified session. */
  async function bookPantry({ studentId, now }: { studentId: number; now: Date }): Promise<PantryWriteResult> {
    const q = buildPantryBookSql({ studentId, now });
    let res: unknown;
    try {
      res = await exec(q);
    } catch (err) {
      const code = pantryConflictOf(err);
      if (code !== null) return { ok: false, code };
      throw err;
    }
    const id = firstId(res);
    if (id !== null) return { ok: true, id };

    const [studentActive, settings, active] = await Promise.all([
      reads.studentIsActive(studentId),
      reads.settings(),
      reads.activeBooking(),
    ]);
    return {
      ok: false,
      code: explainBookRefusal({
        studentId,
        studentActive,
        settings,
        activeStudentId: active === null ? null : active.studentId,
      }),
    };
  }

  /** A boarder ends their own active booking. */
  async function endPantryBooking({
    studentId,
    bookingId,
    now,
  }: {
    studentId: number;
    bookingId: number;
    now: Date;
  }): Promise<PantryWriteResult> {
    const id = firstId(await exec(buildPantryOwnerEndSql({ studentId, bookingId, now })));
    if (id !== null) return { ok: true, id };
    const booking = await reads.bookingById(bookingId);
    return { ok: false, code: explainEndRefusal({ studentId, booking }) };
  }

  /** An active SMC user or admin ends the active booking. */
  async function closePantryBooking({
    actor,
    bookingId,
    reason,
    now,
  }: {
    actor: PantryStaffActorRef;
    bookingId: number;
    reason: string | null;
    now: Date;
  }): Promise<PantryWriteResult> {
    const id = firstId(await exec(buildPantryStaffCloseSql({ actor, bookingId, reason, now })));
    if (id !== null) return { ok: true, id };
    const [actorActive, booking] = await Promise.all([
      reads.staffIsActive(actor),
      reads.bookingById(bookingId),
    ]);
    return { ok: false, code: explainCloseRefusal({ actorActive, booking }) };
  }

  /** An active SMC user or admin turns new bookings off. */
  async function disablePantryBooking({
    actor,
    reason,
    now,
  }: {
    actor: PantryStaffActorRef;
    reason: string;
    now: Date;
  }): Promise<PantryWriteResult> {
    const id = firstId(await exec(buildPantryDisableSql({ actor, reason, now })));
    if (id !== null) return { ok: true, id };
    const [actorActive, settings] = await Promise.all([reads.staffIsActive(actor), reads.settings()]);
    return { ok: false, code: explainAvailabilityRefusal({ action: "disable", actorActive, settings }) };
  }

  /** An active SMC user or admin turns new bookings back on. */
  async function enablePantryBooking({
    actor,
    now,
  }: {
    actor: PantryStaffActorRef;
    now: Date;
  }): Promise<PantryWriteResult> {
    const id = firstId(await exec(buildPantryEnableSql({ actor, now })));
    if (id !== null) return { ok: true, id };
    const [actorActive, settings] = await Promise.all([reads.staffIsActive(actor), reads.settings()]);
    return { ok: false, code: explainAvailabilityRefusal({ action: "enable", actorActive, settings }) };
  }

  /** Marks a boarder's unread pantry notifications read; returns the ids marked. */
  async function markPantryNotificationsRead({
    studentId,
    upToId,
    now,
  }: {
    studentId: number;
    upToId: number;
    now: Date;
  }): Promise<number[]> {
    const res = await exec(buildMarkPantryNotificationsReadSql({ studentId, upToId, now }));
    return rowsOf<{ id: unknown }>(res).map((r) => Number(r.id));
  }

  return {
    getPantryStatus,
    bookPantry,
    endPantryBooking,
    closePantryBooking,
    disablePantryBooking,
    enablePantryBooking,
    markPantryNotificationsRead,
  };
}

export type PantryRunners = ReturnType<typeof makePantryRunners>;
