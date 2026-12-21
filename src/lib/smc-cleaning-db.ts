/**
 * SMC cleaning queue: query and resolution runner (REQ-53, NFR-11).
 *
 * Server-only data access. This file is deliberately NOT a server-action
 * module: its functions are called by the guarded actions in
 * src/actions/smc-cleaning.ts and by the SMC cleaning page only.
 *
 * - The queue lists every `pending_approval` request, oldest Done first, with
 *   the booker and booking phone, the cleaners who started and finished the
 *   job, and the room's active occupants read fresh from the roster.
 * - The resolution runs only the pure `buildSmcResolveSql` (./cleaning-sql),
 *   which re-checks in SQL that the SMC account is active and writes the status
 *   event, the notifications and the `audit_log` row in the same statement. No
 *   separate audit insert happens here, and no interactive transaction (the
 *   neon-http driver has none).
 * - `smcUserId` comes from the caller, which passes the verified session's id.
 *
 * Privacy: SMC sees the names and phones of the rooms in the queue only.
 * Roll numbers are never selected.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { cleanerUsers, cleaningRequests, students } from "@/db/schema";
import { buildSmcResolveSql, rowsOf, type SmcDecision } from "./cleaning-sql";
import { ROOM_KEY_SQL } from "./cleaning-db";

const QUEUE_LIMIT = 100;

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE
// ─────────────────────────────────────────────────────────────────────────────
export interface SmcContact {
  name: string;
  phone: string | null;
}

export interface PendingApproval {
  id: number;
  roomKey: string;
  slotStart: Date;
  doneAt: Date;
  bookerName: string;
  bookingPhone: string;
  /** The cleaner who marked Active (assigned cleaner). */
  startedBy: SmcContact | null;
  /** The cleaner who marked Done. */
  doneBy: SmcContact | null;
  /** Active roommates of the room, fresh from the roster (names and phones). */
  occupants: SmcContact[];
}

function contactOf(name: string | null, phone: string | null): SmcContact | null {
  return name === null ? null : { name, phone };
}

/** Active students of the given rooms: name, phone and room key only. */
async function listQueueOccupants(keys: string[]): Promise<Map<string, SmcContact[]>> {
  const byRoom = new Map<string, SmcContact[]>();
  if (keys.length === 0) return byRoom;
  const rows = await db
    .select({
      name: students.name,
      phone: students.phone,
      roomKey: sql<string>`${ROOM_KEY_SQL}`,
    })
    .from(students)
    .where(and(eq(students.isActive, true), inArray(ROOM_KEY_SQL, keys)))
    .orderBy(asc(students.name), asc(students.id));
  for (const r of rows) {
    const list = byRoom.get(r.roomKey) ?? [];
    list.push({ name: r.name, phone: r.phone });
    byRoom.set(r.roomKey, list);
  }
  return byRoom;
}

/** Every pending approval, oldest Done first (then id). */
export async function listPendingApprovals(limit = QUEUE_LIMIT): Promise<PendingApproval[]> {
  const assigned = alias(cleanerUsers, "assigned_cleaner");
  const doneBy = alias(cleanerUsers, "done_by_cleaner");

  const rows = await db
    .select({
      id: cleaningRequests.id,
      roomKey: cleaningRequests.roomKey,
      slotStart: cleaningRequests.slotStart,
      doneAt: cleaningRequests.doneAt,
      bookerName: cleaningRequests.bookerNameSnapshot,
      bookingPhone: cleaningRequests.phone,
      assignedName: assigned.displayName,
      assignedPhone: assigned.phone,
      doneByName: doneBy.displayName,
      doneByPhone: doneBy.phone,
    })
    .from(cleaningRequests)
    .leftJoin(assigned, eq(assigned.id, cleaningRequests.assignedCleanerId))
    .leftJoin(doneBy, eq(doneBy.id, cleaningRequests.doneByCleanerId))
    .where(eq(cleaningRequests.status, "pending_approval"))
    .orderBy(asc(cleaningRequests.doneAt), asc(cleaningRequests.id))
    .limit(limit);

  const keys = [...new Set(rows.map((r) => r.roomKey))];
  const occupants = await listQueueOccupants(keys);

  // done_at is never null for pending_approval (cleaning_requests CHECK); the
  // guard only narrows the column type.
  return rows.flatMap((r) =>
    r.doneAt === null
      ? []
      : [
          {
            id: r.id,
            roomKey: r.roomKey,
            slotStart: r.slotStart,
            doneAt: r.doneAt,
            bookerName: r.bookerName,
            bookingPhone: r.bookingPhone,
            startedBy: contactOf(r.assignedName, r.assignedPhone),
            doneBy: contactOf(r.doneByName, r.doneByPhone),
            occupants: occupants.get(r.roomKey) ?? [],
          },
        ]
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STATUS (to explain a 0-row resolution)
// ─────────────────────────────────────────────────────────────────────────────
export async function getCleaningRequestStatus(requestId: number): Promise<string | null> {
  const [row] = await db
    .select({ status: cleaningRequests.status })
    .from(cleaningRequests)
    .where(eq(cleaningRequests.id, requestId))
    .limit(1);
  return row?.status ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// RUNNER
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Cleaned or Cancel cleaning in one guarded statement (status event,
 * notifications and audit row included). True when exactly one row moved.
 */
export async function resolvePendingCleaning({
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
}): Promise<boolean> {
  const result = await db.execute(buildSmcResolveSql({ smcUserId, requestId, decision, note, now }));
  return rowsOf(result).length === 1;
}
