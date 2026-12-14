BEGIN;

-- Serialize the upgrade with new tenant creation and custom account edits.
LOCK TABLE businesses, chart_accounts IN SHARE ROW EXCLUSIVE MODE;

-- The trigger on businesses already calls this function. The primary key
-- (business_id, code) reserves codes and the unique (business_id, purpose)
-- prevents a second default even when a custom account owns its preferred code.
CREATE OR REPLACE FUNCTION seed_book_accounts(bid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE item record; candidate text; suffix int;
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('1000','group_assets','Assets','الأصول','assets','debit'),
 ('1010','cash','Cash drawer','الصندوق','assets','debit'),
 ('1020','bank','Bank','البنك','assets','debit'),
 ('1030','card','Cards and electronic payments','البطاقات والتحصيل الإلكتروني','assets','debit'),
 ('1100','customers','Customers','العملاء','assets','debit'),
 ('1200','inventory','Inventory','المخزون','assets','debit'),
 ('2000','group_liabilities','Liabilities','الالتزامات','liabilities','credit'),
 ('2010','supplier','Suppliers','الموردون','liabilities','credit'),
 ('2020','tax','Taxes payable','الضرائب المستحقة','liabilities','credit'),
 ('3000','group_equity','Equity','حقوق الملكية','equity','credit'),
 ('3010','capital','Capital','رأس المال','equity','credit'),
 ('3020','drawings','Owner withdrawals','مسحوبات المالك','equity','debit'),
 ('4000','group_revenue','Revenue','الإيرادات','revenue','credit'),
 ('4010','sales','Product sales','مبيعات المنتجات','revenue','credit'),
 ('4090','returns','Sales returns and discounts','مردودات وخصومات المبيعات','revenue','debit'),
 ('5000','group_cost_of_sales','Cost of sales','تكلفة المبيعات','cost_of_sales','debit'),
 ('5010','cost','Cost of goods sold','تكلفة البضاعة المباعة','cost_of_sales','debit'),
 ('5020','damage','Damaged stock losses','خسائر التالف','cost_of_sales','debit'),
 ('5030','loss','Transfer losses','فاقد التحويلات','cost_of_sales','debit'),
 ('6000','group_expenses','Expenses','المصروفات','expenses','debit'),
 ('6010','rent','Rent','إيجار','expenses','debit'),
 ('6020','utilities','Electricity and water','كهرباء ومياه','expenses','debit'),
 ('6030','payroll','Salaries and wages','رواتب وأجور','expenses','debit'),
 ('6040','marketing','Marketing and advertising','تسويق وإعلانات','expenses','debit'),
 ('6050','communications','Phone and internet','اتصالات وإنترنت','expenses','debit'),
 ('6060','transport','Transport and shipping','نقل وشحن','expenses','debit'),
 ('6070','maintenance','Maintenance','صيانة','expenses','debit'),
 ('6080','fees','Bank fees','مصاريف بنكية','expenses','debit'),
 ('6090','other','Other expenses','مصروفات أخرى','expenses','debit'),
 ('2030','refund','Customer refunds due','مبالغ مستحقة للعملاء','liabilities','credit'),
 ('5090','variance','Stock adjustments','فروقات المخزون','cost_of_sales','debit')
 ) AS a(code,purpose,en,ar,category,nature) LOOP
   CONTINUE WHEN EXISTS(SELECT FROM chart_accounts WHERE business_id=bid AND purpose=item.purpose);
   candidate:=item.code; suffix:=0;
   WHILE EXISTS(SELECT FROM chart_accounts WHERE business_id=bid AND code=candidate) LOOP
     suffix:=suffix+1; candidate:='PL-'||item.code||'-'||suffix;
   END LOOP;
   INSERT INTO chart_accounts(business_id,code,purpose,name,name_ar,category,nature)
   VALUES(bid,candidate,item.purpose,item.en,item.ar,item.category,item.nature)
   ON CONFLICT(business_id,purpose) DO NOTHING;
 END LOOP;
END $$;

-- Move system rows in dependency order. Journal lines reference purpose, never
-- the displayed number. Custom codes and custom account names are untouched.
DO $$
DECLARE row_data record; candidate text; suffix int;
BEGIN
 FOR row_data IN
   SELECT c.business_id,c.purpose,m.target FROM chart_accounts c
   JOIN (VALUES (1,'variance','5090'),(2,'damage','5020'),(3,'loss','5030'),(4,'transport','6060'))
     m(position,purpose,target) ON m.purpose=c.purpose
   ORDER BY m.position
 LOOP
   candidate:=row_data.target; suffix:=0;
   WHILE EXISTS(SELECT FROM chart_accounts WHERE business_id=row_data.business_id
     AND code=candidate AND purpose IS DISTINCT FROM row_data.purpose) LOOP
     suffix:=suffix+1; candidate:='PL-'||row_data.target||'-'||suffix;
   END LOOP;
   UPDATE chart_accounts SET code=candidate WHERE business_id=row_data.business_id AND purpose=row_data.purpose;
 END LOOP;
END $$;

UPDATE chart_accounts c SET name=v.en,name_ar=v.ar
FROM (VALUES
 ('cash','Cash drawer','الصندوق'),('card','Cards and electronic payments','البطاقات والتحصيل الإلكتروني'),
 ('supplier','Suppliers','الموردون'),('tax','Taxes payable','الضرائب المستحقة'),
 ('returns','Sales returns and discounts','مردودات وخصومات المبيعات'),
 ('damage','Damaged stock losses','خسائر التالف'),('rent','Rent','إيجار'),
 ('utilities','Electricity and water','كهرباء ومياه'),('payroll','Salaries and wages','رواتب وأجور'),
 ('transport','Transport and shipping','نقل وشحن'),('fees','Bank fees','مصاريف بنكية'),
 ('other','Other expenses','مصروفات أخرى')
) AS v(purpose,en,ar) WHERE c.purpose=v.purpose AND c.revision=0;

SELECT seed_book_accounts(id) FROM businesses;
ALTER TABLE journal_lines ADD CONSTRAINT no_group_postings CHECK (purpose NOT LIKE 'group\_%');
COMMIT;
