ALTER TABLE "stock_movements" ADD COLUMN "unit_cost" numeric(12, 2);--> statement-breakpoint
-- Pieces that were damaged or lost keep what they had cost by then. For the
-- ones there are, what the product costs now is what is known of it.
-- (scripts/restore.ts does the same with an old copy, and the next step too.)
UPDATE "stock_movements" m SET "unit_cost" = v."cost"
FROM "variants" v
WHERE v."id" = m."variant_id" AND m."reason" = 'damage' AND v."cost" > 0;--> statement-breakpoint
-- A write-off that no longer counts because its batch was deleted or made
-- smaller was put back as a correction, so the loss stayed in the reports.
-- The damaged ones among them are put back as such: as many as can't be of
-- the stock that stayed on record. (As dropWrittenOff of inventory/actions.ts.)
DO $$
DECLARE
	r record;
	stays integer;
	back integer;
BEGIN
	FOR r IN
		SELECT m.*, v."cost" FROM "stock_movements" m JOIN "variants" v ON v."id" = m."variant_id"
		WHERE m."reason" = 'adjustment' AND m."change" > 0
			AND m."note" LIKE '%: pieces written off from it no longer count'
			AND EXISTS (SELECT 1 FROM "stock_movements" d WHERE d."variant_id" = m."variant_id" AND d."reason" = 'damage')
		ORDER BY m."created_at", m."id"
	LOOP
		SELECT greatest(0,
			coalesce(sum(x."change") FILTER (WHERE x."reason" IN ('opening', 'purchase')), 0)
			- greatest(0, coalesce(-sum(x."change") FILTER (WHERE x."reason" IN ('sale', 'return', 'cancelled')), 0)))
		INTO stays FROM "stock_movements" x WHERE x."variant_id" = r."variant_id" AND x."created_at" <= r."created_at";
		SELECT least(r."change", coalesce(-sum(x."change"), 0) - stays)
		INTO back FROM "stock_movements" x
		WHERE x."variant_id" = r."variant_id" AND x."created_at" <= r."created_at" AND x."reason" = 'damage';
		CONTINUE WHEN back <= 0;
		UPDATE "stock_movements" SET "change" = back, "reason" = 'damage', "unit_cost" = nullif(r."cost", 0) WHERE "id" = r."id";
		IF back < r."change" THEN
			INSERT INTO "stock_movements" ("variant_id", "change", "reason", "note", "order_id", "user_id", "created_at")
			VALUES (r."variant_id", r."change" - back, 'adjustment', r."note", r."order_id", r."user_id", r."created_at");
		END IF;
	END LOOP;
END $$;
