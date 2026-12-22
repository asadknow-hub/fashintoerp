ALTER TABLE "product_media" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "shopify_sending_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "shopify_note" text;