ALTER TABLE "tickets" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "started_via" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_reason_known" CHECK ("tickets"."reason" IS NULL OR "tickets"."reason" IN ('defective', 'wrong_item', 'size_change', 'color_change'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_started_known" CHECK ("tickets"."started_via" IS NULL OR "tickets"."started_via" IN ('whatsapp', 'sms', 'call', 'in_person'));--> statement-breakpoint
-- Tickets that someone was already working on (moved on, or done) count as accepted.
UPDATE "tickets" SET "accepted_at" = "created_at" WHERE "assigned_to_id" IS NOT NULL AND "status" <> 'open';
