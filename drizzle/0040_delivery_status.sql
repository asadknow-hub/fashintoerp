CREATE TABLE "delivery_status_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid,
	"company_name" text NOT NULL,
	"file_name" text NOT NULL,
	"shipments" integer DEFAULT 0 NOT NULL,
	"matched" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"uploaded_by" uuid,
	"uploaded_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "delivery_status_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_status" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_kind" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_day" date;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_status_uploads" ADD CONSTRAINT "delivery_status_uploads_company_id_delivery_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."delivery_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_status_uploads" ADD CONSTRAINT "delivery_status_uploads_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_status_uploads_at_idx" ON "delivery_status_uploads" USING btree ("created_at");