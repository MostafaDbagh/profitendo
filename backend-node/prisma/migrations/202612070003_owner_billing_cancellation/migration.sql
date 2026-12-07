ALTER TABLE paid_approvals DROP CONSTRAINT paid_approvals_status_check,
 ADD CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED'));
ALTER TABLE manual_subscription_payments ADD COLUMN cancelled_at TIMESTAMPTZ(3);
