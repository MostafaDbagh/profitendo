# Service 12: Sales / POS

Implemented locally on 2026-11-11. Migration `202611110014_sales` is applied to
isolated test PostgreSQL only. No production deployment or legacy data migration.

See the [measured-sales QA sign-off](MEASURED_SALES_QA.md) for the December 2026
checkout, inventory, accounting, refund and browser verification.

## Selling the same item in grams and kilograms

Keep one stock unit per product. For a product stocked in KG, enter `0.25` to
sell 250 g, or configure a Gram pack with `baseQuantity: "0.001"` and enter
`250` for that pack. For a GRAM product, a Kilogram pack has a factor of
`1000`. A catalogue unit correction only changes the label. It does not
convert existing quantities or prices.

The POS shows the price per base unit with up to four decimals. The server
converts pack quantities to stock units and rounds each extended line to the
currency precision. Returns use the original line's base quantity.

## Workflow

1. Choose an assigned, active shop or warehouse.
2. Search products or scan an exact barcode. For grams, kilograms, litres and
   metres, enter a positive amount in the product's unit with up to four decimal
   places. Scanning again selects the entered amount for editing. The basket
   previews available stock after the sale, including any counted packs of the
   same product. Counted items still increment by one on each scan. Only checkout
   posts inventory changes. The receipt shows the measured unit or pack.
3. Review a server-priced draft. The catalogue supplies the base-unit price.
   The server checks price changes against the cashier policy and permissions.
   Manual discounts require the discount permission. The reason is optional.
   Drafts expire after 15 minutes and do not reserve stock. Reopening restores
   entered quantities and refreshes stock at the authorized shop. Local-only
   items use `POST /sales/availability` with the location and up to 100 product
   IDs. A failed refresh blocks review until a successful retry.
4. Record money already received: cash, card through an external terminal, or
   bank transfer. This module does not charge a processor. Noncash payment must
   equal the sale total and include a reference. Cash may exceed the total;
   change is calculated by the server. Only one full payment is supported.
5. Sale completion, payment record, stock deductions and audit entry commit
   together. Completed receipts can be viewed and printed on an authenticated
   route. Owners can correct a completed invoice's date as described below.
   Returns and cancellations use separate documents in Service 13.

