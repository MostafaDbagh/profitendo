import SupplierSearch from './SupplierSearch';
import SupplierForm from './SupplierForm';
import LateDiscount,{DiscountSummary} from './LateDiscount';
import { additionalDiscount } from './receiptDiscount';
import { displayTimestamp } from '../../lib/displayDate';
import { useRef, useState } from 'react';
import { Field, inputClass } from '../auth-v2/Fields';
import { OwnerPinUnlock } from '../business-v2/OwnerPin';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';
import { useResource } from '../business-v2/useBusinessApi';
import { formatBusinessDate } from '../../lib/locale';

const details = doc => ({documentDate: doc.documentDate, supplierReference: doc.supplierReference || '', notes: doc.notes || ''});
const keys = ['supplierName', 'documentDate', 'supplierReference', 'notes'];
const changed = (previous, corrected) => keys.filter(key => (previous[key] ?? '') !== (corrected[key] ?? ''));

function Differences({ previous, corrected, c, format, lang }) {
  const fields = changed(previous, corrected);
  if (!fields.length) return null;
  const display = (key, value) => key === 'documentDate' ? formatBusinessDate(value, format, lang) : value || '—';
  return <dl className="space-y-3 text-sm">
    {fields.map(key => <div key={key} className="min-w-0 rounded-lg border border-slate-200 p-3">
      <dt className="font-medium">{c(key)}</dt>
      {[previous, corrected].map((snapshot, index) => <dd key={index} className="mt-1 whitespace-pre-wrap break-words">
        <span className="text-slate-500">{c(index ? 'amendAfter' : 'amendBefore')} </span>
        <bdi>{display(key, snapshot[key])}</bdi>
        {key==='supplierName' && snapshot.supplierCode && <> · <bdi dir="ltr" className="text-xs text-slate-600">{snapshot.supplierCode}</bdi></>}
      </dd>)}
    </div>)}
  </dl>;
}

