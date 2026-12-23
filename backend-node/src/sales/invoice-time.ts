import {Prisma} from '../generated/prisma/client.js';

// One effective timestamp for the sales list, line costs, report rows and exports.
// Old sales have no explicit invoice date. Payment and journal dates stay independent.
export const invoiceTimeSql = Prisma.sql`COALESCE(d.invoice_date,d.completed_at,d.created_at)`;
export function invoicePeriod(range:{gte?:Date;lt?:Date}):Prisma.SaleWhereInput {
  return {OR:[
    {invoiceDate:range},
    {invoiceDate:null,completedAt:range},
    {invoiceDate:null,completedAt:null,createdAt:range},
  ]};
}
