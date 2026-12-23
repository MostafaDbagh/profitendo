-- Existing cash days and journal entries remain on the original business clock.
ALTER TABLE businesses ADD COLUMN reporting_timezone TEXT;
CREATE INDEX sales_effective_invoice_time ON sales
  (business_id, COALESCE(invoice_date, completed_at, created_at) DESC, id)
  WHERE status = 'COMPLETED';
