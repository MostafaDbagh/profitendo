ALTER TABLE billing_plans ADD COLUMN tier TEXT;
ALTER TABLE billing_plans ADD CONSTRAINT billing_plans_tier_check
 CHECK (tier IS NULL OR (tier IN ('STARTER', 'GROWTH', 'PRO') AND price_minor IS NOT NULL));
CREATE UNIQUE INDEX billing_plans_current_tier_interval
 ON billing_plans (tier, interval)
 WHERE tier IS NOT NULL AND archived_at IS NULL;

-- Retire the previous offers without altering the terms on any subscription or payment.
UPDATE billing_plans
 SET published = false, archived_at = CURRENT_TIMESTAMP, revision = revision + 1
 WHERE archived_at IS NULL AND code IN ('business-basic-monthly', 'business-plus-monthly', 'business-pro-monthly');

INSERT INTO billing_plans (id, code, name, name_ar, tier, price_minor, currency, interval, max_members, max_warehouses, max_shops, published)
VALUES
 ('5a8c4f70-ae57-4106-b4d2-2d8483337601','starter-monthly','Starter','البداية','STARTER',999,'USD','MONTH',2,2,1,true),
 ('5a8c4f70-ae57-4106-b4d2-2d8483337602','starter-yearly','Starter','البداية','STARTER',9900,'USD','YEAR',2,2,1,true),
 ('5a8c4f70-ae57-4106-b4d2-2d8483337603','growth-monthly','Growth','النمو','GROWTH',2499,'USD','MONTH',5,2,3,true),
 ('5a8c4f70-ae57-4106-b4d2-2d8483337604','growth-yearly','Growth','النمو','GROWTH',19900,'USD','YEAR',5,2,3,true),
 ('5a8c4f70-ae57-4106-b4d2-2d8483337605','pro-monthly','Pro','الاحترافية','PRO',4999,'USD','MONTH',15,2,10,true),
 ('5a8c4f70-ae57-4106-b4d2-2d8483337606','pro-yearly','Pro','الاحترافية','PRO',39900,'USD','YEAR',15,2,10,true);

ALTER TABLE support_tickets ADD COLUMN priority BOOLEAN NOT NULL DEFAULT false;
