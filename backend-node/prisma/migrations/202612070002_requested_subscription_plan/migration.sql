ALTER TABLE paid_approvals ADD COLUMN requested_plan_id UUID REFERENCES billing_plans(id) ON DELETE RESTRICT;
