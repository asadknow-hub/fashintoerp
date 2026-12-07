CREATE TABLE "own_awb_prints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"by_name" text
);
--> statement-breakpoint
ALTER TABLE "own_awb_prints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "packed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "packed_by_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pack_hold_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pack_hold_by_name" text;--> statement-breakpoint
ALTER TABLE "own_awb_prints" ADD CONSTRAINT "own_awb_prints_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "own_awb_prints_order_idx" ON "own_awb_prints" USING btree ("order_id","at");--> statement-breakpoint
-- The print the orders already carry is the start of their history.
INSERT INTO "own_awb_prints" ("order_id", "at", "by_name")
SELECT "id", "own_awb_at", "own_awb_by_name" FROM "orders" WHERE "own_awb_at" IS NOT NULL;
