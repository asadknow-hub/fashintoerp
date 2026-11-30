ALTER TABLE "delivery_receipts" ADD COLUMN "received_on" date;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD COLUMN "payment_method" text;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD COLUMN "proof_url" text;--> statement-breakpoint
-- Money already marked as received: the day it was marked is the closest there is.
UPDATE "delivery_receipts" SET "received_on" = ("received_at" AT TIME ZONE coalesce((SELECT "timezone" FROM "settings" LIMIT 1), 'UTC'))::date WHERE "received_at" IS NOT NULL;
