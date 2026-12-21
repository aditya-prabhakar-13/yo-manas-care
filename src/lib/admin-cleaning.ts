/**
 * Pure helpers for admin cleaning oversight (REQ-54, REQ-55, NFR-11).
 *
 * Section tabs, schedule form parsing and summary, booking filters and their
 * canonical URLs, admin status labels (with the derived Delayed label), the
 * slot availability overview, the cleaning audit action list and status event
 * labels.
 *
 * No DB access: must not import @/db or any *-db module, so it is safe to unit
 * test. Client components must never import values from it (type-only imports
 * are fine), because it pulls in Zod and server helpers.
 */
import { z } from "zod";
import {
  CLEANING_STATUSES,
  SLOT_MINUTES,
  formatIstTime,
  generateSlots,
  isCleaningStatus,
  isDelayed,
  isIstDateString,
  isValidSchedule,
  istInstant,
  type CleaningSchedule,
  type CleaningStatus,
} from "./cleaning-rules";
import { formatSlotRange, parseRequestId } from "./cleaning-boarder";
import { CLEANER_AUDIT_ACTIONS } from "./cleaner-accounts";
import { SMC_AUDIT_ACTIONS } from "./cleaning-sql";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS & TABS
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_CLEANING_PATH = "/admin/cleaning";

export const ADMIN_CLEANING_TABS = [
  { href: "/admin/cleaning", label: "Accounts" },
  { href: "/admin/cleaning/schedule", label: "Schedule" },
  { href: "/admin/cleaning/bookings", label: "Bookings" },
  { href: "/admin/cleaning/approvals", label: "Pending approvals" },
  { href: "/admin/cleaning/slots", label: "Slots" },
  { href: "/admin/cleaning/audit", label: "Audit log" },
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULE
// ─────────────────────────────────────────────────────────────────────────────
export const SCHEDULE_AUDIT_ACTION = "update_cleaning_schedule";
export const SCHEDULE_AUDIT_TARGET = "cleaning_settings";

export const SCHEDULE_FIELDS = {
  firstSlot: "firstSlot",
  dayEnd: "dayEnd",
  workingDays: "workingDays",
  horizonDays: "horizonDays",
} as const;

/** Monday first; `value` is the weekday bit index (0 = Sunday, as isWorkingDay uses). */
export const WEEKDAY_OPTIONS = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
] as const;

const TIME_INPUT_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/;