Saving only the invoice date retains the payment method, amount, reference and
customer details under the new draft revision. Completed invoices keep their
checkout timezone when reprinted or reported. See the
[closing and migration notes](COMPLETION_SERVICES.md#december-24-close-and-reporting-controls).

Run `npm run test:browser:accounting-guards` against a disposable migrated
`TEST_DATABASE_URL` ending in `_test`. Set `PURCHASE_BUILD_DIR` to the frontend
build made with `REACT_APP_AUTH_API_URL=http://localhost:3000` and
`REACT_APP_B2B_PRIMARY=true`. This Chrome suite exercises count entry, cost
edits, draft and completed invoice dates, product movement links, payment
recovery and stale draft stock at mobile and desktop widths in English and Arabic.

## Authorization and consistency

- Live session, tenant membership, suspension, MFA, location assignment and
  role checks run inside each serializable transaction. Platform Super Admin
  has no customer-data bypass. Product lookup does not expose purchase costs.
- `sales.view` reads assigned-shop history. `sales.create` creates/completes own
  drafts. `sales.discount` applies fixed line discounts. `sales.manage` allows
  working on other staff drafts, alongside `sales.create`.
- Owner/operations manager/shop manager have all four permissions by default;
  cashiers have view/create and still require a shop assignment. Warehouse
  staff and viewers have no default sales access.
- Checkout rechecks entitlement, active products/shop, quote expiration, current
  catalogue selling prices, units, active pack factors, expected total and discount
  permission. For a changed unit or retired pack, remove the affected item and
  re-add it with the correct quantity before payment. Editing is revision protected.
- Creation and checkout use durable client UUIDs and payload hashes. Identical
  checkout replays return the completed receipt even after trial expiry, but
  still require live authorization. Other payloads or reused payment keys fail.
- Stock uses the shared append-only ledger and locked balances, preserving
  reserved stock and preventing concurrent overselling. A mixed pack/base cart
  cannot bypass the available quantity by splitting a product across lines.
- Integer arithmetic calculates exact base quantities and line gross amounts.
  Each gross line rounds half-up to the currency's minor precision, then line
  discounts are subtracted. Totals are summed from rounded lines. Discounts and
  payment inputs must already match currency precision. Numeric limits and
  conversions requiring more than four stock decimals are rejected.
- Database triggers protect completed receipts, their lines and payment records.
  Completed header changes require a recorded date correction at the next
  revision. Receipts snapshot business/shop, product/unit/pack, prices,
  customer text, cashier, currency precision and timezone. Internal cost
  snapshots are never returned from POS routes.
- Active sale drafts block shop archiving. Expired drafts cannot check out until
  refreshed, and an archived shop cannot refresh or complete a draft.

## API

All paths below are under `/api/businesses/:businessId/sales`, require an
authenticated session, and send no-store headers. Writes require CSRF/origin checks.

- `GET /` returns paginated history with optional status, location, `from` and
  `to` filters. Either date bound orders the whole selection by local invoice
  day ascending before pagination. Within a day and for unfiltered dates,
  the most recently created records come first.
- `GET /products`: paginated active product lookup scoped to `locationId`, with
  search or exact barcode. Includes selling price, packs and available stock.
- `GET /:id`: authorized draft or receipt, including allowed actions.
- `POST /`: create a priced draft with `clientKey`, `locationId`, optional customer
  name/notes and lines (`productId`, optional `packId`, quantity, discount/reason).
  The POS sends the expected base `unit` on creation and edits to detect stale
  baskets. Earlier clients can omit it. Edits then retain the saved unit for
  existing items, and checkout always compares the draft to the current product.
- `PATCH /:id`: revise/reprice a draft with its current revision and line content.
- `PATCH /:id/invoice-date` accepts `revision` and `invoiceDate` (local date
  and time to the minute, or an ISO timestamp with offset). For a completed
  receipt it also requires `confirm: true` and a `reason` of 3–500 characters.
  Only the owner with sales management access, an active subscription and an
  unlocked owner PIN if configured can correct a completed receipt. Both days
  must be open and on or after the first ledger day. The new day cannot be in
  the future or after an approved return. The original receipt timezone applies.
- `POST /:id/cancel`: cancel a draft with revision and explicit confirmation.
- `POST /:id/checkout`: client key, revision, expected total, explicit confirmation
  and payment `{method, received, reference}`.

## UI and verification

Business-v2 adds Sales/POS, history/status filtering, queued repeated scanner
input, searchable pickers, pack selection, quantity/discount controls, saved draft
review/edit/cancel, payment entry and receipts. Print view is
`/sales-v2/:businessId/:id/receipt`. It uses the existing light slate/white/emerald
components, fonts and Arabic/English direction; inputs include useful examples.

- 16 dedicated PostgreSQL/HTTP tests cover scopes, costs, CSRF, idempotency,
  ownership, pricing/rounding, packs, discounts, payment validation, price expiry,
  stock rollback, simultaneous last-unit sales, reservations, immutable records,
  entitlement/permission revocation, three-decimal currencies, final-audit rollback,
  archiving and payment-key reuse.
- Full prior integration suite plus POS: 136 tests; HTTP/provider suite: 20 tests.
- Typechecks include source, tests and browser scripts; both production builds.
- Real-API Chrome coverage exercises mixed packs, repeated scans, cashier limits,
  cash change, failed stock deduction and recovery, manually recorded card payment,
  print media, dialog focus restoration, and Arabic/English at widths
  320/390/768/1024/1440. Artifacts: `tmp/sales-design` at repository root.

## Original service boundaries (November 2026)

The following describes the initial delivery. Later services added returns,
cash reconciliation and configurable sales tax, as covered in the December review.

Online only; no offline synchronization, split/partial/credit payments, terminal
integration, cash drawer shifts, refunds, customer accounts or customer master
records. Service 15 will provide daily cash/reconciliation. No tax engine,
statutory fiscal/e-invoicing, serial/batch/expiry allocation or dedicated thermal
printer integration is included. Commercial rollout still depends on billing,
local compliance configuration, migration and pilot work tracked separately.

## Staff attribution (23 November 2026)

Sales record `actorRole` when the draft is created and `completedRole` when checkout
completes, alongside the existing immutable name snapshots. Both fields are nullable
for historical sales: historical roles are not inferred from current memberships.
List responses include both creator and checkout names/roles. The sales table and
receipt show the checkout operator for completed sales and creator for drafts or
cancelled sales. OWNER is presented as Admin/المدير; CASHIER as Cashier/الكاشير.
Unknown historical roles use the neutral Sold by/منفذ البيع label with the recorded name.

Migration `20261123090000_sale_staff_roles` is additive and must run before deploying
the updated API. Local isolated-database verification: 28 sales API tests, three
frontend attribution tests, TypeScript checks and AR/EN desktop/mobile component
screenshots in `tmp/sale-staff-review`. Tests cover different creator/checkout users,
profile/role changes, legacy records and tenant isolation. No production deployment.
