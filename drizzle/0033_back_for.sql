ALTER TABLE "order_items" ADD COLUMN "back_for" uuid;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "back_return" boolean DEFAULT false NOT NULL;