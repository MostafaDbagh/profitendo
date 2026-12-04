ALTER TABLE sales
  DROP CONSTRAINT sales_status_check,
  ADD CONSTRAINT sales_status_check CHECK (status IN ('DRAFT', 'COMPLETED', 'CANCELLED', 'DELETED'));
