ALTER TABLE "delivery_receipts" ADD COLUMN "held_by_id" uuid;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD COLUMN "held_by_name" text;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD COLUMN "held_by_id" uuid;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD COLUMN "held_by_name" text;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_held_by_id_users_id_fk" FOREIGN KEY ("held_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_held_by_id_users_id_fk" FOREIGN KEY ("held_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;