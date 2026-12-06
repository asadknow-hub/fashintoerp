CREATE TABLE "support_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"start_min" integer NOT NULL,
	"end_min" integer NOT NULL,
	"break_start_min" integer,
	"break_end_min" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_shifts_weekday_known" CHECK ("support_shifts"."weekday" BETWEEN 0 AND 6),
	CONSTRAINT "support_shifts_times_known" CHECK ("support_shifts"."start_min" BETWEEN 0 AND 1439 AND "support_shifts"."end_min" BETWEEN 0 AND 1439 AND "support_shifts"."start_min" <> "support_shifts"."end_min"),
	CONSTRAINT "support_shifts_break_whole" CHECK (("support_shifts"."break_start_min" IS NULL AND "support_shifts"."break_end_min" IS NULL) OR ("support_shifts"."break_start_min" BETWEEN 0 AND 1439 AND "support_shifts"."break_end_min" BETWEEN 0 AND 1439 AND "support_shifts"."break_start_min" <> "support_shifts"."break_end_min"))
);
--> statement-breakpoint
ALTER TABLE "support_shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "support" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "support_shifts" ADD CONSTRAINT "support_shifts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_shifts_user_idx" ON "support_shifts" USING btree ("user_id");