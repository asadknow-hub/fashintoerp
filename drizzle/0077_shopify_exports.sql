CREATE TABLE "shopify_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"shopify_order_id" text,
	"shopify_name" text,
	"queued_by_name" text,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "shopify_exports_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "shopify_exports_state" CHECK ("shopify_exports"."state" IN ('waiting', 'sending', 'sent', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "shopify_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shopify_state" ADD COLUMN "exports_trial_ok_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shopify_exports" ADD CONSTRAINT "shopify_exports_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shopify_exports_open_idx" ON "shopify_exports" USING btree ("next_at") WHERE "shopify_exports"."state" IN ('waiting', 'sending');