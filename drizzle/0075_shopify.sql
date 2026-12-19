CREATE TABLE "shopify_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" text NOT NULL,
	"event_id" text,
	"topic" text NOT NULL,
	"resource_id" text,
	"triggered_at" timestamp with time zone,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "shopify_events_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "shopify_events_status" CHECK ("shopify_events"."status" IN ('pending', 'done', 'skipped', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "shopify_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shopify_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"sent" jsonb,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "shopify_jobs_kind" CHECK ("shopify_jobs"."kind" IN ('inventory', 'fulfillment')),
	CONSTRAINT "shopify_jobs_status" CHECK ("shopify_jobs"."status" IN ('waiting', 'done', 'dry_run', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "shopify_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shopify_order_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shopify_order_id" text NOT NULL,
	"name" text NOT NULL,
	"order_id" uuid,
	"state" text NOT NULL,
	"held_reason" text,
	"shopify_created_at" timestamp with time zone,
	"shopify_updated_at" timestamp with time zone,
	"financial_status" text,
	"fulfillment_status" text,
	"cancelled_at" timestamp with time zone,
	"notice" text,
	"notice_at" timestamp with time zone,
	"fulfillment_id" text,
	"sent_tracking" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopify_order_links_shopify_order_id_unique" UNIQUE("shopify_order_id"),
	CONSTRAINT "shopify_order_links_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "shopify_order_links_state" CHECK ("shopify_order_links"."state" IN ('imported', 'held'))
);
--> statement-breakpoint
ALTER TABLE "shopify_order_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shopify_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"location_id" text,
	"location_name" text,
	"orders_on" boolean DEFAULT false NOT NULL,
	"orders_from" timestamp with time zone,
	"inventory_mode" text DEFAULT 'off' NOT NULL,
	"fulfillment_mode" text DEFAULT 'off' NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by_name" text,
	"check" jsonb,
	"checked_at" timestamp with time zone,
	"preview" jsonb,
	"preview_at" timestamp with time zone,
	"variants_loaded_at" timestamp with time zone,
	"webhooks_at" timestamp with time zone,
	"reconciled_at" timestamp with time zone,
	"reconcile_from" timestamp with time zone,
	"reconcile_note" text,
	"sync_tried_at" timestamp with time zone,
	CONSTRAINT "shopify_state_one_row" CHECK ("shopify_state"."id" = 1),
	CONSTRAINT "shopify_state_inventory_mode" CHECK ("shopify_state"."inventory_mode" IN ('off', 'dry_run', 'live')),
	CONSTRAINT "shopify_state_fulfillment_mode" CHECK ("shopify_state"."fulfillment_mode" IN ('off', 'dry_run', 'live'))
);
--> statement-breakpoint
ALTER TABLE "shopify_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shopify_variant_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shopify_variant_id" text NOT NULL,
	"shopify_product_id" text,
	"inventory_item_id" text,
	"title" text NOT NULL,
	"sku" text,
	"variant_id" uuid,
	"state" text DEFAULT 'unmatched' NOT NULL,
	"note" text,
	"approved_at" timestamp with time zone,
	"approved_by_name" text,
	"last_qty" integer,
	"last_qty_at" timestamp with time zone,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopify_variant_links_shopify_variant_id_unique" UNIQUE("shopify_variant_id"),
	CONSTRAINT "shopify_variant_links_state" CHECK ("shopify_variant_links"."state" IN ('suggested', 'approved', 'ambiguous', 'unmatched', 'ignored')),
	CONSTRAINT "shopify_variant_links_approved_has_variant" CHECK ("shopify_variant_links"."state" <> 'approved' OR "shopify_variant_links"."variant_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "shopify_variant_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shopify_order_links" ADD CONSTRAINT "shopify_order_links_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_variant_links" ADD CONSTRAINT "shopify_variant_links_variant_id_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shopify_events_open_idx" ON "shopify_events" USING btree ("next_at") WHERE "shopify_events"."status" IN ('pending', 'failed');--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_jobs_open_idx" ON "shopify_jobs" USING btree ("kind","subject_id") WHERE "shopify_jobs"."status" IN ('waiting', 'failed');--> statement-breakpoint
CREATE INDEX "shopify_jobs_next_idx" ON "shopify_jobs" USING btree ("next_at") WHERE "shopify_jobs"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "shopify_jobs_subject_idx" ON "shopify_jobs" USING btree ("subject_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_variant_links_variant_idx" ON "shopify_variant_links" USING btree ("variant_id") WHERE "shopify_variant_links"."state" = 'approved';--> statement-breakpoint
-- When the stock of a size and color that is linked to the store changes,
-- by whatever screen, a job to send it is put in line (one open job per
-- size and color: it sends the stock as it is when it runs). A problem here
-- never stops the stock from changing: it is only noted, and the regular
-- check for missed changes puts the job in line later.
CREATE FUNCTION "shopify_stock_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."stock" IS DISTINCT FROM OLD."stock" THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM "shopify_state" s WHERE s."id" = 1 AND s."inventory_mode" <> 'off')
         AND EXISTS (SELECT 1 FROM "shopify_variant_links" l WHERE l."variant_id" = NEW."id" AND l."state" = 'approved') THEN
        INSERT INTO "shopify_jobs" ("kind", "subject_id") VALUES ('inventory', NEW."id")
        ON CONFLICT ("kind", "subject_id") WHERE "status" IN ('waiting', 'failed')
        DO UPDATE SET "status" = 'waiting', "next_at" = now(), "attempts" = 0;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'shopify_stock_changed: %', SQLERRM;
    END;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "variants_shopify_stock" AFTER UPDATE OF "stock" ON "variants"
FOR EACH ROW EXECUTE FUNCTION "shopify_stock_changed"();
--> statement-breakpoint
-- When an order that came from the store goes out (or goes out with another
-- company or rider, or under another FO number), a job to tell the store is
-- put in line. As above, a problem here never stops the order from changing.
CREATE FUNCTION "shopify_order_went_out"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."dispatched_at" IS NOT NULL AND NEW."status" IN ('shipped', 'delivered')
     AND (OLD."dispatched_at" IS NULL OR OLD."status" NOT IN ('shipped', 'delivered')
       OR NEW."delivery_company_id" IS DISTINCT FROM OLD."delivery_company_id"
       OR NEW."rider_id" IS DISTINCT FROM OLD."rider_id"
       OR NEW."tracking_number" IS DISTINCT FROM OLD."tracking_number") THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM "shopify_state" s WHERE s."id" = 1 AND s."fulfillment_mode" <> 'off')
         AND EXISTS (SELECT 1 FROM "shopify_order_links" l WHERE l."order_id" = NEW."id" AND l."state" = 'imported') THEN
        INSERT INTO "shopify_jobs" ("kind", "subject_id") VALUES ('fulfillment', NEW."id")
        ON CONFLICT ("kind", "subject_id") WHERE "status" IN ('waiting', 'failed')
        DO UPDATE SET "status" = 'waiting', "next_at" = now(), "attempts" = 0;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'shopify_order_went_out: %', SQLERRM;
    END;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER "orders_shopify_out" AFTER UPDATE OF "status", "dispatched_at", "delivery_company_id", "rider_id", "tracking_number" ON "orders"
FOR EACH ROW EXECUTE FUNCTION "shopify_order_went_out"();
