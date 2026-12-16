# Retail accounting release · 16 December 2026

**All confirmed defects in this review passed their regression checks.** This release covers the existing retail workflows for sales paid at checkout. Eleven AI reviewers tested synthetic businesses against isolated PostgreSQL databases and the local app. No customer data, live bank, payment provider or production service was used.

[Findings recorded before the annual fix](findings.md) · [Monthly results in USD](monthly.csv) · [Earlier five fixes and their reproductions](../retail-2026-12-16/README.md)

## What changed

The [earlier review](../retail-2026-12-16/README.md) found five problems. The annual review found the sixth during a transfer stress test. Both sets ship together.

| Area | Verified behavior |
|---|---|
| Financial access | Staff without payment access cannot read supplier payment details through reports, exports, the dashboard or drawer summaries. Authorized staff keep access. |
| Sales dates | Sales search follows the displayed invoice date. Cash movements and journal entries retain their checkout date. |
| Supplier receipts | The sum of rounded invoice lines must fit before stock or debt posts. Existing oversized balances remain payable in installments. |
| Stock valuation | Reports and exports show combined values above the individual transaction ceiling under both cost methods. |
| Drawer close | Large gross inflows and outflows can offset each other. Closing preserves the actual balance and any one-cent difference. |
| In-transit losses | Two valid partial losses of 60 trillion each clear stock and post 120 trillion in total after a price change. Retrying either creates no duplicate. A single oversized loss line fails without changing the books. |

## Independent reconciliation

The [year test](../../../backend-node/tests/business-year.test.ts) opened on 1 January 2025 with $1,000 cash, $5,000 in the bank and no stock or debt. It simulated five sales a day, one weekly two-product receipt, changing batch prices, discounts, 5% sales tax, cash and card collections, fees, supplier installments, credits, returns, damage, expenses and corrections.

Expected figures came from integer cents and a queue of purchase costs, using the oldest units first. The test compared them with the API, stock reports and trial balances before each monthly close and again after closing December. SQL checked every journal entry for balance. A separate decimal calculation reconstructed each month from the schedule. It derived cost of sales from purchases less supplier returns, write-offs and remaining stock. The independent results matched both the initial and final runs to the cent.

| Measure | Expected USD | Application USD |
|---|---:|---:|
| Gross sales including tax | 9,008.93 | 9,008.93 |
| Customer refunds including tax | 435.76 | 435.76 |
| Net sales tax | 406.98 | 406.98 |
| Net sales excluding tax | 8,166.19 | 8,166.19 |
| Cost of sales | 3,862.90 | 3,862.90 |
| Gross profit | 4,303.29 | 4,303.29 |
| Stock written off | 91.00 | 91.00 |
| Operating expenses and card fees | 446.25 | 446.25 |
| **Net profit** | **3,766.04** | **3,766.04** |
| Cash | 8,466.90 | 8,466.90 |
| Bank | 1,361.22 | 1,361.22 |
| Stock, 189 units | 380.20 | 380.20 |
| Supplier payable | 35.30 | 35.30 |
| Tax payable | 406.98 | 406.98 |
| Equity | 9,766.04 | 9,766.04 |

Assets of **$10,208.32** equal $442.28 liabilities plus $9,766.04 equity. The difference was **$0.00**. The CSV contains twelve monthly rows followed by the full year. Closing amounts are balances at the end of each period.

### Transaction coverage

- 1,825 paid sales, 53 receipts, 600 money entries and 209 inventory adjustments. The adjustments included 104 customer returns, 53 supplier returns and 52 separate damage write-offs. Half the customer returns were fit for resale.
- 365 daily drawer closes with zero variance, 122 bank matches and 12 monthly book closes.
- 2,810 balanced journal entries and 2,088 stock movements. These are accounting effects of the same activity and should not be counted again as independent transactions.

## Release checks

| Check | Result |
|---|---:|
| Backend unit and contract tests | 79 passed |
| Backend integration tests | 468 passed |
| [Specialist cases](../../../backend-node/tests/retail-scenarios.test.ts) plus the complete year | 28 passed |
| Frontend tests | 380 passed |
| Legacy cutover checks | 2 passed |
| **Total automated suite** | **957 passed** |
| [Chrome walkthrough](../../../backend-node/scripts/retail-browser.ts) | 24 of 24 passed |

The original specialist run passed 26 of 27 API checks. All 27 passed on replay. All 19 checks from the earlier retail review also passed. Replays are excluded from the total above. TypeScript, backend build, production frontend build, fresh database migration and an upgrade with existing close data passed.

Chrome covered sales, purchasing, inventory, damage, returns and expenses in both languages at 390 and 1440 pixels. Four rejected cash expenses retained their drafts and posted correctly when changed to bank payments. Final cash was $124, bank was $20 and profit was $9. The screenshots span the annual review. The transfer correction changed no screen.

| Sample | Before | After |
|---|---|---|
| Arabic phone, closed drawer | [Before](before/ar-390-closed-cash.png) | [After](after/ar-390-closed-cash.png) |
| English desktop, closed drawer | [Before](before/en-1440-closed-cash.png) | [After](after/en-1440-closed-cash.png) |
| Arabic desktop, returns | [Before](before/ar-1440-returns.png) | [After](after/ar-1440-returns.png) |
| English phone, stock | [Before](before/en-390-inventory.png) | [After](after/en-390-inventory.png) |

## Deployment and repeatability

Apply the [cash close migration](../../../backend-node/prisma/migrations/202612160001_cash_close_turnover/migration.sql) with `npm run db:migrate` from `backend-node` before starting the updated API. It widens only gross inflow and outflow to decimal precision 38 with four fractional digits. Existing closes and their immutability checks were preserved in the test upgrade.

For local verification use the project dependencies, a supported Node version, Chrome and an isolated PostgreSQL database whose name ends in `_test`. Set both `DATABASE_URL` and `TEST_DATABASE_URL` to that same disposable database. Run from the repository root.

```sh
(cd backend-node && npm run db:generate && npm run db:migrate && npm run typecheck && npm test && npm run test:integration && npm run build && npm run test:retail -- --reporter=verbose)
python3 -m unittest backend.tests.test_cutover
(cd frontend && CI=true npm test -- --watchman=false --watch=false --runInBand)
(cd frontend && REACT_APP_AUTH_API_URL=http://127.0.0.1:4315 REACT_APP_B2B_PRIMARY=true npm run build)
(cd backend-node && npm run test:browser:retail)
```

Run `python3 artifacts/qa/business-year-2025/verify_year.py` to check the CSV independently. Append one or more paths to verbose retail test logs to compare all 13 periods across runs. This [calculator](verify_year.py) matched the CSV and three complete run logs during release verification.

[Continuous integration](../../../.github/workflows/verify.yml) includes the full annual simulation and the frontend tests. The separate browser walkthrough uses local ports 3215 and 4315. The current PostgreSQL client emitted a deprecation warning about concurrent queries on a single client. Recheck compatibility before upgrading to pg 9.

## Scope

The year covers one USD shop with two products. Additional cases exercise multiple branches, tenant boundaries, three-decimal currency, both costing methods, simultaneous submissions and date boundaries. A repeated supplier reference is allowed for split deliveries. Separate submissions with different request keys create separate receipts.

This is an engineering review of the supported retail workflows. The [existing accounting review](../../../backend-node/ACCOUNTING_REVIEW.md) describes additional work for credit sales, settlement of opening supplier balances, tax remittance, combined card deposits and the policy for uncounted cash days. Those workflows remain outside this release. The results do not constitute professional accounting certification.
