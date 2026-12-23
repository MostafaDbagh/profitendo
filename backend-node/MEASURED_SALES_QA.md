# Measured sales QA sign-off

**PASS for local measured sales · 23 December 2026**

The tested version includes the working-tree fixes on top of `20d8388`. Testing used the React production build, the Node API, PostgreSQL 16 and headless Chrome with synthetic businesses. Three AI reviewers examined accounting, inventory controls and POS invoices. This sign-off covers software behavior under the existing pricing rules. It excludes professional accounting certification, tax compliance, production data, live payments, physical scales and receipt printers.

## What the cashier can sell

One product has one base stock unit. To sell a KG product in grams, enter 0.25 kg for 250 g or select a previously configured Gram pack with a factor of 0.001. For a GRAM product, the Kilogram pack factor is 1,000. The tests created packs through the catalogue API. Editing a catalogue unit only changes the label and leaves quantities and prices unchanged.

**Rounding matters.** The app rounds each extended line half-up to the currency precision. At $12.50/kg, 250 g and 0.25 kg on separate lines total $6.26, while one 0.50 kg line totals $6.25. Both deduct 0.50 kg. A 1 g line at $0.004/g rounds to $0.00 and still reduces stock. Returning it restores the quantity without a cash refund. No minimum charge or minimum sale quantity was introduced.

## Checkout evidence

Both languages completed all three sales through the POS. The receipt, payment, stock and accounting reports reconciled after each checkout.

| Payment recorded | Basket | Amount | Result |
|---|---|---:|---|
| Cash | 250 g of tea at $0.0125/g and 1.25 kg of rice at $12.50/kg | $18.76 | $20 tendered, $1.24 change, $12 cost, $6.76 gross profit. Stock fell from 2,000 to 1,750 g and from 2 to 0.75 kg. |
| Card | The same rice product sold as 250 g and 0.25 kg | $6.26 | Two $3.13 lines left 0.25 kg. |
| Bank transfer | 1.5 L of oil and 0.7501 m of cloth | $6.75 | Stock fell from 3 to 1.5 L and from 4.75 to 3.9999 m. |

Before the fixes, Chrome showed $0.0125/g as $0.01/g and the API accepted payment on drafts after a unit change or pack retirement. The catalogue, search results and basket now preserve the rate. Measured packs identify the base price unit. The API rejects a stale draft before stock, payment or journal posting. A reviewed replacement succeeds and completed receipts retain the original unit on retry.

## Accounting and inventory checks

- **Equivalent sales.** Starting from 2 kg worth $16, selling 250 g or 0.25 kg at $12/kg gave $3 gross, $0.30 discount, $2.70 net sales, $0.14 tax at a synthetic 5% rate, $2 cost and $0.70 gross profit. A $5 cash tender returned $2.16 change. The same amounts passed for 0.25 L and 0.25 m.
- **Posting.** The sale debited cash $2.84, discounts $0.30 and cost of sales $2. It credited sales $3, tax $0.14 and inventory $2. Both sides totaled $5.14. SQL checks compared movements with balances, remaining FIFO quantities with stock and journal entries with their signed lines. Shop, warehouse and consolidated reports agreed with the books.
- **Returns.** Restocking 100 g and 150 g refunded $1.14 and $1.70. Inventory returned to $16 with zero net sales, tax, cash, cost and gross profit. The tests also fully reversed mixed-unit sales in both directions. A damaged 250 g return refunded $3 without restoring inventory and retained a $2 loss.
- **FIFO and settlement.** Two 1 kg receipts cost $8 and $10. Selling 1.25 kg used $10.50 of cost. A $15 card payment settled to $14.75 in the bank with a $0.25 fee. Selling the remaining 750 g by transfer left zero stock and zero inventory value. Net profit was $5.75.
- **Concurrency and controls.** Two cashiers competed for the same 250 g, one using 0.25 kg. Only one payment and deduction posted. The 100 g reservation remained intact. Duplicate submissions, over-returns, stale drafts, invalid or unrepresentable quantities, underpayment, cancellation and unauthorized access were checked. USD, KWD and SYP drawer totals reconciled.

## Verification

The final runs passed **1,184 automated tests**. The count includes the 18 measured-sales database cases once. It excludes earlier attempts, independent arithmetic checks and an additional passing owner and cashier browser walkthrough.

| Suite | Passed |
|---|---:|
| Backend unit and contract tests | 115 |
| PostgreSQL integration and onboarding | 543 |
| Retail scenarios, simulated year and measured sales | 46 |
| Frontend | 478 |
| Measured sales in Chrome | 2 |

TypeScript, backend compilation, the optimized frontend build and the Git whitespace check passed. The year simulation covered 1,825 sales and 365 drawer closes across the wider retail app. A temporary disk-space shortage interrupted an integration run and the additional browser walkthrough. Both passed on separate reruns once space recovered.

The [18 database cases](tests/measured-sales.test.ts) run with the existing single-worker retail suite. An initial parallel integration run exhausted transaction retries while resetting test data after a litre test. Running the retail fixture in its usual single-worker suite isolates cleanup while keeping concurrent checkout requests inside the tests.

The [two Chrome cases](scripts/measured-sales.browser.test.ts) checked English and Arabic, localized quantity entry, repeated scanning, stock previews, rejected checkout, printable receipts and layout at 320, 390, 768, 1024 and 1440 pixels. Screenshots and logs are local to `tmp/weight-qa/` and excluded from Git. The initial and final captures are under `before/` and `final/`.

Local evidence includes [Arabic mobile checkout](../tmp/weight-qa/final/ar-390-paid.png), [mixed weights on desktop](../tmp/weight-qa/final/en-1440-mixed.png), [the print layout](../tmp/weight-qa/final/en-print.png), [database results](../tmp/weight-qa/final-api.log) and [browser results](../tmp/weight-qa/all-units-browser.log).

To reproduce, use Node 22, Chrome and a dedicated migrated PostgreSQL database with `TEST_DATABASE_URL` ending in `_test`. The browser harness binds loopback ports 3000 and 4300. Run from the repository root.

```sh
(cd frontend && REACT_APP_AUTH_API_URL=http://localhost:4300 REACT_APP_B2B_PRIMARY=true npm run build)
(cd backend-node && npm run test:retail)
(cd backend-node && MEASURED_SCREENSHOTS=../tmp/weight-qa/final npm run test:browser:measured-sales)
```
