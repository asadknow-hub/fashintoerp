CREATE TABLE "support_time_off" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"note" text,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_time_off_days_in_order" CHECK ("support_time_off"."to_day" >= "support_time_off"."from_day")
);
--> statement-breakpoint
ALTER TABLE "support_time_off" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_time_off" ADD CONSTRAINT "support_time_off_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_time_off_user_idx" ON "support_time_off" USING btree ("user_id","to_day");