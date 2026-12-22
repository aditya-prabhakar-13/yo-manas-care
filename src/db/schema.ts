import { pgTable, serial, varchar, integer, smallint, boolean, text, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ─────────────────────────────────────────────────────────────────────────────
// STUDENTS (roster)
// ─────────────────────────────────────────────────────────────────────────────
export const students = pgTable("students", {
  id: serial("id").primaryKey(),
  rollNumber: varchar("roll_number", { length: 50 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  block: varchar("block", { length: 1 }).notNull(), // A, B, C, D
  roomNumber: varchar("room_number", { length: 20 }).notNull(),
  course: varchar("course", { length: 100 }).notNull(),
  yearOfJoining: integer("year_of_joining").notNull(),
  phone: varchar("phone", { length: 10 }), // 10-digit mobile; nullable, set at first canteen checkout
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// COMPLAINTS
// Stores snapshots of student data at submission time so later roster
// changes do not alter historical complaints.
// ─────────────────────────────────────────────────────────────────────────────
export const complaints = pgTable("complaints", {
  id: serial("id").primaryKey(),
  studentId: integer("student_id").references(() => students.id),
  rollNumber: varchar("roll_number", { length: 50 }).notNull(),
  // Immutable snapshot fields
  nameSnapshot: varchar("name_snapshot", { length: 255 }).notNull(),
  courseSnapshot: varchar("course_snapshot", { length: 100 }).notNull(),
  yearOfStudySnapshot: varchar("year_of_study_snapshot", { length: 20 }).notNull(), // e.g. "3rd Year"
  blockRoomSnapshot: varchar("block_room_snapshot", { length: 20 }).notNull(), // e.g. "A-214"
  // Complaint data
  meal: varchar("meal", { length: 20 }).notNull(), // 'breakfast' | 'lunch' | 'dinner' | 'gala_dinner'
  complaintText: text("complaint_text").notNull(),
  // Soft delete
  isDeleted: boolean("is_deleted").notNull().default(false),
  deletedAt: timestamp("deleted_at"),
  deletedBy: varchar("deleted_by", { length: 100 }),
  deletedReason: text("deleted_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// SMC USERS
// ─────────────────────────────────────────────────────────────────────────────
export const smcUsers = pgTable("smc_users", {
  id: serial("id").primaryKey(),
  rollNumber: varchar("roll_number", { length: 50 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// ADMINS
// ─────────────────────────────────────────────────────────────────────────────
export const admins = pgTable("admins", {
  id: serial("id").primaryKey(),
  username: varchar("username", { length: 100 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  isSuperAdmin: boolean("is_super_admin").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// GALA DINNER DATES
// Admin-configured dates when Gala Dinner replaces Dinner.
// Stored as 'YYYY-MM-DD' strings in IST.
// ─────────────────────────────────────────────────────────────────────────────
export const galaDates = pgTable("gala_dates", {
  id: serial("id").primaryKey(),
  galaDate: varchar("gala_date", { length: 10 }).notNull().unique(), // 'YYYY-MM-DD' IST
  description: text("description"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// LOGIN ATTEMPTS
// Immutable audit log of all authentication attempts (boarder, SMC, admin).
// Used for rate limiting and lockout enforcement.
// ─────────────────────────────────────────────────────────────────────────────
export const loginAttempts = pgTable("login_attempts", {
  id: serial("id").primaryKey(),
  identifier: varchar("identifier", { length: 100 }).notNull(), // roll_number or username
  ipAddress: varchar("ip_address", { length: 45 }).notNull(),   // supports IPv6
  userAgent: text("user_agent"),
  outcome: varchar("outcome", { length: 20 }).notNull(),        // 'success' | 'failure' | 'lockout'
  userType: varchar("user_type", { length: 20 }).notNull().default("boarder"), // 'boarder' | 'smc' | 'admin'
  attemptedAt: timestamp("attempted_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// SUBMISSION LOG
// Log of all complaint submission attempts with outcome.
// ─────────────────────────────────────────────────────────────────────────────
export const submissionLog = pgTable("submission_log", {
  id: serial("id").primaryKey(),
  rollNumber: varchar("roll_number", { length: 50 }).notNull(),
  ipAddress: varchar("ip_address", { length: 45 }).notNull(),
  userAgent: text("user_agent"),
  meal: varchar("meal", { length: 20 }),
  outcome: varchar("outcome", { length: 50 }).notNull(), // 'success' | 'rate_limit_meal' | 'rate_limit_day' | 'rate_limit_ip' | 'duplicate' | 'honeypot' | 'validation_error'
  attemptedAt: timestamp("attempted_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// LOCKOUTS
// Active lockout records for roll numbers and IPs.
// A lockout exists if locked_until > NOW().
// ─────────────────────────────────────────────────────────────────────────────
export const lockouts = pgTable("lockouts", {
  id: serial("id").primaryKey(),
  keyType: varchar("key_type", { length: 20 }).notNull(), // 'roll_number' | 'ip'
  keyValue: varchar("key_value", { length: 100 }).notNull(),
  lockedUntil: timestamp("locked_until").notNull(),
  reason: varchar("reason", { length: 50 }).notNull().default("login_failures"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT LOG
// Immutable record of all administrative actions.
// ─────────────────────────────────────────────────────────────────────────────
export const auditLog = pgTable("audit_log", {
  id: serial("id").primaryKey(),
  actorType: varchar("actor_type", { length: 20 }).notNull(), // 'admin' | 'system'
  actorId: varchar("actor_id", { length: 100 }).notNull(),    // username
  action: varchar("action", { length: 100 }).notNull(),       // e.g. 'delete_complaint', 'create_smc_user'
  targetType: varchar("target_type", { length: 50 }),         // e.g. 'complaint', 'smc_user', 'roster'
  targetId: varchar("target_id", { length: 100 }),
  details: text("details"),                                    // JSON string with additional context
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// CANTEEN USERS
// Canteen staff accounts, created by admins. Usernames are stored lowercase.
// ─────────────────────────────────────────────────────────────────────────────
export const canteenUsers = pgTable("canteen_users", {
  id: serial("id").primaryKey(),
  username: varchar("username", { length: 50 }).notNull().unique(), // stored lowercase
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// MENU ITEMS
// Editable by canteen staff and admins. Items are soft-hidden (isHidden) rather
// than deleted so past orders keep their snapshots intact.
// ─────────────────────────────────────────────────────────────────────────────
export const menuItems = pgTable("menu_items", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  category: varchar("category", { length: 50 }).notNull(),
  price: integer("price").notNull(), // full-portion price, whole INR
  halfPrice: integer("half_price"), // optional half-portion price, whole INR; null = no half portion
  inStock: boolean("in_stock").notNull().default(true),
  isHidden: boolean("is_hidden").notNull().default(false), // soft-hide
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// CANTEEN SETTINGS
// Single-row table (row id 1) holding the canteen Open/Closed toggle.
// ─────────────────────────────────────────────────────────────────────────────
export const canteenSettings = pgTable("canteen_settings", {
  id: serial("id").primaryKey(),
  isOpen: boolean("is_open").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  updatedBy: varchar("updated_by", { length: 100 }), // username of last toggler
});

// ─────────────────────────────────────────────────────────────────────────────
// CANTEEN ORDER STATUSES
// Allowed transitions:
//   placed   → accepted   (canteen)
//   accepted → delivered  (canteen)
//   placed | accepted → rejected  (canteen)
//   placed   → cancelled  (student, only while still placed)
// Terminal: delivered, rejected, cancelled.
// ─────────────────────────────────────────────────────────────────────────────
export const ORDER_STATUSES = ["placed", "accepted", "delivered", "rejected", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// ─────────────────────────────────────────────────────────────────────────────
// CANTEEN ORDERS
// Snapshots of student details at order time. Pay on Delivery only.
// ─────────────────────────────────────────────────────────────────────────────
export const canteenOrders = pgTable(
  "canteen_orders",
  {
    id: serial("id").primaryKey(),
    studentId: integer("student_id").notNull().references(() => students.id),
    rollNumber: varchar("roll_number", { length: 50 }).notNull(),
    nameSnapshot: varchar("name_snapshot", { length: 255 }).notNull(),
    blockRoomSnapshot: varchar("block_room_snapshot", { length: 20 }).notNull(), // e.g. "A-214"
    phone: varchar("phone", { length: 10 }).notNull(),
    deliveryNote: varchar("delivery_note", { length: 200 }),
    status: varchar("status", { length: 20 }).notNull().default("placed"), // OrderStatus
    totalAmount: integer("total_amount").notNull(), // whole INR
    rejectReason: text("reject_reason"),
    placedAt: timestamp("placed_at").notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at"),
    deliveredAt: timestamp("delivered_at"),
    rejectedAt: timestamp("rejected_at"),
    cancelledAt: timestamp("cancelled_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("canteen_orders_status_placed_at_idx").on(table.status, table.placedAt),
    index("canteen_orders_student_id_idx").on(table.studentId),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// CANTEEN ORDER ITEMS
// Line items with name/price snapshots. Each line also snapshots the portion
// (half/full) chosen at order time. menuItemId is nullable so hiding or
// removing a menu item never breaks order history.
// ─────────────────────────────────────────────────────────────────────────────
export const canteenOrderItems = pgTable("canteen_order_items", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().references(() => canteenOrders.id),
  menuItemId: integer("menu_item_id").references(() => menuItems.id),
  itemNameSnapshot: varchar("item_name_snapshot", { length: 100 }).notNull(),
  portion: varchar("portion", { length: 4 }).notNull().default("full"), // 'full' | 'half' (see PORTIONS in src/lib/canteen-orders-shared.ts)
  unitPrice: integer("unit_price").notNull(), // whole INR at order time
  quantity: integer("quantity").notNull(),
});

// ─────────────────────────────────────────────────────────────────────────────
// CLEANER USERS
// Cleaner accounts, created by admins (mirrors canteen_users). Usernames are
// stored lowercase.
// ─────────────────────────────────────────────────────────────────────────────
export const cleanerUsers = pgTable("cleaner_users", {
  id: serial("id").primaryKey(),
  username: varchar("username", { length: 50 }).notNull().unique(), // stored lowercase
  displayName: varchar("display_name", { length: 100 }).notNull(), // shown to boarders on their booking and to SMC
  phone: varchar("phone", { length: 10 }), // 10-digit Indian mobile, optional, shown to SMC
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─────────────────────────────────────────────────────────────────────────────
// CLEANING SETTINGS
// Single-row table (row id 1) holding the admin-configurable schedule. A missing
// row means code defaults (resolveCleaningSchedule); the migration seeds nothing.
// ─────────────────────────────────────────────────────────────────────────────
export const cleaningSettings = pgTable(
  "cleaning_settings",
  {
    id: integer("id").primaryKey().default(1),
    firstSlotMinute: smallint("first_slot_minute").notNull().default(660), // minutes after IST midnight (11:00)
    dayEndMinute: smallint("day_end_minute").notNull().default(1050), // 17:30, the expiry cutoff
    workingDaysMask: smallint("working_days_mask").notNull().default(127), // bit d = weekday d (0 = Sunday)
    horizonDays: smallint("horizon_days").notNull().default(2), // today + N days
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    updatedBy: varchar("updated_by", { length: 100 }), // username of last editor
  },
  (t) => [
    check("cleaning_settings_singleton", sql`${t.id} = 1`),
    check(
      "cleaning_settings_window",
      sql`${t.firstSlotMinute} >= 0 AND ${t.dayEndMinute} <= 1440 AND ${t.firstSlotMinute} + 20 <= ${t.dayEndMinute}`
    ),
    check("cleaning_settings_days", sql`${t.workingDaysMask} BETWEEN 1 AND 127`),
    check("cleaning_settings_horizon", sql`${t.horizonDays} BETWEEN 0 AND 13`),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// CLEANING SLOT BLOCKS
// Disabled slots (hostel-wide). History is kept: re-enabling sets enabled_at and
// enabled_by_cleaner_id and never deletes. At most one active (not re-enabled)
// row per slot.
// ─────────────────────────────────────────────────────────────────────────────
export const cleaningSlotBlocks = pgTable(
  "cleaning_slot_blocks",
  {
    id: serial("id").primaryKey(),
    slotStart: timestamp("slot_start").notNull(), // UTC instant of the slot start
    disabledByCleanerId: integer("disabled_by_cleaner_id").notNull().references(() => cleanerUsers.id),
    disabledAt: timestamp("disabled_at").notNull().defaultNow(),
    enabledByCleanerId: integer("enabled_by_cleaner_id").references(() => cleanerUsers.id),
    enabledAt: timestamp("enabled_at"),
  },
  (t) => [
    uniqueIndex("cleaning_slot_blocks_active_uq").on(t.slotStart).where(sql`${t.enabledAt} IS NULL`),
    check("cleaning_slot_blocks_minute", sql`date_trunc('minute', ${t.slotStart}) = ${t.slotStart}`),
    check(
      "cleaning_slot_blocks_enable_pair",
      sql`(${t.enabledAt} IS NULL) = (${t.enabledByCleanerId} IS NULL)`
    ),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// CLEANING REQUESTS
// One row per booking; never deleted.
// Source of truth for the status lists: src/lib/cleaning-rules.ts
// (CLEANING_STATUSES, OPEN_STATUSES, SLOT_RELEASING_STATUSES). The SQL literals
// below are kept in lock-step by tests/cleaning-schema.test.ts.
// Allowed transitions:
//   booked → active                    (cleaner; becomes assigned_cleaner_id)
//   booked → cancelled_by_boarder      (boarder)
//   booked → denied_by_cleaner         (cleaner)
//   active → pending_approval          (any active cleaner marks Done; done_by_cleaner_id)
//   pending_approval → completed       (boarder approves, or SMC marks Cleaned)
//   pending_approval → cancelled_by_smc (SMC cancels the cleaning)
//   booked | active → expired          (system, at the slot day's end)
// Terminal: completed, cancelled_by_boarder, denied_by_cleaner, expired,
// cancelled_by_smc.
// ─────────────────────────────────────────────────────────────────────────────
export const cleaningRequests = pgTable(
  "cleaning_requests",
  {
    id: serial("id").primaryKey(),
    roomKey: varchar("room_key", { length: 30 }).notNull(), // UPPER(TRIM(block))-UPPER(TRIM(room_number))
    bookedByStudentId: integer("booked_by_student_id").notNull().references(() => students.id),
    bookerNameSnapshot: varchar("booker_name_snapshot", { length: 255 }).notNull(),
    phone: varchar("phone", { length: 10 }).notNull(),
    slotStart: timestamp("slot_start").notNull(),
    slotEnd: timestamp("slot_end").notNull(),
    expiresAt: timestamp("expires_at").notNull(), // slot day's IST day end, frozen at booking
    status: varchar("status", { length: 24 }).notNull().default("booked"), // CleaningStatus
    assignedCleanerId: integer("assigned_cleaner_id").references(() => cleanerUsers.id), // cleaner who marked Active
    denyReason: varchar("deny_reason", { length: 200 }),
    smcNote: varchar("smc_note", { length: 200 }),
    activatedAt: timestamp("activated_at"),
    doneAt: timestamp("done_at"), // cooldown reference
    // Any active cleaner may mark Done; assigned_cleaner_id stays the cleaner who marked Active.
    doneByCleanerId: integer("done_by_cleaner_id").references(() => cleanerUsers.id),
    approvedAt: timestamp("approved_at"),
    approvedByStudentId: integer("approved_by_student_id").references(() => students.id),
    approvedBySmcId: integer("approved_by_smc_id").references(() => smcUsers.id),
    endedAt: timestamp("ended_at"), // cancelled / denied / expired / cancelled_by_smc
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cleaning_requests_slot_held_uq")
      .on(t.slotStart)
      .where(sql`${t.status} NOT IN ('cancelled_by_boarder', 'denied_by_cleaner')`),
    uniqueIndex("cleaning_requests_room_open_uq")
      .on(t.roomKey)
      .where(sql`${t.status} IN ('booked', 'active', 'pending_approval')`),
    index("cleaning_requests_status_slot_idx").on(t.status, t.slotStart), // To-Do day lists, expiry sweep, SMC queue
    index("cleaning_requests_room_slot_idx").on(t.roomKey, t.slotStart), // room history, eligibility lookup
    index("cleaning_requests_slot_idx").on(t.slotStart), // admin date filter
    check(
      "cleaning_requests_status_valid",
      sql`${t.status} IN ('booked', 'active', 'pending_approval', 'completed', 'cancelled_by_boarder', 'denied_by_cleaner', 'expired', 'cancelled_by_smc')`
    ),
    check("cleaning_requests_slot_len", sql`${t.slotEnd} = ${t.slotStart} + interval '20 minutes'`),
    check("cleaning_requests_slot_minute", sql`date_trunc('minute', ${t.slotStart}) = ${t.slotStart}`),
    check("cleaning_requests_expiry", sql`${t.expiresAt} >= ${t.slotEnd}`),
    check(
      "cleaning_requests_done_when_awaiting",
      sql`${t.status} NOT IN ('pending_approval', 'completed', 'cancelled_by_smc') OR ${t.doneAt} IS NOT NULL`
    ),
    check("cleaning_requests_done_pair", sql`(${t.doneAt} IS NULL) = (${t.doneByCleanerId} IS NULL)`),
    check(
      "cleaning_requests_completed_fields",
      sql`${t.status} <> 'completed' OR (${t.approvedAt} IS NOT NULL AND num_nonnulls(${t.approvedByStudentId}, ${t.approvedBySmcId}) = 1)`
    ),
    check(
      "cleaning_requests_cleaner_when_worked",
      sql`${t.status} NOT IN ('active', 'pending_approval', 'completed') OR ${t.assignedCleanerId} IS NOT NULL`
    ),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// CLEANING REQUEST EVENTS
// Append-only status history for cleaning requests (who moved what, when, why).
// ─────────────────────────────────────────────────────────────────────────────
export const cleaningRequestEvents = pgTable(
  "cleaning_request_events",
  {
    id: serial("id").primaryKey(),
    requestId: integer("request_id").notNull().references(() => cleaningRequests.id),
    fromStatus: varchar("from_status", { length: 24 }), // null = created
    toStatus: varchar("to_status", { length: 24 }).notNull(),
    actorType: varchar("actor_type", { length: 10 }).notNull(), // boarder | cleaner | smc | system
    actorId: integer("actor_id"), // students.id | cleaner_users.id | smc_users.id; null for system
    reason: varchar("reason", { length: 200 }),
    ipAddress: varchar("ip_address", { length: 45 }), // boarder approvals
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("cleaning_request_events_request_idx").on(t.requestId, t.createdAt),
    check("cleaning_request_events_actor", sql`${t.actorType} IN ('boarder', 'cleaner', 'smc', 'system')`),
    check("cleaning_request_events_system_actor", sql`(${t.actorType} = 'system') = (${t.actorId} IS NULL)`),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// PANTRY BOOKINGS (v4.0)
// One row per pantry booking; never deleted.
// Source of truth for the status, closer and actor lists: src/lib/pantry-rules.ts
// (PANTRY_STATUSES, PANTRY_CLOSERS, PANTRY_STAFF_ACTORS,
// PANTRY_AVAILABILITY_ACTIONS). The SQL literals below are kept in lock-step by
// tests/pantry-schema.test.ts.
// The only transition:
//   active → ended   (closed_by_boarder | closed_by_smc | closed_by_admin)
// A booking is never reopened and never auto-ended. The partial unique index
// pantry_bookings_one_active_uq allows at most one active booking hostel-wide.
// ─────────────────────────────────────────────────────────────────────────────
export const pantryBookings = pgTable(
  "pantry_bookings",
  {
    id: serial("id").primaryKey(),
    studentId: integer("student_id").notNull().references(() => students.id),
    nameSnapshot: varchar("name_snapshot", { length: 255 }).notNull(),
    rollNumberSnapshot: varchar("roll_number_snapshot", { length: 50 }).notNull(),
    blockRoomSnapshot: varchar("block_room_snapshot", { length: 30 }).notNull(),
    status: varchar("status", { length: 10 }).notNull().default("active"), // active | ended
    startedAt: timestamp("started_at").notNull(),
    endedAt: timestamp("ended_at"),
    closedByType: varchar("closed_by_type", { length: 10 }), // boarder | smc | admin
    closedById: integer("closed_by_id"), // students.id | smc_users.id | admins.id (polymorphic, no FK)
    closeReason: varchar("close_reason", { length: 200 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pantry_bookings_one_active_uq").on(t.status).where(sql`${t.status} = 'active'`),
    index("pantry_bookings_student_idx").on(t.studentId, t.startedAt),
    index("pantry_bookings_started_idx").on(t.startedAt),
    check("pantry_bookings_status_valid", sql`${t.status} IN ('active', 'ended')`),
    check(
      "pantry_bookings_closed_by_valid",
      sql`${t.closedByType} IS NULL OR ${t.closedByType} IN ('boarder', 'smc', 'admin')`
    ),
    check(
      "pantry_bookings_lifecycle",
      sql`(${t.status} = 'active' AND ${t.endedAt} IS NULL AND ${t.closedByType} IS NULL AND ${t.closedById} IS NULL AND ${t.closeReason} IS NULL) OR (${t.status} = 'ended' AND ${t.endedAt} IS NOT NULL AND ${t.closedByType} IS NOT NULL AND ${t.closedById} IS NOT NULL)`
    ),
    check("pantry_bookings_end_after_start", sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt}`),
    check(
      "pantry_bookings_boarder_close",
      sql`${t.closedByType} IS DISTINCT FROM 'boarder' OR (${t.closedById} = ${t.studentId} AND ${t.closeReason} IS NULL)`
    ),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// PANTRY SETTINGS (v4.0)
// Single-row table (row id 1), seeded as enabled by migration 0005. Disable sets
// the disabled_* fields; Enable clears them (NULL) and records the enabler in
// updated_at / updated_by. The history lives in pantry_availability_events.
// ─────────────────────────────────────────────────────────────────────────────
export const pantrySettings = pgTable(
  "pantry_settings",
  {
    id: integer("id").primaryKey().default(1),
    bookingEnabled: boolean("booking_enabled").notNull().default(true),
    disabledReason: varchar("disabled_reason", { length: 200 }),
    disabledByType: varchar("disabled_by_type", { length: 10 }), // smc | admin
    disabledById: integer("disabled_by_id"), // smc_users.id | admins.id (polymorphic, no FK)
    disabledAt: timestamp("disabled_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    updatedBy: varchar("updated_by", { length: 100 }), // "smc:<roll>" or the admin username, like audit_log.actor_id; on Enable it records the enabler
  },
  (t) => [
    check("pantry_settings_singleton", sql`${t.id} = 1`),
    check(
      "pantry_settings_disabled_fields",
      sql`(${t.bookingEnabled} AND ${t.disabledReason} IS NULL AND ${t.disabledByType} IS NULL AND ${t.disabledById} IS NULL AND ${t.disabledAt} IS NULL) OR (NOT ${t.bookingEnabled} AND ${t.disabledReason} IS NOT NULL AND btrim(${t.disabledReason}) <> '' AND ${t.disabledByType} IN ('smc', 'admin') AND ${t.disabledById} IS NOT NULL AND ${t.disabledAt} IS NOT NULL)`
    ),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// PANTRY AVAILABILITY EVENTS (v4.0)
// Append-only history of Enable / Disable (who, when, why).
// ─────────────────────────────────────────────────────────────────────────────
export const pantryAvailabilityEvents = pgTable(
  "pantry_availability_events",
  {
    id: serial("id").primaryKey(),
    action: varchar("action", { length: 10 }).notNull(), // enabled | disabled
    reason: varchar("reason", { length: 200 }),
    actorType: varchar("actor_type", { length: 10 }).notNull(), // smc | admin
    actorId: integer("actor_id").notNull(), // smc_users.id | admins.id (polymorphic, no FK)
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("pantry_availability_events_created_idx").on(t.createdAt),
    check("pantry_availability_events_action", sql`${t.action} IN ('enabled', 'disabled')`),
    check("pantry_availability_events_actor", sql`${t.actorType} IN ('smc', 'admin')`),
    check(
      "pantry_availability_events_reason",
      sql`${t.action} <> 'disabled' OR (${t.reason} IS NOT NULL AND btrim(${t.reason}) <> '')`
    ),
  ]
);

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATIONS
// Per-recipient in-app notifications (boarders and cleaners), read/unread.
// Copy is rendered from `kind` at read time.
// Exactly one subject per row (ADR-v4-01): cleaning rows carry request_id,
// pantry rows carry pantry_booking_id (boarders only). The cleaning readers
// inner-join cleaning_requests, so they never see pantry rows.
// ─────────────────────────────────────────────────────────────────────────────
export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    recipientType: varchar("recipient_type", { length: 10 }).notNull(), // student | cleaner
    studentId: integer("student_id").references(() => students.id),
    cleanerId: integer("cleaner_id").references(() => cleanerUsers.id),
    requestId: integer("request_id").references(() => cleaningRequests.id), // cleaning subject
    pantryBookingId: integer("pantry_booking_id").references(() => pantryBookings.id), // pantry subject
    kind: varchar("kind", { length: 40 }).notNull(), // booking_created | denied | roommate_cancelled | marked_done | completed | expired | smc_cancelled | boarder_cancelled | approved | pantry_closed
    detail: varchar("detail", { length: 200 }), // e.g. denial reason
    readAt: timestamp("read_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "notifications_recipient",
      sql`(${t.recipientType} = 'student' AND ${t.studentId} IS NOT NULL AND ${t.cleanerId} IS NULL) OR (${t.recipientType} = 'cleaner' AND ${t.cleanerId} IS NOT NULL AND ${t.studentId} IS NULL)`
    ),
    check("notifications_subject", sql`num_nonnulls(${t.requestId}, ${t.pantryBookingId}) = 1`),
    check("notifications_pantry_recipient", sql`${t.pantryBookingId} IS NULL OR ${t.recipientType} = 'student'`),
    index("notifications_student_idx").on(t.studentId, t.createdAt),
    index("notifications_cleaner_idx").on(t.cleanerId, t.createdAt),
    index("notifications_student_unread_idx").on(t.studentId).where(sql`${t.readAt} IS NULL`),
    index("notifications_cleaner_unread_idx").on(t.cleanerId).where(sql`${t.readAt} IS NULL`),
  ]
);

// Export all table types for use in queries
export type Student = typeof students.$inferSelect;
export type NewStudent = typeof students.$inferInsert;
export type Complaint = typeof complaints.$inferSelect;
export type NewComplaint = typeof complaints.$inferInsert;
export type SmcUser = typeof smcUsers.$inferSelect;
export type Admin = typeof admins.$inferSelect;
export type GalaDate = typeof galaDates.$inferSelect;
export type LoginAttempt = typeof loginAttempts.$inferSelect;
export type SubmissionLogEntry = typeof submissionLog.$inferSelect;
export type Lockout = typeof lockouts.$inferSelect;
export type AuditLogEntry = typeof auditLog.$inferSelect;
export type CanteenUser = typeof canteenUsers.$inferSelect;
export type NewCanteenUser = typeof canteenUsers.$inferInsert;
export type MenuItem = typeof menuItems.$inferSelect;
export type NewMenuItem = typeof menuItems.$inferInsert;
export type CanteenSettings = typeof canteenSettings.$inferSelect;
export type CanteenOrder = typeof canteenOrders.$inferSelect;
export type NewCanteenOrder = typeof canteenOrders.$inferInsert;
export type CanteenOrderItem = typeof canteenOrderItems.$inferSelect;
export type NewCanteenOrderItem = typeof canteenOrderItems.$inferInsert;
export type CleanerUser = typeof cleanerUsers.$inferSelect;
export type NewCleanerUser = typeof cleanerUsers.$inferInsert;
export type CleaningSettingsRow = typeof cleaningSettings.$inferSelect;
export type CleaningSlotBlock = typeof cleaningSlotBlocks.$inferSelect;
export type CleaningRequest = typeof cleaningRequests.$inferSelect;
export type NewCleaningRequest = typeof cleaningRequests.$inferInsert;
export type CleaningRequestEvent = typeof cleaningRequestEvents.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
export type PantryBooking = typeof pantryBookings.$inferSelect;
export type NewPantryBooking = typeof pantryBookings.$inferInsert;
export type PantrySettingsRow = typeof pantrySettings.$inferSelect;
export type PantryAvailabilityEvent = typeof pantryAvailabilityEvents.$inferSelect;
