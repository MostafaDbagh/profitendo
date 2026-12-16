import type { Tx } from '../auth/service.js';

// Allocate in the same transaction as the draft, after the request-key check.
// Rollbacks and retries cannot consume a second number.
export async function nextPurchaseReference(tx: Tx, businessId: string, kind: 'ORDER' | 'RECEIPT') {
  const counter = await tx.purchaseReferenceCounter.upsert({
    where: { businessId_kind: { businessId, kind } },
    create: { businessId, kind, lastNumber: 1n },
    update: { lastNumber: { increment: 1n } },
    select: { lastNumber: true },
  });
  const prefix = kind === 'ORDER' ? 'PO' : 'RCV';
  return prefix + '-' + counter.lastNumber.toString().padStart(4, '0');
}

export function purchaseReference(doc: { shortReference: string | null; reference: string }) {
  return doc.shortReference ?? doc.reference;
}

// Historic movements, supplier returns and journal entries contain a copy
// of the old receipt reference. Resolve only these copies, in a single batch.
export async function receiptAliases(tx: Tx, businessId: string, references: string[]) {
  const legacy = [...new Set(references.filter(ref => ref.startsWith('RCV-') && ref.length === 40))];
  if (!legacy.length) return new Map<string, string>();
  const docs = await tx.purchaseDocument.findMany({
    where: { businessId, kind: 'RECEIPT', reference: { in: legacy }, shortReference: { not: null } },
    select: { reference: true, shortReference: true },
  });
  return new Map(docs.map(doc => [doc.reference, purchaseReference(doc)]));
}
