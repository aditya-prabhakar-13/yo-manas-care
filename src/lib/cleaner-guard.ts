/**
 * Role-and-shape-checking cleaner guard with an active-account lookup
 * (REQ-42, NFR-08, NFR-11). Mirrors ./canteen-guard.
 *
 * WHY: every role (boarder, SMC, admin, canteen, cleaner) is signed with the
 * same JWT_SECRET. `getCleanerSession` in ./auth rejects any token whose `role`
 * is not exactly "cleaner"; this module adds payload-shape checks (positive
 * integer cleanerUserId, non-empty username) and, in `getActiveCleaner`, that
 * the account still exists and is active, so a deactivated account's
 * unexpired cookie cannot keep acting. The display name is not in the JWT; it
 * is read fresh from the row. Server actions can be POSTed to any path, so
 * every cleaner page and action must go through this module.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { cleanerUsers } from "@/db/schema";
import { getCleanerSession, type CleanerSession } from "./auth";

/** Returns the session only if it is a well-formed cleaner session; otherwise null. */
export function requireCleanerRole(
  session: CleanerSession | null | undefined
): CleanerSession | null {
  if (!session) return null;
  if (session.role !== "cleaner") return null;
  if (!Number.isInteger(session.cleanerUserId) || session.cleanerUserId <= 0) return null;
  if (typeof session.username !== "string" || session.username.length === 0) return null;
  return session;
}

/** Cleaner session from the cookie (or tokenOverride), role and shape enforced. No DB. */
export async function getVerifiedCleanerSession(
  tokenOverride?: string
): Promise<CleanerSession | null> {
  return requireCleanerRole(await getCleanerSession(tokenOverride));
}

export interface ActiveCleaner {
  cleanerUserId: number;
  username: string;
  displayName: string;
}

/**
 * Verified session first (returns null without touching the DB when it fails),
 * then one lookup that the account exists and is active.
 */
export async function getActiveCleaner(tokenOverride?: string): Promise<ActiveCleaner | null> {
  const session = await getVerifiedCleanerSession(tokenOverride);
  if (!session) return null;

  const [account] = await db
    .select({ isActive: cleanerUsers.isActive, displayName: cleanerUsers.displayName })
    .from(cleanerUsers)
    .where(eq(cleanerUsers.id, session.cleanerUserId))
    .limit(1);
  if (!account || !account.isActive) return null;

  return {
    cleanerUserId: session.cleanerUserId,
    username: session.username,
    displayName: account.displayName,
  };
}
