/**
 * Shared helpers for cleaner accounts (login + admin management), mirroring
 * ./canteen-accounts. Cleaners also have a display name (required, shown to
 * boarders and SMC) and an optional phone (shown to SMC), validated with the
 * same Indian-mobile rules as canteen orders.
 */
import { z } from "zod";
import {
  PHONE_INVALID_MESSAGE,
  isValidIndianMobile,
  normalizeIndianMobile,
} from "./canteen-orders-shared";

// Reuse the canteen one-time password scheme (10-char uppercase hex).
export { generateOneTimePassword } from "./canteen-accounts";

/** Cleaner usernames are trimmed and stored lowercase (same rules as canteen). */
export const CleanerUsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters")
  .max(30, "Username must be at most 30 characters")
  .regex(/^[a-z0-9._-]+$/, "Username may only contain a-z, 0-9, dot, underscore, hyphen");

const MAX_INT4 = 2147483647;

/** A cleaner account id from a form: digits only, 1..int4 max. */
export const CleanerUserIdSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine((id) => id >= 1 && id <= MAX_INT4);

/** The cleaner account id, or null for non-strings (e.g. a File / missing field) and invalid ids. */
export function parseCleanerUserId(value: unknown): number | null {
  const result = CleanerUserIdSchema.safeParse(value);
  return result.success ? result.data : null;
}

/** Prefixes cleaner usernames so lockout counters never collide with roll numbers or canteen usernames. */
export function cleanerLockoutIdentifier(username: string) {
  return "CLEANER:" + username;
}

// Built with the RegExp constructor: tsconfig targets ES2017 and a `\p{}`
// regex literal needs ES2018.
const DISPLAY_NAME_PATTERN = new RegExp("^[\\p{L}\\p{M} .'-]+$", "u");

/** Display name: trimmed, internal whitespace collapsed, 2 to 60 letters/spaces/dots/apostrophes/hyphens. */
export const CleanerDisplayNameSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(/\s+/g, " "))
  .pipe(
    z
      .string()
      .min(2, "Name must be at least 2 characters.")
      .max(60, "Name must be at most 60 characters.")
      .regex(
        DISPLAY_NAME_PATTERN,
        "Name may only contain letters, spaces, dots, apostrophes and hyphens."
      )
  );

export type CleanerPhoneResult =
  | { ok: true; phone: string | null }
  | { ok: false; error: string };

/** A present cleaner phone: trimmed, normalised, then a valid 10-digit Indian mobile. */
export const CleanerPhoneSchema = z
  .string()
  .trim()
  .transform(normalizeIndianMobile)
  .refine(isValidIndianMobile, PHONE_INVALID_MESSAGE);

/** Optional phone: empty means none; otherwise a valid 10-digit Indian mobile. */
export function parseCleanerPhone(value: unknown): CleanerPhoneResult {
  if (value === null || value === undefined) return { ok: true, phone: null };
  if (typeof value !== "string") return { ok: false, error: PHONE_INVALID_MESSAGE };
  if (value.trim() === "") return { ok: true, phone: null };
  const result = CleanerPhoneSchema.safeParse(value);
  if (!result.success) return { ok: false, error: PHONE_INVALID_MESSAGE };
  return { ok: true, phone: result.data };
}

export type CreateCleanerInputResult =
  | { ok: true; data: { username: string; displayName: string; phone: string | null } }
  | { ok: false; error: string };

/**
 * Validates the admin "create cleaner" form fields. A non-string username or
 * display name (missing field, File) is validated as "" so it fails with the
 * schema's own first message.
 */
export function parseCreateCleanerInput(input: {
  username: unknown;
  displayName: unknown;
  phone: unknown;
}): CreateCleanerInputResult {
  const username = CleanerUsernameSchema.safeParse(
    typeof input.username === "string" ? input.username : ""
  );
  if (!username.success) {
    return { ok: false, error: username.error.issues[0]?.message ?? "Invalid username." };
  }

  const displayName = CleanerDisplayNameSchema.safeParse(
    typeof input.displayName === "string" ? input.displayName : ""
  );
  if (!displayName.success) {
    return { ok: false, error: displayName.error.issues[0]?.message ?? "Invalid name." };
  }

  const phone = parseCleanerPhone(input.phone);
  if (!phone.ok) return { ok: false, error: phone.error };

  return {
    ok: true,
    data: { username: username.data, displayName: displayName.data, phone: phone.phone },
  };
}

export const CLEANER_AUDIT_ACTIONS = {
  create: "create_cleaner_user",
  reset: "reset_cleaner_password",
  activate: "activate_cleaner_user",
  deactivate: "deactivate_cleaner_user",
} as const;

export const CLEANER_AUDIT_TARGET = "cleaner_user";
