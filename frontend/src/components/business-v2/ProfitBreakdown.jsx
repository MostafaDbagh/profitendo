import CashVarianceNote from './CashVarianceNote';

export const profitRows=['netSalesExTax','estimatedCost','grossProfit','expenses','stockProfitImpact','estimatedProfit'];

// Totals and signed adjustments come from the same server calculation as the export.
export default function ProfitBreakdown({data,c,lang,format}){
  const ar=lang==='ar';
  return <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
    <h3 className="mb-3 font-semibold text-slate-900">{ar?'حساب الربح التقديري':'Estimated profit calculation'}</h3>
    <dl className="grid gap-x-6 gap-y-3 lg:grid-cols-2 lg:grid-rows-3 lg:grid-flow-col">
      {profitRows.map(key=>{
        const value=data[key];
        const subtotal=key==='grossProfit'||key==='estimatedProfit';
        const deduct=key==='estimatedCost'||key==='expenses';
        const signed=deduct&&Number(value)!==0&&value!=null
          ? (String(value).startsWith('-')?String(value).slice(1):'-'+value) : value;
        return <div key={key} className={'flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm '+
          (subtotal?'border-t border-slate-200 pt-2 font-semibold text-slate-900':'text-slate-600')}>
          <dt>{c('metric_'+key)}</dt>
          <dd className="min-w-0 break-words text-end font-semibold tabular-nums">
            <bdi>{value==null?c('profitUnavailable'):format(signed)}</bdi>
            {key==='expenses'&&<CashVarianceNote amount={data.cashVarianceExpense} lang={lang} format={format}/>}
          </dd>
        </div>;
      })}
    </dl>
    <p className="mt-3 text-xs leading-5 text-slate-500">{ar
      ?'تشمل الفروقات تغيّر قيمة المخزون والجرد والتلف وفاقد التحويل وتسويات الموردين. المبلغ السالب يخفض الربح.'
      :'Adjustments include stock valuation, counts, damage, transfer losses and supplier adjustments. Negative amounts reduce profit.'}</p>
  </section>;
}
