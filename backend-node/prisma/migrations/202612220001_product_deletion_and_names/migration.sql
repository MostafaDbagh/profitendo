ALTER TABLE products ADD COLUMN deleted_at timestamptz(3),
  ADD CONSTRAINT deleted_product_inactive CHECK (deleted_at IS NULL OR NOT active);
CREATE INDEX products_business_deleted_idx ON products (business_id, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

-- Match the displayed name across case, compatibility forms, invisible direction
-- marks, Arabic elongation and spacing. Keep the original spelling for display.
CREATE FUNCTION product_name_key(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(
    regexp_replace(normalize(value, NFKC),
      U&'[\00AD\061C\0640\200B-\200F\202A-\202E\2060-\206F\FEFF]', '', 'g'),
    '[[:space:]]+', ' ', 'g')))
$$;

-- Existing businesses may already have multiple records for one name. Keep
-- every ID, balance and invoice. Index all of them, including deleted products.
CREATE INDEX products_business_name_key_idx ON products (business_id, product_name_key(name));

CREATE FUNCTION guard_product_name() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  candidate text := product_name_key(NEW.name);
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.business_id = NEW.business_id
      AND product_name_key(OLD.name) = candidate THEN
    RETURN NEW;
  END IF;
  -- Serialize competing writers at READ COMMITTED. The application's SERIALIZABLE
  -- transactions additionally retry concurrent changes to the indexed predicate.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.business_id::text || ':' || candidate, 0));
  IF EXISTS (SELECT FROM products WHERE business_id = NEW.business_id
             AND product_name_key(name) = candidate AND id <> NEW.id) THEN
    RAISE unique_violation USING MESSAGE = 'Product name already exists',
      CONSTRAINT = 'products_business_name_key_idx',
      DETAIL = 'Key (business_id, name)=(existing product) already exists.';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_name_guard BEFORE INSERT OR UPDATE OF name, business_id ON products
  FOR EACH ROW EXECUTE FUNCTION guard_product_name();
