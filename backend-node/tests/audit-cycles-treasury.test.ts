import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { checkCycleLedger, type CycleStatement } from './cycle-ledger.js';
import {
  advanceTo, api, balance, businessId, db, ok, product, receive, sell, setupRetail, shop,
} from './retail-fixture.js';

setupRetail({ start: '2024-01-01T09:00:00Z', booksOffset: 0, trialDays: 130 });

// Each row opens a separate business. Expected amounts are integer minor units in
// its own currency. The KWD business needs an overdraft until the April deposit.
const cases = [
  { currency: 'SYP', digits: 0, units: 10, byCard: 3, buy: 25000, price: 42000, fee: 1500,
    cash: 400000, bank: 300000, contribution: 100000, drawings: 50000, deposit: 200000 },
  { currency: 'USD', digits: 2, units: 8, byCard: 4, buy: 331, price: 595, fee: 31,
    cash: 10000, bank: 1000, contribution: 450, drawings: 315, deposit: 1400 },
  { currency: 'KWD', digits: 3, units: 9, byCard: 2, buy: 1250, price: 1805, fee: 107,
    cash: 9000, bank: 1000, contribution: 2401, drawings: 1200, deposit: 7500 },
];

type Month = {
  end: string; next: string; cash: number; bank: number; card: number; owed: number;
  received: number; sold: number; expense: number; drawings: number; debit: number; entries: number;
};
const books = (from: string, to: string) => ok('/books?from=' + from + '&to=' + to);
const at = (date: string) => advanceTo(date + 'T11:00:00Z');

