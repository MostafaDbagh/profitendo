-- Materialize the receipt's local day from its immutable timestamp and zone.
-- Drafts still follow the business's current reporting zone.
BEGIN;
ALTER TABLE sales ADD COLUMN invoice_day date GENERATED ALWAYS AS (
  CASE WHEN status = 'COMPLETED' THEN
    (COALESCE(invoice_date, completed_at) AT TIME ZONE timezone)::date
  END
) STORED;
CREATE INDEX sales_business_invoice_day ON sales (business_id, invoice_day, location_id);

-- An approval may post to an earlier day. Do not invent the recording time of
-- old journal entries. The default applies only to new postings.
ALTER TABLE journal_entries ADD COLUMN recorded_at timestamptz(3);
ALTER TABLE journal_entries ALTER COLUMN recorded_at SET DEFAULT CURRENT_TIMESTAMP;
COMMIT;