/** "HH:MM" or "HH:MM:00" (00:00 to 23:59) to minutes after midnight; anything else null. */
export function parseTimeInput(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = TIME_INPUT_RE.exec(v);
  if (m === null) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Minutes after midnight to an `<input type="time">` value; 1440 and above clamp to "23:59". */
export function minuteToTimeInput(m: number): string {
  if (!Number.isInteger(m) || m < 0) {
    throw new Error(`minuteToTimeInput: expected a non-negative integer, got ${m}`);
  }
  if (m >= 1440) return "23:59";
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/** 12-hour label of an IST minute of day: 660 gives "11:00 AM", 1050 gives "5:30 PM". */
export function formatMinute(m: number): string {
  return formatIstTime(istInstant("2026-01-01", m));
}

export const SCHEDULE_ERRORS = {
  firstSlot: "Enter a valid first slot time.",
  dayEnd: "Enter a valid day end time.",
  tooShort: "The day must end at least 20 minutes after the first slot starts.",
  workingDays: "Pick at least one working day.",
  horizon: "Booking horizon must be a whole number from 0 to 13 days.",
  invalid: "Invalid schedule.",
} as const;

const WEEKDAY_VALUE_RE = /^[0-6]$/;
const HORIZON_RE = /^\d+$/;

/** Checks in a fixed order; the first failing rule gives the only message. */
export const ScheduleFormSchema = z
  .object({
    firstSlot: z.unknown(),
    dayEnd: z.unknown(),
    workingDays: z.unknown(),
    horizonDays: z.unknown(),
  })
  .transform((input, ctx): CleaningSchedule => {
    const fail = (message: string) => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message });
      return z.NEVER;
    };

    const firstSlotMinute = parseTimeInput(input.firstSlot);
    if (firstSlotMinute === null) return fail(SCHEDULE_ERRORS.firstSlot);
    const dayEndMinute = parseTimeInput(input.dayEnd);
    if (dayEndMinute === null) return fail(SCHEDULE_ERRORS.dayEnd);
    if (firstSlotMinute + SLOT_MINUTES > dayEndMinute) return fail(SCHEDULE_ERRORS.tooShort);

    const days = input.workingDays;
    if (!Array.isArray(days) || days.length === 0) return fail(SCHEDULE_ERRORS.workingDays);
    let workingDaysMask = 0;
    for (const d of days) {
      if (typeof d !== "string" || !WEEKDAY_VALUE_RE.test(d)) {
        return fail(SCHEDULE_ERRORS.workingDays);
      }
      workingDaysMask |= 1 << Number(d);
    }

    const h = input.horizonDays;
    if (typeof h !== "string" || !HORIZON_RE.test(h)) return fail(SCHEDULE_ERRORS.horizon);
    const horizonDays = Number(h);
    if (horizonDays > 13) return fail(SCHEDULE_ERRORS.horizon);

    const schedule: CleaningSchedule = {
      firstSlotMinute,
      dayEndMinute,
      workingDaysMask,
      horizonDays,
    };
    // Defence in depth: the same bounds as the DB CHECKs.
    if (!isValidSchedule(schedule)) return fail(SCHEDULE_ERRORS.invalid);
    return schedule;
  });

export function parseScheduleForm(input: {
  firstSlot: unknown;
  dayEnd: unknown;
  workingDays: unknown[];
  horizonDays: unknown;
}): { ok: true; schedule: CleaningSchedule } | { ok: false; error: string } {
  const result = ScheduleFormSchema.safeParse(input);
  if (result.success) return { ok: true, schedule: result.data };
  return { ok: false, error: result.error.issues[0]?.message ?? SCHEDULE_ERRORS.invalid };
}

export function sameSchedule(a: CleaningSchedule, b: CleaningSchedule): boolean {
  return (
    a.firstSlotMinute === b.firstSlotMinute &&
    a.dayEndMinute === b.dayEndMinute &&
    a.workingDaysMask === b.workingDaysMask &&
    a.horizonDays === b.horizonDays
  );
}

const SHORT_DAY_NAMES: Readonly<Record<number, string>> = {
  0: "Sun",
  1: "Mon",
  2: "Tue",
  3: "Wed",
  4: "Thu",
  5: "Fri",
  6: "Sat",
};

export interface ScheduleSummary {
  slotsPerDay: number;
  firstSlot: string;
  lastSlot: string;
  dayEnd: string;
  days: string;
  horizon: string;
}

