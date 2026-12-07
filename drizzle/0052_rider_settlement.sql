ALTER TABLE "rider_handovers" DROP CONSTRAINT "rider_handovers_amount_positive";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_cancel_pay" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_cancel_handover_id" uuid;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD COLUMN "commission" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_cancel_handover_id_rider_handovers_id_fk" FOREIGN KEY ("rider_cancel_handover_id") REFERENCES "public"."rider_handovers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_rider_cancel_handover_idx" ON "orders" USING btree ("rider_cancel_handover_id") WHERE "orders"."rider_cancel_handover_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_amount_not_negative" CHECK ("rider_handovers"."amount" >= 0);--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_commission_not_negative" CHECK ("rider_handovers"."commission" IS NULL OR "rider_handovers"."commission" >= 0);--> statement-breakpoint
-- A handover that is taken out again takes the pay for the cancelled orders
-- settled with it along: they are asked again at the next "Receive cash".
CREATE OR REPLACE FUNCTION rider_handover_gone() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE orders SET rider_cancel_pay = NULL WHERE rider_cancel_handover_id = OLD.id;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER rider_handovers_gone BEFORE DELETE ON rider_handovers
FOR EACH ROW EXECUTE FUNCTION rider_handover_gone();
--> statement-breakpoint
-- The cancelled orders riders brought back before today count as settled
-- (unpaid) with the handover that ended that trip. What came back since a
-- rider's last handover is asked at their next "Receive cash".
UPDATE orders o SET rider_cancel_handover_id = (
  SELECT h.id FROM rider_handovers h
  WHERE h.rider_id = o.rider_id AND h.created_at >= coalesce(o.cancelled_at, o.created_at)
  ORDER BY h.created_at LIMIT 1
)
WHERE o.status = 'cancelled' AND o.rider_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM rider_runs r
  WHERE r.order_id = o.id AND r.rider_id = o.rider_id AND r.outcome = 'cancelled' AND r.picked_at IS NOT NULL
);
