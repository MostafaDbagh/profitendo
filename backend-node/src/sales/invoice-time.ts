import {Prisma} from '../generated/prisma/client.js';

// Calendar reports use the stored local day, even after a reporting zone change.
export function invoiceDays({from,to}:{from?:string;to?:string}) {
  return {...(from && {gte:new Date(from)}), ...(to && {lte:new Date(to)})};
}

// Exact timestamp ranges are also used for intra-day reconciliation.
// Old sales have no explicit invoice date. Payment and journal dates stay independent.
export const invoiceTimeSql = Prisma.sql`COALESCE(d.invoice_date,d.completed_at,d.created_at)`;
export function invoicePeriod(range:{gte?:Date;lt?:Date}):Prisma.SaleWhereInput {
  return {OR:[
    {invoiceDate:range},
    {invoiceDate:null,completedAt:range},
    {invoiceDate:null,completedAt:null,createdAt:range},
  ]};
}
