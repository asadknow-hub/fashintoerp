ALTER TABLE "orders" ADD COLUMN "own_awb_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "own_awb_by_name" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "shipper_phone" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "shipper_address" text;