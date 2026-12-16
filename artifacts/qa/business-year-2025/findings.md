# Findings before the consolidated fix

**16 December 2026.** The starting workspace included the five [retail corrections](../retail-2026-12-16/README.md). No additional application fixes were made during this discovery pass. All transactions were synthetic. Eleven AI specialists covered ten API review areas and a browser walkthrough.

| Specialist | Passing checks | Evidence |
|---|---:|---|
| Sales and tax | 4 of 4 | Quote repricing, original tax, concurrent retries and zero-value cash, card and transfer sales. |
| Supplier balances | 2 of 2 | Split deliveries under one invoice reference, independent credits, refunds and reversals under both stock methods. |
| Inventory and transfers | 2 of 3 | Three-decimal rounding, partial receipt and stock count passed. The second of two large losses failed after a cost change in transit. |
| Damaged goods | 4 of 4 | Fractional mixed lots, damaged and sellable returns in either order, competing write-offs and stale counts. |
| Customer returns | 2 of 2 | January sale refunded in February after price and tax changes. January stayed closed and unchanged. |
| Expenses | 2 of 2 | Month-end expenses, reversals, variance approval and settlement fees in Dubai and New York. |
| Treasury | 2 of 2 | Competing bank matches, card refund reversal, cash deposit, three-cent shortage and overage. |
| General ledger | 2 of 2 | Branch clearing, stock in transit, month-end lock and running balances on a second page. |
| Access | 4 of 4 | Two shops, two businesses, revoked rights and financial exports. |
| Checkout concurrency | 2 of 2 | Eight cashiers raced for five baskets. Shared submission keys and four concurrent drawer closes did not duplicate payments. |
| Arabic and English UI | 24 of 24 | Sales, purchases, stock, damage, returns and expenses at 390 and 1440 px. Rejected cash expense retained the draft after closing. |

## Confirmed defect

A warehouse sends 1.2 billion units valued at 50,000 each. While the entire shipment is in transit the catalogue price becomes 100,000. Two documented losses of 600 million units each should each record 60 trillion. The first succeeded. The second returned HTTP 422 with MONEY_OVERFLOW because the application checked the sum of the two losses against the limit for an individual posting. It left 60 trillion on the books in transit.

Acceptance requires the second loss to clear inventory, total loss of 120 trillion in both the ledger and report, and safe replay of each submission. An individual loss outside the supported limit must still fail with no partial posting.

## Other results

The 365-day simulation balanced for all 12 months and the year. All 380 frontend tests, 468 integration tests, 79 other backend tests, two cutover tests and 19 prior reviewer cases passed. Some cases overlap across these runs.

The first test harness compared 5.4 and 5.40 as strings. It now compares the amount numerically. Combining independent scenarios behind one test server also caused the request quota to carry between simulated dates. Each scenario now starts its own local server with the normal application limits.
