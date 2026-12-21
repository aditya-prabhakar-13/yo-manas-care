/**
 * Role-and-shape-checking SMC guard with an active-account lookup
 * (REQ-53, NFR-08, NFR-11). Mirrors ./canteen-guard and ./cleaner-guard.
 *
 * WHY: every role (boarder, SMC, admin, canteen, cleaner) is signed with the
 * same JWT_SECRET. `getSmcSession` in ./auth rejects any token whose `role` is
 * not exactly "smc"; this module adds payload-shape checks (positive integer
 * smcUserId, non-empty rollNumber) and, in `getActiveSmcUser`, that the
 * account still exists and is active, so a deactivated SMC member's unexpired
 * 7-day cookie cannot keep resolving cleanings. The roll number is read fresh
 * from the row, not the token. Server actions can be POSTed to any path, so
 * every SMC cleaning page and action must go through this module.
 *
 * This module never redirects: pages decide what an inactive account sees
 * (/smc would bounce a logged-in member straight back).
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { smcUsers } from "@/db/schema";
import { getSmcSession, type SmcSession } from "./auth";

/** Returns the session only if it is a well-formed SMC session; otherwise null. */
export function requireSmcRole(session: SmcSession | null | undefined): SmcSession | null {
  if (!session) return null;
  if (session.role !== "smc") return null;
  if (!Number.isInteger(session.smcUserId) || session.smcUserId <= 0) return null;
  if (typeof session.rollNumber !== "string" || session.rollNumber.length === 0) return null;
  return session;
}

/** SMC session from the cookie (or tokenOverride), role and shape enforced. No DB. */
export async function getVerifiedSmcSession(tokenOverride?: string): Promise<SmcSession | null> {
  return requireSmcRole(await getSmcSession(tokenOverride));
}

export interface ActiveSmcUser {
  smcUserId: number;
  rollNumber: string;
}

/**
 * Verified session first (returns null without touching the DB when it fails),
 * then one lookup that the account exists and is active.
 */
export async function getActiveSmcUser(tokenOverride?: string): Promise<ActiveSmcUser | null> {
  const session = await getVerifiedSmcSession(tokenOverride);
  if (!session) return null;

  const [account] = await db
    .select({ isActive: smcUsers.isActive, rollNumber: smcUsers.rollNumber })
    .from(smcUsers)
    .where(eq(smcUsers.id, session.smcUserId))
    .limit(1);
  if (!account || !account.isActive) return null;

  return { smcUserId: session.smcUserId, rollNumber: account.rollNumber };
}
