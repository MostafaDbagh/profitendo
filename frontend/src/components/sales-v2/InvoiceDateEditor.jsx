import { useRef, useState } from 'react';
import CalendarInput from '../CalendarInput';
import { Field } from '../auth-v2/Fields';
import { OwnerPinUnlock } from '../business-v2/OwnerPin';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';
import useBusinessDay from '../business-v2/useBusinessDay';

// datetime-local carries the invoice's wall time, even on a device in another zone.
function localDateTime(value, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(value)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export default function InvoiceDateEditor({ doc, context, path, api, c, lang, returnFocus, close, done, onPinStatus }) {
  const ar = lang === 'ar';
  const completed = doc.status === 'COMPLETED';
  const original = localDateTime(doc.invoiceDate || doc.completedAt || doc.createdAt, doc.timezone);
  const [value, setValue] = useState(original);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const submitting = useRef(false);
  const max = useBusinessDay(doc.timezone) + 'T23:59';
  const future = value > max;
  const blocked = !value || future || busy || stale || (completed && (reason.trim().length < 3 || value === original));
  const endpoint = `${path}/${doc.id}`;

  async function save(event) {
    event.preventDefault();
    event.stopPropagation();
    if (blocked || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const body = { revision: doc.revision, invoiceDate: value };
      if (completed) Object.assign(body, { reason: reason.trim(), confirm: true });
      done(await api(endpoint + '/invoice-date', { method:'PATCH', body }));
    } catch (e) {
      if (completed && ['REVISION_CONFLICT', 'SAVE_UNCONFIRMED'].includes(e.message)) setStale(true);
      setError(completed && e.message === 'INVOICE_BEFORE_OPENING' ? 'CORRECTION_BEFORE_OPENING' : e.message);
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  async function refresh() {
    setBusy(true);
    try {
      done(await api(endpoint));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal {...{c,lang,busy,close,returnFocus}}
    title={ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date'}
    description={completed ? (ar
      ? 'يتغيّر تاريخ البيع في التقارير والدفاتر. يبقى تاريخ التحصيل كما هو.'
      : 'This changes the sale date in reports and the ledger. The payment date stays the same.') : undefined}>
    {context && error === 'OWNER_PIN_REQUIRED' ?
      <OwnerPinUnlock {...{context,api,c,lang}} onPinStatus={status => { onPinStatus?.(status); setError(''); }}/> :
      <form onSubmit={save} className="grid min-w-0 gap-4">
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-700">
          <span>{ar ? 'تاريخ ووقت الفاتورة' : 'Invoice date and time'} <bdi>{doc.timezone}</bdi></span>
          <CalendarInput type="datetime-local" dir="ltr" {...{value,max}} required disabled={busy || stale}
            onChange={e => { setError(''); setValue(e.target.value); }}
            className="h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:ring-2 focus-visible:ring-emerald-600"/>
        </label>
        {completed && <Field id="sale-date-reason" label={c('amendReason')}
          value={reason} onChange={e => setReason(e.target.value)} required disabled={busy || stale}
          minLength={3} maxLength={500} autoComplete="off"
          placeholder={ar ? 'مثال، تصحيح يوم البيع' : 'e.g. Correct the day of sale'}
          hint={ar ? 'أدخل 3 أحرف على الأقل. يُحفظ السبب مع التعديل.' : 'Enter at least 3 characters. The reason is saved with this change.'}/>}
        <Feedback c={c} error={future ? 'FUTURE_INVOICE_DATE' : error}/>
        <div className="flex flex-wrap gap-2">
          {stale ? <button type="button" className={primaryClass} disabled={busy} onClick={refresh}>{c('reload')}</button> :
            <button type="submit" className={primaryClass} disabled={blocked}>{busy ? c('saving') : ar ? 'حفظ' : 'Save'}</button>}
          <button type="button" className={buttonClass} disabled={busy} onClick={close}>{ar ? 'إلغاء' : 'Cancel'}</button>
        </div>
      </form>}
  </Modal>;
}
