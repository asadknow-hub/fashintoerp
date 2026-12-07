CREATE TABLE "rider_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"rider_id" uuid,
	"rider_name" text NOT NULL,
	"given_at" timestamp with time zone DEFAULT now() NOT NULL,
	"picked_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"outcome" text,
	"went_to" text,
	CONSTRAINT "rider_runs_outcome_known" CHECK ("rider_runs"."outcome" IS NULL OR "rider_runs"."outcome" IN ('delivered', 'cancelled', 'reassigned', 'taken_back')),
	CONSTRAINT "rider_runs_ended_with_outcome" CHECK (("rider_runs"."ended_at" IS NULL) = ("rider_runs"."outcome" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "rider_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rider_runs" ADD CONSTRAINT "rider_runs_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_runs" ADD CONSTRAINT "rider_runs_rider_id_users_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rider_runs_rider_idx" ON "rider_runs" USING btree ("rider_id","given_at");--> statement-breakpoint
CREATE INDEX "rider_runs_order_idx" ON "rider_runs" USING btree ("order_id","given_at");--> statement-breakpoint
-- What is known of the time before this change: the rider each order is
-- with now (or was delivered by) ...
INSERT INTO "rider_runs" ("order_id", "rider_id", "rider_name", "given_at", "picked_at", "ended_at", "outcome")
SELECT x."id", x."rider_id", x."rider_name", x."given",
  CASE
    WHEN x."dispatched_at" IS NULL AND (x."ended" IS NULL OR x."outcome" = 'cancelled') THEN NULL
    ELSE least(greatest(coalesce(x."dispatched_at", x."ended"), x."given"), coalesce(x."ended", 'infinity'::timestamptz))
  END,
  x."ended", x."outcome"
FROM (
  SELECT o."id", o."rider_id", coalesce(o."rider_name", 'Rider') AS "rider_name", o."dispatched_at",
    coalesce(
      (SELECT max(a."at") FROM "audit_log" a WHERE a."order_id" = o."id" AND a."action" = 'order.rider_assigned'),
      o."portal_at", o."created_at"
    ) AS "given",
    CASE o."status"
      WHEN 'delivered' THEN coalesce(o."delivered_at", now())
      WHEN 'returned' THEN coalesce(o."delivered_at", o."returned_at", now())
      WHEN 'cancelled' THEN coalesce(o."cancelled_at", now())
    END AS "ended",
    CASE o."status" WHEN 'delivered' THEN 'delivered' WHEN 'returned' THEN 'delivered' WHEN 'cancelled' THEN 'cancelled' END AS "outcome"
  FROM "orders" o
  WHERE o."rider_id" IS NOT NULL
) x;
--> statement-breakpoint
-- ... and, from the activity log, the riders an order was with before it
-- was given to another one.
INSERT INTO "rider_runs" ("order_id", "rider_id", "rider_name", "given_at", "picked_at", "ended_at", "outcome", "went_to")
SELECT l."order_id", u."id", l."rider", l."at",
  CASE WHEN o."dispatched_at" IS NOT NULL AND o."dispatched_at" < l."next_at" THEN greatest(o."dispatched_at", l."at") END,
  l."next_at", 'reassigned', l."next_rider"
FROM (
  SELECT a."order_id", a."at",
    substring(a."summary" from '^Assigned to the rider (.+)$') AS "rider",
    lead(a."at") OVER w AS "next_at",
    lead(substring(a."summary" from '^Assigned to the rider (.+)$')) OVER w AS "next_rider"
  FROM "audit_log" a
  WHERE a."action" = 'order.rider_assigned' AND a."order_id" IS NOT NULL
  WINDOW w AS (PARTITION BY a."order_id" ORDER BY a."at", a."id")
) l
JOIN "orders" o ON o."id" = l."order_id"
JOIN "users" u ON u."role" = 'rider' AND u."name" = l."rider"
WHERE l."next_rider" IS NOT NULL AND l."next_rider" <> l."rider"
  AND (SELECT count(*) FROM "users" same WHERE same."role" = 'rider' AND same."name" = l."rider") = 1;
--> statement-breakpoint
-- From here on the database keeps the lines itself, whichever screen moves
-- an order: a line is opened when an order goes to a rider, and closed when
-- it is delivered, cancelled, or given to someone else. Whatever goes wrong
-- in here is only warned about: an order is never stopped by it.
CREATE FUNCTION "rider_runs_follow"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  was uuid;
  run uuid;
  went text;
  at_end timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    was := OLD.rider_id;
    IF OLD.rider_id IS NOT DISTINCT FROM NEW.rider_id
      AND OLD.status = NEW.status
      AND OLD.dispatched_at IS NOT DISTINCT FROM NEW.dispatched_at
      AND OLD.delivered_at IS NOT DISTINCT FROM NEW.delivered_at
      AND OLD.cancelled_at IS NOT DISTINCT FROM NEW.cancelled_at THEN
      RETURN NULL;
    END IF;
  END IF;
  IF was IS NULL AND NEW.rider_id IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    -- It left the rider it was with: for another rider, a delivery company,
    -- or the office.
    IF was IS NOT NULL AND NEW.rider_id IS DISTINCT FROM was THEN
      IF NEW.rider_id IS NOT NULL THEN
        went := NEW.rider_name;
      ELSIF NEW.delivery_company_id IS NOT NULL THEN
        SELECT c.name INTO went FROM delivery_companies c WHERE c.id = NEW.delivery_company_id;
      END IF;
      UPDATE rider_runs
      SET ended_at = now(),
        outcome = CASE WHEN NEW.rider_id IS NOT NULL THEN 'reassigned' ELSE 'taken_back' END,
        went_to = went
      WHERE order_id = NEW.id AND ended_at IS NULL;
    END IF;
    IF NEW.rider_id IS NOT NULL THEN
      -- The line of the rider it is with: a new one for a new rider.
      IF NEW.rider_id IS NOT DISTINCT FROM was THEN
        SELECT r.id INTO run FROM rider_runs r
        WHERE r.order_id = NEW.id AND r.rider_id = NEW.rider_id
        ORDER BY r.given_at DESC, r.id DESC LIMIT 1;
      END IF;
      IF run IS NULL THEN
        INSERT INTO rider_runs (order_id, rider_id, rider_name)
        VALUES (NEW.id, NEW.rider_id, coalesce(NEW.rider_name, 'Rider'))
        RETURNING id INTO run;
      END IF;
      IF NEW.status = 'shipped' THEN
        UPDATE rider_runs
        SET picked_at = coalesce(picked_at, greatest(coalesce(NEW.dispatched_at, now()), given_at)),
          ended_at = NULL, outcome = NULL, went_to = NULL
        WHERE id = run;
      ELSIF NEW.status = 'delivered' THEN
        at_end := coalesce(NEW.delivered_at, now());
        UPDATE rider_runs
        SET picked_at = coalesce(picked_at, least(greatest(coalesce(NEW.dispatched_at, at_end), given_at), at_end)),
          ended_at = at_end, outcome = 'delivered', went_to = NULL
        WHERE id = run;
      ELSIF NEW.status = 'returned' THEN
        -- Delivered, and sent back by the customer afterwards: the rider's
        -- delivery stands.
        at_end := coalesce(NEW.delivered_at, NEW.returned_at, now());
        UPDATE rider_runs
        SET picked_at = coalesce(picked_at, least(greatest(coalesce(NEW.dispatched_at, at_end), given_at), at_end)),
          ended_at = at_end, outcome = 'delivered', went_to = NULL
        WHERE id = run AND outcome IS DISTINCT FROM 'delivered';
      ELSIF NEW.status = 'cancelled' THEN
        UPDATE rider_runs
        SET ended_at = coalesce(NEW.cancelled_at, now()), outcome = 'cancelled', went_to = NULL
        WHERE id = run;
      ELSE
        -- Given to the rider, not picked up (yet, or any more).
        UPDATE rider_runs
        SET picked_at = NULL, ended_at = NULL, outcome = NULL, went_to = NULL
        WHERE id = run;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'rider_runs_follow: %', SQLERRM;
  END;
  RETURN NULL;
END
$fn$;
--> statement-breakpoint
CREATE TRIGGER "orders_rider_runs"
AFTER INSERT OR UPDATE OF "rider_id", "status", "dispatched_at", "delivered_at", "cancelled_at" ON "orders"
FOR EACH ROW EXECUTE FUNCTION "rider_runs_follow"();
