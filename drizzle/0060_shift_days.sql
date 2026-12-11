CREATE TABLE "support_shift_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_id" uuid NOT NULL,
	"day" date NOT NULL,
	"start_min" integer NOT NULL,
	"end_min" integer NOT NULL,
	"break_start_min" integer,
	"break_end_min" integer,
	"by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_shift_days_times_known" CHECK ("support_shift_days"."start_min" BETWEEN 0 AND 1439 AND "support_shift_days"."end_min" BETWEEN 0 AND 1439 AND "support_shift_days"."start_min" <> "support_shift_days"."end_min"),
	CONSTRAINT "support_shift_days_break_whole" CHECK (("support_shift_days"."break_start_min" IS NULL AND "support_shift_days"."break_end_min" IS NULL) OR ("support_shift_days"."break_start_min" BETWEEN 0 AND 1439 AND "support_shift_days"."break_end_min" BETWEEN 0 AND 1439 AND "support_shift_days"."break_start_min" <> "support_shift_days"."break_end_min"))
);
--> statement-breakpoint
ALTER TABLE "support_shift_days" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_shift_days" ADD CONSTRAINT "support_shift_days_shift_id_support_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."support_shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "support_shift_days_one" ON "support_shift_days" USING btree ("shift_id","day");