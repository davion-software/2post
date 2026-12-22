ALTER TABLE "publication_attempts" ADD COLUMN "scheduled_for" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "error_attribution" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "first_outcome_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "publication_cohort" ON "publications" USING btree ("environment","first_outcome_at","network");--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publication_attribution" CHECK (error_attribution in ('platform','provider','account','content'));
--> statement-breakpoint
UPDATE publication_attempts a
SET scheduled_for = (p.snapshot->>'scheduledAt')::timestamptz,
    version = a.version + 1, updated_at = clock_timestamp()
FROM publications p
WHERE p.id = a.publication_id AND a.submission_generation = 1
  AND p.snapshot->>'scheduledAt' IS NOT NULL;
--> statement-breakpoint
WITH outcomes AS (
  SELECT publication_id, min(created_at) AS first_outcome_at
  FROM publication_events
  WHERE event_type IN ('publication.published','publication.failed','publication.missed','publication.unknown')
  GROUP BY publication_id
)
UPDATE publications p
SET first_outcome_at = o.first_outcome_at,
    error_attribution = CASE
      WHEN p.status <> 'failed' THEN NULL
      WHEN p.error_code IN ('account_not_active','account_reconnect_required','reconnect_required','media_reconnect_required') THEN 'account'
      WHEN p.error_code IN ('rejected_before_creation','provider_rate_limited','provider_rejected') THEN 'provider'
      ELSE 'platform' END,
    updated_at = clock_timestamp(), version = p.version + 1
FROM outcomes o WHERE p.id = o.publication_id;
