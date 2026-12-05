CREATE TABLE "delivery_status_ignored" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"note" text NOT NULL,
	"said" text DEFAULT '' NOT NULL,
	"ignored_by" uuid,
	"ignored_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delivery_status_ignored" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_status_ignored" ADD CONSTRAINT "delivery_status_ignored_company_id_delivery_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."delivery_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_status_ignored" ADD CONSTRAINT "delivery_status_ignored_ignored_by_users_id_fk" FOREIGN KEY ("ignored_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_status_ignored_one_idx" ON "delivery_status_ignored" USING btree ("company_id","subject","note");--> statement-breakpoint
-- A wording like "Future Delivery" or "Out for Delivery" had been read as
-- delivered. An order an Excel upload marked delivered on such a word goes
-- back to Dispatched, unless something was done with it since.
WITH wrong AS (
	UPDATE "orders" o SET "status" = 'shipped', "delivered_at" = NULL, "delivery_charge" = NULL, "courier_kind" = 'out'
	WHERE o."status" = 'delivered' AND o."courier_kind" = 'delivered'
		AND o."courier_status" ~* 'deliver' AND o."courier_status" !~* '\mdelivered\M'
		AND EXISTS (SELECT 1 FROM "audit_log" a WHERE a."order_id" = o."id" AND a."action" = 'order.delivered'
			AND position('Excel: they say “' || o."courier_status" || '”' in a."summary") > 0)
		AND NOT EXISTS (SELECT 1 FROM "delivery_receipt_lines" l WHERE l."order_id" = o."id")
		AND NOT EXISTS (SELECT 1 FROM "orders" x WHERE x."exchange_of_id" = o."id")
		AND NOT EXISTS (SELECT 1 FROM "order_items" i WHERE i."order_id" = o."id" AND i."back_state" IS NOT NULL)
	RETURNING o."id", o."number", o."tracking_number", o."courier_status"
)
INSERT INTO "audit_log" ("user_name", "area", "action", "subject", "summary", "order_id")
SELECT 'System', 'orders', 'order.steps_undone',
	'Order ' || coalesce(nullif("tracking_number", ''), '#' || "number"),
	'Moved back from Delivered to Dispatched: the delivery company''s “' || "courier_status" || '” had been read as delivered by mistake',
	"id"
FROM wrong;--> statement-breakpoint
UPDATE "orders" SET "courier_kind" = 'out' WHERE "courier_kind" = 'delivered' AND "courier_status" ~* 'deliver' AND "courier_status" !~* '\mdelivered\M';
