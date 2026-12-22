ALTER TABLE "stock_movements" ADD COLUMN "unit_cost" numeric(12, 2);--> statement-breakpoint
-- Pieces that were damaged or lost keep what they had cost by then. For the
-- ones there are, what the product costs now is what is known of it.
-- (scripts/restore.ts does the same with an old copy, and the next step too.)
UPDATE "stock_movements" m SET "unit_cost" = v."cost"
FROM "variants" v
WHERE v."id" = m."variant_id" AND m."reason" = 'damage' AND v."cost" > 0;--> statement-breakpoint
-- A write-off that no longer counts because its batch was deleted or made
-- smaller was put back as a correction, so the loss stayed in the reports.
-- As far as there were damaged pieces to put back, it is one of those.
UPDATE "stock_movements" m SET "reason" = 'damage', "unit_cost" = nullif(v."cost", 0)
FROM "variants" v
WHERE v."id" = m."variant_id" AND m."reason" = 'adjustment' AND m."change" > 0
	AND m."note" LIKE '%: pieces written off from it no longer count'
	AND (
		SELECT coalesce(sum(x."change"), 0) FROM "stock_movements" x
		WHERE x."variant_id" = m."variant_id" AND x."created_at" <= m."created_at" AND (
			x."reason" = 'damage'
			OR (x."reason" = 'adjustment' AND x."change" > 0 AND x."note" LIKE '%: pieces written off from it no longer count')
		)
	) <= 0;
