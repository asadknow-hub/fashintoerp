ALTER TABLE "marketing_spend" ALTER COLUMN "product_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_reason" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_note" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_decision" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_by_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "rider_short_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD COLUMN "month" text;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD COLUMN "month_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD COLUMN "payout_id" uuid;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD COLUMN "payout_made" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_payout_id_payout_draws_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_draws"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_spend_general_idx" ON "marketing_spend" USING btree (("product_id" IS NULL)) WHERE "marketing_spend"."product_id" IS NULL;--> statement-breakpoint
CREATE INDEX "salary_payments_payout_idx" ON "salary_payments" USING btree ("payout_id") WHERE "salary_payments"."payout_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_short_known" CHECK ("orders"."rider_short_decision" IS NULL OR "orders"."rider_short_decision" IN ('discount', 'paid', 'owes'));--> statement-breakpoint
ALTER TABLE "salary_payments" ADD CONSTRAINT "salary_payments_month_known" CHECK ("salary_payments"."month" IS NULL OR "salary_payments"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');--> statement-breakpoint
-- A salary is for a month now. The ones paid before: the month of their day,
-- or the month before when they were paid in the first days of a month and
-- the pay day is late in the month (November's salary, paid on 2 December)
-- or in those first days itself. The months before this one are finished,
-- whatever was paid for them. (scripts/restore.ts does the same.)
UPDATE "salary_payments" s SET "month" = one."month",
	"month_done" = one."month" < one."now" OR coalesce(s."amount" >= one."salary", true)
FROM (
	SELECT x."id", u."salary", to_char(
		CASE WHEN extract(day FROM x."day") <= 10 AND (u."pay_day" >= 20 OR u."pay_day" <= 10)
			AND (u."start_date" IS NULL OR u."start_date" < date_trunc('month', x."day"))
		THEN x."day" - interval '1 month' ELSE x."day" END, 'YYYY-MM') AS "month",
		to_char(now() AT TIME ZONE coalesce((SELECT t."timezone" FROM "settings" t LIMIT 1), 'UTC'), 'YYYY-MM') AS "now"
	FROM "salary_payments" x LEFT JOIN "users" u ON u."id" = x."user_id"
) one
WHERE one."id" = s."id" AND s."kind" = 'salary';--> statement-breakpoint
-- One marketing total: what was typed on Payouts beyond the products of
-- Marketing Spend becomes its line of general ads. (Both are running totals,
-- so where they differ the higher one is the later one.) In the history it is
-- on the day the total was last typed.
WITH was AS (
	SELECT s."marketing_total" - coalesce((SELECT sum(m."amount") FROM "marketing_spend" m), 0) AS rest,
		coalesce(
			(SELECT (max(a."at") AT TIME ZONE s."timezone")::date FROM "audit_log" a WHERE a."action" = 'payout.marketing'),
			(now() AT TIME ZONE s."timezone")::date
		) AS day
	FROM "settings" s LIMIT 1
), made AS (
	INSERT INTO "marketing_spend" ("product_id", "amount", "updated_by_name")
	SELECT NULL, rest, 'Typed on Payouts' FROM was WHERE rest >= 0.01
	RETURNING "id", "amount"
)
INSERT INTO "marketing_spend_log" ("spend_id", "day", "before", "after", "user_name")
SELECT made."id", was.day, 0, made."amount", 'Typed on Payouts' FROM made, was;--> statement-breakpoint
UPDATE "settings" SET "marketing_total" = 0;
