import {lateDiscountSchema,postDiscount} from './late-discount.js';
import { z } from 'zod';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { requireAssignedLocation } from '../locations/access.js';
import { businessDay } from '../finance/cash.js';
import { ApiError } from '../errors.js';

export const amendmentSchema = z.object({
  revision: z.number().int().nonnegative(),
  documentDate: z.iso.date().refine(value => value >= '0001-01-01'),
  supplierReference: z.string().trim().max(120),
  notes: z.string().trim().max(2000),
  reason: z.string().trim().min(1).max(500),
  confirm: z.literal(true),
}).strict();

export class PurchaseAmendments {
  constructor(readonly auth: AuthService) {}

  private async receipt(tx: Tx, ctx: AuthContext, businessId: string, id: string, write: boolean) {
    const access = await requireBusiness(this.auth, tx, ctx, businessId, 'purchasing.view');
    if (access.membership.role !== 'OWNER') throw new ApiError(403, 'FORBIDDEN', 'Owner access required');
    requireOwnerPin(access);
    const doc = await tx.purchaseDocument.findFirst({ where: { businessId, id } });
    if (!doc) throw new ApiError(404, 'NOT_FOUND', 'Receipt not found');
    if (doc.kind !== 'RECEIPT' || doc.status !== 'COMPLETED' || !doc.completedAt || !doc.locationId)
      throw new ApiError(409, 'DOCUMENT_STATE', 'Completed receipt required');
    await requireAssignedLocation(tx, access, doc.locationId, write);
    return { doc, access, completedAt: doc.completedAt };
  }

  discount(ctx:AuthContext,businessId:string,id:string,input:z.infer<typeof lateDiscountSchema>) {
    return this.auth.postingTransaction(businessId,async tx=>{
      const {access,doc,completedAt}=await this.receipt(tx,ctx,businessId,id,true);
      if(!access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Cost permission required');
      if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','Active subscription required');
      const {booksClosedThrough,timezone}=access.business;
      if(booksClosedThrough && [doc.documentDate.toISOString().slice(0,10),businessDay(completedAt,timezone)].some(day=>day<=booksClosedThrough))
        throw new ApiError(409,'PERIOD_CLOSED','Accounting period closed');
      return postDiscount(tx,businessId,id,access.user,input);
    });
  }

  history(ctx: AuthContext, businessId: string, id: string, page: number) {
    return this.auth.transaction(async tx => {
      const {access}=await this.receipt(tx, ctx, businessId, id, false);
      const rows = await tx.purchaseAmendment.findMany({
        where: { businessId, documentId: id }, orderBy: { revision: 'desc' },
        skip: (page - 1) * 10, take: 11,
        select: { revision: true, actorName: true, createdAt: true, reason: true, previous: true, corrected: true },
      });
      // Keep detailed cost layers in the audit record, never in the paged UI response.
      const items=rows.slice(0,10).map(row=>{
        const after=row.corrected as Record<string,unknown>;
        if(!after.eventId)return row;
        if(!access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Cost permission required');
        const {invoiceTotal,currency,discount,eventId,outstanding,refundDue}=after;
        return {...row,previous:{invoiceTotal:(row.previous as Record<string,unknown>).invoiceTotal},
          corrected:{invoiceTotal,currency,discount,eventId,outstanding,refundDue}};
      });
      return {items, more:rows.length>10};
    });
  }

  amend(ctx: AuthContext, businessId: string, id: string, input: z.infer<typeof amendmentSchema>) {
    return this.auth.postingTransaction(businessId, async tx => {
      const { doc, access, completedAt } = await this.receipt(tx, ctx, businessId, id, true);
      const conflict = () => new ApiError(409, 'REVISION_CONFLICT', 'Reload before saving');
      if (doc.revision !== input.revision) throw conflict();
      if (!(await billingState(tx, businessId)).active)
        throw new ApiError(402, 'SUBSCRIPTION_REQUIRED', 'Active subscription required');
      const { timezone, booksClosedThrough } = access.business;
      const previous = {
        documentDate: doc.documentDate.toISOString().slice(0, 10),
        supplierReference: doc.supplierReference, notes: doc.notes,
      };
      const { documentDate, supplierReference, notes, reason } = input;
      const corrected = { documentDate, supplierReference, notes };
      if (booksClosedThrough && [previous.documentDate, documentDate, businessDay(completedAt, timezone)]
        .some(day => day <= booksClosedThrough))
        throw new ApiError(409, 'PERIOD_CLOSED', 'Accounting period closed');
      if (documentDate !== previous.documentDate && documentDate > businessDay(new Date(), timezone))
        throw new ApiError(422, 'FUTURE_DOCUMENT_DATE', 'Choose today or an earlier date');
      if (previous.documentDate === documentDate && previous.supplierReference === supplierReference && previous.notes === notes)
        throw new ApiError(422, 'NO_AMENDMENT', 'Change at least one field');

      // Supplier dates do not move the receipt, its settlement or the journal posting.
      const changed = await tx.purchaseDocument.updateMany({
        where: { businessId, id, kind: 'RECEIPT', status: 'COMPLETED', revision: input.revision },
        data: { documentDate: new Date(documentDate), supplierReference, notes, revision: { increment: 1 } },
      });
      if (!changed.count) throw conflict();
      const revision = input.revision + 1;
      const { user } = access;
      await tx.purchaseAmendment.create({ data: {
        businessId, documentId: id, revision, actorId: user.id, actorName: user.name, previous, corrected, reason,
      } });
      await tx.authAudit.create({ data: {
        businessId, userId: user.id, action: 'purchase.amended', targetId: id, changes: { revision },
      } });
      return { revision };
    });
  }
}
