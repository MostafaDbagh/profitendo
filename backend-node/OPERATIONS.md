# Services 8–10: inventory, suppliers, purchasing and receiving

Implemented in the optional /business-v2 workspace. Existing operational pages
continue to use the legacy backend. These services introduced migration 012; deploy all subsequent migrations required by API readiness.
No customer data migration or production deployment is included.

## Data and authorization

Stock balances are keyed by business + location + product, never stored globally
on products. onHand and reserved are numeric(18,4); available = onHand - reserved.
Database checks enforce 0 <= reserved <= onHand. New products have no stock row
until their first movement. Reservations have no public write workflow yet;
sales/reservation workflows belong to later services.

Every posting uses the internal postStock function in the caller's serializable
transaction. It validates exact decimal quantities, locks the balance, checks
available stock and overflow, changes the balance and inserts a unique source-line
movement. No arbitrary stock-write HTTP endpoint is exposed. PostgreSQL rejects
UPDATE/DELETE of movement history. Source ID, line ID, reference, employee ID,
posting time, notes and signed quantity are retained. Internal negative posting is
tested with concurrent depletion; no sales/POS interface is being claimed here.

Location authorization is live inside every transaction, including replay. Owners
and permitted operations managers can access all locations; assigned staff see
only assigned locations. Super Admin has no customer-data bypass. Inventory reads
also work for accessible archived locations. Location archiving now rejects
nonzero stock/reservations or open purchase/receiving documents.

New permissions:
- inventory.view: owner, operations manager, warehouse staff, shop manager, viewer.
- `inventory.revalue` defaults to the owner. Staff need an explicit grant,
  catalogue editing and cost permissions, and access to all locations.
- suppliers.view: owner, operations manager, warehouse staff, shop manager.
- suppliers.manage: owner and operations manager.
- purchasing.view: owner, operations manager, warehouse staff, shop manager.
- purchasing.manage: owner and operations manager.
- receiving.create: owner, operations manager, warehouse staff, shop manager.
- receiving.confirm: owner and operations manager.

Owners can configure non-owner overrides. Catalogue cost permission controls
purchase costs and total values in all document responses and forms. Staff without
it cannot submit a cost. Direct receiving defaults to catalogue cost; linked
receiving defaults to the approved order's cost. Draft edits preserve existing
line costs when the caller cannot view/change them. General audit entries contain
status, identifiers and field names, not financial values.

## Receipt discounts and cost history

The optional discount entered before receipt is a fixed amount in the document currency. It
requires catalogue cost access. Allocate integer minor units against rounded
line totals by largest remainder, breaking ties by product ID. All discounted
lines store the original quote and net amount, including lines allocated zero
minor units. Reopening a draft starts from its original quotes. Settlement,
supplier returns, history, CSV and reports use the net amounts.

In FIFO, each new layer holds its exact net value. Without FIFO, the first
discounted receipt combines its net amount with the receiving location’s existing
stock value. Subsequent receipts there add their invoice costs to that balance.
Sales and transfers round cumulative withdrawals against the quantity and value
after the last stock addition. The last withdrawal takes the exact remainder.
Depletion or explicit catalogue revaluation ends this local valuation. Changing
the shared purchase cost requires `inventory.revalue`, catalogue edit, cost and
all-location access. The owner PIN applies when enabled. In catalogue costing,
any valuation change posts balanced inventory and variance lines for each
affected location. FIFO keeps its existing layers. A receipt never edits the catalogue price
or another location’s stock. Unaffected balances retain catalogue valuation.

For a completed invoice, the owner can record an additional supplier discount
in the invoice editor. Each new approval has scope `INVOICE` in the immutable
amendment history. Subtract those discounts once from the rounded line sum.
Earlier line adjustments remain part of the line totals. The discount reduces
the supplier balance and posts to supplier invoice discounts on the approval
date. It changes net profit while preserving unit costs, stock valuation,
cost of sales, gross profit and payment history. Future returns prorate the
remaining credit without changing stock costs. Receipts with pending or
completed supplier returns cannot receive another discount.

A new unpaid receipt must reference an active supplier in the same business.
Only explicit `CASH` permits a supplierless receipt. The server enforces this
on creation, draft edits, submission, approval and direct receipt. Reopen a
pending receipt to fill a missing supplier on the draft. An existing supplier
cannot be swapped through that endpoint. Historical completed credit receipts
without a supplier are marked for review until an owner links the supplier.
The existing invoice, payments and returns retain their recorded amounts.

