# ProfitLens accounting review · 14 December 2026

**Result** — 835 automated tests passed on the local workspace. The browser walkthrough used a production build against a real local Express server and a freshly migrated PostgreSQL test database. No production data, payment provider or external accountant was involved. The seven reviews were performed by AI agents. This is an engineering test report, not an independent financial certification.

## Reviews and fixes

| Review | Finding and result |
|---|---|
| 1 · Chart of accounts | Verified 29 primary Arabic names and codes plus two auxiliary accounts. Checkout now separates discounts into 4090 and credits gross product sales to 4010. Localized renames record old and new names in the audit trail. |
| 2 · Inventory and costing | Under catalogue costing, buying 10 units for 120 with catalogue cost 100 and selling all for 160 previously left 20 in inventory. The journal now records that 20 in the stock variance account. The regression confirms zero remaining value for those units and a 40 gain. FIFO still uses its allocated costs. |
| 3 · Cash and settlements | Mixed currencies block a combined drawer close. Opening card balances can settle separately from opening bank funds. Unmatched cancelled pairs no longer appear for matching. Pre-cutover expense reversals offset opening capital. |
| 4 · Reporting | Supplier credits and debts are separated by supplier. Negative stock is flagged rather than presented as a liability. Historical matching and reversal details respect the cutoff date. |
| 5 · Period controls | Same-day journals sort by posting time and then number. Ledger pagination uses the same order. The timezone lock covers journal entries and closed periods. |
| 6 · Interface QA | Corrected close-date limits, opening-stock guidance, refund fee guidance and double translation of report headers. Added Arabic and English component tests. |
| 7 · API QA | Added cross-business, owner role, source lookup, PIN and bank matching tests. Invalid ledger accounts are rejected. |

## Verification

| Checks | Passed |
|---|---:|
| Frontend, 36 suites | 333 |
| Backend integration including onboarding | 423 |
| Backend unit | 52 |
| Other backend suites covering catalogue, contact, imports and exports | 27 |
| Total | 835 |

Backend type checking, backend compilation, frontend production build, prerendering and diff whitespace checks passed. The original acceptance scenario still produces 270 net sales, 162 cost, 108 gross profit, 58 net profit, 338 inventory and 720 cash.

The live walkthrough renamed the same account independently in both languages and reloaded the page. Opening cash 1,000, bank 200 and cards 150 produced 1,350 opening capital. Settling 150 for 148 after a 2 fee produced 1,348 in assets and equity. Both languages displayed the correct trial balance column labels.

[Arabic chart](ar-chart.png) · [Card matching](ar-match.png) · [Arabic trial balance](ar-trial.png) · [English trial balance](en-trial.png) · [English balance sheet](en-balance.png)

## Remaining limits

- The stock review alert flags mixed stock currencies, negative balances and residual value with no units. It cannot infer historic exchange rates or reconcile every product after a catalogue cost change. Reconcile affected stock before relying on statements. This review did not migrate historical FIFO layers into currency-specific layers.
- Branch filters show attributed activity. Internal transfers do not produce matching branch-level inventory journals. Use the stock report to verify quantities by branch.
- Opening balances and pre-cutover supplier balances are aggregate inputs. Opening corrections still need review. Bank matching is manual, one statement item at a time.
- The expense picker retains standard category labels even when an owner changes the corresponding account name. The stable accounting mapping is preserved.
- Test runs emitted a PostgreSQL client deprecation warning and a stale Browserslist data warning. Neither caused a test or build failure.
- Changes have not been deployed. The stock variance and pre-cutover reversal treatments should be reviewed with the business's accountant before commercial use.
