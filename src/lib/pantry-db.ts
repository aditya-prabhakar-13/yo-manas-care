/**
 * Pantry queries and runners for v4.0 Pantry Booking (SPEC v4.0 Concurrency,
 * SMC and Admin Rules).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by guarded actions and server components,
 * never directly by the client.
 *
 * - The orchestration lives in ./pantry-runner (tested without a database by
 *   tests/pantry-runner.test.ts); this file only binds it to the real `db`.
 * - Writes: one `db.execute` per write, running a pure builder from
 *   ./pantry-sql (proven on PostgreSQL 17 by tests/db/pantry.pgcheck.ts). No
 *   batch call and no interactive transaction helper (it throws on neon-http).
 * - Reads use the drizzle query builder, which binds `Date` params through the
 *   timestamp column and returns UTC `Date`s. No raw SQL reads: on neon-http
 *   raw rows return timestamps as strings.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { admins, pantryBookings, pantrySettings, smcUsers, students } from "@/db/schema";
import { PANTRY_ACTIVE_STATUS, PANTRY_SETTINGS_ID } from "./pantry-rules";
import { makePantryRunners, type PantryReads, type PantryStaffActorRef } from "./pantry-runner";

export type {
  PantryActiveBooking,
  PantryBookingFacts,
  PantrySettingsView,
  PantryStaffActorRef,
  PantryStatus,
  PantryWriteResult,
} from "./pantry-runner";

// ─────────────────────────────────────────────────────────────────────────────
// READS
// ─────────────────────────────────────────────────────────────────────────────
async function staffIsActive(actor: PantryStaffActorRef): Promise<boolean> {
  switch (actor.type) {
    case "smc": {
      const [row] = await db
        .select({ isActive: smcUsers.isActive })
        .from(smcUsers)
        .where(eq(smcUsers.id, actor.id))
        .limit(1);
      return row?.isActive === true;
    }
    case "admin": {
      const [row] = await db
        .select({ isActive: admins.isActive })
        .from(admins)
        .where(eq(admins.id, actor.id))
        .limit(1);
      return row?.isActive === true;
    }
    default: {
      const unknownType: never = actor.type;
      void unknownType;
      return false;
    }
  }
}

const reads: PantryReads = {
  async settings() {
    const [row] = await db
      .select({
        bookingEnabled: pantrySettings.bookingEnabled,
        disabledReason: pantrySettings.disabledReason,
        disabledByType: pantrySettings.disabledByType,
        disabledAt: pantrySettings.disabledAt,
        updatedAt: pantrySettings.updatedAt,
        updatedBy: pantrySettings.updatedBy,
      })
      .from(pantrySettings)
      .where(eq(pantrySettings.id, PANTRY_SETTINGS_ID))
      .limit(1);
    return row ?? null;
  },

  async activeBooking() {
    const [row] = await db
      .select({
        id: pantryBookings.id,
        studentId: pantryBookings.studentId,
        nameSnapshot: pantryBookings.nameSnapshot,
        rollNumberSnapshot: pantryBookings.rollNumberSnapshot,
        blockRoomSnapshot: pantryBookings.blockRoomSnapshot,
        startedAt: pantryBookings.startedAt,
      })
      .from(pantryBookings)
      .where(eq(pantryBookings.status, PANTRY_ACTIVE_STATUS))
      .limit(1);
    return row ?? null;
  },

  async bookingById(id: number) {
    const [row] = await db
      .select({ id: pantryBookings.id, studentId: pantryBookings.studentId, status: pantryBookings.status })
      .from(pantryBookings)
      .where(eq(pantryBookings.id, id))
      .limit(1);
    return row ?? null;
  },

  async studentIsActive(studentId: number) {
    const [row] = await db
      .select({ isActive: students.isActive })
      .from(students)
      .where(eq(students.id, studentId))
      .limit(1);
    return row?.isActive === true;
  },

  staffIsActive,
};

// ─────────────────────────────────────────────────────────────────────────────
// RUNNERS
// ─────────────────────────────────────────────────────────────────────────────
const runners = makePantryRunners({ exec: (q) => db.execute(q), reads });

export const {
  getPantryStatus,
  bookPantry,
  endPantryBooking,
  closePantryBooking,
  disablePantryBooking,
  enablePantryBooking,
  markPantryNotificationsRead,
} = runners;
