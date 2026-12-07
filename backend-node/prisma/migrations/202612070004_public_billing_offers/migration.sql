ALTER TABLE billing_plans ADD COLUMN archived_at TIMESTAMPTZ(3);
-- Monthly offers managed in Super Admin. Initial capacity uses the standard business plan defaults.
INSERT INTO billing_plans
 (id,code,name,name_ar,price_minor,currency,interval,max_members,max_warehouses,max_shops,published)
VALUES
 ('59d8af6a-f8e9-4eca-9e50-45857c66de60','business-basic-monthly','Basic','الأساسية',2000,'USD','MONTH',10,2,3,true),
 ('de4d18fb-10dc-4d64-a7ef-d5dfb2ff9759','business-plus-monthly','Plus','بلس',5000,'USD','MONTH',10,2,3,true),
 ('de878480-ff66-4b84-9173-3acc92c3fa09','business-pro-monthly','Pro','الاحترافية',10000,'USD','MONTH',10,2,3,true)
ON CONFLICT (code) DO NOTHING;
