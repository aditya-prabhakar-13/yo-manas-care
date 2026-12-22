/**
 * Pure decisions for the SMC cleaning queue (/smc/cleaning) and its two
 * actions, Cleaned and Cancel cleaning (REQ-53, NFR-11).
 *
 * Path, nav links and form fields, the "waiting since done" label, the
 * optional note parser, whitelisted result notices, the href builder, the
 * refusal explanation after a 0-row conditional update and the call link.
 *
 * Privacy: no URL built here carries a name, a phone, a room or a note.
 *
 * Must not import @/db, next/* or any action module so it stays testable
 * without a database.
 */
import { z } from "zod";
import { CLEANING_NOTE_MAX } from "./cleaning-rules";
import { parseRequestId } from "./cleaning-boarder";
import { telHref } from "./canteen-desk";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS & FIELDS
// ─────────────────────────────────────────────────────────────────────────────
export const SMC_CLEANING_PATH = "/smc/cleaning";

export const SMC_NAV_LINKS = [
  { href: "/smc/complaints", label: "Active feed" },
  { href: "/smc/archive", label: "Archive" },
  { href: "/smc/cleaning", label: "Cleaning" },
  { href: "/smc/pantry", label: "Pantry" },
] as const;

export const SMC_CLEANING_FIELDS = { requestId: "requestId", note: "note" } as const;

// ─────────────────────────────────────────────────────────────────────────────
// WAIT LABEL
// ─────────────────────────────────────────────────────────────────────────────
/** "Waiting 5 min", "Waiting 1 h 5 min", "Waiting 2 days 3 h" since Done. */
export function waitLabel(doneAt: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - doneAt.getTime()) / 60_000));
  if (minutes < 60) return `Waiting ${minutes} min`;
  if (minutes < 1440) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `Waiting ${h} h` : `Waiting ${h} h ${m} min`;
  }
  const days = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const dayPart = `${days} ${days === 1 ? "day" : "days"}`;
  return h === 0 ? `Waiting ${dayPart}` : `Waiting ${dayPart} ${h} h`;
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTE
// ─────────────────────────────────────────────────────────────────────────────
const SmcNoteSchema = z
  .string()
  .transform((s) => s.replace(/\s+/g, " ").trim())
  .refine((s) => s.length <= CLEANING_NOTE_MAX);

/** Optional note: whitespace collapsed and trimmed; empty is null; too long fails. */
export function parseSmcNote(v: unknown): { ok: true; note: string | null } | { ok: false } {
  if (typeof v !== "string") return { ok: true, note: null };
  const result = SmcNoteSchema.safeParse(v);
  if (!result.success) return { ok: false };
  return { ok: true, note: result.data === "" ? null : result.data };
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTICES (whitelisted codes only; never echo request text)
// ─────────────────────────────────────────────────────────────────────────────
export const SMC_OK_CODES = ["cleaned", "cancelled"] as const;
export type SmcOkCode = (typeof SMC_OK_CODES)[number];

export const SMC_ERROR_CODES = ["invalid", "note_too_long", "stale", "failed"] as const;
export type SmcErrorCode = (typeof SMC_ERROR_CODES)[number];

export const SMC_OK_MESSAGES: Record<SmcOkCode, string> = {
  cleaned: "Marked as cleaned. The room's 14-day wait counts from the day it was done.",
  cancelled: "Cleaning cancelled. The room can book again at once.",
};

export const SMC_ERROR_MESSAGES: Record<SmcErrorCode, string> = {
  invalid: "That request was not valid. Please try again.",
  note_too_long: "Keep the note to 200 characters or fewer.",
  stale: "This cleaning was already resolved. The list shows the current queue.",
  failed: "Could not complete that. Please try again.",
};

function isOkCode(v: unknown): v is SmcOkCode {
  return typeof v === "string" && (SMC_OK_CODES as readonly string[]).includes(v);
}

function isErrorCode(v: unknown): v is SmcErrorCode {
  return typeof v === "string" && (SMC_ERROR_CODES as readonly string[]).includes(v);
}

/** A known `ok` code wins over `error`; unknown codes and arrays give null. */
export function parseSmcNotice(
  sp: Record<string, string | string[] | undefined>
): { tone: "success" | "error"; text: string } | null {
  const ok = sp.ok;
  if (isOkCode(ok)) return { tone: "success", text: SMC_OK_MESSAGES[ok] };
  const error = sp.error;
  if (isErrorCode(error)) return { tone: "error", text: SMC_ERROR_MESSAGES[error] };
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// HREFS
// ─────────────────────────────────────────────────────────────────────────────
/** Fixed param order cancel, ok, error; absent ones omitted; nothing else. */
export function smcCleaningHref(p: {
  cancel?: number;
  ok?: SmcOkCode;
  error?: SmcErrorCode;
}): string {
  const params = new URLSearchParams();
  if (p.cancel !== undefined) params.set("cancel", String(p.cancel));
  if (p.ok !== undefined) params.set("ok", p.ok);
  if (p.error !== undefined) params.set("error", p.error);
  const qs = params.toString();
  return qs === "" ? SMC_CLEANING_PATH : `${SMC_CLEANING_PATH}?${qs}`;
}

/** The request whose Cancel cleaning section is open, from `?cancel=`. */
export function parseCancelOpen(v: unknown): number | null {
  return typeof v === "string" ? parseRequestId(v) : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// REFUSAL & CONTACT
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Why a 0-row Cleaned / Cancel cleaning update did nothing, from the status
 * read afterwards: missing is invalid, any other status is stale, and still
 * pending (for example the SMC account was deactivated mid-request) is failed.
 */
export function explainSmcRefusal(status: string | null): SmcErrorCode {
  if (status === null) return "invalid";
  return status === "pending_approval" ? "failed" : "stale";
}

export function contactLink(
  name: string,
  phone: string | null
): { name: string; label: string; tel: string | null } {
  return { name, label: `Call ${name}`, tel: phone === null ? null : telHref(phone) };
}
