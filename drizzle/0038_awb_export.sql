ALTER TABLE "orders" ADD COLUMN "awb_exported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "awb_exported_by_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "awb_company_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_awb_company_id_delivery_companies_id_fk" FOREIGN KEY ("awb_company_id") REFERENCES "public"."delivery_companies"("id") ON DELETE set null ON UPDATE no action;
