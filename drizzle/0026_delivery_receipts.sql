CREATE TABLE "delivery_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_id" uuid NOT NULL,
	"sr" integer NOT NULL,
	"ref" text NOT NULL,
	"tracking" text,
	"day" date,
	"consignee" text,
	"phone" text,
	"status" text NOT NULL,
	"cod" numeric(12, 2) NOT NULL,
	"prepaid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"charges" numeric(12, 2) NOT NULL,
	"to_settle" numeric(12, 2) NOT NULL,
	"order_id" uuid,
	"outcome" text,
	"note" text
);
--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "delivery_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"invoice_no" text NOT NULL,
	"invoice_date" date,
	"period_from" date,
	"period_to" date,
	"stated_total" numeric(12, 2) NOT NULL,
	"file_name" text,
	"uploaded_by" uuid,
	"uploaded_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by_name" text,
	"received_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "delivery_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD CONSTRAINT "delivery_receipt_lines_receipt_id_delivery_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."delivery_receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_receipt_lines" ADD CONSTRAINT "delivery_receipt_lines_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_company_id_delivery_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."delivery_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_receipt_lines_receipt_idx" ON "delivery_receipt_lines" USING btree ("receipt_id","sr");--> statement-breakpoint
CREATE INDEX "delivery_receipt_lines_order_idx" ON "delivery_receipt_lines" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_receipts_invoice_idx" ON "delivery_receipts" USING btree ("company_id",upper("invoice_no"));