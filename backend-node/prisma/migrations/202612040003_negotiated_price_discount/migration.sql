ALTER TABLE sale_lines
  ADD COLUMN price_discount_percent numeric(7,4),
  ADD CONSTRAINT sale_lines_price_discount_check CHECK (
    price_discount_percent IS NULL OR (
      catalogue_unit_price IS NOT NULL AND catalogue_unit_price > unit_price
      AND price_discount_percent BETWEEN 0 AND 100
      AND coalesce(discount_percent, 0) = 0
    )
  ),
  DROP CONSTRAINT sale_lines_check1,
  ADD CONSTRAINT sale_lines_discount_reason_check CHECK (
    discount = 0 OR price_discount_percent IS NOT NULL OR char_length(trim(discount_reason)) >= 5
  );
