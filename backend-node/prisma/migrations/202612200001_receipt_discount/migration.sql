-- Original quote and exact currency-rounded allocation for discounted receipts.
ALTER TABLE purchase_lines
  ADD COLUMN original_unit_cost numeric(18,4),
  ADD COLUMN net_amount numeric(18,4),
  ADD CONSTRAINT purchase_line_discount_valid CHECK (
    (original_unit_cost IS NULL AND net_amount IS NULL) OR
    (original_unit_cost IS NOT NULL AND net_amount IS NOT NULL
      AND original_unit_cost >= unit_cost AND net_amount >= 0)
  );
