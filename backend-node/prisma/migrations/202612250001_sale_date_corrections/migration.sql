BEGIN;
CREATE TABLE sale_date_corrections (
  id uuid PRIMARY KEY,
  business_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_date timestamptz(3) NOT NULL,
  invoice_date timestamptz(3) NOT NULL CHECK (invoice_date <> previous_date),
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (business_id,sale_id) REFERENCES sales(business_id,id) ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX sale_date_corrections_business_id_sale_id_revision_key
  ON sale_date_corrections (business_id,sale_id,revision);
CREATE INDEX sale_date_corrections_business_id_created_at_idx ON sale_date_corrections(business_id,created_at);

CREATE FUNCTION protect_sale_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('profitlens.reset_business',true) = OLD.business_id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Sale corrections are append only';
END; $$;
CREATE TRIGGER immutable_sale_corrections BEFORE UPDATE OR DELETE ON sale_date_corrections
  FOR EACH ROW EXECUTE FUNCTION protect_sale_correction();

-- Check the complete row AFTER PostgreSQL computes the generated invoice_day.
-- A completed receipt may only advance to a matching, recorded date correction.
CREATE FUNCTION check_sale_date_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[] := ARRAY['invoice_date','invoice_day','revision','updated_at'];
BEGIN
  IF NEW.revision <> OLD.revision + 1
     OR (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed)
     OR NOT EXISTS (
       SELECT 1 FROM sale_date_corrections c
       WHERE c.business_id=OLD.business_id AND c.sale_id=OLD.id AND c.revision=NEW.revision
         AND c.previous_date=COALESCE(OLD.invoice_date,OLD.completed_at) AND c.invoice_date=NEW.invoice_date
     ) THEN
    RAISE EXCEPTION 'Completed sales are immutable';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER completed_sale_immutable ON sales;
CREATE TRIGGER completed_sale_immutable BEFORE DELETE ON sales
  FOR EACH ROW EXECUTE FUNCTION protect_completed_sale();
CREATE TRIGGER completed_sale_date_only AFTER UPDATE ON sales
  FOR EACH ROW WHEN (OLD.status='COMPLETED') EXECUTE FUNCTION check_sale_date_correction();
COMMIT;
