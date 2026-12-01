ALTER TABLE "delivery_receipt_lines" ADD COLUMN "issue" text;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD COLUMN "claim" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD COLUMN "okayed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD COLUMN "okayed_by_name" text;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD COLUMN "sorted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD COLUMN "sorted_by_name" text;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD COLUMN "received_amount" numeric(12, 2);--> statement-breakpoint
CREATE INDEX "delivery_receipt_lines_tracking_idx" ON "delivery_receipt_lines" USING btree (upper("tracking"));--> statement-breakpoint
-- Lines of statements accepted before this: the ones that never found their
-- order, and the ones already on another statement, carry what there is to
-- ask the company for.
UPDATE "delivery_receipt_lines" SET "issue" = 'missing', "claim" = greatest(-"to_settle", 0) WHERE "outcome" = 'missing';--> statement-breakpoint
UPDATE "delivery_receipt_lines" SET "issue" = 'double', "claim" = greatest(-"to_settle", 0) WHERE "outcome" = 'check' AND "note" LIKE 'This order is already on statement%';
