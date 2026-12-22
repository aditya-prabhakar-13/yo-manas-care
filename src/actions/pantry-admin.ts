"use server";

/**
 * Admin pantry actions: Close booking, Disable booking, Enable booking (SPEC
 * v4.0 SMC and Admin Rules; Non-Functional: server-side guards).
 *
 * Plain form actions (no client JS). Each one verifies an ACTIVE admin account
 * first (getActiveAdmin), and the actor passed on is built from that result
 * only, never from the form. Each makes one guarded statement through
 * runStaffPantryWrite (it parses the form, validates the reason and returns a
 * whitelisted redirect href), then revalidates and redirects.
 *
 * Auditing: the audit_log row and the boarder notification are written by that
 * same statement (the Phase 1 staff builders), which also re-checks is_active.
 * These actions add no audit call of their own.
 *
 * An inactive account is redirected to the pantry page, which shows "Account
 * not active" (redirecting to /admin would bounce a logged-in admin back).
 * `redirect()` throws, so it is never called inside a try block.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getActiveAdmin } from "@/lib/admin-guard";
import { closePantryBooking, disablePantryBooking, enablePantryBooking } from "@/lib/pantry-db";
import { PANTRY_STAFF_PATHS, runStaffPantryWrite, type PantryStaffDialogKind } from "@/lib/pantry-staff";

const RUNNERS = { closePantryBooking, disablePantryBooking, enablePantryBooking };

function revalidatePantry(): void {
  revalidatePath(PANTRY_STAFF_PATHS.smc);
  revalidatePath(PANTRY_STAFF_PATHS.admin);
  revalidatePath("/pantry");
  revalidatePath("/");
}

async function write(kind: PantryStaffDialogKind, formData: FormData, adminId: number): Promise<string> {
  return runStaffPantryWrite({ actor: { type: "admin", id: adminId }, kind, form: formData, now: new Date() }, RUNNERS);
}

export async function closePantryBookingByAdminAction(formData: FormData): Promise<void> {
  const admin = await getActiveAdmin();
  if (!admin) redirect(PANTRY_STAFF_PATHS.admin);
  const href = await write("close", formData, admin.adminId);
  revalidatePantry();
  redirect(href);
}

export async function disablePantryBookingByAdminAction(formData: FormData): Promise<void> {
  const admin = await getActiveAdmin();
  if (!admin) redirect(PANTRY_STAFF_PATHS.admin);
  const href = await write("disable", formData, admin.adminId);
  revalidatePantry();
  redirect(href);
}

export async function enablePantryBookingByAdminAction(formData: FormData): Promise<void> {
  const admin = await getActiveAdmin();
  if (!admin) redirect(PANTRY_STAFF_PATHS.admin);
  const href = await write("enable", formData, admin.adminId);
  revalidatePantry();
  redirect(href);
}
