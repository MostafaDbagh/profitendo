import { formatBusinessDate } from '../../lib/locale';
import { useState } from 'react';
import { Receipt } from 'lucide-react';
import { Field } from '../auth-v2/Fields';
import DateRangeFields from '../business-v2/DateRangeFields';
import { useLiveSearch, useResource } from '../business-v2/useBusinessApi';
import { Feedback, Pager, primaryClass } from '../business-v2/UI';
import { mutedButtonClass } from '../page-layout/tokens';
import { LoadingState } from '../page-layout/PageResults';
import { formatPurchaseAmount } from '../operations-v2/Totals';

export default function PurchaseInvoices({ context, location, api, root, c, lang, initialSupplier, busy, selectSource, readOnly, invoiceFilters, setInvoiceFilters, page, setPage }) {
  const {from,to,reference} = invoiceFilters;
  const [search,setSearch] = useState(reference.trim());
  useLiveSearch(reference,search,setSearch,setPage);
  const reversed = from && to && from > to;
  const filtered = !!(from || to || search);
  function change(field,value) {
    setInvoiceFilters(current=>({...current,[field]:value}));
    setPage(1);
  }
  const query = new URLSearchParams({kind:'RECEIPT', status:'COMPLETED', locationId:location.id, page});
  if (from) query.set('from',from);
  if (to) query.set('to',to);
  if (search) query.set('reference',search);
  if (initialSupplier) query.set('supplierId', initialSupplier.id);
  if (context.permissions['catalogue.cost']) query.set('includeValues','true');
  const {data, error, reload} = useResource(api, reversed || search!==reference.trim() ? null : root+'/operations/purchases?'+query);
  const ar = lang === 'ar';
  return <section className="flow-root min-w-0 space-y-3">
    <header className="-mx-[var(--page-panel-padding)] -mt-[var(--page-panel-padding)] flex flex-col gap-2 rounded-t-lg border-b border-slate-200 bg-slate-50 px-[var(--page-panel-padding)] py-3 lg:flex-row lg:items-center lg:justify-between lg:gap-5">
      <h3 className="flex shrink-0 items-center gap-2 font-semibold text-slate-900">
        <Receipt aria-hidden="true" className="h-5 w-5 text-emerald-700" />
        {ar?'فواتير الشراء':'Purchase invoices'}
      </h3>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:max-w-2xl lg:flex-1 lg:gap-3 [&_label]:mb-1 [&_label]:text-xs">
        <DateRangeFields id="purchase-invoices" {...{from,to,c}} onChange={change}/>
        <Field id="purchase-invoices-reference" type="search" dir="ltr" maxLength={64}
          wrapperClassName="col-span-2 min-w-0 sm:col-span-1" label={ar?'مرجع الفاتورة':'Invoice reference'}
          placeholder="RCV-0001" value={reference} onChange={event=>change('reference',event.target.value)}/>
      </div>
    </header>
    <Feedback {...{error,c}} retry={reload}/>
    {!reversed && !data && !error && <LoadingState>{c('loading')}</LoadingState>}
    {data && <>
      {!data.items.length && <p className="text-sm text-slate-600">
        {filtered ? (ar?'لا توجد فواتير مطابقة للبحث.':'No matching purchase invoices.') :
         ar?'لا توجد فواتير شراء مكتملة لهذا المتجر.':'No completed purchase invoices for this location.'}
      </p>}
      <ul className="divide-y divide-slate-100">
        {data.items.map(row=><li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0 space-y-1 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold">
              <bdi>{row.reference}</bdi>
              {row.supplierName && <bdi className="break-words">{row.supplierName}</bdi>}
              {row.invoiceTotal!=null && <bdi dir="ltr">{formatPurchaseAmount(row.invoiceTotal,row.currency)} {row.currency}</bdi>}
            </div>
            <div className="flex flex-wrap gap-x-3 text-slate-600">
              <time dir="ltr" dateTime={row.documentDate}>{formatBusinessDate(row.documentDate,context.business.dateFormat,lang)}</time>
              {row.supplierReference && <bdi className="break-all">{row.supplierReference}</bdi>}
            </div>
          </div>
          {!readOnly && <div role="group" aria-label={row.reference} className="flex flex-wrap gap-2">
            <button type="button" className={primaryClass} disabled={busy} onClick={()=>selectSource(row,true)}>
              {ar?'إرجاع الفاتورة كاملة':'Return entire invoice'}
            </button>
            <button type="button" className={mutedButtonClass} disabled={busy} onClick={()=>selectSource(row,false)}>
              {ar?'إرجاع جزئي':'Partial return'}
            </button>
            <button type="button" className={`${mutedButtonClass} !text-red-700`} disabled={busy} onClick={()=>selectSource(row,true,true)}>
              {ar?'إلغاء فاتورة الشراء':'Cancel purchase invoice'}
            </button>
          </div>}
        </li>)}
      </ul>
      {data.total>data.pageSize && <Pager {...{data,setPage,c}}/>}
    </>}
  </section>;
}
