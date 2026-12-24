import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { setupRetail, db, day, businessId, shop, supplierId, ok, advanceTo } from './retail-fixture.js';

setupRetail({ start: '2025-01-01T09:00:00Z', trialDays: 370, booksOffset: 0 });

// Independent USD oracle. All amounts are exact integer cents, never values copied
// from a quote, journal or report. One entry in the queue represents one unit.
function usd(cents: number) {
  if (!Number.isSafeInteger(cents)) throw Error('Expected integer cents');
  const absolute = Math.abs(cents);
  return (cents < 0 ? '-' : '') + Math.floor(absolute / 100) + '.' + String(absolute % 100).padStart(2, '0');
}
const fixed4 = (n: number) => usd(n) + '00';
const sum = (items: number[]) => items.reduce((total, value) => total + value, 0);
const blank = () => ({
  sold: 0,
  refunded: 0,
  net: 0,
  tax: 0,
  cost: 0,
  damage: 0,
  expenses: 0,
  purchases: 0,
  salesCount: 0,
});
type Period = ReturnType<typeof blank>;
const profit = (p: Period) => p.net - p.cost - p.damage - p.expenses;

it('reconciles every drawer, month and the complete 2025 retail year', async () => {
  await db.business.update({
    where: { id: businessId },
    data: { salesTaxRate: '5', timezone: 'UTC', countryCode: 'US' },
  });
  const year = blank();
  let month = blank();
  let start = day(),
    cash = 100000,
    bank = 500000,
    owed = 0,
    taxDue = 0;
  const tea: number[] = [];
  let tins = 0;
  const tinCost = 175;
  const ledger = (key: keyof Period, n: number) => {
    month[key] += n;
    year[key] += n;
  };
  const createProduct = async (sku: string, cost: number, price: number) =>
    (
      await ok('/products', {
        sku,
        name: sku,
        unit: 'PIECE',
        purchasePrice: usd(cost),
        sellingPrice: usd(price),
      })
    ).id as string;
  const snapshot = await ok('/operations/fifo-review');
  await ok('/operations/fifo-activate', { snapshot: snapshot.snapshot, confirmed: true, lines: [] });
  await ok('/books', {
    action: 'open',
    currency: 'USD',
    cash: usd(cash),
    bank: usd(bank),
    card: '0',
    inventory: '0',
    supplier: '0',
    refund: '0',
    tax: '0',
    confirm: true,
  });
  const teaId = await createProduct('TEA', 215, 525);
  const tinId = await createProduct('TIN', tinCost, 399);
  // Independent unit counts from the trading calendar. Every week starts with
  // a delivery and one supplier return. Only one of the two customer returns
  // each week goes back into sellable stock.
  async function checkCard(id: string, from: string, to: string, onHand: number) {
    const index = (d: string) => (Date.parse(d) - Date.parse('2025-01-01')) / 86400000;
    const teaItem = id === teaId;
    let opening = 0, inbound = 0, outbound = 0, sales = 0, receipts = 0;
    for (let i = 0; i <= index(to); i++) {
      const delivery = i % 7 === 0;
      const sold = teaItem ? 3 : 2;
      const incoming = (delivery ? (teaItem ? 22 : 17) : 0) + Number(!teaItem && i % 7 === 2);
      const outgoing = sold + Number(!teaItem && (delivery || i % 7 === 3));
      if (i < index(from)) opening += incoming - outgoing;
      else {
        inbound += incoming;
        outbound += outgoing;
        sales += sold;
        receipts += Number(delivery);
      }
    }
    const url = `/products/${id}/movements?locationId=${shop}&date_from=${from}&date_to=${to}`;
    const card = await ok(url);
    expect(card, from + ' ' + card.product.sku).toMatchObject({
      opening_balance: opening.toFixed(4), total_in: inbound.toFixed(4), total_out: outbound.toFixed(4),
      closing_balance: onHand.toFixed(4), onHand: onHand.toFixed(4), reconciliation: { matches: true },
      sales: [{ documents: sales, quantity: sales.toFixed(4) }], purchases: [{ documents: receipts }],
    });
    expect(opening + inbound - outbound).toBe(onHand);
    // Cross month-end page boundaries without re-reading the full year.
    if (from.slice(0, 7) !== to.slice(0, 7)) return;
    let running = opening;
    const ids = new Set<string>();
    for (let page = 1; page <= Math.ceil(card.total / card.pageSize); ++page) {
      const data = page === 1 ? card : await ok(url + '&page=' + page);
      for (const line of data.items) {
        running += Number(line.quantity_delta);
        expect(line.running_balance, line.reference).toBe(running.toFixed(4));
        ids.add(line.id);
      }
    }
    expect(ids.size).toBe(card.total);
    expect(running).toBe(onHand);
  }
  const pay = (kind: string, amount: number, extra = {}) =>
    ok('/workflows/payments', {
      clientKey: randomUUID(),
      kind,
      amount: usd(amount),
      method: 'CASH',
      locationId: shop,
      reason: 'Annual shop operations',
      confirm: true,
      ...extra,
    });
  async function adjust(kind: string, productId: string, extra = {}, sourceId?: string) {
    const draft = await ok('/workflows/adjustments', {
      kind,
      sourceId,
      locationId: shop,
      clientKey: randomUUID(),
      reason: 'Annual shop adjustment',
      lines: [{ productId, quantity: '1', ...extra }],
    });
    return ok('/workflows/adjustments/' + draft.id + '/status', { action: 'confirm', revision: 0, confirm: true });
  }
  async function compare(from: string, to: string, period: Period) {
    const range = 'from=' + from + '&to=' + to;
    const books = await ok('/books?' + range);
    const report = await ok('/workflows/reports?view=summary&' + range);
    const stock = await ok('/workflows/reports?view=stock&' + range);
    const value = sum(tea) + tins * tinCost;
    const netProfit = profit(period);
    const checks = {
      sales: period.net,
      cost: period.cost,
      gross: period.net - period.cost,
      expenses: period.expenses,
      adjustments: period.damage,
      profit: netProfit,
      assets: cash + bank + value,
      liabilities: owed + taxDue,
      equity: 600000 + profit(year),
    };
    for (const [field, expected] of Object.entries(checks)) {
      expect.soft(books.metrics[field], to + ' books ' + field).toBe(fixed4(expected));
    }
    expect.soft(books.metrics.debit, to).toEqual(books.metrics.credit);
    expect.soft(report, to + ' summary').toMatchObject({
      saleCount: period.salesCount,
      sales: fixed4(period.sold),
      customerReturns: fixed4(period.refunded),
      netTax: fixed4(period.tax),
      netSalesExTax: fixed4(period.net),
      estimatedCost: fixed4(period.cost),
      damageCost: fixed4(period.damage),
      expenses: fixed4(period.expenses),
      estimatedProfit: fixed4(netProfit),
      purchases: fixed4(period.purchases),
    });
    for (const [purpose, expected] of Object.entries({
      cash,
      bank,
      card: 0,
      inventory: value,
      supplier: -owed,
      tax: -taxDue,
      refund: 0,
    })) {
      const row = books.trial.find((x: { purpose: string }) => x.purpose === purpose);
      expect.soft(row?.balance ?? '0.0000', to + ' ' + purpose).toBe(fixed4(expected));
    }
    for (const [sku, quantity, cost] of [
      ['TEA', tea.length, sum(tea)],
      ['TIN', tins, tins * tinCost],
    ] as const) {
      const row = stock.items.find((x: { sku: string }) => x.sku === sku);
      expect.soft(row, to + ' ' + sku).toMatchObject({ onHand: quantity + '.0000', estimatedValue: fixed4(cost) });
      await checkCard(sku === 'TEA' ? teaId : tinId, from, to, quantity);
    }
    // Log only synthetic aggregates so the two runs can be compared directly.
    console.log(
      'YEAR-CHECK',
      JSON.stringify({ from, to, ...period, netProfit, cash, bank, owed, taxDue, value, units: tea.length + tins }),
    );
  }
  // Each week receives mixed-cost tea and a fixed-cost item. Leave part of
  // the bill outstanding until the next receipt to test month-end payables.
  let outstandingId = '';
  for (let i = 0; i < 365; i++) {
    const opening = cash;
    if (i % 7 === 0) {
      if (owed) {
        await pay('SUPPLIER_PAYMENT', owed, {
          sourceId: outstandingId,
          method: 'TRANSFER',
          reference: 'Final-' + day(),
        });
        bank -= owed;
        owed = 0;
      }
      const teaCost = 215 + (i % 13) * 5;
      const draft = await ok('/operations/purchases', {
        kind: 'RECEIPT',
        clientKey: randomUUID(),
        supplierId,
        locationId: shop,
        documentDate: day(),
        supplierReference: 'Weekly-' + day(),
        lines: [
          { productId: teaId, quantity: '22', unitCost: usd(teaCost) },
          { productId: tinId, quantity: '17', unitCost: usd(tinCost) },
        ],
      });
      const doc = await ok('/operations/purchases/' + draft.id + '/status', {
        revision: 0,
        action: 'receive',
        confirm: true,
      });
      const bill = 22 * teaCost + 17 * tinCost;
      expect(doc.invoiceTotal).toEqual(fixed4(bill));
      tea.push(...Array<number>(22).fill(teaCost));
      tins += 17;
      ledger('purchases', bill);
      const src = doc.lines.find((l: { productId: string }) => l.productId === tinId);
      await adjust('SUPPLIER_RETURN', tinId, { sourceLineId: src.id }, doc.id);
      tins--;
      await pay('SUPPLIER_PAYMENT', 4000, { sourceId: doc.id, method: 'TRANSFER', reference: 'Deposit-' + day() });
      bank -= 4000;
      owed = bill - tinCost - 4000;
      outstandingId = doc.id;
      expect((await ok('/workflows/balances/' + doc.id + '?kind=SUPPLIER')).outstanding).toBe(fixed4(owed));
    }
    for (let j = 0; j < 5; j++) {
      const isTea = j < 3;
      const card = j === 0 && i % 3 === 0;
      const unitPrice = isTea ? 525 : 399;
      const discount = j === 1 ? (i % 5) * 11 : 0;
      const net = unitPrice - discount;
      const tax = Math.floor((net * 5 + 50) / 100);
      const gross = net + tax;
      const cost = isTea ? tea.shift()! : tinCost;
      if (!isTea) tins--;
      const sale = await ok('/sales', {
        clientKey: randomUUID(),
        locationId: shop,
        lines: [{ productId: isTea ? teaId : tinId, quantity: '1', discount: usd(discount) }],
      });
      const checkout = {
        clientKey: randomUUID(),
        revision: 0,
        confirm: true,
        expectedTotal: usd(gross),
        payment: card
          ? { method: 'CARD', received: usd(gross), reference: 'Card-' + day() }
          : { method: 'CASH', received: '10' },
      };
      const paid = await ok('/sales/' + sale.id + '/checkout', checkout);
      expect(Number(paid.payment.amount)).toBe(gross / 100);
      if (j === 1 && i % 31 === 0) expect((await ok('/sales/' + sale.id + '/checkout', checkout)).id).toBe(sale.id);
      ledger('salesCount', 1);
      ledger('sold', gross);
      ledger('net', net);
      ledger('cost', cost);
      ledger('tax', tax);
      taxDue += tax;
      if (card) {
        const entry = await db.journalEntry.findFirstOrThrow({
          where: { businessId, source: 'SALE', sourceId: sale.id },
        });
        await ok('/books', {
          action: 'match',
          number: entry.number,
          amount: usd(gross - 10),
          fee: '0.10',
          reference: 'Batch-' + day(),
          confirm: true,
        });
        bank += gross - 10;
        ledger('expenses', 10);
      } else cash += gross;
      if (j === 4 && (i % 7 === 2 || i % 7 === 4)) {
        const restock = i % 7 === 2;
        await adjust(
          'CUSTOMER_RETURN',
          tinId,
          { sourceLineId: paid.lines[0].id, condition: restock ? 'RESTOCK' : 'DAMAGED' },
          sale.id,
        );
        cash -= gross;
        taxDue -= tax;
        ledger('refunded', gross);
        ledger('net', -net);
        ledger('tax', -tax);
        if (restock) {
          tins++;
          ledger('cost', -cost);
        }
      }
    }
    if (i % 7 === 3) {
      await adjust('DAMAGE', tinId);
      tins--;
      ledger('damage', tinCost);
    }
    const expense = 75 + (i % 90);
    await pay('EXPENSE', expense, { expenseCategory: 'transport' });
    cash -= expense;
    ledger('expenses', expense);
    if (i % 30 === 0) {
      const correction = await pay('EXPENSE', 250, { expenseCategory: 'fees' });
      await ok('/workflows/payments/' + correction.id + '/reverse', {
        clientKey: randomUUID(),
        reason: 'Correct duplicate fee',
        confirm: true,
      });
    }
    const today = day();
    const close = await ok('/workflows/cash', {
      locationId: shop,
      day: today,
      opening: usd(opening),
      expected: usd(cash),
      counted: usd(cash),
      confirm: true,
    });
    expect(Number(close.variance), today).toBe(0);
    const next = day(1);
    const last = today.slice(0, 7) !== next.slice(0, 7);
    if (last) await compare(start, today, month);
    await advanceTo(next + 'T09:00:00Z');
    if (last) {
      await ok('/books', { action: 'close', day: today, confirm: true });
      month = blank();
      start = next;
    }
  }
  await compare('2025-01-01', '2025-12-31', year);
  const where = { businessId };
  const counts = {
    sales: await db.sale.count({ where }),
    receipts: await db.purchaseDocument.count({ where }),
    adjustments: await db.adjustment.count({ where }),
    payments: await db.moneyEntry.count({ where }),
    closes: await db.cashClose.count({ where }),
    matches: await db.bankMatch.count({ where }),
    journals: await db.journalEntry.count({ where }),
    movements: await db.stockMovement.count({ where }),
  };
  console.log('YEAR-COUNTS', JSON.stringify(counts));
  expect(counts).toMatchObject({
    sales: 1825,
    receipts: 53,
    adjustments: 209,
    payments: 600,
    closes: 365,
    matches: 122,
    journals: 2810,
    movements: 2088,
  });
  // All twelve months are locked. Finalize the year without reopening December
  // or changing a single operational figure, including the daily card fees.
  const preview = await ok('/books?closing=1');
  const annualProfit = fixed4(profit(year));
  expect(preview.yearEnd).toMatchObject({
    day: '2025-12-31', results: [{ currency: 'USD', profit: annualProfit }],
  });
  const { entries } = await ok('/books', {
    action: 'closeYear', day: preview.yearEnd.day, token: preview.yearEnd.token, confirm: true,
  });
  expect(entries).toHaveLength(1);
  const closed = await ok('/books?from=2025-01-01&to=2025-12-31');
  expect(closed).toMatchObject({
    total: counts.journals + 1,
    metrics: {
      sales: fixed4(year.net), cost: fixed4(year.cost), expenses: fixed4(year.expenses),
      profit: annualProfit, earnings: annualProfit, retainedEarnings: annualProfit, openEarnings: fixed4(0),
      equity: fixed4(600000 + profit(year)),
    },
  });
  const january = await ok('/books?from=2026-01-01&to=2026-01-01');
  expect(january).toMatchObject({
    total: 0, metrics: { profit: fixed4(0), earnings: annualProfit, retainedEarnings: annualProfit },
  });
  const openings = new Map(january.trial.map((r: { purpose: string; opening: string }) => [r.purpose, r.opening]));
  for (const account of ['sales', 'returns', 'cost', 'damage', 'fees', 'transport']) {
    expect(openings.get(account), account).toBe(fixed4(0));
  }
  expect(openings.get('retained')).toBe(fixed4(-profit(year)));
  expect(openings.get('inventory')).toBe(fixed4(sum(tea) + tins * tinCost));
  expect(await db.stockMovement.count({ where })).toBe(counts.movements);
  const invalid = await db.$queryRaw`
    SELECT entry_number FROM journal_lines WHERE business_id=${businessId}::uuid
    GROUP BY entry_number HAVING SUM(amount)<>0 OR count(*)<2`;
  expect(invalid).toEqual([]);
  expect((await db.business.findUniqueOrThrow({ where: { id: businessId } })).booksClosedThrough).toBe('2025-12-31');
}, 900000);
