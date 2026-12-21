"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { cleanerUsers } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getAdminSession } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import {
  CLEANER_AUDIT_ACTIONS,
  CLEANER_AUDIT_TARGET,
  generateOneTimePassword,
  parseCleanerUserId,
  parseCreateCleanerInput,
} from "@/lib/cleaner-accounts";

export interface CleanerManageState {
  error?: string;
  success?: boolean;
  username?: string;
  displayName?: string;
  generatedPassword?: string;
}

const USERNAME_TAKEN = "Username already exists.";

/** True for a Postgres unique violation (23505), directly or wrapped in `.cause`. */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { code?: unknown; cause?: unknown };
  if (e.code === "23505") return true;
  const cause = e.cause as { code?: unknown } | null | undefined;
  return typeof cause === "object" && cause !== null && cause.code === "23505";
}

/**
 * Creates a cleaner account (username, display name, optional phone) with a
 * random one-time password. The plaintext password is returned once to the
 * admin and never persisted or logged.
 */
export async function createCleanerUserAction(
  prevState: CleanerManageState,
  formData: FormData
): Promise<CleanerManageState> {
  const session = await getAdminSession();
  if (!session) {
    return { error: "Unauthorized. Admin session required." };
  }

  const parsed = parseCreateCleanerInput({
    username: formData.get("username"),
    displayName: formData.get("displayName"),
    phone: formData.get("phone"),
  });
  if (!parsed.ok) {
    return { error: parsed.error };
  }
  const { username, displayName, phone } = parsed.data;

  const [existing] = await db
    .select({ id: cleanerUsers.id })
    .from(cleanerUsers)
    .where(eq(cleanerUsers.username, username))
    .limit(1);

  if (existing) {
    return { error: USERNAME_TAKEN };
  }

  const oneTimePassword = generateOneTimePassword();
  const passwordHash = await bcrypt.hash(oneTimePassword, 10);

  let createdId: number;
  try {
    const [created] = await db
      .insert(cleanerUsers)
      .values({
        username,
        displayName,
        phone,
        passwordHash,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning({ id: cleanerUsers.id });
    createdId = created.id;
  } catch (error) {
    // Race-safe: a concurrent create of the same username hits the unique index.
    if (isUniqueViolation(error)) {
      return { error: USERNAME_TAKEN };
    }
    throw error;
  }

  await recordAuditLog({
    actorId: session.username,
    action: CLEANER_AUDIT_ACTIONS.create,
    targetType: CLEANER_AUDIT_TARGET,
    targetId: String(createdId),
    details: { username, displayName, hasPhone: phone !== null },
  });

  revalidatePath("/admin/cleaning");
  revalidatePath("/admin");

  return {
    success: true,
    username,
    displayName,
    generatedPassword: oneTimePassword,
  };
}

/**
 * Resets a cleaner account's password, generating a new one-time password.
 */
export async function resetCleanerPasswordAction(
  prevState: CleanerManageState,
  formData: FormData
): Promise<CleanerManageState> {
  const session = await getAdminSession();
  if (!session) {
    return { error: "Unauthorized. Admin session required." };
  }

  const userId = parseCleanerUserId(formData.get("userId"));
  if (userId === null) {
    return { error: "Invalid user ID." };
  }

  const [user] = await db
    .select({ id: cleanerUsers.id, username: cleanerUsers.username })
    .from(cleanerUsers)
    .where(eq(cleanerUsers.id, userId))
    .limit(1);

  if (!user) {
    return { error: "Cleaner account not found." };
  }

  const oneTimePassword = generateOneTimePassword();
  const passwordHash = await bcrypt.hash(oneTimePassword, 10);

  await db
    .update(cleanerUsers)
    .set({
      passwordHash,
      updatedAt: new Date(),
    })
    .where(eq(cleanerUsers.id, userId));

  await recordAuditLog({
    actorId: session.username,
    action: CLEANER_AUDIT_ACTIONS.reset,
    targetType: CLEANER_AUDIT_TARGET,
    targetId: String(userId),
    details: { username: user.username },
  });

  revalidatePath("/admin/cleaning");

  return {
    success: true,
    username: user.username,
    generatedPassword: oneTimePassword,
  };
}

/**
 * Toggles a cleaner account between active and inactive. Accounts are never
 * deleted. Deactivation takes effect at once because getActiveCleaner re-checks
 * is_active on every cleaner request.
 */
export async function toggleCleanerStatusAction(formData: FormData): Promise<void> {
  const session = await getAdminSession();
  if (!session) {
    return;
  }

  const userId = parseCleanerUserId(formData.get("userId"));
  if (userId === null) return;

  const [user] = await db
    .select({
      id: cleanerUsers.id,
      isActive: cleanerUsers.isActive,
      username: cleanerUsers.username,
    })
    .from(cleanerUsers)
    .where(eq(cleanerUsers.id, userId))
    .limit(1);

  if (!user) return;

  const newStatus = !user.isActive;

  await db
    .update(cleanerUsers)
    .set({ isActive: newStatus, updatedAt: new Date() })
    .where(eq(cleanerUsers.id, userId));

  await recordAuditLog({
    actorId: session.username,
    action: newStatus ? CLEANER_AUDIT_ACTIONS.activate : CLEANER_AUDIT_ACTIONS.deactivate,
    targetType: CLEANER_AUDIT_TARGET,
    targetId: String(userId),
    details: { username: user.username, newStatus },
  });

  revalidatePath("/admin/cleaning");
  revalidatePath("/admin");
}
