-- Anchor proportional withdrawals to the balance after the last addition.
-- Existing balances use their current amount and quantity on first withdrawal.
ALTER TABLE stock_balances
  ADD COLUMN cost_basis_quantity numeric(18,4),
  ADD COLUMN cost_basis_value numeric(32,4),
  ADD CONSTRAINT stock_cost_basis_valid CHECK (
    (cost_basis_quantity IS NULL AND cost_basis_value IS NULL) OR
    (cost_basis_quantity IS NOT NULL AND cost_basis_value IS NOT NULL AND
     cost_basis_quantity > 0 AND cost_basis_value >= 0)
  );
