CREATE TABLE "pantry_availability_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"action" varchar(10) NOT NULL,
	"reason" varchar(200),
	"actor_type" varchar(10) NOT NULL,
	"actor_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pantry_availability_events_action" CHECK ("pantry_availability_events"."action" IN ('enabled', 'disabled')),
	CONSTRAINT "pantry_availability_events_actor" CHECK ("pantry_availability_events"."actor_type" IN ('smc', 'admin')),
	CONSTRAINT "pantry_availability_events_reason" CHECK ("pantry_availability_events"."action" <> 'disabled' OR ("pantry_availability_events"."reason" IS NOT NULL AND btrim("pantry_availability_events"."reason") <> ''))
);
--> statement-breakpoint
CREATE TABLE "pantry_bookings" (
	"id" serial PRIMARY KEY NOT NULL,
	"student_id" integer NOT NULL,
	"name_snapshot" varchar(255) NOT NULL,
	"roll_number_snapshot" varchar(50) NOT NULL,
	"block_room_snapshot" varchar(30) NOT NULL,
	"status" varchar(10) DEFAULT 'active' NOT NULL,
	"started_at" timestamp NOT NULL,
	"ended_at" timestamp,
	"closed_by_type" varchar(10),
	"closed_by_id" integer,
	"close_reason" varchar(200),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pantry_bookings_status_valid" CHECK ("pantry_bookings"."status" IN ('active', 'ended')),
	CONSTRAINT "pantry_bookings_closed_by_valid" CHECK ("pantry_bookings"."closed_by_type" IS NULL OR "pantry_bookings"."closed_by_type" IN ('boarder', 'smc', 'admin')),
	CONSTRAINT "pantry_bookings_lifecycle" CHECK (("pantry_bookings"."status" = 'active' AND "pantry_bookings"."ended_at" IS NULL AND "pantry_bookings"."closed_by_type" IS NULL AND "pantry_bookings"."closed_by_id" IS NULL AND "pantry_bookings"."close_reason" IS NULL) OR ("pantry_bookings"."status" = 'ended' AND "pantry_bookings"."ended_at" IS NOT NULL AND "pantry_bookings"."closed_by_type" IS NOT NULL AND "pantry_bookings"."closed_by_id" IS NOT NULL)),
	CONSTRAINT "pantry_bookings_end_after_start" CHECK ("pantry_bookings"."ended_at" IS NULL OR "pantry_bookings"."ended_at" >= "pantry_bookings"."started_at"),
	CONSTRAINT "pantry_bookings_boarder_close" CHECK ("pantry_bookings"."closed_by_type" IS DISTINCT FROM 'boarder' OR ("pantry_bookings"."closed_by_id" = "pantry_bookings"."student_id" AND "pantry_bookings"."close_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "pantry_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"booking_enabled" boolean DEFAULT true NOT NULL,
	"disabled_reason" varchar(200),
	"disabled_by_type" varchar(10),
	"disabled_by_id" integer,
	"disabled_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" varchar(100),
	CONSTRAINT "pantry_settings_singleton" CHECK ("pantry_settings"."id" = 1),
	CONSTRAINT "pantry_settings_disabled_fields" CHECK (("pantry_settings"."booking_enabled" AND "pantry_settings"."disabled_reason" IS NULL AND "pantry_settings"."disabled_by_type" IS NULL AND "pantry_settings"."disabled_by_id" IS NULL AND "pantry_settings"."disabled_at" IS NULL) OR (NOT "pantry_settings"."booking_enabled" AND "pantry_settings"."disabled_reason" IS NOT NULL AND btrim("pantry_settings"."disabled_reason") <> '' AND "pantry_settings"."disabled_by_type" IN ('smc', 'admin') AND "pantry_settings"."disabled_by_id" IS NOT NULL AND "pantry_settings"."disabled_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "request_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "pantry_booking_id" integer;--> statement-breakpoint
ALTER TABLE "pantry_bookings" ADD CONSTRAINT "pantry_bookings_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pantry_availability_events_created_idx" ON "pantry_availability_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pantry_bookings_one_active_uq" ON "pantry_bookings" USING btree ("status") WHERE "pantry_bookings"."status" = 'active';--> statement-breakpoint
CREATE INDEX "pantry_bookings_student_idx" ON "pantry_bookings" USING btree ("student_id","started_at");--> statement-breakpoint
CREATE INDEX "pantry_bookings_started_idx" ON "pantry_bookings" USING btree ("started_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_booking_id_pantry_bookings_id_fk" FOREIGN KEY ("pantry_booking_id") REFERENCES "public"."pantry_bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject" CHECK (num_nonnulls("notifications"."request_id", "notifications"."pantry_booking_id") = 1);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pantry_recipient" CHECK ("notifications"."pantry_booking_id" IS NULL OR "notifications"."recipient_type" = 'student');--> statement-breakpoint
INSERT INTO "pantry_settings" ("id", "booking_enabled") VALUES (1, true) ON CONFLICT ("id") DO NOTHING;