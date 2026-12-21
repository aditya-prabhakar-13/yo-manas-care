"use server";

/**
 * Admin cleaning schedule (REQ-54).
 *
 * - Admin-guarded: the first await is `getVerifiedAdminSession`, and the admin
 *   id comes only from that verified session (never from the form).
 * - Validated with Zod through `parseScheduleForm`; a save that changes
 *   nothing writes nothing (no row, no audit entry).
 * - Audited by the statement itself (`buildScheduleUpsertSql` chains the
 *   `audit_log` row with before/after values), so `recordAuditLog` is never
 *   called here. The statement re-checks that the admin is still active.
 * - Schedule changes never alter existing requests: they keep their slots and
 *   frozen `expires_at`; only new bookings and slot lists use the new values.
 */
import { revalidatePath } from "next/cache";
import { getVerifiedAdminSession } from "@/lib/admin-guard";
import { SCHEDULE_FIELDS, parseScheduleForm, sameSchedule } from "@/lib/admin-cleaning";
import { getScheduleSettings, saveCleaningSchedule } from "@/lib/admin-cleaning-db";

export interface ScheduleFormState {
  error?: string;
  success?: boolean;
  unchanged?: boolean;
}

export async function updateCleaningScheduleAction(
  prevState: ScheduleFormState,
  formData: FormData
): Promise<ScheduleFormState> {
  const session = await getVerifiedAdminSession();
  if (!session) {
    return { error: "Unauthorized. Admin session required." };
  }

  const parsed = parseScheduleForm({
    firstSlot: formData.get(SCHEDULE_FIELDS.firstSlot),
    dayEnd: formData.get(SCHEDULE_FIELDS.dayEnd),
    workingDays: formData.getAll(SCHEDULE_FIELDS.workingDays),
    horizonDays: formData.get(SCHEDULE_FIELDS.horizonDays),
  });
  if (!parsed.ok) {
    return { error: parsed.error };
  }

  const current = await getScheduleSettings();
  if (sameSchedule(current.schedule, parsed.schedule)) {
    return { success: true, unchanged: true };
  }

  let ok: boolean;
  try {
    ok = await saveCleaningSchedule({
      adminId: session.adminId,
      schedule: parsed.schedule,
      now: new Date(),
    });
  } catch (error) {
    console.error("Failed to save the cleaning schedule:", error);
    return { error: "Could not save the schedule. Try again." };
  }

  if (!ok) {
    return { error: "Your admin account is not active." };
  }

  revalidatePath("/admin/cleaning/schedule");
  revalidatePath("/admin/cleaning/slots");
  revalidatePath("/admin/cleaning/audit");
  revalidatePath("/cleaning");
  revalidatePath("/cleaner");
  revalidatePath("/cleaner/slots");
  return { success: true };
}
