CREATE TABLE "salary_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "salary_payments_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1001 CACHE 1),
	"user_id" uuid,
	"staff_name" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"deducted" numeric(12, 2) DEFAULT '0' NOT NULL,
	"settled_by_id" uuid,
	"method" text DEFAULT 'bank' NOT NULL,
	"day" date NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_payments_kind_known" CHECK ("salary_payments"."kind" IN ('salary', 'advance')),
	CONSTRAINT "salary_payments_method_known" CHECK ("salary_payments"."method" IN ('bank', 'cash')),
	CONSTRAINT "salary_payments_amount_positive" CHECK ("salary_payments"."amount" > 0),
	CONSTRAINT "salary_payments_deducted_fits" CHECK ("salary_payments"."deducted" >= 0 AND "salary_payments"."deducted" <= "salary_payments"."amount")
);
--> statement-breakpoint
ALTER TABLE "salary_payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "salary" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pay_day" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "employment" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_settled_by_id_salary_payments_id_fk" FOREIGN KEY ("settled_by_id") REFERENCES "public"."salary_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "salary_payments_user_idx" ON "salary_payments" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "salary_payments_day_idx" ON "salary_payments" USING btree ("day");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employment_known" CHECK ("users"."employment" IN ('active', 'on_leave', 'left'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_pay_day_real" CHECK ("users"."pay_day" IS NULL OR "users"."pay_day" BETWEEN 1 AND 31);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_salary_not_negative" CHECK ("users"."salary" IS NULL OR "users"."salary" >= 0);