"use server";

/**
 * SMC cleaning queue actions: Cleaned and Cancel cleaning (REQ-53, NFR-11).
 *
 * Plain form actions (no client JS). Each one verifies an ACTIVE SMC account
 * first, runs the lazy expiry sweep, parses the form, runs one guarded
 * statement and redirects back with a whitelisted notice code
 * (smcCleaningHref). The SMC id passed to the runner is the verified session's
 * id; the decision is fixed per action; the form supplies only the request id
 * and, for Cancel cleaning, an optional note. Never an SMC id, roll number,
 * room or status.
 *
 * Auditing: the audit_log row is written by the same statement that resolves
 * the request (buildSmcResolveSql), so it exists exactly when the decision took
 * effect. These actions add no audit call of their own.
 *
 * An inactive account is redirected to the queue page, which shows "Account
 * not active" (redirecting to /smc would bounce a logged-in member back).
 * `redirect()` throws, so it is never called inside a try block.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getActiveSmcUser } from "@/lib/smc-guard";
import { safeExpirySweep } from "@/lib/cleaning-db";
import { parseRequestId } from "@/lib/cleaning-boarder";
import {
  SMC_CLEANING_FIELDS,
  SMC_CLEANING_PATH,
  explainSmcRefusal,
  parseSmcNote,
  smcCleaningHref,
  type SmcErrorCode,
} from "@/lib/smc-cleaning";
import { getCleaningRequestStatus, resolvePendingCleaning } from "@/lib/smc-cleaning-db";

function revalidateSmcCleaning(): void {
  revalidatePath(SMC_CLEANING_PATH);
  revalidatePath("/cleaning");
  revalidatePath("/cleaning/notifications");
  revalidatePath("/cleaner");
  revalidatePath("/cleaner/notifications");
  revalidatePath("/");
}

/** Why a 0-row resolution did nothing; "failed" when the status read throws. */
async function refusalCode(requestId: number): Promise<SmcErrorCode> {
  try {
    return explainSmcRefusal(await getCleaningRequestStatus(requestId));
  } catch (err) {
    console.error("[smc] cleaning status read failed:", err);
    return "failed";
  }
}

export async function markCleanedAction(formData: FormData): Promise<void> {
  const smc = await getActiveSmcUser();
  if (!smc) redirect(SMC_CLEANING_PATH);

  const now = new Date();
  await safeExpirySweep(now);

  const requestId = parseRequestId(formData.get(SMC_CLEANING_FIELDS.requestId));
  if (requestId === null) redirect(smcCleaningHref({ error: "invalid" }));

  let ok = false;
  let threw = false;
  try {
    ok = await resolvePendingCleaning({
      smcUserId: smc.smcUserId,
      requestId,
      decision: "cleaned",
      note: null,
      now,
    });
  } catch (err) {
    threw = true;
    console.error("[smc] mark cleaned failed:", err);
  }
  const code: SmcErrorCode = ok || threw ? "failed" : await refusalCode(requestId);

  revalidateSmcCleaning();
  redirect(smcCleaningHref(ok ? { ok: "cleaned" } : { error: code }));
}

export async function cancelCleaningBySmcAction(formData: FormData): Promise<void> {
  const smc = await getActiveSmcUser();
  if (!smc) redirect(SMC_CLEANING_PATH);

  const now = new Date();
  await safeExpirySweep(now);

  const requestId = parseRequestId(formData.get(SMC_CLEANING_FIELDS.requestId));
  if (requestId === null) redirect(smcCleaningHref({ error: "invalid" }));

  const note = parseSmcNote(formData.get(SMC_CLEANING_FIELDS.note));
  if (!note.ok) redirect(smcCleaningHref({ cancel: requestId, error: "note_too_long" }));

  let ok = false;
  let threw = false;
  try {
    ok = await resolvePendingCleaning({
      smcUserId: smc.smcUserId,
      requestId,
      decision: "cancel",
      note: note.note,
      now,
    });
  } catch (err) {
    threw = true;
    console.error("[smc] cancel cleaning failed:", err);
  }
  const code: SmcErrorCode = ok || threw ? "failed" : await refusalCode(requestId);

  revalidateSmcCleaning();
  redirect(smcCleaningHref(ok ? { ok: "cancelled" } : { error: code }));
}
