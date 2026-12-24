-- Keep the original invoice and its settlement history intact. Only explicitly
-- requested reversals are cancellations. Historical return reasons are free text.
ALTER TABLE adjustments ADD COLUMN invoice_cancellation boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT invoice_cancellation_source CHECK (
    NOT invoice_cancellation OR (kind IN ('CUSTOMER_RETURN','SUPPLIER_RETURN') AND source_id IS NOT NULL)
  );

CREATE INDEX adjustment_lines_business_id_product_id_idx ON adjustment_lines (business_id, product_id);
CREATE INDEX transfer_lines_business_id_product_id_idx ON transfer_lines (business_id, product_id);
