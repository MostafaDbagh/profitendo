CREATE TABLE purchase_amendments (
  business_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  previous jsonb NOT NULL,
  corrected jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, document_id, revision),
  FOREIGN KEY (business_id, document_id) REFERENCES purchase_documents(business_id,id) ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE FUNCTION protect_purchase_amendment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' AND current_setting('profitlens.reset_business',true)=OLD.business_id::text THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Immutable purchase amendment';
END $$;
CREATE TRIGGER fixed_purchase_amendments BEFORE UPDATE OR DELETE ON purchase_amendments
  FOR EACH ROW EXECUTE FUNCTION protect_purchase_amendment();
