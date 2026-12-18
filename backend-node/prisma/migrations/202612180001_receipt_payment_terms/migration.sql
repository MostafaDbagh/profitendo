-- A historical receipt's original terms cannot be inferred from later settlements.
ALTER TABLE purchase_documents ADD COLUMN payment_terms TEXT
  CHECK (payment_terms IS NULL OR (kind = 'RECEIPT' AND payment_terms IN ('CASH', 'CREDIT')));
