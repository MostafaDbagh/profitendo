import type { Tx } from '../auth/service.js';
import { billingState, planFeatures } from '../billing/entitlements.js';
import { businessDay } from '../finance/cash.js';
import { scaled, fixed } from '../operations/decimal.js';
import { settlementAccount } from '../books/post.js';

// Called only after the chart's owner, PIN and all-location checks. Operational
// records can predate the journal. Never add these figures to posted balances.
export async function chartActivity(tx: Tx, businessId: string, timezone: string) {
  const state = await billingState(tx, businessId);
  const ledger = planFeatures(state.subscription?.plan.tier, state.active).growth;
  const today = businessDay(new Date(), timezone);
  const balances = ledger ? await tx.$queryRaw<{purpose:string; currency:string; amount:string}[]>`
    SELECT l.purpose, e.currency, sum(l.amount)::text AS amount
    FROM journal_lines l JOIN journal_entries e
      ON e.business_id=l.business_id AND e.number=l.entry_number
    WHERE l.business_id=${businessId}::uuid AND e.day<=${today}
    GROUP BY l.purpose,e.currency ORDER BY l.purpose,e.currency` : [];

  const rows = new Map<string, {purpose:string; source:string; currency:string; amount:bigint; count:number}>();
  function add(purpose:string, source:string, currency:string, value:string, count:number) {
    const key = [purpose,source,currency].join('/');
    const row = rows.get(key) ?? {purpose,source,currency,amount:0n,count:0};
    row.amount += scaled(value);
    row.count += count;
    rows.set(key,row);
  }
  const payments = await tx.moneyEntry.groupBy({
    by:['kind','expenseCategory','method','currency'], where:{businessId},
    _sum:{amount:true}, _count:true,
  });
  for (const p of payments) {
    const amount = p._sum.amount!.toFixed(4);
    if (p.kind==='EXPENSE') {
      add(p.expenseCategory ?? 'other','expense',p.currency,amount,p._count);
      add('group_expenses','expense',p.currency,amount,p._count);
    } else if (p.kind==='CASH_IN' || p.kind==='CASH_OUT') {
      if (p.expenseCategory!=='bank') add(p.kind==='CASH_IN'?'capital':'drawings','owner',p.currency,amount,p._count);
      else add('bank',p.kind==='CASH_IN'?'toTill':'fromTill',p.currency,amount,p._count);
    } else if (p.kind==='CUSTOMER_REFUND') add('refund','refundPaid',p.currency,amount,p._count);
    else if (p.kind.startsWith('SUPPLIER_')) add('supplier',p.kind==='SUPPLIER_PAYMENT'?'paid':'received',p.currency,amount,p._count);
    const incoming = p.kind==='CASH_IN'||p.kind==='SUPPLIER_REFUND';
    const account = p.method==='CARD' && p.kind!=='CUSTOMER_REFUND' ? 'bank' : settlementAccount(p.method);
    add(account,incoming?'received':'paid',p.currency,amount,p._count);
  }
  const sales = await tx.sale.groupBy({by:['currency'],where:{businessId,status:'COMPLETED'},
    _sum:{subtotal:true,discount:true,tax:true},_count:true});
  for (const sale of sales) {
    add('sales','gross',sale.currency,sale._sum.subtotal!.toFixed(4),sale._count);
    if (!sale._sum.discount!.isZero()) add('returns','discount',sale.currency,sale._sum.discount!.toFixed(4),sale._count);
    if (!sale._sum.tax!.isZero()) add('tax','salesTax',sale.currency,sale._sum.tax!.toFixed(4),sale._count);
  }
  const collections = await tx.$queryRaw<{method:string;currency:string;amount:string;count:number}[]>`
    SELECT p.method,s.currency,sum(p.amount)::text AS amount,count(*)::int AS count
    FROM sale_payments p JOIN sales s ON s.business_id=p.business_id AND s.id=p.sale_id
    WHERE p.business_id=${businessId}::uuid AND s.status='COMPLETED' GROUP BY p.method,s.currency`;
  for (const row of collections) add(settlementAccount(row.method),'collected',row.currency,row.amount,row.count);
  const returns = await tx.adjustment.groupBy({by:['currency'],where:{businessId,status:'COMPLETED',kind:'CUSTOMER_RETURN'},
    _sum:{total:true},_count:true});
  for (const row of returns) add('returns','returned',row.currency,row._sum.total!.toFixed(4),row._count);

  const counts = {
    customers: await tx.customer.count({where:{businessId}}),
    supplier: await tx.supplier.count({where:{businessId}}),
    inventory: await tx.stockBalance.count({where:{businessId,onHand:{not:0}}}),
    cost: sales.reduce((count,s)=>count+s._count,0),
    damage: await tx.adjustment.count({where:{businessId,kind:'DAMAGE',status:'COMPLETED'}}),
    variance: await tx.adjustment.count({where:{businessId,kind:'COUNT',status:'COMPLETED'}}),
    loss: await tx.transferEvent.count({where:{businessId,kind:'LOSS'}}),
  };
  return {ledger,balances,counts,records:Array.from(rows.values(),row=>({...row,amount:fixed(row.amount)}))};
}
