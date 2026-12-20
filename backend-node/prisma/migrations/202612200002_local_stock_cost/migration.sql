-- NULL follows catalogue valuation. A discounted delivery carries its exact
-- remaining value at the receiving location until depletion or revaluation.
ALTER TABLE stock_balances ADD COLUMN carrying_value numeric(32,4)
  CHECK (carrying_value >= 0);

-- Snapshot existing units separately so append-only movements remain untouched.
CREATE TABLE legacy_stock_units (
 business_id uuid NOT NULL, product_id uuid NOT NULL, unit text NOT NULL,
 PRIMARY KEY (business_id, product_id),
 FOREIGN KEY (business_id,product_id) REFERENCES products(business_id,id) ON DELETE CASCADE
);
INSERT INTO legacy_stock_units (business_id, product_id, unit)
 SELECT business_id,id,unit FROM products p
 WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m.business_id=p.business_id AND m.product_id=p.id);

ALTER TABLE stock_movements ADD COLUMN recorded_unit text;
CREATE FUNCTION record_stock_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT unit INTO STRICT NEW.recorded_unit FROM products
 WHERE business_id=NEW.business_id AND id=NEW.product_id;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_unit_snapshot BEFORE INSERT ON stock_movements
 FOR EACH ROW EXECUTE FUNCTION record_stock_unit();
