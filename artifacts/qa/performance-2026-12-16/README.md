# Retail performance audit · 16 December 2026

The largest delays came from repeatedly reading the same purchase lines, materializing thousands of sales in Node.js and issuing database calls per basket line. Checkout and import transactions also spent longer holding locks than necessary.

These are local measurements using synthetic businesses, PostgreSQL 16 and Node.js 24. Each comparison used the same workload with and without the corresponding change. Browser runs added 120 ms to each API GET. The results cannot establish production response times or rule out contention under heavier workloads.

## Business reports

The authenticated HTTP benchmark covered 30 days with 4,000 completed sales and 1,500 receipts, each containing four lines. Each endpoint had one warmup and four measured requests. The simultaneous case had two rounds of four requests. Times are medians in milliseconds.

| Request | Before | After |
| --- | ---: | ---: |
| Purchase history with invoice totals | 680 | 22 |
| Today's summary | 22 | 9 |
| Monthly summary | 303 | 21 |
| Monthly profit | 200 | 17 |
| Branch and product results | 404 | 32 |
| Monthly summary, four simultaneous requests | 745 | 70 |
| Sales list | 9 | 9 |

The slowest of the eight concurrent requests fell from 1,171 to 147 ms. For the single monthly summary, the largest delay beyond a 10 ms timer interval fell from 150 to 2 ms. The timer measures how long other JavaScript work had to wait. [HTTP measurements](http.csv)

PostgreSQL now sums document headers separately from lines and rounds costs per line. A query plan for a newly populated business showed a scan of every sale line in that business for each invoice. The corrected lookup uses the business and document together. Authentication also runs once within a report request. Authorization and session validity are rechecked in the transaction.

The previous summary rejected more than 10,000 sales. During development a larger test also caught a five-second SQL timeout. The final comparison returned the 10,001-sale summary in 48 ms with 400,040 in sales, 100,010 in cost and 300,030 in profit. The itemized export still rejected 10,001 rows. The five-second statement timeout, request limits and existing safeguards on large adjustments, transfer losses and journal details remain in place.

## Checkout, receiving and imports

Times are median elapsed milliseconds across three runs. For simultaneous operations each sample runs until the last request finishes. Standard checkout used catalogue costs. The last row isolates the additional change for businesses that use the oldest stock first.

| Operation | Before | After |
| --- | ---: | ---: |
| Save a 100-line sale | 48 | 25 |
| Pay for one line | 8 | 8 |
| Pay for 30 lines | 46 | 17 |
| Pay for 100 lines | 115 | 31 |
| Eight cashiers, different products | 610 | 253 |
| Eight cashiers, same product | 1,254 | 237 |
| Eight simultaneous receipt drafts | 879 | 225 |
| Eight simultaneous receipt confirmations | 896 | 138 |
| 100 lines using oldest stock first, before and after batching stock layers | 50 | 38 |

The 100-line checkout used 65 database calls instead of 1,159. Batching the oldest stock layers separately reduced that path from 265 calls to 67. Tests cover selling packs and singles together, consuming 513 layers, partial returns, retrying the same sale and respecting reservations. [Checkout and receiving measurements](checkout.csv)

One of 144 competing writes exhausted the retry budget before the change. All 144 completed after it. A product lookup started 25 ms into the owner's large checkout went from 89 to 9 ms for that user. Another business's lookup took 7 ms in both cases. Writes still use serializable transactions, with retries spread over a wider range of times.

A repeated integration run also exposed an intermittent 503 during a 500-product import. The import now checks available units and categories in one query and writes batches using the business's unique product and barcode constraints. A conflict rolls back every product, barcode and audit entry. Five businesses each confirmed a 500-product file at once in three rounds. All 15 imports completed in both controlled runs. Median confirmation time fell from 988 to 183 ms and the slowest fell from 1,526 to 555 ms. The test checked per-business product, barcode and audit counts. [Import measurements](imports.csv)

## Stock and search

Two runs per version, in alternating order, each included seven warm service calls per search. The test used 20,000 products, 20,000 movements and 80,000 stock layers. Medians in milliseconds are rounded to one decimal place.

| Search | Before | After |
| --- | ---: | ---: |
| Exact barcode | 5.2 | 1.2 |
| Catalogue, one match | 14.9 | 6.7 |
| Inventory, one match | 26.1 | 13.9 |
| Stock movements, one match | 45.0 | 13.5 |
| Stock movements with oldest-stock costing, one match | 68.0 | 36.6 |
| Catalogue, all products match | 5.6 | 5.8 |

Broad searches showed little benefit and occasionally took slightly longer. A separate comparison verified equivalent matches across 76 cases, including ambiguous codes and business isolation. The low-stock report previously refused both the first page and the export when the catalogue exceeded 10,000 products. Filtering before pagination returned 25 of 999 matches in 10 ms and exported exactly 999 in 33 ms.

## Browser experience

Four Chrome runs per screen covered Arabic and English at 390 and 1,440 pixels. The dashboard now makes seven requests instead of ten and loads 389,770 fewer uncompressed JavaScript bytes before charts are opened. The workspace loads the session and list of businesses in parallel. Setup progress uses one owner-only request. Editors skip hidden lists.

| First visible result | Before, ms | After, ms |
| --- | ---: | ---: |
| Dashboard figures | 874 | 618 |
| Sales row | 591 | 424 |
| Purchase row | 590 | 433 |
| Inventory row | 745 | 571 |

The browser checks included 40 recovery cases across five widths and two languages, expired sessions, chart expansion and shop switching. [Before screenshots](before) · [After screenshots](after)

## Verification and repeat runs

All 974 tests passed across the final suites. This count includes 79 backend unit tests, 481 integration tests, 28 retail tests, 2 HTTP benchmarks, 382 frontend tests and 2 cutover tests. The integration suite passed again on another isolated database. Both annual simulations matched all 12 months and the annual totals. A separate repeat of the 10,001-sale summary took 57 ms. Type checking and both production builds passed.

Run `npm run test:latency` in `backend-node` with `TEST_DATABASE_URL` pointing to a migrated, isolated PostgreSQL database whose name ends in `_test`. The benchmark builds synthetic report inputs and verifies the totals, response codes and export limit. It logs timing data without imposing machine-specific speed thresholds.

The separate `npm run test:retail -- --reporter=verbose` suite posts real test transactions through the application. The [independent annual check](../business-year-2025/verify_year.py) compares the resulting log with its own calculation and the [monthly figures](../business-year-2025/monthly.csv). The year includes 1,825 paid sales, 53 receipts, 600 money entries, 209 inventory adjustments and 2,810 balanced journal entries.

The PostgreSQL client emitted a deprecation warning about overlapping queries through Prisma's adapter during integration runs. Review compatibility before upgrading to pg 9. No live customer data or production deployment was involved.

The consolidated source package also contains the earlier accounting and short purchase reference changes. Apply pending Prisma migrations before starting this version of the API. The performance changes add no migrations.
