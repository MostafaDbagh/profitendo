BEGIN;
-- books_started_at remains the audit boundary of the current operational data.
-- A non-null civil day is the owner's permanent choice, including the default day.
ALTER TABLE businesses ADD COLUMN books_start_day text
  CHECK (books_start_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     AND to_char(books_start_day::date, 'YYYY-MM-DD') = books_start_day);

CREATE FUNCTION prevent_ledger_start_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Ledger start already confirmed' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER lock_ledger_start BEFORE UPDATE OF books_start_day ON businesses
  FOR EACH ROW WHEN (OLD.books_start_day IS NOT NULL AND NEW.books_start_day IS DISTINCT FROM OLD.books_start_day)
  EXECUTE FUNCTION prevent_ledger_start_change();
COMMIT;
