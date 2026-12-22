/**
 * Role-and-shape-checking admin session guard (NFR-08).
 *
 * WHY: every role (boarder, SMC, admin, canteen) is signed with the same
 * JWT_SECRET. `getAdminSession` in ./auth now rejects any token whose `role`
 * is not exactly "admin"; this module adds payload-shape checks on top
 * (non-empty username, numeric adminId) so a hand-crafted or stale admin-role
 * token missing those fields is also rejected. Server actions can be POSTed to
 * any path, which bypasses the /admin middleware check, so admin actions should
 * prefer `getVerifiedAdminSession()`.
 *
 * `getActiveAdmin()` is the active-account guard for the v4.0 pantry pages and
 * writes (the admin twin of getActiveSmcUser in ./smc-guard): verified session
 * first, a positive integer adminId, then one lookup that the `admins` row
 * exists and is active, so a deactivated admin's unexpired cookie cannot keep
 * managing the pantry. The username is read fresh from the row. Older admin
 * areas still use `getVerifiedAdminSession()` alone. It never redirects: pages
 * decide what an inactive account sees.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { admins } from "@/db/schema";
import { getAdminSession, type AdminSession } from "./auth";

/** Returns the session only if it is a well-formed admin session; otherwise null. */
export function requireAdminRole(
  session: AdminSession | null | undefined
): AdminSession | null {
  if (!session) return null;
  if (session.role !== "admin") return null;
  if (typeof session.username !== "string" || session.username.length === 0) return null;
  if (typeof session.adminId !== "number") return null;
  return session;
}

/** Admin session from the cookie (or tokenOverride), with the role enforced. */
export async function getVerifiedAdminSession(
  tokenOverride?: string
): Promise<AdminSession | null> {
  return requireAdminRole(await getAdminSession(tokenOverride));
}

export interface ActiveAdmin {
  adminId: number;
  username: string;
  isSuperAdmin: boolean;
}

/**
 * Verified session first and a positive integer adminId (both return null
 * without touching the DB when they fail), then one lookup that the account
 * exists and is active.
 */
export async function getActiveAdmin(tokenOverride?: string): Promise<ActiveAdmin | null> {
  const session = await getVerifiedAdminSession(tokenOverride);
  if (!session) return null;
  if (!Number.isInteger(session.adminId) || session.adminId <= 0) return null;

  const [row] = await db
    .select({ isActive: admins.isActive, username: admins.username })
    .from(admins)
    .where(eq(admins.id, session.adminId))
    .limit(1);
  if (!row || !row.isActive) return null;

  return {
    adminId: session.adminId,
    username: row.username,
    isSuperAdmin: session.isSuperAdmin === true,
  };
}
