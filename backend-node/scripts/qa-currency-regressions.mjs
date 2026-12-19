// Run from backend-node with: node --import tsx scripts/qa-currency-regressions.mjs
// Synthetic fixtures, no database writes. Nonzero exit means release blockers remain.
import assert from 'node:assert/strict';
import { sliceCostAmount } from '../src/operations/fifo.ts';
import { ReportService } from '../src/reports/service.ts';

const layer = [{ quantity: '1.0000', unitCost: '1.2300', amount: '1.2300', acquiredAt: '2026-11-23T00:00:00.000Z', originId: 'qa-layer' }];
const actualCost = sliceCostAmount(layer, 0n, 10000n, 0);
const decimal = value => ({ toFixed: () => value });
const business = { id: 'synthetic-tenant', timezone: 'UTC', baseCurrency: 'USD' };
const ctx = { user: { id: 'synthetic-owner' }, session: {} };
const day = '2026-11-23';

// Keep the report service's authorization, aggregation and currency policy in
// the call path. Only the underlying database and session are synthetic.
function readReport(currencies, options = {}) {
  const headers = currencies.map(currency => ({
    currency, _count: 1,
    _sum: { total: decimal('10.0000'), tax: decimal('0.0000'), subtotal: decimal('10.0000'), discount: decimal('0.0000') },
  }));
  const tx = {
    membership: { findUnique: async () => ({ role: 'OWNER', business }) },
    manualSubscriptionPayment: { findFirst: async () => null },
    billingCheckout: { findUnique: async () => null },
    businessSubscription: { findUnique: async () => ({
      plan: { tier: 'PRO' }, status: 'TRIAL', trialStartedAt: new Date(0), trialEndsAt: new Date('9999-01-01'),
    }) },
    sale: { groupBy: async ({ by }) => { assert.deepEqual(by, ['currency']); return headers; } },
    adjustment: { findMany: async () => [] },
    transferEvent: { findMany: async () => [] },
    journalLine: { findMany: async () => [] },
    stockBalance: { count: async () => 0 },
    moneyEntry: { groupBy: async () => [] },
    purchaseDocument: { groupBy: async () => [] },
    $queryRaw: async ([query]) => {
      if (query.startsWith('SELECT (')) return [{ start: new Date(day), end: new Date('2026-11-24') }];
      assert.match(query, /WITH line_values/);
      return currencies.map(currency => ({ currency, cost: '4', largest: '4', negotiated: '0', excluded: '0' }));
    },
  };
  const reports = new ReportService({
    transaction: fn => fn(tx), assertSession: async () => ctx,
    requiresMfa: async () => false, policy: async () => ({ ownerPhoneRequired: false }),
  });
  return reports.read(ctx, business.id, { view: 'summary', from: day, to: day, page: 1, export: false, lowStock: false, ...options });
}

const single = await readReport(['AED']);
const mixed = await readReport(['USD', 'AED']);
const checks = [
  { name: 'Preserve original FIFO cost', expected: '1.2300', actual: actualCost, passed: actualCost === '1.2300' },
  { name: 'Keep a single currency visible', expected: 'AED 10.0000', actual: [single.currency, single.sales],
    passed: single.currency === 'AED' && single.sales === '10.0000' && single.estimatedProfit === '6.0000' },
  { name: 'Do not silently sum USD10 and AED10', expected: 'counts only', actual: mixed,
    passed: mixed.mixedCurrencies === true && mixed.saleCount === 2 && !('sales' in mixed) && !('estimatedProfit' in mixed) },
];
for (const view of ['summary', 'profit']) {
  await assert.rejects(readReport(['USD', 'AED'], { view, export: true }), { status: 422, code: 'REPORT_MIXED_CURRENCY' });
  checks.push({ name: 'Reject mixed-currency ' + view + ' export', passed: true });
}
console.log(JSON.stringify({ data: 'Synthetic in-memory only', checks }, null, 2));
process.exitCode = checks.some(c => !c.passed) ? 1 : 0;
