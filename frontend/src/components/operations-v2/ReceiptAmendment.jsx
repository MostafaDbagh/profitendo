import LateDiscount,{DiscountSummary} from './LateDiscount';
import { displayTimestamp } from '../../lib/displayDate';
import { useRef, useState } from 'react';
import { Field, inputClass } from '../auth-v2/Fields';
import { OwnerPinUnlock } from '../business-v2/OwnerPin';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';
import { useResource } from '../business-v2/useBusinessApi';
import { formatBusinessDate } from '../../lib/locale';

const details = doc => ({documentDate: doc.documentDate, supplierReference: doc.supplierReference || '', notes: doc.notes || ''});
const keys = ['documentDate', 'supplierReference', 'notes'];
const changed = (previous, corrected) => keys.filter(key => (previous[key] ?? '') !== (corrected[key] ?? ''));

function Differences({ previous, corrected, c, format, lang }) {
  const display = (key, value) => key === 'documentDate' ? formatBusinessDate(value, format, lang) : value || '—';
  return <dl className="space-y-3 text-sm">
    {changed(previous, corrected).map(key => <div key={key} className="min-w-0 rounded-lg border border-slate-200 p-3">
      <dt className="font-medium">{c(key)}</dt>
      {[previous, corrected].map((snapshot, index) => <dd key={index} className="mt-1 whitespace-pre-wrap break-words">
        <span className="text-slate-500">{c(index ? 'amendAfter' : 'amendBefore')} </span>
        <bdi>{display(key, snapshot[key])}</bdi>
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
          {timeZone: context.business.timezone})}</time>
      </p>
      <p className="whitespace-pre-wrap break-words">{c('amendReason')} · <bdi>{item.reason}</bdi></p>
      {item.corrected.eventId?<DiscountSummary {...item} lang={lang}/>:
        <Differences {...item} c={c} lang={lang} format={context.business.dateFormat}/>}
    </article>)}
    <div className="flex flex-wrap gap-2">
      {page > 1 && <button className={buttonClass} onClick={() => setPage(page-1)}>{c('newerAmendments')}</button>}
      {data.more && <button className={buttonClass} onClick={() => setPage(page+1)}>{c('olderAmendments')}</button>}
    </div>
  </>;
}

export default function ReceiptAmendment({doc, context, api, path, c, lang, initial, reload, saved}) {
  const [mode, setMode] = useState(initial);
  const [values, setValues] = useState(()=>details(doc));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const trigger = useRef(null);
  const saving = useRef(false);
  const endpoint = path + '/amendments';
  const history = mode === 'history';
  const review = mode === 'review';
  const corrected = {...values, supplierReference: values.supplierReference.trim(), notes: values.notes.trim()};
  const ready = values.documentDate && reason.trim() && changed(doc, corrected).length > 0;
  function open(event, next) {
    trigger.current = event.currentTarget;
    setMode(next);
  }
  function close() {
    setMode('');
    setError('');
    setReason('');
    setValues(details(doc));
  }
  async function submit(event) {
    event.preventDefault();
    if (!ready || saving.current) return;
    if (!review) { setMode('review'); return; }
    saving.current = true;
    setBusy(true);
    try {
      await api(endpoint, {method:'POST', body:{...corrected, revision:doc.revision, reason:reason.trim(), confirm:true}});
      close();
      saved();
    } catch (failure) { setError(failure.message); }
    finally { saving.current = false; setBusy(false); }
  }
  const field = key => ({id:'amend-'+key, value:values[key], onChange:e=>setValues({...values,[key]:e.target.value})});
  return <>
    <button className={primaryClass} onClick={e=>open(e,'edit')}>{c('amendInvoice')}</button>
    {context.permissions['catalogue.cost']&&Number(doc.invoiceTotal)>0&&<LateDiscount {...{doc,api,context,path,c,lang,saved,reload}}/>}
    <button className={`${buttonClass} !border-slate-200 !bg-slate-100 !text-slate-700 hover:!bg-slate-200`} onClick={e=>open(e,'history')}>{c('amendHistory')}</button>
    {mode && <Modal {...{c,lang,busy,close}} returnFocus={trigger.current}
      title={c(history?'amendHistory':review?'reviewAmendment':'amendInvoice')+' · '+doc.reference}
      description={history ? undefined : c('amendImpact')}>
      {history ? <History {...{api,endpoint,c,lang,context}}/> :
        error === 'OWNER_PIN_REQUIRED' ? <OwnerPinUnlock {...{context,api,c,lang}} onPinStatus={()=>setError('')}/> :
        <form onSubmit={submit} className="min-w-0 space-y-4">
          <Feedback {...{error,c}} retry={error==='REVISION_CONFLICT'?reload:undefined}/>
          {review ? <>
            <Differences previous={doc} corrected={corrected} c={c} lang={lang} format={context.business.dateFormat}/>
            <p className="text-sm whitespace-pre-wrap break-words">{c('amendReason')} · <bdi>{reason.trim()}</bdi></p>
          </> : <>
            <Field {...field('documentDate')} type="date" required label={c('documentDate')}/>
            <Field {...field('supplierReference')} maxLength={120} label={c('supplierReference')}/>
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
  </>;
}
