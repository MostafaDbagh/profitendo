import { useRef, useState } from 'react';
import { displayDay } from '../../lib/displayDate';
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

function ledgerHint(start, confirmed, originalDay, value, lang, context) {
  const originalEarly = originalDay && originalDay < start;
  if (!start || (!originalEarly && (!value || value.slice(0, 10) >= start))) return null;
  const day = date => <bdi dir="ltr">{displayDay(date, lang)}</bdi>;
  const ar = lang === 'ar';
  return <>
    {originalEarly
      ? ar ? <>تاريخ الفاتورة الأصلي {day(originalDay)} يسبق بداية دفتر الأستاذ في {day(start)}.</>
        : <>The original invoice date {day(originalDay)} is before the ledger start on {day(start)}.</>
      : ar ? <>يبدأ دفتر الأستاذ في {day(start)}. اختر هذا اليوم أو يوماً لاحقاً.</>
        : <>The ledger starts on {day(start)}. Choose that day or a later date.</>}
    {confirmed === false && context?.subscriptionAccess?.features?.growth !== false &&
      context?.subscriptionAccess?.active !== false && !context?.business?.booksClosedThrough && (ar
      ? ' يمكن لمالك المنشأة تثبيت تاريخ بداية أسبق مرة واحدة من «المحاسبة» ثم «دليل الحسابات».'
      : ' The owner can confirm an earlier start once under Accounting → Chart of accounts.')}
    {confirmed && (ar ? ' تاريخ البداية مثبّت ولا يمكن تغييره.' : ' The start date is locked.')}
  </>;
}

export default function InvoiceDateEditor({ doc, context, path, api, c, lang, returnFocus, close, done, onPinStatus }) {
  const ar = lang === 'ar';
  const completed = doc.status === 'COMPLETED';
  const original = localDateTime(doc.invoiceDate || doc.completedAt || doc.createdAt, doc.timezone);
  const [value, setValue] = useState(original);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [stale, setStale] = useState(false);
  const [ledger, setLedger] = useState(doc);
  const submitting = useRef(false);
  const max = useBusinessDay(doc.timezone) + 'T23:59';
  const future = value > max;
  // The owner can confirm the start on another device. Only the server rejects a date.
  const originalDay = completed && (doc.invoiceDay || original).slice(0, 10);
  const hint = ledgerHint(ledger.ledger_start, ledger.ledger_start_confirmed, originalDay, value, lang, context);
  const showHint = hint && !future && !error;
  const openingError = hint ? 'INVOICE_START_LIMIT' : completed ? 'CORRECTION_BEFORE_OPENING' : 'INVOICE_BEFORE_OPENING';
  const feedback = error === 'INVOICE_BEFORE_OPENING' ? openingError : error;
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
      if (e.message === 'SAVE_UNCONFIRMED' || (completed && e.message === 'REVISION_CONFLICT')) setStale(true);
      if (e.message === 'INVOICE_BEFORE_OPENING' && ledger.ledger_start_confirmed === false) {
        // Refresh the limit without replacing the entered date, reason or document revision.
        try { setLedger(await api(endpoint)); } catch { /* Keep the original rejection. */ }
      }
      setError(e.message);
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
      setLoadError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal {...{c,lang,busy,close,returnFocus}}
    title={ar ? 'تعديل تاريخ الفاتورة' : 'Edit invoice date'}
    description={completed ? (ar
      ? 'يتغيّر تاريخ البيع في التقارير وفي قيود البيع إن وُجدت. يبقى تاريخ التحصيل كما هو.'
      : 'This changes the sale date in reports and any existing sale entries. The payment date stays the same.') : undefined}>
    {context && error === 'OWNER_PIN_REQUIRED' ?
      <OwnerPinUnlock {...{context,api,c,lang}} onPinStatus={status => { onPinStatus?.(status); setError(''); }}/> :
      <form onSubmit={save} className="grid min-w-0 gap-4">
        <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-700">
          <span>{ar ? 'تاريخ ووقت الفاتورة' : 'Invoice date and time'} <bdi>{doc.timezone}</bdi></span>
          <CalendarInput type="datetime-local" dir="ltr" {...{value,max}} required disabled={busy || stale}
            aria-describedby={showHint ? 'invoice-ledger-start' : undefined}
            onChange={e => { setError(''); setValue(e.target.value); }}
            className="h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:ring-2 focus-visible:ring-emerald-600"/>
        </label>
        {showHint && <p id="invoice-ledger-start" role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">{hint}</p>}
        {completed && <Field id="sale-date-reason" label={c('amendReason')}
          value={reason} onChange={e => setReason(e.target.value)} required disabled={busy || stale}
          minLength={3} maxLength={500} autoComplete="off"
          placeholder={ar ? 'مثال، تصحيح يوم البيع' : 'e.g. Correct the day of sale'}
          hint={ar ? 'أدخل 3 أحرف على الأقل. يُحفظ السبب مع التعديل.' : 'Enter at least 3 characters. The reason is saved with this change.'}/>}
        <Feedback c={key => key === 'INVOICE_START_LIMIT' ? hint : c(key)}
          loadError={loadError} error={future ? 'FUTURE_INVOICE_DATE' : feedback}/>
        <div className="flex flex-wrap gap-2">
          {stale ? <button type="button" className={primaryClass} disabled={busy} onClick={refresh}>{c('reload')}</button> :
            <button type="submit" className={primaryClass} disabled={blocked}>{busy ? c('saving') : ar ? 'حفظ' : 'Save'}</button>}
          <button type="button" className={buttonClass} disabled={busy} onClick={close}>{ar ? 'إلغاء' : 'Cancel'}</button>
        </div>
      </form>}
  </Modal>;
}
