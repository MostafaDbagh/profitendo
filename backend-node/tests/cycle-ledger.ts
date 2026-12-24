import { expect } from 'vitest';

export type CycleStatement = {
  to: string;
  currency: string;
  total: number;
  entries: { number: number; lines: { purpose: string; amount: string }[] }[];
  trial: { purpose: string; opening: string; debit: string; credit: string; balance: string }[];
  metrics: { debit: string; credit: string; assets: string; liabilities: string; equity: string };
};

// These short cycles fit on one page. Rebuild gross movements from the signed
// journal lines, carrying even inactive and fully settled accounts forward.
export function checkCycleLedger(period: CycleStatement, prior?: CycleStatement) {
  const { currency, entries, metrics, to } = period;
  if (prior) expect(currency).toBe(prior.currency);
  const quantum = currency === 'SYP' ? 10000n : currency === 'KWD' ? 10n : 100n;
  function units(value: string) {
    expect(value, to).toMatch(/^-?\d+\.\d{4}$/);
    const amount = BigInt(value.replace('.', ''));
    expect(amount % quantum, to + ' ' + currency).toBe(0n);
    return amount;
  }
  expect(entries, to).toHaveLength(period.total);
  expect(new Set(entries.map(e => e.number)).size, to).toBe(period.total);
  const accounts = new Map((prior?.trial ?? []).map(row => [
    row.purpose, { opening: units(row.balance), debit: 0n, credit: 0n },
  ]));
  for (const entry of entries) {
    const label = to + ' #' + entry.number;
    expect(entry.lines.length, label).toBeGreaterThanOrEqual(2);
    let net = 0n;
    for (const { purpose, amount } of entry.lines) {
      const value = units(amount);
      expect(value, label).not.toBe(0n);
      net += value;
      const row = accounts.get(purpose) ?? { opening: 0n, debit: 0n, credit: 0n };
      if (value > 0n) row.debit += value;
      else row.credit -= value;
      accounts.set(purpose, row);
    }
    expect(net, label).toBe(0n);
  }
  expect(period.trial.map(row => row.purpose).sort(), to).toEqual([...accounts.keys()].sort());
  let total = 0n;
  for (const row of period.trial) {
    const { opening, debit, credit } = accounts.get(row.purpose)!;
    expect([row.opening, row.debit, row.credit, row.balance].map(units), to + ' ' + row.purpose)
      .toEqual([opening, debit, credit, opening + debit - credit]);
    total += debit;
  }
  expect([units(metrics.debit), units(metrics.credit)], to).toEqual([total, total]);
  expect(units(metrics.assets), to).toBe(units(metrics.liabilities) + units(metrics.equity));
}