Payment terms describe the original receipt. Blank historical terms remain
unknown. Unit edits correct labels without converting quantities. Existing
receipt lines and movements keep their original units. Review affected drafts
by removing and adding the product again before posting. Older opening-stock
previews without unit snapshots need a fresh preview.

Apply migrations 202612200001_receipt_discount, 202612200002_local_stock_cost
and 202612210001_stock_cost_basis before the updated API. The second snapshots
the current unit for pre-migration movements without updating the append-only
ledger. Existing local valuations start their cumulative calculation with the
remaining quantity and value at upgrade.

## Supplier records

Tenant-unique immutable code; name, contact person, phone, email, address, notes,
active state and revision. Deactivation preserves history and blocks submitting
or confirming documents until reactivated. Historical supplier/location/product
names are snapshotted on documents. Supplier history links to scoped purchase
documents; returns will join this history when Service 13 is implemented.

## Purchase and receipt documents

Documents contain generated unique reference, supplier/location/currency
snapshots, actual document date, supplier reference, notes, preparer and confirmer.
Lines snapshot product ID/SKU/name/unit/barcodes, pack factor/name when used,
entered quantity, base quantity and cost per BASE unit. Amounts are calculated
with integer arithmetic at up to eight decimals; UI trims redundant trailing
zeros without rounding. Costs do not overwrite catalogue prices.

Creation requires a client UUID. Identical retries return the original document;
a different payload with the same key returns IDEMPOTENCY_CONFLICT. Draft edits
and transitions require a revision. Product/location/supplier/entitlement and
purchase-order remaining quantities are rechecked before posting.

Orders: DRAFT -> OPEN -> PARTIAL -> RECEIVED. DRAFT, OPEN and PARTIAL orders can
be cancelled to close remaining work, but outstanding draft/pending receipts
must be cancelled first. Cancellation never reverses previously received stock.

Receipts: DRAFT -> PENDING -> COMPLETED; PENDING may return to DRAFT.
The review screen also supports DRAFT -> COMPLETED with `action: receive`,
requiring both receiving.create and receiving.confirm. This is one atomic
transition using the same posting checks, ledger, order updates and audit trail.
Users without confirmation permission still submit with `action: submit` and
wait for an authorized approver. An approver without preparation permission may
confirm a PENDING receipt but cannot use direct receiving.
DRAFT/PENDING may be cancelled. Neither saving nor submitting increases stock.
Completed receipts cannot be edited/cancelled. Corrections will use linked
reversals/returns in later services, not edits to stock history.

Confirmation atomically:
1. Reauthorizes the current user and location.
2. Checks supplier/product activity, entitlement and remaining ordered quantity.
3. Posts each line to the stock ledger/balance.
4. Updates partial/full order progress, if linked.
5. Marks the receipt complete with employee/time and appends an audit entry.

Retries/concurrent confirmations return the durable completed document without
reposting. Completed replay still requires live permission/location access but
works after trial expiry. Multiple concurrent deliveries cannot over-receive an
order. Any later failure rolls back stock, movements, order progress and status.
Posting uses server time. Product movements use the document date. Both
direct receipt and approval of a pending receipt reject a document date
inside a locked period with `PERIOD_CLOSED` before updating stock, payments
or orders. Reopen a pending draft to correct a mistaken delivery date.
If the original date is correct, the owner can review the period lock.

## HTTP routes

All paths below start /api/businesses/:businessId/operations.
Session/MFA, origin, CSRF on writes, no-store and strict schema checks apply.

- GET /suppliers?page=&search=&state=active|inactive|all
- POST /suppliers
- PATCH /suppliers/:id (revision required)
- GET /inventory?locationId=&view=balances|movements&page=&search=
- GET /purchases?kind=ORDER|RECEIPT&page=&supplierId=&locationId=&status=
- GET /purchases/:id
- POST /purchases
- PATCH /purchases/:id (draft lines/date/notes/reference, revision required)
- POST /purchases/:id/status {revision,action,confirm:true}
  action: submit, reopen, confirm, cancel.

Documents contain 1–100 unique products; quantities must be positive decimal
strings with at most four fractional digits. Zero/fractional-overprecision,
overflow, duplicate products and foreign-tenant references are rejected. A single
receipt can link to one order with matching supplier and location. Receipt lines
may omit ordered products for a partial delivery. Over-delivery is rejected.

## UI and verification

Bilingual supplier CRUD/history, location stock/movement views, paginated/searchable
pickers, purchase orders, direct/linked receipt drafts and review/confirmation.
Keyboard-style barcode scanners and manual entry are supported. Single-scan mode
focuses quantity; repeated-scan mode queues requests and increases an existing
line by one base unit, then restores scanner focus. Product name/SKU/barcode
search provides a fallback. UI quantities and costs use base units explicitly;
API callers may supply an existing packId. Quantities total separately by unit.
Record pickers paginate rather than silently restricting to the first 25 records.

