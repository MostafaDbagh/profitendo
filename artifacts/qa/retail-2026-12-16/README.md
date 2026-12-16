# Retail accounting review · 16 December 2026

**Retest passed.** All five findings were fixed in the local workspace. All 19 reviewer checks passed on the revised code. The regular suite passed 927 tests across 380 frontend, 468 backend integration and 79 other backend tests. The regular suite now includes the six formerly failing checks. These totals overlap.

| Fix | Verified result |
|---|---|
| Supplier payments | A restricted manager gets 403 for the supplier balance, report, row export and CSV. Purchase reports remain available. The dashboard and report selector hide the supplier payment views. Viewing a drawer, reviewing its history and closing it now require payment visibility alongside cash closing access. |
| Sales dates | A $72 invoice dated December 15 appears in the December 15 list and total. The December 16 checkout stays in the journal and payments. A separate test covers the 25-hour New York business day. |
| Purchase totals | Both receipt approval paths check the sum of rounded lines before posting. The highest supported USD invoice passed. Previously posted oversized receipts can be settled in installments. |
| Stock totals | Both valuation methods returned 120 trillion in the stock report, row export and CSV. The ledger matched. |
| Cash closing | A drawer with 100 trillion flowing in and out closed at zero. A second case retained a one-cent difference. Single payments and actual drawer balances retain their previous limits. |

**Deployment.** Apply the [cash turnover migration](../../../backend-node/prisma/migrations/202612160001_cash_close_turnover/migration.sql) with `npm run db:migrate` from `backend-node` before starting the updated API. Only gross inflows and outflows widen to 38 digits with four decimal places. A test upgrade preserved every column of an existing synthetic close and its immutability trigger. No deployment or live database update was performed.

### Browser verification

Chrome verified Arabic and English at 390 and 1440 px. The restricted manager's direct report link now opens the allowed sales report. An authorized owner still sees supplier payment details. In the cash walkthrough the revised app handled 100 trillion in additional fully reversed expenses and closed at the same $124.

| Screen | English desktop | Arabic phone |
|---|---|---|
| Sales on the invoice date | [Before](en-sales-prior.png) · [After](after/en-1440-sales-invoice-day.png) | [Before](ar-sales-prior.png) · [After](after/ar-390-sales-invoice-day.png) |
| Sales on the checkout date | [Before](en-sales.png) · [After](after/en-1440-sales-today.png) | [Before](ar-sales.png) · [After](after/ar-390-sales-today.png) |
| Restricted manager | [Before](before/en-1440-manager.png) · [After](after/en-1440-manager.png) | [Before](before/ar-390-manager.png) · [After](after/ar-390-manager.png) |
| Dashboard | [Before](before/en-1440-dashboard.png) · [After](after/en-1440-dashboard.png) | [Before](before/ar-390-dashboard.png) · [After](after/ar-390-dashboard.png) |
| Cash drawer | [Before](before/en-1440-cash.png) · [After](after/en-1440-cash.png) | [Before](before/ar-390-cash.png) · [After](after/ar-390-cash.png) |

## Original review before fixes

Five AI reviewers tested revision `0bf1ccd` with synthetic businesses in local PostgreSQL. The API tests used the Express application. Chrome used a local production build in English at 1440 px and Arabic at 390 px. No customer records or production services were used. This review covers application behavior and does not certify the accounts.

### Initial results

| Reviewer | Extra checks passed | What the reviewer tested |
|---|---:|---|
| Sales · المبيعات | 1 of 2 | Two cashiers competed for the last five units. One sale posted, with $22.92 paid, $2.08 change, $1.09 tax and $3.69 cost. Retrying created no second sale. The invoice date check failed. |
| Purchases · المشتريات | 3 of 5 | Partial payments, supplier credits, reversals and competing refunds reconciled in Kuwaiti dinars under both costing methods. The permission check and combined invoice limit failed. |
| Inventory and damage · المخزون والتالف | 3 of 5 | Partial transfer, loss, duplicate write-off, stale stock count and final sale reconciled. A competing write-off rolled back completely when one item ran out. Both methods failed the same extreme stock value test. |
| Returns · المرتجعات | 3 of 3 | Cash and card refunds preserved the original tax after the tax rate changed. Sellable goods returned to stock. Damaged goods stayed out. Seven partial returns refunded the exact total, including a one-cent tax. |
| Expenses · المصروفات | 3 of 4 | Cash, card and bank expenses, retries, permissions, reversals and locked periods reconciled. The extreme cash turnover check failed. |

**13 of 19 extra checks passed.** Six failures represented five distinct findings. Separately, all 909 pre-existing tests passed on completed runs (374 frontend, 456 backend integration and 79 other backend). Two new full-day tests passed. The six saved reproductions below repeat the same failures and are counted once.

## Original findings in ordinary use

### 1. High priority · Supplier payments visible after access was removed

