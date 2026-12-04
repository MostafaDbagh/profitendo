ALTER TABLE sale_lines
  ADD COLUMN catalogue_unit_price numeric(18,4) CHECK (catalogue_unit_price >= 0);