Regression tests use an isolated _test PostgreSQL database. Test cleanup disables
the stock-history trigger only inside a table-locking cleanup transaction, deletes
only that test's tenant fixtures and restores the trigger; application code has
no such escape hatch. Fault-injection triggers are removed in finally blocks.

Tests cover concurrent confirmation, over-receiving, negative-stock prevention,
transaction rollback after ledger writes, tenant/location/role/cost boundaries,
client-key conflicts, revision conflicts, snapshot retention, lifecycle and archive
guards. Real browser tests cover supplier creation, both scan modes, draft/pending
no-stock behavior, receipt posting, partial orders, staff cost privacy, and AR/EN
responsive layouts. Physical HID hardware still needs pilot verification.

## Remaining scope

Transfers are now implemented in Service 11 (see TRANSFERS.md). Services 12–17 provide POS, returns/reversals, counts/damage, payments,
reports and migration/pilot. This batch does not implement payments, tax handling,
valuation reports, serial/batch/expiry tracking, offline posting or supplier return
documents. Service 7 images, managed categories/units and pack UI remain separately
pending. Billing lifecycle and commercial rollout gates remain unchanged.

### Configurable sales tax

Business Settings exposes `salesTaxRate` (0–100%, up to four decimal places).
Only members with `business.edit` can update it through the revision-checked,
audited business PATCH endpoint. Zero disables tax and is the migration default
for existing businesses and historical documents.

Prices are tax-exclusive. Sales calculate tax after each line's discount, round
half-up at the sale currency's precision, and snapshot the rate and line/document
tax amounts. New and repriced drafts use the current setting; an existing quote
keeps its rate until repriced, and completed receipts never change. Checkout and
payments use the tax-inclusive total. Customer returns allocate original tax
cumulatively across refunds; estimated profit excludes collected tax and adds
back returned tax. This setting is for business sales, not platform subscriptions.

Deploy the new Prisma migration before running the updated API. Integration
coverage is in `sales.test.ts`, `completion.test.ts`, and `tax.test.ts`.

### Completed purchase corrections

1. Owners can correct the supplier document date, supplier reference and notes.
   Review the differences before confirming and enter a reason. Keep the original
   completion time, movement snapshots, settlement, journal day and lines unchanged.
   Reject closed original, posting and target periods. Each accepted revision
   adds an owner-only before/after record in the same transaction. The authorized
   business data reset also clears this history.
2. An owner can link an unassigned completed receipt once. Select or create an
   active supplier in the same business. The supplier invoice reference is free
   text and never identifies a supplier. Send the selected UUID as the optional
   top-level supplierId on the amendment or discount request. The server checks
   the linked order, resolves the name and records the link in the revision.
   The supplier code identifies the selection on review and in new amendment
   history. A credit receipt or a legacy receipt without payment terms requires
   a supplier for both detail corrections and standalone discounts. Linking puts
   the receipt in supplier history without reposting it.
3. Financial and stock corrections need a separate posting workflow. Before enabling
   them, reconcile affected payments, returns, transfers, order progress, FIFO or
   pooled costs and sales against the proposed correction. Never reopen a completed
   receipt as a draft or replay its original stock posting.

Cash receipts can still settle in full without a supplier. A payment, refund,
reversal, supplier return or later discount that would leave a nonzero balance
on an unlinked receipt fails with `SUPPLIER_BALANCE_REQUIRED`. The owner can
attach a supplier in Correct invoice and retry, or submit the link with the
discount. The original period locks still apply. Existing unassigned balances
are flagged for review. Supplier names in free text are never used for matching.

For non-FIFO inventory, a product PATCH with only `revision` and
`purchasePrice` explicitly requests revaluation. It requires all-location
revaluation access and the existing owner PIN and plan checks even if the
catalogue price is unchanged. This matters after a discounted receipt.
A product form save with other fields and an unchanged price preserves the
carrying cost. A nonzero change posts inventory against variance by location.

Run the amendment contract with `npm test`. For the browser regression, build
the frontend locally with `REACT_APP_AUTH_API_URL=http://localhost:3000 npm run build`.
From backend-node run `npm run test:browser:amendments` with Chrome installed,
port 3000 available and TEST_DATABASE_URL pointing at a migrated, disposable
local database ending in _test. The test creates authenticated owner and manager
sessions and blocks external requests. Restore the normal frontend build before
publishing any artifacts.
