/**
 * Pure history layer for the v4.0 pantry views: staff booking history
 * (`/smc/pantry/history`, `/admin/pantry/history`), the admin availability
 * history and the pantry audit log (SPEC v4.0 SMC and Admin Rules, History).
 *
 * Pure: must not import the DB client or schema, any Next.js module, the
 * pantry-db runners or the pantry-sql builders, and never
 * reads the clock (every function that needs the time takes `now`). Imports
 * only ./pantry-rules, ./cleaning-rules, ./cleaning-boarder and ./pantry-staff.
 *
 * Filters follow the admin cleaning bookings filter (parse, list what was
 * ignored, never pass an invalid value on). Times are IST. Nothing here
 * builds HTML: details are plain strings rendered as text children.
 */
import {
  PANTRY_AUDIT_ACTIONS,
  PANTRY_AUDIT_TARGETS,
  PANTRY_CLOSERS,
  isPantryStatus,
  pantryDurationBetween,
  pantryRef,
  type PantryCloser,
  type PantryStatus,
} from "./pantry-rules";
import { formatIstTime, isIstDateString, istDateOf } from "./cleaning-rules";
import { formatIstDayLabel } from "./cleaning-boarder";
import { PANTRY_STAFF_HISTORY_PATHS, staffActorLabel, type PantryStaffRole } from "./pantry-staff";

// ─────────────────────────────────────────────────────────────────────────────
// PATHS AND SIZES
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_AVAILABILITY_PATH = "/admin/pantry/availability";
export const PANTRY_AUDIT_PATH = "/admin/pantry/audit";

export const PANTRY_ADMIN_TABS = [
  { href: "/admin/pantry", label: "Status" },
  { href: PANTRY_STAFF_HISTORY_PATHS.admin, label: "Bookings" },
  { href: PANTRY_AVAILABILITY_PATH, label: "Availability" },
  { href: PANTRY_AUDIT_PATH, label: "Audit log" },
] as const;

export const PANTRY_HISTORY_PAGE_SIZE = 25;
export const PANTRY_EVENTS_PAGE_SIZE = 50;
export const PANTRY_AUDIT_PAGE_SIZE = 50;
export const PANTRY_MAX_PAGE = 1000;
export const PANTRY_WHO_MAX = 50;
export const PANTRY_ROOM_INPUT_MAX = 24;

// ─────────────────────────────────────────────────────────────────────────────
// FILTERS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_HISTORY_FIELDS = {
  from: "from",
  to: "to",
  who: "who",
  room: "room",
  status: "status",
  closedBy: "closedBy",
  page: "page",
} as const;

export interface PantryHistoryFilters {
  from: string | null;
  to: string | null;
  who: string | null;
  room: string | null;
  status: PantryStatus | null;
  closedBy: PantryCloser | null;
}

export const EMPTY_PANTRY_HISTORY_FILTERS: PantryHistoryFilters = {
  from: null,
  to: null,
  who: null,
  room: null,
  status: null,
  closedBy: null,
};

// C0 controls and DEL.
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

/** Trimmed, whitespace runs collapsed to one space; null when empty, over 50 or with a control. */
export function normalizeWho(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const who = v.trim().replace(/\s+/g, " ");
  if (who === "" || who.length > PANTRY_WHO_MAX || CONTROL_CHARS.test(who)) return null;
  return who;
}

const BLOCK_RE = /^[A-Z]$/;
const ROOM_RE = /^([A-Z])\s*[- ]?\s*([A-Z0-9]{1,20})$/;

/** "b" gives the block "B"; "b 223", " B - 223 " and "b223" give "B-223"; anything else null. */
export function normalizePantryRoom(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  if (BLOCK_RE.test(s)) return s;
  const m = ROOM_RE.exec(s);
  return m === null ? null : `${m[1]}-${m[2]}`;
}

function isPantryCloserValue(v: unknown): v is PantryCloser {
  return typeof v === "string" && (PANTRY_CLOSERS as readonly string[]).includes(v);
}

const PAGE_RE = /^\d{1,4}$/;

