import type { Tx } from '../auth/service.js';
import { post } from '../books/post.js';
import type { Transfer } from './access.js';

// Keep goods in transit on the sending location's books. At receipt each
// location gets a balanced entry. The two clearing lines cancel on consolidation.
async function ensureClearingAccount(tx: Tx, businessId: string) {
  const purpose = 'interbranch';
  if (await tx.chartAccount.findUnique({ where: { businessId_purpose: { businessId, purpose } } })) return;
  const taken = new Set(
    (await tx.chartAccount.findMany({ where: { businessId }, select: { code: true } })).map((a) => a.code),
  );
  let code = '1210';
  for (let n = 1; taken.has(code); n++) code = 'PL-1210-' + n;
  await tx.chartAccount.createMany({
    data: [
      {
        businessId,
        code,
        purpose,
        name: 'Interbranch clearing',
        nameAr: 'حساب التسوية بين الفروع',
        category: 'assets',
        nature: 'debit',
      },
    ],
    skipDuplicates: true,
  });
}

export async function settleTransit(
  tx: Tx,
  doc: Transfer,
  event: {
    id: string;
    actorId: string;
    createdAt: Date;
    kind: string;
  },
  currency: string,
  removed: bigint,
  received: bigint,
  loss: bigint,
) {
  const { businessId, reference } = doc;
  const common = {
    businessId,
    currency,
    reference,
    actorId: event.actorId,
    sourceId: event.id,
    postedAt: event.createdAt,
  };
  if (event.kind === 'LOSS') {
    await post(
      tx,
      { ...common, locationId: doc.sourceId, source: 'LOSS' },
      { loss, inventory: -removed, variance: removed - loss },
    );
  } else if (event.kind === 'RETURN') {
    const change = received - removed;
    if (change)
      await post(
        tx,
        { ...common, locationId: doc.sourceId, source: 'TRANSFER_RETURN' },
        { inventory: change, variance: -change },
      );
  } else {
    if (removed) {
      await ensureClearingAccount(tx, businessId);
      await post(
        tx,
        { ...common, locationId: doc.sourceId, source: 'TRANSFER_OUT' },
        { inventory: -removed, interbranch: removed },
      );
    }
    // In catalogue mode rounding the combined destination balance may differ
    // by a minor unit from rounding the units removed from the shipment.
    await post(
      tx,
      { ...common, locationId: doc.destinationId, source: 'TRANSFER_IN' },
      { inventory: received, interbranch: -removed, variance: removed - received },
    );
  }
}
