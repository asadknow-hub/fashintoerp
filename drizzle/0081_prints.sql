CREATE TABLE "prints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"shopify_file_id" text,
	"shopify_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prints_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "prints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "print" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "printed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "shopify_prints" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "shopify_prints_note" text;--> statement-breakpoint
INSERT INTO "prints" ("name", "url", "position") VALUES
	('GZM', '/prints/gzm.png', 1),
	('SND', '/prints/snd.png', 2),
	('QMR', '/prints/qmr.png', 3),
	('SNW', '/prints/snw.png', 4),
	('VLT', '/prints/vlt.png', 5),
	('FSWF', '/prints/fswf.png', 6),
	('KHR', '/prints/khr.png', 7),
	('HZE', '/prints/hze.png', 8),
	('XYM', '/prints/xym.png', 9),
	('DNE', '/prints/dne.png', 10);