/** "1" to "1000"; anything else null. */
function pageOf(v: string): number | null {
  if (!PAGE_RE.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= PANTRY_MAX_PAGE ? n : null;
}

/**
 * Filters from the history page query. Empty or missing values are not set;
 * invalid ones are dropped (never passed on) and listed by field name in
 * `ignored`. A reversed date range drops both dates as "date range".
 */
export function parsePantryHistoryFilters(sp: Record<string, string | string[] | undefined>): {
  filters: PantryHistoryFilters;
  page: number;
  ignored: string[];
} {
  const ignored: string[] = [];
  const filters: PantryHistoryFilters = { ...EMPTY_PANTRY_HISTORY_FILTERS };
  const F = PANTRY_HISTORY_FIELDS;

  /** The raw string value, or null when unset; arrays are listed and dropped. */
  const raw = (field: string): string | null => {
    const v = Object.prototype.hasOwnProperty.call(sp, field) ? sp[field] : undefined;
    if (v === undefined) return null;
    if (Array.isArray(v)) {
      ignored.push(field);
      return null;
    }
    return typeof v !== "string" || v.trim() === "" ? null : v;
  };

  const from = raw(F.from);
  if (from !== null) {
    if (isIstDateString(from)) filters.from = from;
    else ignored.push(F.from);
  }
  const to = raw(F.to);
  if (to !== null) {
    if (isIstDateString(to)) filters.to = to;
    else ignored.push(F.to);
  }
  if (filters.from !== null && filters.to !== null && filters.from > filters.to) {
    filters.from = null;
    filters.to = null;
    ignored.push("date range");
  }

  const who = raw(F.who);
  if (who !== null) {
    const w = normalizeWho(who);
    if (w !== null) filters.who = w;
    else ignored.push(F.who);
  }

  const room = raw(F.room);
  if (room !== null) {
    const r = normalizePantryRoom(room);
    if (r !== null) filters.room = r;
    else ignored.push(F.room);
  }

  const status = raw(F.status);
  if (status !== null) {
    if (isPantryStatus(status)) filters.status = status;
    else ignored.push(F.status);
  }

  const closedBy = raw(F.closedBy);
  if (closedBy !== null) {
    if (isPantryCloserValue(closedBy)) filters.closedBy = closedBy;
    else ignored.push(F.closedBy);
  }

  let page = 1;
  const pageRaw = raw(F.page);
  if (pageRaw !== null) {
    const p = pageOf(pageRaw);
    if (p !== null) page = p;
    else ignored.push(F.page);
  }

  return { filters, page, ignored };
}

/** Canonical history URL: fixed order from, to, who, room, status, closedBy, page (only when > 1). */
export function pantryHistoryHref(role: PantryStaffRole, filters: PantryHistoryFilters, page = 1): string {
  if (!Object.prototype.hasOwnProperty.call(PANTRY_STAFF_HISTORY_PATHS, role)) {
    throw new Error("pantryHistoryHref: unknown role");
  }
  const base = PANTRY_STAFF_HISTORY_PATHS[role];
  const F = PANTRY_HISTORY_FIELDS;
  const params = new URLSearchParams();
  if (filters.from !== null) params.set(F.from, filters.from);
  if (filters.to !== null) params.set(F.to, filters.to);
  if (filters.who !== null) params.set(F.who, filters.who);
  if (filters.room !== null) params.set(F.room, filters.room);
  if (filters.status !== null) params.set(F.status, filters.status);
  if (filters.closedBy !== null) params.set(F.closedBy, filters.closedBy);
  if (page > 1) params.set(F.page, String(page));
  const qs = params.toString();
  return qs === "" ? base : `${base}?${qs}`;
}

export function hasPantryHistoryFilters(filters: PantryHistoryFilters): boolean {
  return (
    filters.from !== null ||
    filters.to !== null ||
    filters.who !== null ||
    filters.room !== null ||
    filters.status !== null ||
    filters.closedBy !== null
  );
}

/** A lone `page` query value: absent gives page 1 (not ignored); invalid gives page 1, ignored. */
export function parsePageParam(v: unknown): { page: number; ignored: boolean } {
  if (v === undefined) return { page: 1, ignored: false };
  if (typeof v !== "string") return { page: 1, ignored: true };
  if (v.trim() === "") return { page: 1, ignored: false };
  const p = pageOf(v);
  return p === null ? { page: 1, ignored: true } : { page: p, ignored: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// PAGER
// ─────────────────────────────────────────────────────────────────────────────
export interface PantryPagerState {
  page: number;
  totalPages: number;
  prevPage: number | null;
  nextPage: number | null;
  pastEnd: boolean;
}

export function pagerOf({ page, total, size }: { page: number; total: number; size: number }): PantryPagerState {
  const totalPages = Math.max(1, Math.ceil(total / size));
  const pastEnd = page > totalPages;
  const prevPage = page > 1 ? (pastEnd ? Math.min(page - 1, totalPages) : page - 1) : null;
  const nextPage = page < totalPages ? page + 1 : null;
  return { page, totalPages, prevPage, nextPage, pastEnd };
}

/** "1 booking found. Page 1 of 1." */
export function foundLine(total: number, page: number, totalPages: number): string {
  return `${total} ${total === 1 ? "booking" : "bookings"} found. Page ${page} of ${totalPages}.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT AND EVENTS LINKS
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_AUDIT_ACTION_LIST: readonly string[] = [
  PANTRY_AUDIT_ACTIONS.close,
  PANTRY_AUDIT_ACTIONS.disable,
  PANTRY_AUDIT_ACTIONS.enable,
];

export const PANTRY_AUDIT_LABELS: Readonly<Record<string, string>> = {
  [PANTRY_AUDIT_ACTIONS.close]: "Booking closed",
  [PANTRY_AUDIT_ACTIONS.disable]: "Booking disabled",
  [PANTRY_AUDIT_ACTIONS.enable]: "Booking enabled",
};

/** Only a member of PANTRY_AUDIT_ACTION_LIST; anything else null. */
export function parsePantryAuditAction(v: unknown): string | null {
  return typeof v === "string" && PANTRY_AUDIT_ACTION_LIST.includes(v) ? v : null;
}

/** Fixed order action, page (only when > 1). */
export function pantryAuditHref(action: string | null, page = 1): string {
  const params = new URLSearchParams();
  if (action !== null) params.set("action", action);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs === "" ? PANTRY_AUDIT_PATH : `${PANTRY_AUDIT_PATH}?${qs}`;
}

export function pantryEventsHref(page = 1): string {
  return page > 1 ? `${PANTRY_AVAILABILITY_PATH}?page=${page}` : PANTRY_AVAILABILITY_PATH;
}

// ─────────────────────────────────────────────────────────────────────────────
// VIEW MODELS
// ─────────────────────────────────────────────────────────────────────────────
function instantLabel(d: Date, now: Date): string {
  return `${formatIstDayLabel(istDateOf(d), istDateOf(now))}, ${formatIstTime(d)}`;
}

function trimmedOrNull(v: string | null): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

/** "Boarder", "SMC <roll>", "Admin <username>"; the role word alone without a name; else null. */
export function closerLabel(type: string | null, smcRoll: string | null, adminName: string | null): string | null {
  if (type === "boarder") return "Boarder";
  if (type === "smc") return smcRoll === null || smcRoll === "" ? "SMC" : `SMC ${smcRoll}`;
  if (type === "admin") return adminName === null || adminName === "" ? "Admin" : `Admin ${adminName}`;
  return null;
}

export interface PantryHistoryDbRow {
  id: number;
  nameSnapshot: string;
  rollNumberSnapshot: string;
  blockRoomSnapshot: string;
  status: string;
  startedAt: Date;
  endedAt: Date | null;
  closedByType: string | null;
  closeReason: string | null;
  closerSmcRoll: string | null;
  closerAdminName: string | null;
}

export interface PantryStaffHistoryRow {
  id: number;
  ref: string;
  name: string;
  rollNumber: string;
  room: string;
  dateLabel: string;
  startTime: string;
  endLabel: string;
  duration: string;
  statusLabel: string;
  statusClass: string;
  closedBy: string | null;
  reason: string | null;
}

export function pantryStaffHistoryRows(rows: readonly PantryHistoryDbRow[], now: Date): PantryStaffHistoryRow[] {
  const today = istDateOf(now);
  return rows.map((r) => {
    const startDate = istDateOf(r.startedAt);
    const base = {
      id: r.id,
      ref: pantryRef(r.id),
      name: r.nameSnapshot,
      rollNumber: r.rollNumberSnapshot,
      room: r.blockRoomSnapshot,
      dateLabel: formatIstDayLabel(startDate, today),
      startTime: formatIstTime(r.startedAt),
    };
    if (r.status === "active" || r.endedAt === null) {
      return {
        ...base,
        endLabel: "Still active",
        duration: pantryDurationBetween(r.startedAt, now),
        statusLabel: "Active",
        statusClass: "tag tag-lime",
        closedBy: null,
        reason: null,
      };
    }
    const endDate = istDateOf(r.endedAt);
    const endTime = formatIstTime(r.endedAt);
    return {
      ...base,
      endLabel: endDate === startDate ? endTime : `${formatIstDayLabel(endDate, today)}, ${endTime}`,
      duration: pantryDurationBetween(r.startedAt, r.endedAt),
      statusLabel: "Ended",
      statusClass: "tag",
      closedBy: closerLabel(r.closedByType, r.closerSmcRoll, r.closerAdminName),
      reason: trimmedOrNull(r.closeReason),
    };
  });
}

export interface PantryEventDbRow {
  id: number;
  action: string;
  reason: string | null;
  actorType: string;
  createdAt: Date;
  smcRoll: string | null;
  adminName: string | null;
}

export interface PantryEventRow {
  id: number;
  when: string;
  actionLabel: string;
  tagClass: string;
  reason: string | null;
  by: string | null;
}

const EVENT_LABELS: Readonly<Record<string, { label: string; tagClass: string }>> = {
  disabled: { label: "Booking disabled", tagClass: "tag tag-ink" },
  enabled: { label: "Booking enabled", tagClass: "tag tag-lime" },
};

export function pantryEventRows(rows: readonly PantryEventDbRow[], now: Date): PantryEventRow[] {
  return rows.map((r) => {
    const known = Object.prototype.hasOwnProperty.call(EVENT_LABELS, r.action) ? EVENT_LABELS[r.action] : null;
    return {
      id: r.id,
      when: instantLabel(r.createdAt, now),
      actionLabel: known === null ? r.action : known.label,
      tagClass: known === null ? "tag" : known.tagClass,
      reason: trimmedOrNull(r.reason),
      by: closerLabel(r.actorType, r.smcRoll, r.adminName),
    };
  });
}

export interface PantryAuditDbRow {
  id: number;
  createdAt: Date;
  actorType: string;
  actorId: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: string | null;
}

export interface PantryAuditRow {
  id: number;
  when: string;
  actionLabel: string;
  by: string;
  target: string;
  detail: string;
}

const PG_INT_MAX = 2147483647;
const POSITIVE_ID_RE = /^[1-9]\d{0,9}$/;

function auditTargetOf(type: string | null, id: string | null): string {
  if (type === PANTRY_AUDIT_TARGETS.booking && id !== null && POSITIVE_ID_RE.test(id) && Number(id) <= PG_INT_MAX) {
    return pantryRef(Number(id));
  }
  if (type === PANTRY_AUDIT_TARGETS.settings) return "Pantry settings";
  return id ?? "";
}

/**
 * The audit `details` JSON as one plain line: "Reason: ...", "Previous reason: ...",
 * "No reason given" for a present null key, else "". Malformed JSON, arrays,
 * non-objects and non-string values give "".
 */
export function auditDetailOf(details: string | null): string {
  if (typeof details !== "string") return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(details);
  } catch {
    return "";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "";
  const obj = parsed as Record<string, unknown>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(obj, k);
  if (has("reason")) {
    if (typeof obj.reason === "string") return `Reason: ${obj.reason}`;
    if (obj.reason === null) return "No reason given";
  }
  if (has("previousReason")) {
    if (typeof obj.previousReason === "string") return `Previous reason: ${obj.previousReason}`;
    if (obj.previousReason === null) return "No reason given";
  }
  return "";
}

export function pantryAuditRows(rows: readonly PantryAuditDbRow[], now: Date): PantryAuditRow[] {
  return rows.map((r) => ({
    id: r.id,
    when: instantLabel(r.createdAt, now),
    actionLabel: Object.prototype.hasOwnProperty.call(PANTRY_AUDIT_LABELS, r.action)
      ? PANTRY_AUDIT_LABELS[r.action]
      : r.action,
    by: staffActorLabel(r.actorId) ?? r.actorId,
    target: auditTargetOf(r.targetType, r.targetId),
    detail: auditDetailOf(r.details),
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// COPY (sentence case, no dashes: DESIGN.md)
// ─────────────────────────────────────────────────────────────────────────────
export const PANTRY_HISTORY_COPY = {
  smcTitle: "Pantry history",
  adminTitle: "Pantry history",
  intro: "Every pantry booking, newest first. Times are in IST.",
  fromLabel: "From date (IST)",
  toLabel: "To date (IST)",
  whoLabel: "Name or roll number",
  roomLabel: "Block or room",
  roomPlaceholder: "B or B-223",
  statusLabel: "Status",
  closedByLabel: "Closed by",
  anyStatus: "Any status",
  anyone: "Anyone",
  statusOptions: { active: "Active", ended: "Ended" },
  closerOptions: { boarder: "Boarder", smc: "SMC", admin: "Admin" },
  apply: "Apply filters",
  clear: "Clear filters",
  ignoredTitle: "Some filters were ignored",
  empty: "No pantry bookings yet.",
  emptyFiltered: "No bookings match these filters.",
  pastEnd: "This page is past the last page.",
  firstPage: "First page",
  prev: "Previous page",
  next: "Next page",
  back: "Back to pantry",
  heads: {
    booking: "Booking",
    boarder: "Boarder",
    room: "Room",
    started: "Started",
    ended: "Ended",
    duration: "Duration",
    closedBy: "Closed by",
  },
  eventsTitle: "Availability history",
  eventsEmpty: "No availability changes yet.",
  auditTitle: "Pantry audit log",
  auditEmpty: "No pantry audit entries yet.",
  allActions: "All actions",
  eventHeads: { when: "When", change: "Change", reason: "Reason", by: "By" },
  auditHeads: { when: "When", action: "Action", by: "By", target: "Target", detail: "Detail" },
  none: "None",
  loadErrorTitle: "History unavailable",
  loadErrorBody: "Please try again in a moment.",
  tryAgain: "Try again",
} as const;
