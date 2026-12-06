CREATE TABLE "payout_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payout_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid,
	"order_name" text NOT NULL,
	"customer" text,
	"via" text,
	"pieces" integer DEFAULT 0 NOT NULL,
	"unknown_pieces" integer DEFAULT 0 NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"back_seen" numeric(12, 2) DEFAULT '0' NOT NULL,
	CONSTRAINT "payout_lines_kind_known" CHECK ("payout_lines"."kind" IN ('used', 'back', 'refund'))
);
--> statement-breakpoint
ALTER TABLE "payout_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer NOT NULL,
	"company_money" numeric(12, 2) NOT NULL,
	"rider_money" numeric(12, 2) NOT NULL,
	"refunds" numeric(12, 2) DEFAULT '0' NOT NULL,
	"marketing_total" numeric(12, 2) NOT NULL,
	"marketing_before" numeric(12, 2) NOT NULL,
	"stock_used" numeric(12, 2) NOT NULL,
	"stock_back" numeric(12, 2) DEFAULT '0' NOT NULL,
	"profit" numeric(12, 2) NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"pieces" integer DEFAULT 0 NOT NULL,
	"unknown_pieces" integer DEFAULT 0 NOT NULL,
	"note" text,
	"closed_by" uuid,
	"closed_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_marketing_rises" CHECK ("payouts"."marketing_total" >= "payouts"."marketing_before" AND "payouts"."marketing_before" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD COLUMN "payout_id" uuid;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD COLUMN "payout_id" uuid;--> statement-breakpoint
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payout_lines_payout_idx" ON "payout_lines" USING btree ("payout_id","kind");--> statement-breakpoint
CREATE INDEX "payout_lines_order_idx" ON "payout_lines" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_lines_once_idx" ON "payout_lines" USING btree ("order_id","kind") WHERE "payout_lines"."kind" IN ('used', 'refund') AND "payout_lines"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_number_idx" ON "payouts" USING btree ("number");--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE set null ON UPDATE no action;