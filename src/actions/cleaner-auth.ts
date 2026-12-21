"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "@/db";
import { cleanerUsers } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import {
  signToken,
  setSessionCookie,
  clearSessionCookie,
  COOKIE_CLEANER,
  CLEANER_SESSION_TTL,
  type CleanerSession,
} from "@/lib/auth";
import { checkLoginLockout, recordLoginAttempt } from "@/lib/rate-limit";
import { CleanerUsernameSchema, cleanerLockoutIdentifier } from "@/lib/cleaner-accounts";

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION SCHEMA
// ─────────────────────────────────────────────────────────────────────────────
const CleanerLoginSchema = z.object({
  username: CleanerUsernameSchema,
  password: z.string().min(1, "Password is required."),
});

export interface CleanerLoginState {
  error?: string;
}

// Never reveal which field was wrong or whether the account exists.
const GENERIC_ERROR = "Invalid username or password.";

function getLockoutMessage(remainingMinutes: number): string {
  return `Too many failed attempts. Please try again in ${remainingMinutes} minute${remainingMinutes !== 1 ? "s" : ""}.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// CLIENT IP & USER AGENT HELPERS
// ─────────────────────────────────────────────────────────────────────────────
async function getClientIP(): Promise<string> {
  const hdrs = await headers();
  return (
    hdrs.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    hdrs.get("x-real-ip") ??
    "unknown"
  );
}

async function getUserAgent(): Promise<string> {
  const hdrs = await headers();
  return hdrs.get("user-agent") ?? "";
}

// ─────────────────────────────────────────────────────────────────────────────
// SERVER ACTION: loginCleanerAction
// ─────────────────────────────────────────────────────────────────────────────
export async function loginCleanerAction(
  prevState: CleanerLoginState,
  formData: FormData
): Promise<CleanerLoginState> {
  const ip = await getClientIP();
  const userAgent = await getUserAgent();

  const parsed = CleanerLoginSchema.safeParse({
    username: formData.get("username"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return { error: GENERIC_ERROR };
  }

  const { username, password } = parsed.data;
  const id = cleanerLockoutIdentifier(username);

  // 1. Lockout check (5 failures / 15 minutes per username or IP)
  const lockout = await checkLoginLockout(id, ip);
  if (lockout.isLocked) {
    await recordLoginAttempt(id, ip, userAgent, "lockout", "cleaner");
    return { error: getLockoutMessage(lockout.remainingMinutes ?? 15) };
  }

  // 2. Look up the active cleaner account and verify the password
  const [cleanerUser] = await db
    .select()
    .from(cleanerUsers)
    .where(and(eq(cleanerUsers.username, username), eq(cleanerUsers.isActive, true)))
    .limit(1);

  const isMatch = cleanerUser
    ? await bcrypt.compare(password, cleanerUser.passwordHash)
    : false;

  if (!cleanerUser || !isMatch) {
    await recordLoginAttempt(id, ip, userAgent, "failure", "cleaner");

    // Re-check whether this failure triggered a lockout
    const newLockout = await checkLoginLockout(id, ip);
    if (newLockout.isLocked) {
      return { error: getLockoutMessage(newLockout.remainingMinutes ?? 15) };
    }

    return { error: GENERIC_ERROR };
  }

  // 3. Issue 7-day signed JWT session
  const payload: CleanerSession = {
    role: "cleaner",
    cleanerUserId: cleanerUser.id,
    username: cleanerUser.username,
  };

  const token = await signToken(
    payload as Record<string, unknown>,
    CLEANER_SESSION_TTL
  );
  await setSessionCookie(COOKIE_CLEANER, token, CLEANER_SESSION_TTL);

  // 4. Log successful authentication
  await recordLoginAttempt(id, ip, userAgent, "success", "cleaner");

  // 5. Redirect to the cleaner To-do
  redirect("/cleaner");
}

// ─────────────────────────────────────────────────────────────────────────────
// SERVER ACTION: logoutCleanerAction
// ─────────────────────────────────────────────────────────────────────────────
export async function logoutCleanerAction(): Promise<void> {
  await clearSessionCookie(COOKIE_CLEANER);
  redirect("/cleaner/login");
}
