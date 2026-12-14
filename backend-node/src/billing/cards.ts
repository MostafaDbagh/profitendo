import { z } from 'zod';
import type { Tx } from '../auth/service.js';
import { planFeatures } from './entitlements.js';
import { ApiError } from '../errors.js';

const label = z.string().trim().min(1).max(160);
const feature = z.object({ en: label, ar: label, summary: z.literal(true).optional() }).strict();
export const cardSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    cardRevision: z.number().int().nonnegative(),
    features: z
      .array(feature)
      .max(30)
      .refine(
        (rows) =>
          rows.slice(1).every((row) => !row.summary) &&
          (['en', 'ar'] as const).every(
            (lang) => new Set(rows.map((row) => row[lang].toLowerCase())).size === rows.length,
          ),
      ),
  })
  .strict();

type Offer = { tier: string | null; id?: string };
const cardKey = (plan: Offer) => plan.tier ?? 'plan:' + plan.id;

export async function withCards<T extends Offer>(tx: Pick<Tx, 'billingCard'>, plans: T[], admin = false) {
  const cards = await tx.billingCard.findMany({ where: { key: { in: plans.map(cardKey) } } });
  const byKey = new Map(cards.map((card) => [card.key, card]));
  return plans.map((plan) => {
    const card = byKey.get(cardKey(plan));
    return {
      ...plan,
      includedFeatures: planFeatures(plan.tier, true),
      ...(card && { cardFeatures: card.features }),
      ...(admin && { cardRevision: card?.revision ?? 0 }),
    };
  });
}

export async function saveCard(tx: Tx, actorId: string, id: string, input: z.infer<typeof cardSchema>) {
  // Serialize with edits that archive or reassign the offer to another tier.
  await tx.$queryRaw`SELECT id FROM billing_plans WHERE id = ${id}::uuid FOR UPDATE`;
  const plan = await tx.billingPlan.findUnique({ where: { id } });
  if (!plan || plan.archivedAt || plan.priceMinor === null) throw new ApiError(404, 'NOT_FOUND', 'Paid plan not found');
  const conflict = new ApiError(409, 'REVISION_CONFLICT', 'Reload before saving');
  if (plan.revision !== input.revision) throw conflict;
  const key = cardKey(plan);
  const before = await tx.billingCard.findUnique({ where: { key } });
  const { cardRevision, features } = input;
  if ((before?.revision ?? 0) !== cardRevision) throw conflict;
  const result = before
    ? await tx.billingCard.updateMany({
        where: { key, revision: cardRevision },
        data: { features, revision: { increment: 1 } },
      })
    : await tx.billingCard.createMany({ data: [{ key, features }], skipDuplicates: true });
  if (!result.count) throw conflict;
  await tx.billingAudit.create({
    data: {
      actorId,
      planId: id,
      action: 'plan.features_updated',
      changes: { key, before: before?.features ?? null, after: features },
    },
  });
  return { cardRevision: cardRevision + 1 };
}
