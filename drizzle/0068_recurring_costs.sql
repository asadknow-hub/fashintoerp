CREATE TABLE "recurring_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"category" text DEFAULT 'misc' NOT NULL,
	"day_of_month" integer DEFAULT 1 NOT NULL,
	"starts" date NOT NULL,
	"made_until" text,
	"stopped_at" timestamp with time zone,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_costs_amount_positive" CHECK ("recurring_costs"."amount" > 0),
	CONSTRAINT "recurring_costs_day_known" CHECK ("recurring_costs"."day_of_month" BETWEEN 1 AND 28),
	CONSTRAINT "recurring_costs_category_known" CHECK ("recurring_costs"."category" IN ('marketing', 'subscriptions', 'personal', 'misc'))
);
--> statement-breakpoint
ALTER TABLE "recurring_costs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "recurring_id" uuid;--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "period" text;--> statement-breakpoint
ALTER TABLE "recurring_costs" ADD CONSTRAINT "recurring_costs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_recurring_id_recurring_costs_id_fk" FOREIGN KEY ("recurring_id") REFERENCES "public"."recurring_costs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bills_recurring_month" ON "bills" USING btree ("recurring_id","period");