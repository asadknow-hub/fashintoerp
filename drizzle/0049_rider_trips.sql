ALTER TABLE "orders" ADD COLUMN "rider_handover_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_handover_id_rider_handovers_id_fk" FOREIGN KEY ("rider_handover_id") REFERENCES "public"."rider_handovers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_rider_handover_idx" ON "orders" USING btree ("rider_handover_id") WHERE "orders"."rider_handover_id" IS NOT NULL;--> statement-breakpoint
-- The deliveries made before today's change: each belongs to the trip that
-- ended with the rider's first cash handover after it was delivered. The
-- ones delivered since their last handover stay on the trip that is going.
UPDATE "orders" o SET "rider_handover_id" = (
  SELECT h."id" FROM "rider_handovers" h
  WHERE h."rider_id" = o."rider_id" AND h."created_at" >= o."delivered_at"
  ORDER BY h."created_at" LIMIT 1
)
WHERE o."rider_id" IS NOT NULL AND o."rider_cash" IS NOT NULL AND o."delivered_at" IS NOT NULL;
