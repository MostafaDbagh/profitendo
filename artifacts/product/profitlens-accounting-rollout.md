# ProfitLens accounting rollout

The Essential and High items are implemented locally. The PostgreSQL migration has been exercised in an isolated test database. No production rollout has occurred.

## Existing businesses

1. Back up the database and verify the restore in staging. Deploy the Prisma migration and matching API together during a pause in operational writes. Older servers do not post journal entries.
2. Record the migration time for each business. Entries begin at cutover. Historical documents remain available in their current screens. The migration preserves existing account names and codes and assigns a separate code if a default is already taken.
3. In Accounting → Opening and closing, enter the balances immediately before the first posted event. Include existing cash, bank, pending card funds, inventory value, supplier debt, unpaid customer refunds and sales tax. The difference is opening capital. This one-time company-wide snapshot uses the business currency and does not change stock quantities or settle invoices. Review amounts before confirming. Reports warn while the snapshot is outstanding.
4. Reconcile the first day against the underlying transactions, drawer, bank statement, inventory costs and open obligations. Compare each currency separately. Investigate differences before closing. Branch filters show activity attributed to that location and exclude company-wide opening amounts.
5. Close through a completed business day in the local timezone. The owner can reopen with a recorded reason. This releases the entire accounting lock. Daily till closures stay separate.

For new businesses, record initial inventory through the existing stock workflow. Never enter the same inventory twice. The opening form is optional for a new business starting at zero.

## Scope and decisions

- Automatic posting is part of the operational transaction. A draft, an unconfirmed order or a zero-value event does not create a financial entry. The database rejects incomplete or unbalanced entries. A payment reversal retains the original and posts its opposite.
- The chart remains available through the existing owner access rules. Reports and accounting controls use the current profit entitlement, owner role, PIN when configured and an active subscription. Legacy plans follow their existing entitlement rules. The platform administrator has no automatic business access.
- Stock costs use the existing FIFO allocation when available and the recorded transaction cost otherwise. Costing accuracy depends on those source values. Stock gifts, adjustments, losses and bank fees can explain differences from operational profit estimates.
- Select a category when recording expenses. Till deposits and withdrawals default to owner movements and can instead represent a transfer to or from the bank.
- Bank matching is manual, one statement transaction per item. Enter the absolute statement amount and a unique bank reference. Card collections settle at the gross amount less the fee. Refunds settle as outflows including fees. Settlement uses the confirmation date. There is no bank feed, batch settlement, or automatic currency conversion.
- Opening balances are aggregate balances. This version does not reconstruct old journals, assign opening amounts to individual suppliers, or provide a manual journal editor. Custom chart accounts remain separate from protected automatic mappings.
- A standard operational reset, already protected by owner credentials, clears journals and bank matches along with their source records. Download a backup before reset.

## Local verification

The API acceptance test in `backend-node/tests/books.test.ts` returned net sales 270, cost 162, gross profit 108, expenses 50, profit 58, inventory 338, cash 720 and assets and equity of 1,058 each. Additional checks cover duplicate checkout, reversal, unbalanced rollback, bank fees, duplicate settlement, source details, tenant and subscription checks, period locking, separate currencies and ledger pagination.

Browser screenshots in `tmp/books/` use sample data. Arabic and English layouts were exercised at 320, 390, 768, 1024 and 1440 pixels. The browser checks and database integration checks ran separately.

## Default shop accounts

Migration `202612140003_shop_chart` installs the six numbered headings and 23 detail accounts. The database seeds them at business creation and upgrades existing businesses once. Opening the chart only reads those rows. Two internal accounts, 2030 for customer refunds and 5090 for inventory discrepancies, appear when the owner selects the checkbox or searches for them.

Codes are unique within a business. A second unique key protects the purpose of every automatic account. When a custom code already exists, the corresponding system account uses the first free PL-prefixed alternative. Posted lines continue referencing the same purpose. Owners may rename automatic accounts and headings in the current display language. Their numbers, groups, normal balances and active status remain protected. Category choices on the expense form keep their standard labels.

The isolated upgrade check preserved custom account codes 1000 and 6060 and retained the link from a posted loss to account 5020. Integration tests verify all 29 Arabic names and numbers, repeated initialization, concurrent reads, rename conflict handling, isolation and expense reporting. Browser fixtures and before/after screenshots are in `tmp/chart/`.