An operations manager retained report, purchase and cost access. Payment viewing, management and reversal were disabled. The supplier balance endpoint returned 403. The balance report, rows export and CSV returned 200 and disclosed payments. This occurred within one business.

- The API test showed $18 paid against $40. In a separate browser run, the manager saw a $50 purchase, $5 supplier credit, $20 paid and $25 still due under **Reports → Supplier balances → Invoice and payment details**. [Manager screenshot](en-restricted-manager.png)
- Require payment visibility for the balance report and both exports, then use the same rule for the report selector. Check [report access](../../../backend-node/src/reports/service.ts#L84), [direct balance access](../../../backend-node/src/finance/service.ts#L31) and [report choices](../../../frontend/src/components/completion-v2/Reports.jsx#L61).

### 2. High priority · The displayed sale date and the search filter disagree

Set the invoice date to December 15 and take payment on December 16. Filtering Sales to December 15 returned zero. Filtering to December 16 showed the invoice with December 15 in the date column. The API example was $10. The browser example was $72. Cash and the journal correctly recorded the December 16 checkout.

| Screen | December 16 selected | December 15 selected |
|---|---|---|
| English desktop | [Invoice shown](en-sales.png) | [Invoice missing](en-sales-prior.png) |
| Arabic phone | [الفاتورة ظاهرة](ar-sales.png) | [الفاتورة غير ظاهرة](ar-sales-prior.png) |

Use the displayed invoice date for the [Sales list and total](../../../backend-node/src/sales/service.ts#L115), falling back to completion or creation as the [screen](../../../frontend/src/components/sales-v2/Sales.jsx#L138) does. Retain the real posting date for cash and the ledger.

## Original findings at extreme amounts

All three cases returned `422 MONEY_OVERFLOW` after the system had accepted the transactions. The amounts below are currency units.

| Area | Reproduction and impact | Recommended acceptance check |
|---|---|---|
| [Supplier invoice](../../../backend-node/src/operations/purchasing.ts#L23) | Receive two different products, each 50 trillion units at 1. The system posts two stock movements and 100 trillion in debt. The supplier balance then fails to open. | Validate the rounded invoice sum before posting. An unsupported total must leave stock and debt unchanged. |
| [Stock value](../../../backend-node/src/reports/service.ts#L94) | Receive the same product twice, each time 600 million units at 100,000. The ledger shows 120 trillion. The stock report fails under both costing methods. | Show the full combined value and reconcile it to the ledger. Apply transaction limits separately from report totals. |
| [Cash close](../../../backend-node/src/finance/service.ts#L98) | Record and fully reverse a cash expense of 50 trillion, then repeat. Cash and expenses are zero. Gross inflows and outflows each reach 100 trillion. Reading and closing the drawer both fail. | Support the gross totals through calculation and [storage](../../../backend-node/prisma/schema.prisma#L905), or prevent unsupported postings before they block closing. |

**Duplicate entry risk.** Resending one request safely recorded a $6 receipt once. Entering the same supplier reference again as a fresh receipt doubled stock value and debt to $12. Consider a warning that allows intentional split deliveries. This observation is separate from the five failures.

## Independent shop-day reconciliation

Both standard product cost and oldest purchase cost first produced the same result. Each unit cost $5. The shop opened with $100, received 10 units on credit, paid $20 to the supplier, sold six units for $12 each, refunded one sellable and one damaged item, wrote off another unit, returned one unit to the supplier and recorded a $4 delivery charge twice with the same request key.

| Check | Calculation | Result |
|---|---|---:|
| Closing cash | 100 − 20 + 72 − 24 − 4 | $124 |
| Stock | (10 − 6 + 1 − 1 − 1) × 5 | $15 |
| Supplier payable | 50 − 20 − 5 | $25 |
| Gross profit | 72 − 24 − 25 | $23 |
| Net profit | 23 − 5 write-off − 4 delivery | $14 |
| Balance sheet | 124 cash + 15 stock = 25 liabilities + 114 equity | $139 |

The damaged customer return retained its original cost in cost of sales. Only the separate write-off added a $5 damage expense. The delivery charge posted once. Raw SQL checks compared stock movements, remaining purchase layers and journal entries with reports for the shop, warehouse and business.

## Repeat the checks

From `backend-node`, use a migrated, isolated PostgreSQL database with a name ending in `_test`. Set `TEST_DATABASE_URL` and `DATABASE_URL` to that database. The first command includes the two new shop-day cases. The second selects the [six regression checks](../../../backend-node/tests/accounting-cycle.test.ts#L531). All six now run by default.

```sh
node_modules/.bin/vitest run tests/accounting-cycle.test.ts
node_modules/.bin/vitest run tests/accounting-cycle.test.ts -t 'retail audit'
```

The initial large run encountered local loopback connection errors (`EADDRNOTAVAIL`). Clean reruns completed without those errors. Backend type checking and the frontend production build passed. The PostgreSQL driver emitted a deprecation warning about concurrent queries on one client.
