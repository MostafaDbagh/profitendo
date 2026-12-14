BEGIN;
-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "books_closed_through" TEXT,
ADD COLUMN     "books_needs_opening" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "books_started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "money_entries" ADD COLUMN     "expense_category" TEXT;

-- AlterTable
ALTER TABLE "chart_accounts" ADD COLUMN     "name_ar" TEXT,
ADD COLUMN     "purpose" TEXT;

-- CreateTable
CREATE TABLE "journal_entries" (
    "number" SERIAL NOT NULL,
    "business_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "location_id" UUID,
    "actor_id" UUID NOT NULL,
    "posted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reverses" INTEGER,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("number")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "business_id" UUID NOT NULL,
    "entry_number" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "amount" DECIMAL(26,4) NOT NULL,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("business_id","entry_number","purpose")
);

-- CreateIndex
CREATE INDEX "journal_entries_business_id_currency_day_idx" ON "journal_entries"("business_id", "currency", "day");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_business_id_number_key" ON "journal_entries"("business_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_business_id_reverses_key" ON "journal_entries"("business_id", "reverses");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_business_id_source_source_id_key" ON "journal_entries"("business_id", "source", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "chart_accounts_business_id_purpose_key" ON "chart_accounts"("business_id", "purpose");

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_business_id_reverses_fkey" FOREIGN KEY ("business_id", "reverses") REFERENCES "journal_entries"("business_id", "number") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_business_id_entry_number_fkey" FOREIGN KEY ("business_id", "entry_number") REFERENCES "journal_entries"("business_id", "number") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_business_id_purpose_fkey" FOREIGN KEY ("business_id", "purpose") REFERENCES "chart_accounts"("business_id", "purpose") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;


-- Existing tenants keep all history. Owners enter the opening snapshot at cutover.
UPDATE businesses SET books_needs_opening=true;
CREATE FUNCTION seed_book_accounts(bid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE item record; candidate text; suffix int;
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('1010','cash','Cash','النقدية','assets','debit'),
 ('1020','bank','Bank','البنك','assets','debit'),
 ('1030','card','Card settlements','تحصيلات البطاقات','assets','debit'),
 ('1200','inventory','Inventory','المخزون','assets','debit'),
 ('2010','supplier','Supplier balances','أرصدة الموردين','liabilities','credit'),
 ('2020','tax','Sales tax payable','ضريبة المبيعات المستحقة','liabilities','credit'),
 ('2030','refund','Customer refunds due','مبالغ مستحقة للعملاء','liabilities','credit'),
 ('3010','capital','Capital','رأس المال','equity','credit'),
 ('3020','drawings','Owner withdrawals','مسحوبات المالك','equity','debit'),
 ('4010','sales','Product sales','مبيعات المنتجات','revenue','credit'),
 ('4090','returns','Sales returns','مردودات المبيعات','revenue','debit'),
 ('5010','cost','Cost of goods sold','تكلفة البضاعة المباعة','cost_of_sales','debit'),
 ('5020','variance','Stock adjustments','فروقات المخزون','cost_of_sales','debit'),
 ('5030','damage','Damaged stock','المخزون التالف','cost_of_sales','debit'),
 ('5040','loss','Transfer losses','فاقد التحويلات','cost_of_sales','debit'),
 ('6010','rent','Rent','الإيجار','expenses','debit'),
 ('6020','utilities','Utilities','الكهرباء والمياه','expenses','debit'),
 ('6030','payroll','Wages','الأجور','expenses','debit'),
 ('6040','transport','Transport','النقل','expenses','debit'),
 ('6080','fees','Bank fees','الرسوم البنكية','expenses','debit'),
 ('6090','other','Other expenses','مصاريف أخرى','expenses','debit')
 ) AS a(code,purpose,en,ar,category,nature) LOOP
   candidate:=item.code; suffix:=0;
   WHILE EXISTS(SELECT FROM chart_accounts WHERE business_id=bid AND code=candidate) LOOP
     suffix:=suffix+1; candidate:='PL-'||item.code||'-'||suffix;
   END LOOP;
   INSERT INTO chart_accounts(business_id,code,purpose,name,name_ar,category,nature)
   VALUES(bid,candidate,item.purpose,item.en,item.ar,item.category,item.nature)
   ON CONFLICT(business_id,purpose) DO NOTHING;
 END LOOP;
END $$;
SELECT seed_book_accounts(id) FROM businesses;
CREATE FUNCTION init_book_accounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM seed_book_accounts(NEW.id); RETURN NEW; END $$;
CREATE TRIGGER business_accounts AFTER INSERT ON businesses FOR EACH ROW EXECUTE FUNCTION init_book_accounts();

-- Signed lines: positive debit, negative credit. Check the entire entry at commit.
ALTER TABLE journal_lines ADD CONSTRAINT nonzero_amount CHECK(amount <> 0);
CREATE FUNCTION check_book_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (SELECT count(*)<2 OR sum(amount)<>0 FROM journal_lines
     WHERE business_id=NEW.business_id AND entry_number=NEW.number)
 THEN RAISE EXCEPTION 'Unbalanced journal'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_balanced AFTER INSERT ON journal_entries
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_book_entry();

CREATE FUNCTION protect_journal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF EXISTS(SELECT FROM journal_entries WHERE business_id=NEW.business_id AND number=NEW.entry_number
     AND xmin::text::bigint <> (txid_current() % 4294967296))
   THEN RAISE EXCEPTION 'Journal already posted'; END IF;
   RETURN NEW;
 END IF;
 IF TG_OP='DELETE' AND current_setting('profitlens.reset_business',true)=OLD.business_id::text THEN RETURN OLD; END IF;
 IF EXISTS(SELECT FROM businesses WHERE id=OLD.business_id) THEN RAISE EXCEPTION 'Immutable journal'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER fixed_entries BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION protect_journal();
CREATE TRIGGER fixed_lines BEFORE INSERT OR UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION protect_journal();
-- CreateTable
CREATE TABLE "bank_matches" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "entry_number" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "amount" DECIMAL(26,4) NOT NULL,
    "actor_id" UUID NOT NULL,

    CONSTRAINT "bank_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bank_matches_business_id_entry_number_key" ON "bank_matches"("business_id", "entry_number");

-- CreateIndex
CREATE UNIQUE INDEX "bank_matches_business_id_reference_key" ON "bank_matches"("business_id", "reference");

-- AddForeignKey
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_business_id_entry_number_fkey" FOREIGN KEY ("business_id", "entry_number") REFERENCES "journal_entries"("business_id", "number") ON DELETE CASCADE ON UPDATE CASCADE;


COMMIT;
