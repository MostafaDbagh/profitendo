# Accounting cycle review · 15 December 2026

**Release assessment** — The tested retail cycle balances for sales paid at checkout. I would hold a full accrual accounting release pending the outstanding workflows below. Ten AI reviewers examined the code. The local tests used synthetic businesses, a separate PostgreSQL database, the Node API and Chrome. This engineering review does not provide independent accounting certification. No customer accounts, real payment providers or production environments were used.

## What owners see

Under **Business settings → Accounting settings**, the screen explains which purchase cost goes into profit. If a shop buys two bottles for 5 each and then two for 7 each, selling the four bottles at 9 produces profit of 4, 4, 2 and 2 before other expenses. An API test runs those four sales and checks the remaining stock after each one.

The review treats existing units of a product at one location as a single opening batch. Future receipts retain their own costs. Owners can see the stock value before and after an edit and must confirm again after editing. Activation is permanent. Prices and completed sales stay unchanged.

| Language | How it works | Cost review |
|---|---|---|
| Arabic | [Mobile](../artifacts/qa/accounting-cycle/after/ar-390-settings.png) · [Desktop](../artifacts/qa/accounting-cycle/after/ar-1440-settings.png) | [Mobile](../artifacts/qa/accounting-cycle/after/ar-390-review.png) · [Desktop](../artifacts/qa/accounting-cycle/after/ar-1440-review.png) |
| English | [Mobile](../artifacts/qa/accounting-cycle/after/en-390-settings.png) · [Desktop](../artifacts/qa/accounting-cycle/after/en-1440-settings.png) | [Mobile](../artifacts/qa/accounting-cycle/after/en-390-review.png) · [Desktop](../artifacts/qa/accounting-cycle/after/en-1440-review.png) |

[Before screenshots](../artifacts/qa/accounting-cycle/before) · [After screenshots](../artifacts/qa/accounting-cycle/after) · [Arabic journal with approved unit costs](../artifacts/qa/accounting-cycle/after/ar-390-journal.png)

## Ten review areas

| Area | Result | Evidence or remaining acceptance test |
|---|---|---|
| Opening balances | Open | An opening supplier liability has no receipt to settle in the payments workflow. Allocate it to a supplier and verify that a 100 opening debt less 40 paid leaves 60 payable without adding stock. |
| Sales and receivables | Missing workflow | Checkout requires full payment. A credit workflow should accept 40 on a 100 sale, age the remaining 60 and collect it without counting revenue twice. |
| Purchases and payables | Fixed | Two USD receipt lines at 1.005 each preserve an exact total of 2.01000000 for export. The amount payable is 2.02. The draft, invoice, list, supplier balance and financial export agree, including 1.02 outstanding after paying 1.00. |
| Expenses and reversals | Fixed | Reversing an expense from before the books opened offsets opening capital. It leaves current profit unchanged. Corrections to current expenses flow through profit. |
| Tax | Missing workflow | Checkout, discounts and returns update tax payable. The system lacks a dedicated tax remittance. Verify a future payment reduces bank and tax payable without reducing profit, including reversal and closed-period checks. |
| Inventory | Fixed for new postings | Fractional sellouts, catalogue cost edits, partial transfers, transit losses and opening batch costs reconcile. A locked owner or inactive plan cannot activate the change. Competing prices give one success and one conflict. A matching retry is safe. |
| Bank reconciliation | Partial | A single card sale settles with a fee and duplicate matching is rejected. A deposit of 98 for card sales of 60 and 40 less a fee of 2 still needs allocation across entries under one bank reference. |
| Returns and refunds | Fixed | Automatic cash refunds require the same payment rights and owner PIN check as direct refunds. Restocking reverses original cost, while damage earns no stock credit. Product rankings include approved returns. |
| Period close | Open control decision | Existing unresolved drawer differences block closing. A day with cash activity and no count can still be closed. A late count requires reopening. Decide whether a missing count should warn or block. |
| Financial reports | Fixed | Ten units invoiced at 12, valued at 10 and sold together for 160 give 60 gross and 40 net. The profit report includes the variance and agrees with the books. Redeemed stock rewards enter expenses once, without a cash payment. |

