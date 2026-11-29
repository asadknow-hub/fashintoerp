CREATE TABLE "marketing_spend" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"since" date,
	"updated_by_name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_spend_product_id_unique" UNIQUE("product_id"),
	CONSTRAINT "marketing_spend_not_negative" CHECK ("marketing_spend"."amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "marketing_spend" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "marketing_spend_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"spend_id" uuid NOT NULL,
	"day" date NOT NULL,
	"before" numeric(12, 2) NOT NULL,
	"after" numeric(12, 2) NOT NULL,
	"user_id" uuid,
	"user_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "marketing_spend_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "marketing_spend" ADD CONSTRAINT "marketing_spend_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_spend_log" ADD CONSTRAINT "marketing_spend_log_spend_id_marketing_spend_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."marketing_spend"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_spend_log" ADD CONSTRAINT "marketing_spend_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_spend_log_spend_idx" ON "marketing_spend_log" USING btree ("spend_id","created_at");--> statement-breakpoint
CREATE INDEX "marketing_spend_log_day_idx" ON "marketing_spend_log" USING btree ("day");