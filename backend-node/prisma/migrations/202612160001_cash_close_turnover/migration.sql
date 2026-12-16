-- Daily gross flows can exceed a single payment even when the drawer nets to zero.
-- Keep the scale, balance checks and historical closes intact.
ALTER TABLE "cash_closes"
  ALTER COLUMN "inflow" TYPE DECIMAL(38,4),
  ALTER COLUMN "outflow" TYPE DECIMAL(38,4);
