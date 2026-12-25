import { z } from 'zod';
import { positive } from '../operations/contracts.js';
import { decimal, productSchema } from '../catalogue/contracts.js';
const lines=z.array(z.object({
  productId:z.uuid(),packId:z.uuid().nullable().default(null),quantity:positive,
  unit:productSchema.shape.unit.optional(),unitPriceOverride:decimal.optional(),discount:decimal.default('0'),
  discountPercent:z.string().regex(/^(0|[1-9][0-9]?)(\.[0-9]{1,4})?$|^100(?:\.0{1,4})?$/).optional(),
  discountReason:z.string().trim().max(500).default(''),
}).strict().refine(line=>line.discountPercent===undefined||Number(line.discount)===0,{message:'Use a discount percentage or a legacy amount, not both'})).min(1).max(100).refine(rows=>new Set(rows.map(l=>`${l.productId}:${l.packId??'BASE'}`)).size===rows.length);
const customerDetails=z.object({customerId:z.uuid().nullable().optional(),customerPhone:z.string().trim().max(40).optional(),customerName:z.string().trim().max(150).default(''),notes:z.string().trim().max(2000).default('')}).strict();
const content={...customerDetails.shape,lines};
export const saleSchema=z.object({clientKey:z.uuid(),locationId:z.uuid(),...content}).strict();
export const salePatch=z.object({revision:z.number().int().nonnegative(),...content}).strict();
export const cancelSchema=z.object({revision:z.number().int().nonnegative(),confirm:z.literal(true)}).strict();
export const checkoutSchema=z.object({clientKey:z.uuid(),revision:z.number().int().nonnegative(),expectedTotal:decimal,customerDetails:customerDetails.optional(),confirm:z.literal(true),payment:z.object({method:z.enum(['CASH','CARD','TRANSFER']),received:decimal,reference:z.string().trim().max(150).default('')}).strict()}).strict();
export const invoiceDateSchema=z.object({
 revision:z.number().int().nonnegative(),
 invoiceDate:z.union([z.iso.datetime({offset:true}),z.iso.datetime({local:true,precision:-1}).length(16).refine(v=>v>='0001-01-01')]),
 reason:z.string().trim().min(3).max(500).optional(),
 confirm:z.literal(true).optional(),
}).strict();
export type InvoiceDateInput=z.infer<typeof invoiceDateSchema>;
export type SaleInput=z.infer<typeof saleSchema>;
export type SalePatch=z.infer<typeof salePatch>;
export type Checkout=z.infer<typeof checkoutSchema>;
