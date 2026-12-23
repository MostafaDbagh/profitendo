import {reportTimezone} from '../businesses/date-range.js';
import { receiptDetailsSchema } from './contracts.js';
import {lateDiscountSchema,postDiscount} from './late-discount.js';
import { z } from 'zod';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { requireAssignedLocation } from '../locations/access.js';
import { businessDay } from '../finance/cash.js';
import { ApiError } from '../errors.js';

export const amendmentSchema = receiptDetailsSchema.extend({
  supplierId: z.uuid().optional(),
  revision: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(500),
  confirm: z.literal(true),
}).strict();

function checkDates(business:{timezone:string;booksClosedThrough:string|null},completedAt:Date,
  original:string,documentDate=original) {
  const {timezone,booksClosedThrough}=business;
  if (booksClosedThrough && [original,documentDate,businessDay(completedAt,timezone)]
    .some(day=>day<=booksClosedThrough))
    throw new ApiError(409,'PERIOD_CLOSED','Accounting period closed');
  if (documentDate!==original && documentDate>businessDay(new Date(),reportTimezone(business)))
    throw new ApiError(422,'FUTURE_DOCUMENT_DATE','Choose today or an earlier date');
}

// Payments, returns and journal lines already point to this receipt. Complete the
// missing subledger identity without creating a second payable or moving an existing one.
async function resolveSupplierLink(
  tx: Tx, doc: { businessId: string; supplierId: string|null; orderId: string|null; paymentTerms: string|null },
  supplierId: string|undefined, canView: boolean,
) {
  if (!supplierId) {
    if (!doc.supplierId && doc.paymentTerms !== 'CASH')
      throw new ApiError(422, 'CREDIT_SUPPLIER_REQUIRED', 'Choose a supplier for credit purchases');
    return null;
  }
  if (!canView) throw new ApiError(403, 'FORBIDDEN', 'Supplier access required');
  if (doc.supplierId) throw new ApiError(409, 'DOCUMENT_STATE', 'Receipt already has a supplier');
  const { businessId } = doc;
  const supplier = await tx.supplier.findFirst({
    where: { businessId, id: supplierId, active: true }, select: { id: true, name: true, code: true },
  });
  if (!supplier) throw new ApiError(409, 'SUPPLIER_INACTIVE', 'Choose an active supplier');
  if (doc.orderId) {
    const order = await tx.purchaseDocument.findFirst({
      where: { businessId, id: doc.orderId, kind: 'ORDER' }, select: { supplierId: true },
    });
    if (!order || (order.supplierId && order.supplierId !== supplier.id))
      throw new ApiError(409, 'ORDER_MISMATCH', 'Supplier must match the purchase order');
  }
  return { supplierId: supplier.id, supplierName: supplier.name, supplierCode: supplier.code };
}

export class PurchaseAmendments {
  constructor(readonly auth: AuthService) {}

  private async receipt(tx: Tx, ctx: AuthContext, businessId: string, id: string, write: boolean) {
    const access = await requireBusiness(this.auth, tx, ctx, businessId, 'purchasing.view');
    if (access.membership.role !== 'OWNER' || !access.permissions['receiving.confirm']) throw new ApiError(403, 'FORBIDDEN', 'Owner access required');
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
      checkDates(access.business,completedAt,doc.documentDate.toISOString().slice(0,10),input.details?.documentDate);
      if (doc.revision !== input.revision) throw new ApiError(409, 'REVISION_CONFLICT', 'Reload before saving');
      const link = await resolveSupplierLink(tx, doc, input.supplierId, access.permissions['suppliers.view']);
      return postDiscount(tx,businessId,id,access.user,input,link);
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
        const summary=(value:Record<string,unknown>)=>{
          const {invoiceTotal,documentDate,supplierReference,notes,supplierId,supplierName,supplierCode}=value;
          return {invoiceTotal,documentDate,supplierReference,notes,supplierId,supplierName,supplierCode};
        };
        const {currency,discount,eventId,entry,outstanding,refundDue}=after;
        return {...row,previous:summary(row.previous as Record<string,unknown>),
          corrected:{...summary(after),currency,discount,eventId,entry,outstanding,refundDue}};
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
      const link = await resolveSupplierLink(tx, doc, input.supplierId, access.permissions['suppliers.view']);
      const previous = {
        ...(link && { supplierId: doc.supplierId, supplierName: doc.supplierName }),
        documentDate: doc.documentDate.toISOString().slice(0, 10),
        supplierReference: doc.supplierReference, notes: doc.notes,
      };
      const { documentDate, supplierReference, notes, reason } = input;
      const corrected = { documentDate, supplierReference, notes, ...link };
      checkDates(access.business,completedAt,previous.documentDate,documentDate);
      if (!link && previous.documentDate === documentDate && previous.supplierReference === supplierReference && previous.notes === notes)
        throw new ApiError(422, 'NO_AMENDMENT', 'Change at least one field');

      // Supplier dates do not move the receipt, its settlement or the journal posting.
      const changed = await tx.purchaseDocument.updateMany({
        where: { businessId, id, kind: 'RECEIPT', status: 'COMPLETED', revision: input.revision },
        data: { supplierReference, notes, ...(link && {supplierId:link.supplierId, supplierName:link.supplierName}), documentDate: new Date(documentDate), revision: { increment: 1 } },
      });
      if (!changed.count) throw conflict();
      const revision = input.revision + 1;
      const { user } = access;
      await tx.purchaseAmendment.create({ data: {
        businessId, documentId: id, revision, actorId: user.id, actorName: user.name, previous, corrected, reason,
      } });
      await tx.authAudit.create({ data: {
        businessId, userId: user.id, action: 'purchase.amended', targetId: id, changes: { revision, ...(link && { supplierId: link.supplierId }) },
      } });
      return { revision };
    });
  }
}
