ALTER TABLE "ticket_notes" DROP CONSTRAINT "ticket_notes_kind_known";--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket_notes" ADD CONSTRAINT "ticket_notes_kind_known" CHECK ("ticket_notes"."kind" IN ('note', 'step', 'report', 'private'));--> statement-breakpoint
-- Tickets not done yet get the usual three days from now.
UPDATE "tickets" SET "due_at" = now() + interval '3 days' WHERE "status" <> 'solved' AND "due_at" IS NULL;
