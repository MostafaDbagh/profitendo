-- Freeze pending reports at migration time. Prepared snapshots remain immutable.
ALTER TABLE report_deliveries
  ADD COLUMN timezone text,
  ADD COLUMN cash_timezone text,
  ADD COLUMN period_start timestamptz(3),
  ADD COLUMN period_end timestamptz(3);

WITH pending AS (
  SELECT d.id, b.timezone AS ledger_zone,
    CASE WHEN d.close_id IS NOT NULL OR d.report_types = ARRAY['CASH']::text[]
      THEN b.timezone ELSE COALESCE(b.reporting_timezone, b.timezone) END AS zone
  FROM report_deliveries d JOIN businesses b ON b.id=d.business_id
  WHERE d.snapshot='' AND d.cancelled_at IS NULL
)
UPDATE report_deliveries d SET timezone=p.zone, cash_timezone=p.ledger_zone,
  period_start=d.from_day::date::timestamp AT TIME ZONE p.zone,
  period_end=(d.to_day::date+1)::timestamp AT TIME ZONE p.zone
FROM pending p WHERE d.id=p.id;
