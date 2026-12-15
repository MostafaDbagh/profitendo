-- Preserve the exact upgrade the owner requested, including the original paid-through date.
ALTER TABLE paid_approvals ADD COLUMN upgrade JSONB;
