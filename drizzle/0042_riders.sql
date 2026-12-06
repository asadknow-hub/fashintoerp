CREATE TABLE "rider_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rider_id" uuid,
	"rider_name" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"to_user_id" uuid,
	"to_name" text NOT NULL,
	"day" date NOT NULL,
	"note" text,
	"created_by_name" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rider_handovers_amount_positive" CHECK ("rider_handovers"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "rider_handovers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_role_known";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_cash" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_note" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "rider_fee" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_rider_id_users_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_handovers" ADD CONSTRAINT "rider_handovers_to_user_id_users_id_fk" FOREIGN KEY ("to_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rider_handovers_rider_idx" ON "rider_handovers" USING btree ("rider_id","created_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_id_users_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_rider_idx" ON "orders" USING btree ("rider_id") WHERE "orders"."rider_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_one_carrier" CHECK ("orders"."rider_id" IS NULL OR "orders"."delivery_company_id" IS NULL);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_cash_not_negative" CHECK ("orders"."rider_cash" IS NULL OR "orders"."rider_cash" >= 0);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_rider_fee_not_negative" CHECK ("users"."rider_fee" IS NULL OR "users"."rider_fee" >= 0);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_known" CHECK ("users"."role" IN ('admin', 'owner', 'staff', 'rider'));