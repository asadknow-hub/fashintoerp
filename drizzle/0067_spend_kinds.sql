ALTER TABLE "bills" ADD COLUMN "category" text DEFAULT 'misc' NOT NULL;--> statement-breakpoint
ALTER TABLE "payout_draws" ADD COLUMN "purpose" text DEFAULT 'hold' NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "category" text DEFAULT 'misc' NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "payout_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_payout_id_payout_draws_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_draws"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_payout_idx" ON "transactions" USING btree ("payout_id");--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_category_known" CHECK ("bills"."category" IN ('marketing', 'stock', 'subscriptions', 'personal', 'misc'));--> statement-breakpoint
ALTER TABLE "payout_draws" ADD CONSTRAINT "payout_draws_purpose_known" CHECK ("payout_draws"."purpose" IN ('hold', 'marketing', 'stock', 'subscriptions', 'personal', 'misc'));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_known" CHECK ("transactions"."category" IN ('salaries', 'marketing', 'stock', 'subscriptions', 'personal', 'misc'));--> statement-breakpoint
-- Payments of stock purchases made so far count as Stock.
UPDATE "transactions" SET "category" = 'stock' WHERE "stock_purchase_id" IS NOT NULL;
