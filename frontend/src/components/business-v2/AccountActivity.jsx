import { dateFormatter } from '../../lib/displayDate';
import {useState} from 'react';
import {ChevronDown} from 'lucide-react';
import {formatQuantity} from '../../lib/quantity';
import {useResource} from './useBusinessApi';
import {Feedback, LoadingState, Pager} from './UI';

const sources = {
  gross:['Sales before tax and discounts','المبيعات قبل الضريبة والخصومات'],
  invoiceTotal:['Invoice total','إجمالي الفواتير'],
  refundIssued:['Return credits','قيمة المرتجعات المستحقة'],
  refundDue:['Still owed to customers','المتبقي للعملاء'],
  excess:['Excess refunds','مبالغ مستردة زائدة'],
  returnedTax:['Tax on returns','ضريبة المرتجعات'],
  netTax:['Net sales tax','صافي ضريبة المبيعات'],
  purchases:['Goods received','قيمة البضائع المستلمة'],
  supplierReturns:['Supplier returns','مرتجعات الموردين'],
  supplierDue:['Due to suppliers','المتبقي للموردين'],
  advance:['Recoverable from suppliers','المستحق من الموردين'], discount:['Discounts','الخصومات'],
  returned:['Returns incl. tax','المرتجعات مع الضريبة'], salesTax:['Tax on sales','ضريبة المبيعات'],
  refundPaid:['Refunds paid','المبالغ المستردة المدفوعة'], collected:['Sales receipts','مقبوضات المبيعات'],
  paid:['Payments','المدفوعات'], received:['Receipts','المقبوضات'],
  toTill:['To cash drawer','إلى الصندوق'], fromTill:['From cash drawer','من الصندوق'],
  owner:['Owner transactions','حركات المالك'], expense:['Net expenses','صافي المصروفات'],
};
const counts = {
  customers:['Customers','العملاء'], supplier:['Suppliers','الموردون'],
  inventory:['Stock positions','أصناف حسب الموقع'], cost:['Completed sales','مبيعات مكتملة'],
  damage:['Damage records','سجلات التالف'], variance:['Stock counts','عمليات الجرد'], loss:['Loss events','حالات الفاقد'],
};
const emptyLabels = {
  customers:['No registered customers','لا يوجد عملاء مسجّلون'],
  inventory:['No stock on hand','لا يوجد رصيد مخزون حالياً'],
  capital:['No owner deposits','لا توجد إيداعات للمالك'],
  drawings:['No owner withdrawals','لا توجد مسحوبات للمالك'],
  card:['No card sales or customer refunds','لا توجد مبيعات أو مرتجعات عملاء بالبطاقة'],
  cost:['No completed sales','لا توجد مبيعات مكتملة'],
  tax:['No sales tax recorded','لا توجد ضريبة مبيعات مسجلة'],
};
export function emptyActivityLabel(purpose,lang) {
  return emptyLabels[purpose]?.[lang==='ar'?1:0] || (lang==='ar'?'لا توجد حركات مسجلة':'No recorded activity');
}

const sections = {
  cash:'payments', bank:'payments', card:'sales', inventory:'inventory', customers:'customers',
  supplier:'suppliers', refund:'returns', tax:'sales', capital:'payments', drawings:'payments',
  sales:'sales', returns:'returns', cost:'sales', damage:'damage', variance:'counts', loss:'transfers',
};
const linkClass='inline-flex items-center gap-1 rounded-md py-1 text-start text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-emerald-600';
const amount = row => <bdi dir="ltr" className="tabular-nums">{formatQuantity(row.amount)} {row.currency}</bdi>;

function ExpenseHistory({context,api,lang,c,purpose}) {
  const [page,setPage]=useState(1);
  const path=`/businesses/${context.business.id}/workflows/payments?page=${page}&kind=EXPENSE&expenseCategory=${encodeURIComponent(purpose)}`;
  const {data,error,reload}=useResource(api,path);
  const date=dateFormatter(lang,{timeZone:context.business.timezone,dateStyle:'medium'});
  return <div className="min-w-0 space-y-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
    <Feedback error={error} retry={reload} c={c}/>
    {!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {data?.total===0&&<p>{c('empty')}</p>}
    {data?.items.map(row=><div key={row.id} className="space-y-1 border-b border-slate-200 py-2 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="break-words">{row.reason}</span>
        <strong>{amount(row)}</strong>
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-slate-600">
        <bdi>{date.format(new Date(row.createdAt))}</bdi><bdi>{row.location.name}</bdi>
        <span>{c(row.method)}</span>{row.reference&&<bdi>{row.reference}</bdi>}
        {(row.reversalOfId||row.reversedBy)&&<span className="text-amber-800">{c(row.reversalOfId?'reversalEntry':'paymentReversed')}</span>}
      </p>
    </div>)}
    {data?.total>data?.pageSize&&<Pager {...{data,setPage,c}}/>}
  </div>;
}

export default function AccountActivity({account,activity,context,api,lang,c,openLedger,onSection,visibleTabs}) {
  const [open,setOpen]=useState(false);
  const ar=lang==='ar', index=ar?1:0;
  const {purpose}=account;
  if(!activity)return null;
  if(!purpose)return <span className="text-xs text-slate-500">{ar?'حساب مخصّص بلا ربط تلقائي':'Custom account · no automatic postings'}</span>;
  const records=activity.records.filter(r=>r.purpose===purpose);
  const balances=activity.balances.filter(r=>r.purpose===purpose);
  const count=activity.counts[purpose];
  const expenses=records.filter(r=>r.source==='expense');
  const section=sections[purpose];
  const hasSource=section&&onSection&&visibleTabs?.includes(section);
  if(!records.length&&!balances.length&&!count&&!hasSource)return null;
  return <div className="w-full min-w-0 space-y-1 pb-1 text-sm">
    {expenses.length>0&&<>
      <button type="button" className={linkClass+' flex-wrap'} aria-expanded={open} onClick={()=>setOpen(!open)}>
        <span>{ar?'صافي المصروفات':'Net expenses'}</span>
        {expenses.map(row=><span className="ms-1" key={row.currency}>{amount(row)}</span>)}
        <span className="text-xs">({expenses.reduce((sum,row)=>sum+row.count,0)})</span>
        <ChevronDown size={16} aria-hidden="true" className={open?'rotate-180':''}/>
      </button>
      {open&&<ExpenseHistory {...{context,api,lang,c,purpose}}/>}
    </>}
    {records.filter(row=>row.source!=='expense').map(row=><div key={row.source+row.currency} className="flex flex-wrap justify-between gap-2 text-slate-600">
      <span>{sources[row.source]?.[index]}</span>{amount(row)}
    </div>)}
    {purpose==='bank'&&records.length>0&&<p className="text-xs text-slate-600">{ar?'تُسجّل مدفوعات البطاقة الخارجية ضمن البنك.':'External card payments are included in bank payments.'}</p>}
    {count>0&&<p className="text-slate-600">{counts[purpose][index]} · {count}</p>}
    <div className="flex flex-wrap items-center gap-x-4">
      {balances.map(row=><button type="button" className={linkClass} key={row.currency} onClick={()=>openLedger(purpose,row.currency)}>
        {ar?'رصيد الدفتر':'Ledger balance'} · {amount(row)}
      </button>)}
      {hasSource&&<button type="button" className={linkClass} onClick={()=>onSection(section,['sales','payments'].includes(section)?'chart-history':undefined)}>{c(section)}</button>}
    </div>
  </div>;
}
