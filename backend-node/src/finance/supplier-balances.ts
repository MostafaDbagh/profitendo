import type { Tx } from '../auth/service.js';
import { scaled } from '../operations/decimal.js';

// Signed money entries include reversals. Aggregate each source independently
// so that multiple returns and multiple payments never multiply one another.
export async function supplierActivity(tx: Tx, businessId: string, ids: string[]) {
  const sources = { businessId, sourceId: { in: ids } };
  const returns = ids.length
    ? await tx.adjustment.groupBy({
        by: ['sourceId'],
        where: { ...sources, status: 'COMPLETED', kind: 'SUPPLIER_RETURN' },
        _sum: { total: true },
      })
    : [];
  const entries = ids.length
    ? await tx.moneyEntry.groupBy({
        by: ['sourceId', 'kind'],
        where: { ...sources, kind: { in: ['SUPPLIER_PAYMENT', 'SUPPLIER_REFUND'] } },
        _sum: { amount: true },
      })
    : [];
  const credits = new Map(returns.map((row) => [row.sourceId, scaled(row._sum.total?.toFixed(4) ?? '0')]));
  const paid = new Map<string, bigint>(),
    refunded = new Map<string, bigint>();
  for (const row of entries) {
    if (row.sourceId)
      (row.kind === 'SUPPLIER_PAYMENT' ? paid : refunded).set(row.sourceId, scaled(row._sum.amount?.toFixed(4) ?? '0'));
  }
  return (id: string, gross: bigint) => {
    const credit = credits.get(id) ?? 0n,
      payment = paid.get(id) ?? 0n,
      refund = refunded.get(id) ?? 0n;
    const net = gross - credit,
      remaining = net - payment + refund;
    return {
      credits: credit,
      paid: payment,
      refunded: refund,
      net,
      outstanding: remaining > 0n ? remaining : 0n,
      refundDue: remaining < 0n ? -remaining : 0n,
    };
  };
}