it.each(cases)('separates capital, drawings, deposits and delayed card fees across four $currency closes', async c => {
  const { currency, cash, bank, contribution, drawings, deposit, units, byCard, buy, price, fee } = c;
  const money = (n: number) => (n / 10 ** c.digits).toFixed(4);
  const bill = units * buy, gross = byCard * price, remaining = units - byCard;
  const capital = cash + bank + contribution;
  const afterSettlement = bank + gross - fee - bill;
  const afterDrawings = cash + contribution - drawings;
  const finalCash = afterDrawings + remaining * price - deposit;
  const finalProfit = units * (price - buy) - fee;
  await db.business.update({ where: { id: businessId }, data: { baseCurrency: currency, timezone: 'UTC' } });
  await ok('/books', {
    action: 'open', currency, cash: money(cash), bank: money(bank), inventory: '0',
    refund: '0', card: '0', supplier: '0', tax: '0', confirm: true,
  });
  const id = await product(money(buy), money(price));
  const payment = (kind: string, amount: number, extra = {}) => ok('/workflows/payments', {
    clientKey: randomUUID(), locationId: shop, method: 'CASH', kind, amount: money(amount),
    reason: 'Treasury cycle ' + kind, confirm: true, ...extra,
  });
  const match = async (sourceId: string, amount: number, charge = 0) => {
    const { number } = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceId } });
    const input = { action: 'match', number, amount: money(amount), fee: money(charge),
      reference: 'Treasury ' + number, confirm: true };
    await ok('/books', input);
    expect((await api('/books', input)).body.error.code).toBe('REVISION_CONFLICT');
  };

  let stock = 0, earnings = 0, openingCash = cash;
  let prior: CycleStatement | undefined;
  async function close(m: Month) {
    if (m.cash !== openingCash) {
      await ok('/workflows/cash', {
        locationId: shop, day: m.end, opening: money(openingCash),
        expected: money(m.cash), counted: money(m.cash), confirm: true,
      });
    }
    await at(m.next);
    await ok('/books', { action: 'close', day: m.end, confirm: true });
    const start = m.end.slice(0, 8) + '01';
    const statement = await books(start, m.end);
    const profit = m.sold * (price - buy) - m.expense;
    const onHand = stock + m.received - m.sold;
    earnings += profit;
    const assets = m.cash + Math.max(m.bank, 0) + m.card + onHand * buy;
    const liabilities = m.owed + Math.max(-m.bank, 0);
    expect(statement, m.end).toMatchObject({
      currency, closedThrough: m.end, total: m.entries,
      metrics: {
        debit: money(m.debit), credit: money(m.debit), profit: money(profit), earnings: money(earnings),
        sales: money(m.sold * price), cost: money(m.sold * buy), expenses: money(m.expense),
        assets: money(assets), liabilities: money(liabilities),
        capital: money(capital - m.drawings), equity: money(capital - m.drawings + earnings),
      },
    });
    for (const [key, expected] of Object.entries({
      cash: m.cash, bank: m.bank, card: m.card, supplier: -m.owed,
      inventory: onHand * buy, capital: -capital, drawings: m.drawings,
    })) expect(balance(statement, key), m.end + ' ' + key).toBe(money(expected));
    checkCycleLedger(statement, prior);
    const summary = await ok('/workflows/reports?view=summary&from=' + start + '&to=' + m.end);
    expect(summary).toMatchObject({ estimatedProfit: money(profit), expenses: money(m.expense) });
    const movement = await ok('/products/' + id + '/movements?locationId=' + shop +
      '&date_from=' + start + '&date_to=' + m.end);
    expect(movement).toMatchObject({
      opening_balance: stock.toFixed(4), total_in: m.received.toFixed(4), total_out: m.sold.toFixed(4),
      closing_balance: onHand.toFixed(4), onHand: onHand.toFixed(4), reconciliation: { matches: true },
    });
    const next = await books(m.next, m.next);
    expect(next).toMatchObject({ total: 0, metrics: { profit: money(0), earnings: money(earnings) } });
    checkCycleLedger(next, statement);
    prior = statement;
    openingCash = m.cash;
    stock = onHand;
    return statement;
  }

  await at('2024-01-30');
  const receipt = await receive(id, String(units), money(buy));
  await at('2024-01-31');
  await payment('CASH_IN', contribution);
  const draft = await ok('/sales', {
    locationId: shop, clientKey: randomUUID(), lines: [{ productId: id, quantity: String(byCard) }],
  });
  const sale = await ok('/sales/' + draft.id + '/checkout', {
    revision: 0, clientKey: randomUUID(), expectedTotal: money(gross), confirm: true,
    payment: { method: 'CARD', received: money(gross), reference: 'January terminal' },
  });
  const january = await close({
    end: '2024-01-31', next: '2024-02-01', cash: cash + contribution, bank, card: gross,
    owed: bill, received: units, sold: byCard, expense: 0, drawings: 0,
    debit: capital + bill + gross + byCard * buy, entries: 4,
  });
  expect((await ok('/books?pending=1')).total).toBe(1);
  await at('2024-02-29');
  await match(sale.id, gross - fee, fee);
  const paid = await payment('SUPPLIER_PAYMENT', bill, { sourceId: receipt.id, method: 'TRANSFER', reference: 'Wire' });
  await match(paid.id, bill);
  await payment('CASH_OUT', drawings);
  const quiet = { cash: afterDrawings, bank: afterSettlement, card: 0, owed: 0, received: 0, sold: 0, drawings };
  await close({ ...quiet, end: '2024-02-29', next: '2024-03-01', expense: fee,
    debit: gross + bill + drawings, entries: 3 });
  await close({ ...quiet, end: '2024-03-31', next: '2024-04-01', expense: 0, debit: 0, entries: 0 });

  await at('2024-04-30');
  await sell(id, String(remaining));
  const deposited = await payment('CASH_OUT', deposit, { expenseCategory: 'bank' });
  await match(deposited.id, deposit);
  await close({ ...quiet, end: '2024-04-30', next: '2024-05-01', cash: finalCash, bank: afterSettlement + deposit,
    sold: remaining, expense: 0, debit: remaining * (price + buy) + deposit, entries: 2 });
  expect((await ok('/books?pending=1')).total).toBe(0);
  expect((await books('2024-01-01', '2024-01-31')).trial).toEqual(january.trial);
  expect(await books('2024-01-01', '2024-04-30')).toMatchObject({
    total: 9, metrics: { profit: money(finalProfit), liabilities: money(0), assets: money(capital - drawings + finalProfit) },
  });
}, 30000);
