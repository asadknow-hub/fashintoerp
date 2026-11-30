ALTER TABLE "settings" ADD COLUMN "last_auto_backup_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "auto_backup_tried_at" timestamp with time zone;--> statement-breakpoint
-- Mobile 1 is written the local way, starting with 0. Numbers saved without
-- it ("551234567") get it; the same number saved with the country code
-- ("+971551234567", "971551234567", "00971551234567") becomes "0551234567".
-- Only UAE mobile numbers of the full length are touched.
UPDATE "customers" SET "phone" = '0' || "phone" WHERE "phone" ~ '^5[0-9]{8}$';--> statement-breakpoint
UPDATE "customers" SET "phone" = '0' || right("phone", 9) WHERE "phone" ~ '^(\+971|00971|971)0?5[0-9]{8}$';
