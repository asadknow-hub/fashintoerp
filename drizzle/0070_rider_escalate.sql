ALTER TABLE "order_notes" ADD COLUMN "for_rider" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_escalated_at" timestamp with time zone;