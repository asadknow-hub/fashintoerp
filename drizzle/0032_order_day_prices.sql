ALTER TABLE "order_items" ADD COLUMN "price_2" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "price_3" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "price_4" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "own_price" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Orders taken before this was kept: the product's prices as they are today
-- are the closest there is.
UPDATE "order_items" i SET "price_2" = p."price_2", "price_3" = p."price_3", "price_4" = p."price_4"
FROM "variants" v JOIN "products" p ON p."id" = v."product_id"
WHERE v."id" = i."variant_id";
