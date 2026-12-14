# ProfitLens accounting priorities

Review of مواصفات تطوير المحاسبة في ProfitLens, pages 1–18, against the React and Node/Prisma application on 14 December 2026. This review records the original recommendations. See the [implementation and rollout notes](profitlens-accounting-rollout.md) for the features added since then.

**Decision** — Connect the existing operational records to a balanced journal behind the scenes. Keep checkout, receiving and returns familiar. Give owners a way to trace a number back to its source without asking cashiers to choose accounts.

## What to keep

| Area | Evidence in the current project | Decision |
|---|---|---|
| Chart of accounts, pp. 1–5 | [Schema](../../backend-node/prisma/schema.prisma) and [account routes](../../backend-node/src/businesses/chart-accounts.ts) already enforce unique codes per business, six groups, normal balance, active status, revisions and owner access. The API allows deletion. | Extend these records. Protect system and used accounts. |
| Sales and inventory, pp. 8–11 | [Checkout](../../backend-node/src/sales/service.ts) already handles discounts, tax, payment validation and recorded stock cost. It requires full payment. | Use completed amounts and recorded costs. Leave customer credit sales out of this release. |
| Payments and closing, pp. 10–16 | [Finance service](../../backend-node/src/finance/service.ts) records payments, reversals and daily cash counts. [Workflow tests](../../backend-node/tests/completion.test.ts) cover partial settlements, refunds and returned tax. | Keep these flows. A daily drawer count and an accounting period lock serve different purposes. |
| Reports, pp. 11–14 | [Reports](../../backend-node/src/reports/service.ts) calculate operational profit from transactions, account for stock adjustments and flag missing transfer costs. The schema has no general journal or journal lines. | Keep the dashboard. Use it as an independent cross-check before releasing ledger-based statements. |

## Build in this order

### 1. Connect the accounts and record each event once

- Seed only the accounts required by supported transactions. Map by stable business-specific purpose so renaming an account preserves its links. For existing businesses, preview conflicting codes, preserve custom accounts and require confirmation for ambiguous mappings. Keep defaults out of everyday forms.
- Choose a start date per business. Reconcile existing stock values, cash, supplier balances and pending refunds before opening the books. Record approved opening amounts in a balanced entry. Never recreate physical stock or count the same history twice. Flag missing information instead of assuming zero.
- Save each confirmed event and its journal entry in one database transaction. Use a unique business, event type and event ID combination so retries cannot double-post. Two partial payments on one invoice must remain distinct. Drafts and orders create no entries.
- Require at least two lines, one positive side per line and equal totals at the recorded currency precision. Keep currencies separate. Record business, branch, actor, date and source. Prevent cross-business links and enforce permissions, owner PIN and plan access on the server, including exports.
- Keep posted entries immutable. Corrections create linked reversals with the reason and actor. Count the original and its reversal once each. Preserve historical reports for dates before the correction.

### 2. Cover real shop workflows

| Event | Recommended behavior |
|---|---|
| Completed sale | Separate cash, card clearing or bank receipts from net sales and recorded tax. Use actual applied discounts and stock costs. Flag missing costs for review. |
| Goods received and supplier paid | Record inventory and supplier debt on receipt. Reduce the debt on payment. Handle partial payments, supplier returns and overpayments without counting inventory twice. |
| Customer return | Record the credit and applicable tax adjustment on approval. Restore cost for goods returned to stock. Track any unpaid refund until money actually leaves. |
| Expense or till movement | Add a simple expense category with an automatic account mapping. Distinguish owner contributions, withdrawals and bank transfers from income and expenses. Offer receipt details as optional fields. |
| Stock movements | Reconcile stock counts, damage, supplier returns and confirmed transfer losses. Moving stock between branches of one business should preserve total value and create no sales revenue. |
| Card settlement | Keep pending card funds separate from bank deposits. Match the deposit and any fee to the original collection before declaring bank balances reconciled. |

### 3. Give owners trustworthy reports

Start with a read-only journal and an account history with a running balance. Link each line to its source and allow filtering by date, shop and account. Show a short list of discrepancies with links to resolve them, including unmapped transactions, missing costs, unmatched deposits and cash differences.

Add a trial balance, then a profit and loss statement and balance sheet. Reconcile against transaction totals, stock valuation, supplier balances, refunds and cash. A balanced journal alone cannot detect a missing sale. Label incomplete periods clearly and withhold final status until discrepancies are resolved. Add an owner-controlled period lock with audited reopening before relying on closed statements.

## Defer

Skip the long mandatory expense form, full account hierarchy, advanced mapping screen, manual journals for regular staff, depreciation, loans and customer credit sales. Revisit each when a customer workflow requires it. Keep the existing cash report and navigation. Use an owner-only accounting section for detailed reports.

## Acceptance checks

The example on pp. 16–18 assumes the goods were restocked and the customer was fully refunded in cash. Starting capital is 1,000, goods cost 500, sales are 300, sold cost is 180, expenses are 50 and the return is 30 with cost 18. All three cases should show net sales of 270, cost of sales of 162, gross profit of 108, net profit of 58 and stock of 338.

| Refund paid | Cash | Refund still owed | Total assets | Capital + profit + amount owed |
|---:|---:|---:|---:|---:|
| 0 | 750 | 30 | 1,088 | 1,088 |
| 10 | 740 | 20 | 1,078 | 1,078 |
| 30 | 720 | 0 | 1,058 | 1,058 |

These are calculated expectations, not results from a live accounting engine. Also test duplicate submissions, failed posting rollback, concurrent partial refunds, reversal after closing, tax rounding, currency changes, missing costs, repeated setup and access across two businesses. Verify each source appears exactly once and each report reconciles to its underlying records.