## Evidence and accounting choices

The first ten new regression scenarios all failed before the fixes. All 18 scenarios in [accounting-cycle.test.ts](tests/accounting-cycle.test.ts) now pass. They include comparison against PostgreSQL decimal rounding for 5,000 deterministic splits. The checks independently sum journal lines, movements and remaining batches, compare per-location and consolidated reports, and check assets against liabilities plus equity.

One simulated shop day started with 100 cash. The shop paid a supplier 20, took 42 in cash, refunded 10.50, received 18.90 by card, settled 18.40 to bank after a 0.50 fee and corrected a cash expense from 7 to 5. Concurrent checkout retries and competing bank matches left one sale and one settlement. A stale drawer total was rejected. Closing at 106.50 prevented a further cash posting.

| Closing measure | Verified USD |
|---|---:|
| Cash / bank / stock | 106.50 / 18.40 / 10.00 |
| Total assets | 134.90 |
| Tax payable / equity | 2.40 / 132.50 |
| Net sales excluding tax / cost of sales | 48.00 / 10.00 |
| Gross profit / expenses including fee / net profit | 38.00 / 5.50 / 32.50 |

For catalogue costing, each stock movement uses the difference between rounded values before and after the movement. For example, moving from 10 to 8 units at 9.8765 reduces inventory by 19.76, from 98.77 to 79.01. Each supplier invoice is rounded per line. Catalogue price edits and approved changes to opening stock post a dated variance that affects that day's profit. Goods in transit stay on the source books until resolution. A transfer between locations uses offsetting clearing entries. If account 1210 is already taken, the app uses an available alternative code.

**Before rollout**, the responsible accountant should confirm the variance treatment, branch clearing and opening balances. The changes apply prospectively. Historical transactions, existing valuations and prepared report snapshots were left intact. Reconcile affected historical balances separately.

## Verification

The run covered 889 automated tests, including 456 integration tests, 61 other backend tests and 372 frontend tests. TypeScript checks, the backend build and the optimized frontend compilation passed. Chrome checks were separate from those totals. They exercised Arabic and English at widths of 320, 390, 768, 1024 and 1440 pixels, including a stale review, editing, confirmation, safe reload, saving settings afterward, and the purchase, journal and report views at mobile and desktop sizes.

In a separate production-build walkthrough, an owner sold 13 units for 152 after a discount, took 200 in cash and gave 48 in change. A cashier was blocked from selling more than the available stock, then recorded a 12 card sale. The cashier's daily total excluded the owner's sale. The [cash drawer closed at 152 with zero difference](../artifacts/qa/accounting-cycle/after/en-1440-cash-close.png). Both the stock report and the inventory account showed 430 left. Gross profit was 94. The approved change from 9.8765 to 5 for 100 opening units reduced inventory by 487.65. That produced a net loss of 393.65 in both the profit report and the books.

For reproduction use a migrated, disposable PostgreSQL database with TEST_DATABASE_URL ending in a database name with the _test suffix. Some integration tests temporarily disable database triggers. Never use a shared database. Run the following from backend-node.

```sh
npm run typecheck
npm run build
npm test
npm run test:integration
node_modules/.bin/vitest run tests/contact-input.test.ts tests/product-export.test.ts tests/product-roundtrip.test.ts
```

Run the frontend checks from frontend with `CI=true npm test -- --watchman=false --watch=false --runInBand`. The browser scripts require local Chrome. For `npm run test:browser:cost-settings`, serve the UI at 127.0.0.1 on port 3215 with the API configured on port 4315. For `npm run test:browser:fifo`, serve the UI on localhost port 3200 with the API configured on localhost port 4200. The script redirects test traffic to its own local Node instance. Full browser captures are stored locally in tmp/deep-qa.

The runs emitted a PostgreSQL client deprecation warning and the frontend build flagged outdated browser data and a deprecated Node file-system constant. The checks were local. Other browser engines, live settlement, the legacy backend and production data migration were outside this run.
