ALTER TABLE "orders" ADD COLUMN "return_amount" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "duties" text[] DEFAULT '{}'::text[] NOT NULL;