/** A readable summary of a schedule (for the defaults: 19 slots, "Every day", "Today plus 2 days"). */
export function describeSchedule(s: CleaningSchedule): ScheduleSummary {
  const slotsPerDay = Math.max(0, Math.floor((s.dayEndMinute - s.firstSlotMinute) / SLOT_MINUTES));
  const lastStartMinute = s.firstSlotMinute + Math.max(0, slotsPerDay - 1) * SLOT_MINUTES;
  const days =
    s.workingDaysMask === 127
      ? "Every day"
      : WEEKDAY_OPTIONS.filter((d) => ((s.workingDaysMask >> d.value) & 1) === 1)
          .map((d) => SHORT_DAY_NAMES[d.value])
          .join(", ");
  const horizon =
    s.horizonDays === 0
      ? "Today only"
      : `Today plus ${s.horizonDays} ${s.horizonDays === 1 ? "day" : "days"}`;
  return {
    slotsPerDay,
    firstSlot: formatMinute(s.firstSlotMinute),
    lastSlot: formatSlotRange(istInstant("2026-01-01", lastStartMinute)),
    dayEnd: formatMinute(s.dayEndMinute),
    days,
    horizon,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STATUS LABELS
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_STATUS_LABELS: Record<CleaningStatus, string> = {
  booked: "Booked",
  active: "Active",
  pending_approval: "Awaiting approval",
  completed: "Completed",
  cancelled_by_boarder: "Cancelled by boarder",
  denied_by_cleaner: "Denied by cleaner",
  expired: "Expired",
  cancelled_by_smc: "Cancelled by SMC",
};

function statusLabel(status: string): string {
  return isCleaningStatus(status) ? ADMIN_STATUS_LABELS[status] : status;
}

/** "Delayed" for a booked request whose slot has started, else the admin label (raw for unknown). */
export function adminStatusLabel(status: string, slotStart: Date, now: Date): string {
  if (isDelayed(status, slotStart, now)) return "Delayed";
  return statusLabel(status);
}

// ─────────────────────────────────────────────────────────────────────────────
// BOOKING FILTERS
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_BOOKINGS_PATH = "/admin/cleaning/bookings";

export const ADMIN_STATUS_FILTERS = [...CLEANING_STATUSES, "delayed"] as const;
export type AdminStatusFilter = (typeof ADMIN_STATUS_FILTERS)[number];

function isAdminStatusFilter(v: unknown): v is AdminStatusFilter {
  return typeof v === "string" && (ADMIN_STATUS_FILTERS as readonly string[]).includes(v);
}

export interface AdminBookingFilters {
  from: string | null;
  to: string | null;
  room: string | null;
  cleanerId: number | null;
  status: AdminStatusFilter | null;
}

export const EMPTY_BOOKING_FILTERS: AdminBookingFilters = {
  from: null,
  to: null,
  room: null,
  cleanerId: null,
  status: null,
};

export const BOOKING_FILTER_FIELDS = {
  from: "from",
  to: "to",
  room: "room",
  cleaner: "cleaner",
  status: "status",
  page: "page",
} as const;

const ROOM_FILTER_RE = /^([A-Z])\s*[- ]?\s*([A-Z0-9]{1,20})$/;

/** "b-223", " B - 223 ", "B 223" and "b223" all give "B-223"; anything else null. */
export function normalizeRoomFilter(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = ROOM_FILTER_RE.exec(v.trim().toUpperCase());
  return m === null ? null : `${m[1]}-${m[2]}`;
}

const PAGE_RE = /^\d{1,4}$/;
const MAX_PAGE = 1000;

/** "1" to "1000"; anything else null. */
function parsePage(v: string): number | null {
  if (!PAGE_RE.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= MAX_PAGE ? n : null;
}

/**
 * Filters from the bookings page query. Empty or missing values are not set;
 * invalid ones are dropped (never passed on) and listed by field name in
 * `ignored`. A reversed date range drops both dates as "date range".
 */
export function parseBookingFilters(sp: Record<string, string | string[] | undefined>): {
  filters: AdminBookingFilters;
  page: number;
  ignored: string[];
} {
  const ignored: string[] = [];
  const filters: AdminBookingFilters = { ...EMPTY_BOOKING_FILTERS };

  /** The raw string value, or null when unset; arrays are listed and dropped. */
  const raw = (field: string): string | null => {
    const v = sp[field];
    if (v === undefined) return null;
    if (Array.isArray(v)) {
      ignored.push(field);
      return null;
    }
    return v.trim() === "" ? null : v;
  };

  const from = raw(BOOKING_FILTER_FIELDS.from);
  if (from !== null) {
    if (isIstDateString(from)) filters.from = from;
    else ignored.push(BOOKING_FILTER_FIELDS.from);
  }
  const to = raw(BOOKING_FILTER_FIELDS.to);
  if (to !== null) {
    if (isIstDateString(to)) filters.to = to;
    else ignored.push(BOOKING_FILTER_FIELDS.to);
  }
  if (filters.from !== null && filters.to !== null && filters.from > filters.to) {
    filters.from = null;
    filters.to = null;
    ignored.push("date range");
  }

  const room = raw(BOOKING_FILTER_FIELDS.room);
  if (room !== null) {
    const key = normalizeRoomFilter(room);
    if (key !== null) filters.room = key;
    else ignored.push(BOOKING_FILTER_FIELDS.room);
  }

  const cleaner = raw(BOOKING_FILTER_FIELDS.cleaner);
  if (cleaner !== null) {
    const id = parseRequestId(cleaner);
    if (id !== null) filters.cleanerId = id;
    else ignored.push(BOOKING_FILTER_FIELDS.cleaner);
  }

  const status = raw(BOOKING_FILTER_FIELDS.status);
  if (status !== null) {
    if (isAdminStatusFilter(status)) filters.status = status;
    else ignored.push(BOOKING_FILTER_FIELDS.status);
  }

  let page = 1;
  const pageRaw = raw(BOOKING_FILTER_FIELDS.page);
  if (pageRaw !== null) {
    const p = parsePage(pageRaw);
    if (p !== null) page = p;
    else ignored.push(BOOKING_FILTER_FIELDS.page);
  }

  return { filters, page, ignored };
}

/** Canonical bookings URL: fixed order from, to, room, cleaner, status, page (only when > 1). */
export function adminBookingsHref(filters: AdminBookingFilters, page = 1): string {
  const params = new URLSearchParams();
  if (filters.from !== null) params.set(BOOKING_FILTER_FIELDS.from, filters.from);
  if (filters.to !== null) params.set(BOOKING_FILTER_FIELDS.to, filters.to);
  if (filters.room !== null) params.set(BOOKING_FILTER_FIELDS.room, filters.room);
  if (filters.cleanerId !== null) {
    params.set(BOOKING_FILTER_FIELDS.cleaner, String(filters.cleanerId));
  }
  if (filters.status !== null) params.set(BOOKING_FILTER_FIELDS.status, filters.status);
  if (page > 1) params.set(BOOKING_FILTER_FIELDS.page, String(page));
  const qs = params.toString();
  return qs === "" ? ADMIN_BOOKINGS_PATH : `${ADMIN_BOOKINGS_PATH}?${qs}`;
}

export function hasBookingFilters(filters: AdminBookingFilters): boolean {
  return (
    filters.from !== null ||
    filters.to !== null ||
    filters.room !== null ||
    filters.cleanerId !== null ||
    filters.status !== null
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SLOT OVERVIEW
// ─────────────────────────────────────────────────────────────────────────────
export type SlotCellState = "free" | "booked" | "disabled" | "past";

export interface SlotCell {
  start: Date;
  state: SlotCellState;
  requestId: number | null;
  roomKey: string | null;
  status: string | null;
  disabledBy: string | null;
  /** True for a held or disabled start the current schedule does not generate. */
  outsideSchedule: boolean;
}

/**
 * One IST day's slots for the admin overview. Maps are keyed by slot start
 * epoch ms, as `getDaySlotStates` returns them. Held or disabled starts the
 * schedule no longer generates (for example a booking made before a schedule
 * change) stay visible, marked `outsideSchedule`. State precedence: booked,
 * disabled, past, free.
 */
export function slotOverview({
  date,
  schedule,
  held,
  disabled,
  now,
}: {
  date: string;
  schedule: CleaningSchedule;
  held: ReadonlyMap<number, { requestId: number; roomKey: string; status: string }>;
  disabled: ReadonlyMap<number, { byName: string }>;
  now: Date;
}): { cells: SlotCell[]; counts: Record<SlotCellState, number> } {
  const starts = new Map<number, boolean>();
  for (const slot of generateSlots(date, schedule)) starts.set(slot.start.getTime(), false);
  for (const t of held.keys()) if (!starts.has(t)) starts.set(t, true);
  for (const t of disabled.keys()) if (!starts.has(t)) starts.set(t, true);

  const counts: Record<SlotCellState, number> = { free: 0, booked: 0, disabled: 0, past: 0 };
  const cells: SlotCell[] = [...starts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, outsideSchedule]) => {
      const start = new Date(t);
      const h = held.get(t);
      const d = disabled.get(t);
      let cell: SlotCell;
      if (h !== undefined) {
        cell = {
          start,
          state: "booked",
          requestId: h.requestId,
          roomKey: h.roomKey,
          status: h.status,
          disabledBy: null,
          outsideSchedule,
        };
      } else if (d !== undefined) {
        cell = {
          start,
          state: "disabled",
          requestId: null,
          roomKey: null,
          status: null,
          disabledBy: d.byName,
          outsideSchedule,
        };
      } else {
        cell = {
          start,
          state: now.getTime() >= t ? "past" : "free",
          requestId: null,
          roomKey: null,
          status: null,
          disabledBy: null,
          outsideSchedule,
        };
      }
      counts[cell.state]++;
      return cell;
    });
  return { cells, counts };
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT
// ─────────────────────────────────────────────────────────────────────────────
export const ADMIN_AUDIT_PATH = "/admin/cleaning/audit";

export const CLEANING_AUDIT_ACTIONS: readonly string[] = [
  CLEANER_AUDIT_ACTIONS.create,
  CLEANER_AUDIT_ACTIONS.reset,
  CLEANER_AUDIT_ACTIONS.activate,
  CLEANER_AUDIT_ACTIONS.deactivate,
  SMC_AUDIT_ACTIONS.cleaned,
  SMC_AUDIT_ACTIONS.cancel,
  SCHEDULE_AUDIT_ACTION,
];

export const CLEANING_AUDIT_LABELS: Record<string, string> = {
  [CLEANER_AUDIT_ACTIONS.create]: "Cleaner account created",
  [CLEANER_AUDIT_ACTIONS.reset]: "Cleaner password reset",
  [CLEANER_AUDIT_ACTIONS.activate]: "Cleaner account activated",
  [CLEANER_AUDIT_ACTIONS.deactivate]: "Cleaner account deactivated",
  [SMC_AUDIT_ACTIONS.cleaned]: "SMC marked cleaned",
  [SMC_AUDIT_ACTIONS.cancel]: "SMC cancelled cleaning",
  [SCHEDULE_AUDIT_ACTION]: "Schedule changed",
};

/** Only a member of CLEANING_AUDIT_ACTIONS; anything else null. */
export function parseAuditActionFilter(v: unknown): string | null {
  return typeof v === "string" && CLEANING_AUDIT_ACTIONS.includes(v) ? v : null;
}

/** Fixed order action, page (only when > 1). */
export function adminAuditHref(action: string | null, page = 1): string {
  const params = new URLSearchParams();
  if (action !== null) params.set("action", action);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs === "" ? ADMIN_AUDIT_PATH : `${ADMIN_AUDIT_PATH}?${qs}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENTS
// ─────────────────────────────────────────────────────────────────────────────
/** "Booked" for the creation event, else "<from> to <to>" in admin labels. */
export function eventChangeLabel(from: string | null, to: string): string {
  if (from === null) return "Booked";
  return `${statusLabel(from)} to ${statusLabel(to)}`;
}

const ACTOR_WORDS: Readonly<Record<string, string>> = {
  boarder: "Boarder",
  cleaner: "Cleaner",
  smc: "SMC",
};

/** "Boarder Asha", "Cleaner Ravi", "SMC Meera", "System"; the role word alone without a name. */
export function eventActorLabel(actorType: string, name: string | null): string {
  if (actorType === "system") return "System";
  if (!Object.prototype.hasOwnProperty.call(ACTOR_WORDS, actorType)) return actorType;
  const word = ACTOR_WORDS[actorType];
  return name === null || name.trim() === "" ? word : `${word} ${name}`;
}
