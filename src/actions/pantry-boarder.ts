"use server";

/**
 * Boarder pantry actions (SPEC v4.0 Boarder Rules: Book, End; Non-Functional:
 * server-side guards).
 *
 * Plain form actions (no client JS): each verifies a role-checked boarder
 * session first (else /login). The student id comes from the verified session
 * only, never from the form; End reads just the booking id. Each action makes
 * one guarded runner call (the SQL checks the roster, the enabled flag, the
 * one-active rule and ownership), revalidates /pantry and home, then redirects
 * to /pantry with a closed set of result codes (writeResultRedirect).
 * `redirect()` throws, so it is never called inside a try block.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getVerifiedBoarderSession } from "@/lib/boarder-guard";
import { bookPantry, endPantryBooking, type PantryWriteResult } from "@/lib/pantry-db";
import {
  PANTRY_FIELDS,
  PANTRY_PATH,
  parseBookingIdField,
  pantryRedirect,
  writeResultRedirect,
} from "@/lib/pantry-boarder";

export async function bookPantryAction(): Promise<void> {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  let result: PantryWriteResult | null = null;
  try {
    result = await bookPantry({ studentId: session.studentId, now: new Date() });
  } catch (err) {
    console.error("[pantry] booking failed:", err);
  }

  revalidatePath(PANTRY_PATH);
  revalidatePath("/");
  redirect(writeResultRedirect("book", result));
}

export async function endPantryBookingAction(formData: FormData): Promise<void> {
  const session = await getVerifiedBoarderSession();
  if (!session) redirect("/login");

  const bookingId = parseBookingIdField(formData.get(PANTRY_FIELDS.bookingId));
  if (bookingId === null) redirect(pantryRedirect({ error: "not_found" }));

  let result: PantryWriteResult | null = null;
  try {
    result = await endPantryBooking({ studentId: session.studentId, bookingId, now: new Date() });
  } catch (err) {
    console.error("[pantry] end failed:", err);
  }

  revalidatePath(PANTRY_PATH);
  revalidatePath("/");
  redirect(writeResultRedirect("end", result));
}
