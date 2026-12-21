CREATE TABLE "cleaner_users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" varchar(50) NOT NULL,
	"display_name" varchar(100) NOT NULL,
	"phone" varchar(10),
	"password_hash" varchar(255) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cleaner_users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "cleaning_request_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"request_id" integer NOT NULL,
	"from_status" varchar(24),
	"to_status" varchar(24) NOT NULL,
	"actor_type" varchar(10) NOT NULL,
	"actor_id" integer,
	"reason" varchar(200),
	"ip_address" varchar(45),
	"user_agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cleaning_request_events_actor" CHECK ("cleaning_request_events"."actor_type" IN ('boarder', 'cleaner', 'smc', 'system')),
	CONSTRAINT "cleaning_request_events_system_actor" CHECK (("cleaning_request_events"."actor_type" = 'system') = ("cleaning_request_events"."actor_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "cleaning_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"room_key" varchar(30) NOT NULL,
	"booked_by_student_id" integer NOT NULL,
	"booker_name_snapshot" varchar(255) NOT NULL,
	"phone" varchar(10) NOT NULL,
	"slot_start" timestamp NOT NULL,
	"slot_end" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"status" varchar(24) DEFAULT 'booked' NOT NULL,
	"assigned_cleaner_id" integer,
	"deny_reason" varchar(200),
	"smc_note" varchar(200),
	"activated_at" timestamp,
	"done_at" timestamp,
	"done_by_cleaner_id" integer,
	"approved_at" timestamp,
	"approved_by_student_id" integer,
	"approved_by_smc_id" integer,
	"ended_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cleaning_requests_status_valid" CHECK ("cleaning_requests"."status" IN ('booked', 'active', 'pending_approval', 'completed', 'cancelled_by_boarder', 'denied_by_cleaner', 'expired', 'cancelled_by_smc')),
	CONSTRAINT "cleaning_requests_slot_len" CHECK ("cleaning_requests"."slot_end" = "cleaning_requests"."slot_start" + interval '20 minutes'),
	CONSTRAINT "cleaning_requests_slot_minute" CHECK (date_trunc('minute', "cleaning_requests"."slot_start") = "cleaning_requests"."slot_start"),
	CONSTRAINT "cleaning_requests_expiry" CHECK ("cleaning_requests"."expires_at" >= "cleaning_requests"."slot_end"),
	CONSTRAINT "cleaning_requests_done_when_awaiting" CHECK ("cleaning_requests"."status" NOT IN ('pending_approval', 'completed', 'cancelled_by_smc') OR "cleaning_requests"."done_at" IS NOT NULL),
	CONSTRAINT "cleaning_requests_done_pair" CHECK (("cleaning_requests"."done_at" IS NULL) = ("cleaning_requests"."done_by_cleaner_id" IS NULL)),
	CONSTRAINT "cleaning_requests_completed_fields" CHECK ("cleaning_requests"."status" <> 'completed' OR ("cleaning_requests"."approved_at" IS NOT NULL AND num_nonnulls("cleaning_requests"."approved_by_student_id", "cleaning_requests"."approved_by_smc_id") = 1)),
	CONSTRAINT "cleaning_requests_cleaner_when_worked" CHECK ("cleaning_requests"."status" NOT IN ('active', 'pending_approval', 'completed') OR "cleaning_requests"."assigned_cleaner_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "cleaning_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"first_slot_minute" smallint DEFAULT 660 NOT NULL,
	"day_end_minute" smallint DEFAULT 1050 NOT NULL,
	"working_days_mask" smallint DEFAULT 127 NOT NULL,
	"horizon_days" smallint DEFAULT 2 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" varchar(100),
	CONSTRAINT "cleaning_settings_singleton" CHECK ("cleaning_settings"."id" = 1),
	CONSTRAINT "cleaning_settings_window" CHECK ("cleaning_settings"."first_slot_minute" >= 0 AND "cleaning_settings"."day_end_minute" <= 1440 AND "cleaning_settings"."first_slot_minute" + 20 <= "cleaning_settings"."day_end_minute"),
	CONSTRAINT "cleaning_settings_days" CHECK ("cleaning_settings"."working_days_mask" BETWEEN 1 AND 127),
	CONSTRAINT "cleaning_settings_horizon" CHECK ("cleaning_settings"."horizon_days" BETWEEN 0 AND 13)
);
--> statement-breakpoint
CREATE TABLE "cleaning_slot_blocks" (
	"id" serial PRIMARY KEY NOT NULL,
	"slot_start" timestamp NOT NULL,
	"disabled_by_cleaner_id" integer NOT NULL,
	"disabled_at" timestamp DEFAULT now() NOT NULL,
	"enabled_by_cleaner_id" integer,
	"enabled_at" timestamp,
	CONSTRAINT "cleaning_slot_blocks_minute" CHECK (date_trunc('minute', "cleaning_slot_blocks"."slot_start") = "cleaning_slot_blocks"."slot_start"),
	CONSTRAINT "cleaning_slot_blocks_enable_pair" CHECK (("cleaning_slot_blocks"."enabled_at" IS NULL) = ("cleaning_slot_blocks"."enabled_by_cleaner_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"recipient_type" varchar(10) NOT NULL,
	"student_id" integer,
	"cleaner_id" integer,
	"request_id" integer NOT NULL,
	"kind" varchar(40) NOT NULL,
	"detail" varchar(200),
	"read_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_recipient" CHECK (("notifications"."recipient_type" = 'student' AND "notifications"."student_id" IS NOT NULL AND "notifications"."cleaner_id" IS NULL) OR ("notifications"."recipient_type" = 'cleaner' AND "notifications"."cleaner_id" IS NOT NULL AND "notifications"."student_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "cleaning_request_events" ADD CONSTRAINT "cleaning_request_events_request_id_cleaning_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."cleaning_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_requests" ADD CONSTRAINT "cleaning_requests_booked_by_student_id_students_id_fk" FOREIGN KEY ("booked_by_student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_requests" ADD CONSTRAINT "cleaning_requests_assigned_cleaner_id_cleaner_users_id_fk" FOREIGN KEY ("assigned_cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_requests" ADD CONSTRAINT "cleaning_requests_done_by_cleaner_id_cleaner_users_id_fk" FOREIGN KEY ("done_by_cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_requests" ADD CONSTRAINT "cleaning_requests_approved_by_student_id_students_id_fk" FOREIGN KEY ("approved_by_student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_requests" ADD CONSTRAINT "cleaning_requests_approved_by_smc_id_smc_users_id_fk" FOREIGN KEY ("approved_by_smc_id") REFERENCES "public"."smc_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_slot_blocks" ADD CONSTRAINT "cleaning_slot_blocks_disabled_by_cleaner_id_cleaner_users_id_fk" FOREIGN KEY ("disabled_by_cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleaning_slot_blocks" ADD CONSTRAINT "cleaning_slot_blocks_enabled_by_cleaner_id_cleaner_users_id_fk" FOREIGN KEY ("enabled_by_cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_cleaner_id_cleaner_users_id_fk" FOREIGN KEY ("cleaner_id") REFERENCES "public"."cleaner_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_request_id_cleaning_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."cleaning_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cleaning_request_events_request_idx" ON "cleaning_request_events" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cleaning_requests_slot_held_uq" ON "cleaning_requests" USING btree ("slot_start") WHERE "cleaning_requests"."status" NOT IN ('cancelled_by_boarder', 'denied_by_cleaner');--> statement-breakpoint
CREATE UNIQUE INDEX "cleaning_requests_room_open_uq" ON "cleaning_requests" USING btree ("room_key") WHERE "cleaning_requests"."status" IN ('booked', 'active', 'pending_approval');--> statement-breakpoint
CREATE INDEX "cleaning_requests_status_slot_idx" ON "cleaning_requests" USING btree ("status","slot_start");--> statement-breakpoint
CREATE INDEX "cleaning_requests_room_slot_idx" ON "cleaning_requests" USING btree ("room_key","slot_start");--> statement-breakpoint
CREATE INDEX "cleaning_requests_slot_idx" ON "cleaning_requests" USING btree ("slot_start");--> statement-breakpoint
CREATE UNIQUE INDEX "cleaning_slot_blocks_active_uq" ON "cleaning_slot_blocks" USING btree ("slot_start") WHERE "cleaning_slot_blocks"."enabled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "notifications_student_idx" ON "notifications" USING btree ("student_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_cleaner_idx" ON "notifications" USING btree ("cleaner_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_student_unread_idx" ON "notifications" USING btree ("student_id") WHERE "notifications"."read_at" IS NULL;--> statement-breakpoint
CREATE INDEX "notifications_cleaner_unread_idx" ON "notifications" USING btree ("cleaner_id") WHERE "notifications"."read_at" IS NULL;