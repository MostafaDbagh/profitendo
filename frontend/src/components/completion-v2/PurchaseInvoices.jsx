import { formatBusinessDate } from '../../lib/locale';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Pager, primaryClass } from '../business-v2/UI';
import { mutedButtonClass } from '../page-layout/tokens';
import { LoadingState } from '../page-layout/PageResults';
import { formatPurchaseAmount } from '../operations-v2/Totals';

export default function PurchaseInvoices({ context, location, api, root, c, lang, initialSupplier, busy, selectSource, readOnly, page, setPage }) {
  const query = new URLSearchParams({kind:'RECEIPT', status:'COMPLETED', locationId:location.id, page});
  if (initialSupplier) query.set('supplierId', initialSupplier.id);
  if (context.permissions['catalogue.cost']) query.set('includeValues','true');
  const {data, error, reload} = useResource(api, root+'/operations/purchases?'+query);
  const ar = lang === 'ar';
  return <section className="min-w-0 space-y-3">
    <h3 className="font-semibold">{ar?'فواتير الشراء':'Purchase invoices'}</h3>
    <Feedback {...{error,c}} retry={reload}/>
    {!data && !error && <LoadingState>{c('loading')}</LoadingState>}
    {data && <>
      {!data.items.length && <p className="text-sm text-slate-600">
        {ar?'لا توجد فواتير شراء مكتملة لهذا المتجر.':'No completed purchase invoices for this location.'}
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
          </div>}
        </li>)}
      </ul>
      {data.total>data.pageSize && <Pager {...{data,setPage,c}}/>}
    </>}
  </section>;
}
