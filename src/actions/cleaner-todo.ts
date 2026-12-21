"use server";

/**
 * Cleaner To-do and slot actions (REQ-47, REQ-48, REQ-49, REQ-50, NFR-10,
 * NFR-11).
 *
 * Plain form actions (no client JS). Each one verifies an ACTIVE cleaner
 * first, runs the lazy expiry sweep, parses the form, runs one guarded
 * statement (or one lock-first batch) and redirects back with a whitelisted
 * notice code (cleanerHref). The cleaner id passed to every runner is the
 * verified session's id; the target status is fixed per action; the form
 * never supplies a room, a status or a cleaner. Notifications are marked read
 * by opening /cleaner/notifications (REQ-52), not by an action. `redirect()`
 * throws, so it is never called inside a try block.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getActiveCleaner } from "@/lib/cleaner-guard";
import { getCleaningSchedule, safeExpirySweep } from "@/lib/cleaning-db";
import {
  activateCleaningRequest,
  denyCleaningRequest,
  disableCleaningSlot,
  enableCleaningSlot,
  markCleaningRequestDone,
  type CleanerDenyResult,
  type CleanerRunResult,
} from "@/lib/cleaner-todo-db";
import {
  CLEANER_FIELDS,
  CLEANER_PATHS,
  cleanerHref,
  parseAlsoClose,
  parseCleanerDate,
  parseDenyReason,
  type CleanerOkCode,
} from "@/lib/cleaner-todo";
import {
  horizonWindow,
  parseRequestId,
  parseSlotField,
  validateSlotChoice,
} from "@/lib/cleaning-boarder";

function revalidateCleaning(): void {
  revalidatePath("/cleaner");
  revalidatePath("/cleaner/slots");
  revalidatePath("/cleaning");
}

function deniedCode(closed: boolean | null): CleanerOkCode {
  if (closed === true) return "denied_closed";
  if (closed === false) return "denied_not_closed";
  return "denied";
}

export async function activateCleaningAction(formData: FormData): Promise<void> {
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);

  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const date = parseCleanerDate(formData.get(CLEANER_FIELDS.date), now, schedule);

  const requestId = parseRequestId(formData.get(CLEANER_FIELDS.requestId));
  if (requestId === null) redirect(cleanerHref("todo", { date, error: "invalid" }));

  let result: CleanerRunResult = { ok: false, code: "failed" };
  try {
    result = await activateCleaningRequest({ cleanerId: cleaner.cleanerUserId, requestId, now });
  } catch (err) {
    console.error("[cleaner] activate failed:", err);
  }

  revalidateCleaning();
  redirect(
    cleanerHref(
      "todo",
      result.ok ? { date, open: requestId, ok: "activated" } : { date, open: requestId, error: result.code }
    )
  );
}

export async function markCleaningDoneAction(formData: FormData): Promise<void> {
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);

  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const date = parseCleanerDate(formData.get(CLEANER_FIELDS.date), now, schedule);

  const requestId = parseRequestId(formData.get(CLEANER_FIELDS.requestId));
  if (requestId === null) redirect(cleanerHref("todo", { date, error: "invalid" }));

  let result: CleanerRunResult = { ok: false, code: "failed" };
  try {
    result = await markCleaningRequestDone({ cleanerId: cleaner.cleanerUserId, requestId, now });
  } catch (err) {
    console.error("[cleaner] mark as done failed:", err);
  }

  revalidateCleaning();
  redirect(
    cleanerHref(
      "todo",
      result.ok ? { date, open: requestId, ok: "done" } : { date, open: requestId, error: result.code }
    )
  );
}

export async function denyCleaningAction(formData: FormData): Promise<void> {
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);

  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const date = parseCleanerDate(formData.get(CLEANER_FIELDS.date), now, schedule);

  const requestId = parseRequestId(formData.get(CLEANER_FIELDS.requestId));
  if (requestId === null) redirect(cleanerHref("todo", { date, error: "invalid" }));

  const reason = parseDenyReason(formData.get(CLEANER_FIELDS.reason));
  if (!reason.ok) redirect(cleanerHref("todo", { date, open: requestId, error: "invalid" }));
  const alsoClose = parseAlsoClose(formData.get(CLEANER_FIELDS.alsoClose));

  let result: CleanerDenyResult = { ok: false, code: "failed" };
  try {
    result = await denyCleaningRequest({
      cleanerId: cleaner.cleanerUserId,
      requestId,
      reason: reason.reason,
      alsoClose,
      now,
      horizonEnd: horizonWindow(now, schedule).to,
    });
  } catch (err) {
    console.error("[cleaner] cancel booking failed:", err);
  }

  revalidateCleaning();
  redirect(
    cleanerHref(
      "todo",
      result.ok
        ? { date, open: requestId, ok: deniedCode(result.closed) }
        : { date, open: requestId, error: result.code }
    )
  );
}

export async function disableCleaningSlotAction(formData: FormData): Promise<void> {
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);

  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const date = parseCleanerDate(formData.get(CLEANER_FIELDS.date), now, schedule);

  const slot = parseSlotField(formData.get(CLEANER_FIELDS.slot));
  if (slot === null) redirect(cleanerHref("slots", { date, error: "invalid" }));
  const slotError = validateSlotChoice(slot, now, schedule);
  if (slotError !== null) {
    redirect(cleanerHref("slots", { date, error: slotError === "slot_past" ? "slot_past" : "invalid" }));
  }

  let result: CleanerRunResult = { ok: false, code: "failed" };
  try {
    result = await disableCleaningSlot({
      cleanerId: cleaner.cleanerUserId,
      slotStart: slot,
      now,
      horizonEnd: horizonWindow(now, schedule).to,
    });
  } catch (err) {
    console.error("[cleaner] disable slot failed:", err);
  }

  revalidateCleaning();
  redirect(cleanerHref("slots", result.ok ? { date, ok: "disabled" } : { date, error: result.code }));
}

export async function enableCleaningSlotAction(formData: FormData): Promise<void> {
  const cleaner = await getActiveCleaner();
  if (!cleaner) redirect(CLEANER_PATHS.todo);

  const now = new Date();
  await safeExpirySweep(now);
  const schedule = await getCleaningSchedule();
  const date = parseCleanerDate(formData.get(CLEANER_FIELDS.date), now, schedule);

  const slot = parseSlotField(formData.get(CLEANER_FIELDS.slot));
  if (slot === null) redirect(cleanerHref("slots", { date, error: "invalid" }));
  if (slot.getTime() <= now.getTime()) redirect(cleanerHref("slots", { date, error: "slot_past" }));

  let result: CleanerRunResult = { ok: false, code: "failed" };
  try {
    result = await enableCleaningSlot({ cleanerId: cleaner.cleanerUserId, slotStart: slot, now });
  } catch (err) {
    console.error("[cleaner] enable slot failed:", err);
  }

  revalidateCleaning();
  redirect(cleanerHref("slots", result.ok ? { date, ok: "enabled" } : { date, error: result.code }));
}
