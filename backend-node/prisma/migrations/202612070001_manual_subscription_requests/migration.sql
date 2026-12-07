ALTER TABLE paid_approvals ALTER COLUMN plan_id DROP NOT NULL,
  ADD COLUMN kind TEXT CHECK (kind IN ('SUBSCRIBE','RENEW')),
  ADD COLUMN payment_method TEXT CHECK (payment_method IN ('SHAM_CASH','BANK_TRANSFER','CASH','PAYPAL')),
  ADD COLUMN instructions TEXT NOT NULL DEFAULT '',
  ADD CHECK (plan_id IS NOT NULL OR (kind IS NOT NULL AND payment_method IS NOT NULL));
CREATE UNIQUE INDEX one_pending_manual_subscription_request ON paid_approvals(business_id)
  WHERE kind IS NOT NULL AND status = 'PENDING';
ALTER TABLE manual_subscription_payments DROP CONSTRAINT manual_subscription_payments_method_check,
  ADD CHECK (method IN ('SHAM_CASH','BANK_TRANSFER','CASH','PAYPAL'));
ALTER TABLE businesses ADD COLUMN subscription_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CHECK (NOT subscription_blocked OR suspended_at IS NOT NULL);
ALTER TABLE billing_audit ALTER COLUMN plan_id DROP NOT NULL;
