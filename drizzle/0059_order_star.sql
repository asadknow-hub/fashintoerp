ALTER TABLE "orders" ADD COLUMN "starred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "starred_by_name" text;