function History({ api, endpoint, c, lang, context }) {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource(api, endpoint + '?page=' + page);
  if (error === 'OWNER_PIN_REQUIRED') return <OwnerPinUnlock {...{context, api, lang, c}} onPinStatus={reload}/>;
  if (error) return <Feedback error={error} c={c} retry={reload}/>;
  if (!data) return <p role="status">{c('loading')}</p>;
  if (!data.items.length) return <p className="text-sm text-slate-600">{c('noAmendments')}</p>;
  return <>
    {data.items.map(item => <article key={item.revision} className="min-w-0 space-y-2 border-b pb-4 text-sm">
      <p className="flex flex-wrap justify-between gap-2">
        <bdi className="font-semibold break-words">{item.actorName}</bdi>
        <time dateTime={item.createdAt}>{displayTimestamp(item.createdAt, lang === 'ar' ? 'ar-AE' : 'en-GB',
          {timeZone: context.business.reportingTimezone||context.business.timezone})}</time>
      </p>
      <p className="whitespace-pre-wrap break-words">{c('amendReason')} · <bdi>{item.reason}</bdi></p>
      <Differences {...item} c={c} lang={lang} format={context.business.dateFormat}/>
      {item.corrected.entry && <p className="font-medium">{lang==='ar'?'قيد التسوية':'Adjustment entry'} <bdi>#{item.corrected.entry}</bdi></p>}
      {item.corrected.eventId && <DiscountSummary {...item} lang={lang}/>}
    </article>)}
    <div className="flex flex-wrap gap-2">
      {page > 1 && <button className={buttonClass} onClick={() => setPage(page-1)}>{c('newerAmendments')}</button>}
      {data.more && <button className={buttonClass} onClick={() => setPage(page+1)}>{c('olderAmendments')}</button>}
    </div>
  </>;
}

const emptyEntry = {field:'total',value:''};

export default function ReceiptAmendment({doc, context, api, path, c, lang, initial, reload, saved}) {
  const [mode, setMode] = useState(initial);
  const [values, setValues] = useState(()=>details(doc));
  const [supplier, setSupplier] = useState(null);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const supplierTrigger = useRef(null);
  const [entry, setEntry] = useState(emptyEntry);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const saving = useRef(false);
  const endpoint = path + '/amendments';
  const history = mode === 'history';
  const review = mode === 'review';
  const corrected = {...values, supplierReference: values.supplierReference.trim(), notes: values.notes.trim()};
  const canDiscount = context.permissions['catalogue.cost'] && Number(doc.invoiceTotal)>0;
  const discount = canDiscount ? additionalDiscount(doc.invoiceTotal, doc.currency, entry.field, entry.value) : null;
  const supplierPath = '/businesses/' + context.business.id + '/operations/suppliers';
  const missingSupplier = !doc.supplierId;
  const supplierRequired = missingSupplier && (doc.paymentTerms !== 'CASH' || Boolean(entry.value));
  const hasDetails = changed(details(doc), corrected).length > 0;
  const ready = values.documentDate && reason.trim() && (!supplierRequired || supplier?.id)
    && (entry.value ? discount?.ready : hasDetails || supplier?.id);
  function open(event, next) {
    trigger.current = event.currentTarget;
    setMode(next);
  }
  function close() {
    setMode('');
    setError('');
    setReason('');
    setEntry(emptyEntry);
    setSupplier(null);
    setAddingSupplier(false);
    setValues(details(doc));
  }
  async function submit(event) {
    event.preventDefault();
    if (!ready || saving.current) return;
    if (!review) { setMode('review'); return; }
    saving.current = true;
    setBusy(true);
    try {
      const confirmation = {revision:doc.revision, reason:reason.trim(), confirm:true,
        ...(supplier && {supplierId:supplier.id})};
      if (discount?.ready) {
        await api(path+'/discounts', {method:'POST', body:{
          ...confirmation, amount:discount.amount, ...(hasDetails ? {details:corrected} : {}),
        }});
      } else {
        await api(endpoint, {method:'POST', body:{...corrected, ...confirmation}});
      }
      close();
      saved();
    } catch (failure) { setError(failure.message); }
    finally { saving.current = false; setBusy(false); }
  }
  const field = key => ({id:'amend-'+key, value:values[key], onChange:e=>setValues({...values,[key]:e.target.value})});
  return <>
    <button className={primaryClass} onClick={e=>open(e,'edit')}>{c('amendInvoice')}</button>
    <button className={`${buttonClass} !border-slate-200 !bg-slate-100 !text-slate-700 hover:!bg-slate-200`} onClick={e=>open(e,'history')}>{c('amendHistory')}</button>
    {mode && <Modal {...{c,lang,busy,close}} returnFocus={trigger.current}
      title={c(history?'amendHistory':review?'reviewAmendment':'amendInvoice')+' · '+doc.reference}
      description={history ? undefined : c(missingSupplier && !review ? 'amendSupplierHint'
        : canDiscount && (!review || discount.ready) ? 'amendDiscountImpact' : 'amendImpact')}>
      {history ? <History {...{api,endpoint,c,lang,context}}/> :
        error === 'OWNER_PIN_REQUIRED' ? <OwnerPinUnlock {...{context,api,c,lang}} onPinStatus={()=>setError('')}/> :
        <form onSubmit={submit} className="min-w-0 space-y-3 sm:space-y-4">
          <Feedback {...{error,c}} retry={error==='REVISION_CONFLICT'?reload:undefined}/>
          {review ? <>
            <Differences previous={doc} corrected={{...corrected,supplierName:supplier?.name ?? doc.supplierName,supplierCode:supplier?.code}}
              c={c} lang={lang} format={context.business.dateFormat}/>
            {supplier && <p className="text-sm text-slate-600">{c('amendSupplierReview')}</p>}
            {discount?.ready && <>
              <DiscountSummary previous={doc} corrected={{currency:doc.currency,discount:discount.amount,invoiceTotal:discount.total}} lang={lang}/>
              <p className="text-sm text-slate-600">{c('amendOverpayment')}</p>
            </>}
            <p className="text-sm whitespace-pre-wrap break-words">{c('amendReason')} · <bdi>{reason.trim()}</bdi></p>
          </> : <>
            {missingSupplier && <SupplierSearch {...{api,c,lang}} path={supplierPath} value={supplier}
              onSelect={setSupplier} disabled={busy} required={supplierRequired}
              labelAction={context.permissions['suppliers.create'] && <button type="button" disabled={busy}
                className="rounded text-sm font-semibold text-emerald-700 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-500"
                onClick={e=>{supplierTrigger.current=e.currentTarget;setAddingSupplier(true);}}>{c('addSupplier')}</button>}/>}
            <div className="grid min-w-0 items-end gap-3 min-[384px]:grid-cols-2">
              <Field {...field('documentDate')} wrapperClassName="min-w-0" type="date" required label={c('documentDate')}/>
              <Field {...field('supplierReference')} wrapperClassName="min-w-0" maxLength={120} label={c('supplierReference')} placeholder={c('supplierReferencePlaceholder')}/>
            </div>
            {supplierRequired && !supplier && doc.paymentTerms==='CASH' && <p role="status" className="text-sm text-amber-800">
              {lang==='ar'?'اختر المورد لتسجيل رصيد الخصم على حسابه.':'Select a supplier to record the discount on their account.'}
            </p>}
            {canDiscount && <LateDiscount {...{doc, lang, entry, setEntry}} values={discount}/>}
            <label className="block text-sm font-medium">{c('notes')}
              <textarea {...field('notes')} className={inputClass} rows={2} maxLength={2000}/>
            </label>
            <label className="block text-sm font-medium">{c('amendReason')} *
              <textarea value={reason} onChange={e=>setReason(e.target.value)} required className={inputClass} rows={2} maxLength={500}/>
            </label>
          </>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryClass} disabled={busy || !ready || error==='REVISION_CONFLICT'}>
              {c(review?'saveAmendment':'reviewAmendment')}
            </button>
            <button type="button" className={buttonClass} disabled={busy} onClick={()=>{
              if (review) { setMode('edit'); setError(''); } else close();
            }}>{c(review?'back':'cancel')}</button>
          </div>
        </form>}
    </Modal>}
    {addingSupplier && <SupplierForm {...{api,c,lang}} path={supplierPath} returnFocus={supplierTrigger.current}
      close={()=>setAddingSupplier(false)} done={created=>{setSupplier(created);setAddingSupplier(false);}}/>}
  </>;
}
