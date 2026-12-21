"use server";

/**
 * Boarder room-cleaning actions (REQ-45, REQ-46, REQ-51, REQ-52, NFR-10,
 * NFR-11).
 *
 * Plain form actions (no client JS): each verifies a role-checked boarder
 * session first (else /login), runs the lazy expiry sweep, then redirects to /cleaning
 * with a closed set of result codes (cleaningRedirect). The room, student and
 * name come from the fresh `students` row only (inside the guarded statements
 * for cancel and approve); the form supplies just the slot, the phone choice
 * or the request id. An approval's IP and user agent come from the request
 * headers, never from the form. Notifications are marked read by opening
 * /cleaning/notifications, not by an action. `redirect()` throws, so it is
 * never called inside a try block.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getVerifiedBoarderSession } from "@/lib/boarder-guard";
import { saveStudentPhone } from "@/lib/canteen-orders-db";
import {
  approveRoomRequest,
  bookCleaningSlot,
  cancelRoomRequest,
  explainRefusal,
  getCleaningSchedule,
  getCleaningStudent,
  getRoomRequestStatus,
  safeExpirySweep,
  type BookResult,
} from "@/lib/cleaning-db";
import { NOTIFICATION_PATHS } from "@/lib/cleaning-notifications";
import {
  CLEANING_FIELDS,
  CLEANING_PATH,
  cleaningRedirect,
  conflictToError,
  explainApproval,
  horizonWindow,
  parseBookingForm,
  parseRequestId,
  parseSlotField,
  validateSlotChoice,
  type CleaningErrorCode,
} from "@/lib/cleaning-boarder";
import { expiresAtFor } from "@/lib/cleaning-rules";
import { approvalClientMeta, type BookingInsertInput } from "@/lib/cleaning-sql";

/** IP and user agent of this request, normalised for the approval event. */
async function clientMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  const hdrs = await headers();
  const ip = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim() || hdrs.get("x-real-ip");
  return approvalClientMeta(ip, hdrs.get("user-agent"));
}

export async function bookCleaningSlotAction(formData: FormData): Promise<void> {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  // Expired open requests must not block the room or the slot.
  const now = new Date();
  await safeExpirySweep(now);

  const [student, schedule] = await Promise.all([
    getCleaningStudent(session.studentId),
    getCleaningSchedule(),
  ]);
  if (!student || !student.isActive) redirect(cleaningRedirect({ error: "account_inactive" }));

  // Only for re-selecting the slot on an error redirect.
  const slotParam = parseSlotField(formData.get(CLEANING_FIELDS.slot)) ?? undefined;

  const form = parseBookingForm(formData, student.phone);
  if (!form.ok) redirect(cleaningRedirect({ error: form.error, slot: slotParam }));

  const { slotStart, phone } = form;
  const slotError = validateSlotChoice(slotStart, now, schedule);
  if (slotError) redirect(cleaningRedirect({ error: slotError, slot: slotStart }));

  const input: BookingInsertInput = {
    studentId: student.id,
    phone,
    slotStart,
    expiresAt: expiresAtFor(slotStart, schedule),
    horizonEnd: horizonWindow(now, schedule).to,
    now,
  };

  let result: BookResult | null = null;
  try {
    result = await bookCleaningSlot(input);
  } catch (err) {
    console.error("[cleaning] booking failed:", err);
  }
  if (result === null) redirect(cleaningRedirect({ error: "failed", slot: slotStart }));

  if (!result.ok) {
    let code: CleaningErrorCode;
    if ("conflict" in result) {
      code = conflictToError(result.conflict);
    } else {
      try {
        code = await explainRefusal(input);
      } catch (err) {
        console.error("[cleaning] explaining a refused booking failed:", err);
        code = "slot_unavailable";
      }
    }
    redirect(cleaningRedirect({ error: code, slot: slotStart }));
  }

  if (form.phoneIsNew) {
    try {
      await saveStudentPhone(student.id, phone);
    } catch (err) {
      // Not fatal: the booking already exists.
      console.error("[cleaning] saving phone failed:", err);
    }
  }

  revalidatePath(CLEANING_PATH);
  redirect(cleaningRedirect({ booked: true }));
}

export async function cancelCleaningBookingAction(formData: FormData): Promise<void> {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const now = new Date();
  await safeExpirySweep(now);

  const requestId = parseRequestId(formData.get(CLEANING_FIELDS.requestId));
  if (requestId === null) redirect(cleaningRedirect({ error: "cancel_failed" }));

  let cancelled = false;
  try {
    cancelled = await cancelRoomRequest({ studentId: session.studentId, requestId, now });
  } catch (err) {
    console.error("[cleaning] cancel failed:", err);
  }

  revalidatePath(CLEANING_PATH);
  redirect(cleaningRedirect(cancelled ? { cancelled: true } : { error: "cancel_failed" }));
}

export async function approveCleaningAction(formData: FormData): Promise<void> {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const now = new Date();
  await safeExpirySweep(now);

  const requestId = parseRequestId(formData.get(CLEANING_FIELDS.requestId));
  if (requestId === null) redirect(cleaningRedirect({ error: "approve_failed" }));

  const meta = await clientMeta();

  let approved = false;
  try {
    approved = await approveRoomRequest({ studentId: session.studentId, requestId, now, ...meta });
  } catch (err) {
    console.error("[cleaning] approve failed:", err);
  }

  if (!approved) {
    // A roommate or SMC may have completed it first: that is still approved.
    let code: "approved" | "approve_failed" = "approve_failed";
    try {
      code = explainApproval(await getRoomRequestStatus(session.studentId, requestId));
    } catch (err) {
      console.error("[cleaning] explaining a refused approval failed:", err);
    }
    approved = code === "approved";
  }

  revalidatePath(CLEANING_PATH);
  revalidatePath(NOTIFICATION_PATHS.student);
  revalidatePath("/");
  revalidatePath("/cleaner");
  revalidatePath("/smc/cleaning");
  redirect(cleaningRedirect(approved ? { approved: true } : { error: "approve_failed" }));
}
