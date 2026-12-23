import { useState } from 'react';
import { ChevronDown, PackageCheck, ShoppingCart } from 'lucide-react';
import DateRangeFields from '../business-v2/DateRangeFields';
import { mutedButtonClass, rowButtonClass } from '../page-layout/tokens';
import TableStatus from '../page-layout/TableStatus';
import { PageLayout } from '../page-layout/PageLayout';
import { LoadingState } from '../page-layout/PageResults';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Pager, Table } from '../business-v2/UI';
import DocumentEditor from './DocumentEditor';
import PlannedOrderEditor from './PlannedOrderEditor';
import DocumentDetail from './DocumentDetail';
import { formatPurchaseAmount } from './Totals';
import { formatBusinessDate } from '../../lib/locale';

export default function Purchases({context, api, c, lang, initialSupplier, initialAction, onSection}) {
  const [dates, setDates] = useState({from: '', to: ''});
  const invalidRange = dates.from && dates.to && dates.from > dates.to;
  function changeDates(next) {
    setDates(next);
    setPage(1);
  }
  const [page, setPage] = useState(1);
  const [screen, setScreen] = useState(() => initialAction === 'new' && context.permissions['receiving.create']
    ? {type: 'edit', kind: 'RECEIPT'}
    : null);
  const [editorBusy, setEditorBusy] = useState(false);
  const path = `/businesses/${context.business.id}/operations/purchases`;
  const query = new URLSearchParams({kind: 'ALL', page});
  const showValues = context.permissions['catalogue.cost'];
  if (showValues) query.set('includeValues', 'true');
  if (initialSupplier) query.set('supplierId', initialSupplier.id);
  if (dates.from) query.set('from', dates.from);
  if (dates.to) query.set('to', dates.to);
  const {data, error, reload} = useResource(api, screen || invalidRange ? null : `${path}?${query}`);

  function close() {
    setScreen(null);
    if (initialAction === 'new' && onSection) onSection('purchases');
    else reload();
  }
  function showSaved(doc) {
    setPage(1);
    setScreen({type: 'detail', id: doc.id, notice: 'documentSaved'});
  }
  if (screen?.type === 'detail') {
    return <DocumentDetail {...{context, api, c, lang, close}} id={screen.id} notice={screen.notice} initialAmendment={screen.amendment}
      edit={doc => setScreen({type: 'edit', kind: doc.kind, doc})}
      receive={seed => setScreen({type: 'edit', kind: 'RECEIPT', seed})}/>;
  }

  const editorProps = {context, api, c, lang, close, embedded: true, onBusyChange: setEditorBusy, done: showSaved};
  const editor = screen?.type === 'edit' && (screen.kind === 'ORDER' && !screen.doc?.locationId
    ? <PlannedOrderEditor {...editorProps} initialSupplier={initialSupplier} document={screen.doc}/>
    : <DocumentEditor {...editorProps} kind={screen.kind} document={screen.doc} seed={screen.seed}/>);
  if (editor && screen.kind === 'RECEIPT' && !screen.doc && !screen.seed) return editor;

  const actions = [
    {id: 'order', icon: ShoppingCart, label: lang === 'ar' ? 'طلب من المورد' : 'Order from supplier',
      visible: !!context.permissions['purchasing.manage'], pressed: screen?.kind === 'ORDER', disabled: editorBusy,
      onClick: () => { if (screen?.kind !== 'ORDER') setScreen({type: 'edit', kind: 'ORDER'}); }},
    {id: 'receipt', icon: PackageCheck, label: lang === 'ar' ? 'استلام مخزون' : 'Receive stock', variant: 'primary',
      visible: !!context.permissions['receiving.create'], pressed: screen?.kind === 'RECEIPT', disabled: editorBusy,
      onClick: () => { if (screen?.kind !== 'RECEIPT') setScreen({type: 'edit', kind: 'RECEIPT'}); }},
  ];
  return <PageLayout title={c('purchases')} actions={actions}>
    {editor ? <div className="border-t border-slate-200 pt-5">{editor}</div> :
      <details open className="group space-y-3">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-lg py-2 text-base font-semibold text-slate-900 focus-visible:ring-2 focus-visible:ring-emerald-600 [&::-webkit-details-marker]:hidden">
          {c('history')}<ChevronDown aria-hidden="true" className="h-4 w-4 -rotate-90 group-open:rotate-0 rtl:rotate-90 rtl:group-open:rotate-0"/>
        </summary>
        <div className="flex flex-wrap items-start gap-3">
          <div className="grid w-full min-w-0 grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:w-auto">
            <DateRangeFields id="purchases" {...dates} c={c}
              onChange={(field, value) => changeDates({...dates, [field]: value})}/>
          </div>
          {(dates.from || dates.to) && <button type="button" className={`${mutedButtonClass} sm:mt-7`}
            onClick={() => changeDates({from: '', to: ''})}>{c('clearPurchaseDates')}</button>}
        </div>
        <Feedback {...{error, c}} retry={reload}/>
        {!invalidRange && !data && !error && <LoadingState>{c('loading')}</LoadingState>}
        {!invalidRange && data && <>
          <Table compact tools={false} c={c} headers={['selectedSupplier', 'selectedLocation', 'documentDate', 'purchasePaymentStatus', ...(showValues ? ['purchaseValue'] : []), 'status', 'actions']} numericHeaders={['purchaseValue']}
            empty={!data.items.length} tableClassName="min-w-[640px] [&_td]:whitespace-nowrap">
            {data.items.map(doc => <tr key={doc.id}>
              <td className="px-5 py-3">{doc.kind==='RECEIPT' && (doc.paymentTerms!=='CASH' || doc.unassignedBalance) && doc.status==='COMPLETED' && !doc.supplierId
                ? <span className="text-amber-800">{c('missingCreditSupplier')}</span> : doc.supplierName || '—'}</td>
              <td className="px-5 py-3">{doc.locationName || '—'}</td>
              <td className="px-5 py-3"><time dir="ltr" dateTime={doc.documentDate}>{formatBusinessDate(doc.documentDate, context.business.dateFormat, lang)}</time></td>
              <td className="px-5 py-3">
                {doc.paymentTerms === 'CASH' ? c('purchaseCash') : doc.paymentTerms === 'CREDIT' ? c('purchaseCredit') : '—'}
              </td>
              {showValues && <td className="px-5 py-3 text-end tabular-nums">
                {doc.totalValue != null ? <bdi dir="ltr" className="font-semibold">
                  {formatPurchaseAmount(doc.invoiceTotal??doc.totalValue,doc.currency)} {doc.currency}
                </bdi> : '—'}
              </td>}
              <td className="px-5 py-3"><TableStatus status={doc.status}>{c(doc.status)}</TableStatus></td>
              <td className="px-5 py-3"><button type="button" className={rowButtonClass}
                onClick={() => setScreen({type: 'detail', id: doc.id})}>{c('openInvoice')}</button>
                {context.role==='OWNER' && doc.kind==='RECEIPT' && doc.status==='COMPLETED' && <>
                  <button type="button" className={rowButtonClass} onClick={()=>setScreen({type:'detail', id:doc.id, amendment:'edit'})}>{c('amendInvoice')}</button>
                  <button type="button" className={rowButtonClass} onClick={()=>setScreen({type:'detail', id:doc.id, amendment:'history'})}>{c('amendHistory')}</button>
                </>}
              </td>
            </tr>)}
          </Table>
          <Pager {...{data, setPage, c}} summary={showValues && data.purchaseTotals ? <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span>{c('totalPurchaseValue')}</span>
            {(data.invoiceTotals??data.purchaseTotals).map(({currency, value}) => <bdi key={currency} dir="ltr" className="font-semibold tabular-nums text-slate-900">{formatPurchaseAmount(value,currency)} {currency}</bdi>)}
          </span> : undefined}/>
        </>}
      </details>}
  </PageLayout>;
}
