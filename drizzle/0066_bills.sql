CREATE TABLE "bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"total" numeric(12, 2) NOT NULL,
	"day" date NOT NULL,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bills_total_positive" CHECK ("bills"."total" > 0)
);
--> statement-breakpoint
ALTER TABLE "bills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payout_draws" ADD COLUMN "taken_by_id" uuid;--> statement-breakpoint
ALTER TABLE "payout_draws" ADD COLUMN "taken_by_name" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "bill_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "stock_purchase_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bills_day_idx" ON "bills" USING btree ("day");--> statement-breakpoint
ALTER TABLE "payout_draws" ADD CONSTRAINT "payout_draws_taken_by_id_users_id_fk" FOREIGN KEY ("taken_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_stock_purchase_id_stock_purchases_id_fk" FOREIGN KEY ("stock_purchase_id") REFERENCES "public"."stock_purchases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_bill_idx" ON "transactions" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "transactions_stock_purchase_idx" ON "transactions" USING btree ("stock_purchase_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_one_bill" CHECK ("transactions"."bill_id" IS NULL OR "transactions"."stock_purchase_id" IS NULL);