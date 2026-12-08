CREATE TABLE "payout_draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer NOT NULL,
	"side" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"note" text NOT NULL,
	"by_id" uuid,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payout_draws_side_known" CHECK ("payout_draws"."side" IN ('company', 'riders')),
	CONSTRAINT "payout_draws_amount_positive" CHECK ("payout_draws"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payout_draws" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_note" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "gift_size" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "marketing_total" numeric(12, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "payout_draws" ADD CONSTRAINT "payout_draws_by_id_users_id_fk" FOREIGN KEY ("by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payout_draws_number_idx" ON "payout_draws" USING btree ("number");--> statement-breakpoint
CREATE INDEX "payout_draws_side_idx" ON "payout_draws" USING btree ("side");--> statement-breakpoint
-- The marketing total starts from the one typed at the last payout that was closed the earlier way, if any.
UPDATE "settings" SET "marketing_total" = COALESCE((SELECT "marketing_total" FROM "payouts" ORDER BY "number" DESC LIMIT 1), 0);
