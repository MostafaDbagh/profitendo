import { useRef, useState } from 'react';
import { LockKeyhole, Pencil } from 'lucide-react';
import { displayDate } from '../../lib/displayDate';
import { Field } from '../auth-v2/Fields';
import { buttonClass, Feedback, Modal, primaryClass } from './UI';

const date = (day, lang) => <bdi dir="ltr">{displayDate(day, lang === 'ar' ? 'ar' : 'en-GB', { timeZone: 'UTC' })}</bdi>;

function ConfirmStart({ start, latestStart, lang, c, api, businessId, refresh, close, returnFocus }) {
  const ar = lang === 'ar';
  const [day, setDay] = useState(start);
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const valid = day && day <= latestStart;
  async function submit(event) {
    event.preventDefault();
    if (!valid || !approved || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await api(`/businesses/${businessId}/books`, {
        method: 'POST', body: { action: 'confirmStart', expectedStart: start, day, confirm: true },
      });
      refresh('');
    } catch (failure) {
      const code = failure.message;
      if (['BOOKS_START_LOCKED', 'BOOKS_START_ACTIVITY', 'PERIOD_CLOSED', 'REVISION_CONFLICT', 'SAVE_UNCONFIRMED'].includes(code)) {
        // A second device may have confirmed the date. Only repeat the read.
        refresh(code, day);
      } else {
        setApproved(false);
        setError(code);
      }
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }
  return <Modal {...{lang, c, busy, close, returnFocus}}
    title={ar ? 'تثبيت تاريخ بداية دفتر الأستاذ' : 'Confirm the ledger start date'}
    description={ar ? 'اختر يوماً يشمل أقدم فاتورة تريد تعديلها. بعد التثبيت لن تتمكّن من تغيير هذا التاريخ.' :
      'Choose a day on or before the earliest invoice you need to edit. Once confirmed, the start date cannot be changed.'}>
    <form onSubmit={submit} className="space-y-4">
      <Feedback {...{error, c}} />
      <Field id="ledger-start-day" type="date" label={ar ? 'تاريخ بداية دفتر الأستاذ' : 'Ledger start date'}
        required disabled={busy} value={day} max={latestStart} dir="ltr"
        hint={<>{ar ? 'آخر تاريخ متاح ' : 'Latest available date '}{date(latestStart, lang)}</>}
        onChange={e => { setDay(e.target.value); setApproved(false); setError(''); }} />
      <p className="text-sm leading-relaxed text-slate-600">
        {ar ? 'تبقى القيود والأرصدة الافتتاحية المرحّلة في تواريخها. لن تُنشأ قيود تلقائياً للحركات القديمة.' :
          'Existing entries and posted opening balances keep their dates. This will not create entries for past transactions.'}
      </p>
      <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-relaxed text-amber-950">
        <input data-testid="ledger-start-approve" type="checkbox" required className="mt-1 size-4 shrink-0 accent-emerald-600"
          disabled={busy || !valid} checked={approved} onChange={e => setApproved(e.target.checked)} />
        <span>{ar ? 'أوافق على تثبيت تاريخ البداية نهائياً' : 'I agree to permanently lock the start date'}
          {valid && <strong> {ar ? date(day, lang) : displayDate(day, 'en-GB', {
            timeZone:'UTC', day:'numeric', month:'long', year:'numeric',
          })}</strong>}
        </span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button data-testid="ledger-start-save" type="submit" className={primaryClass} disabled={busy || !valid || !approved}>
          {busy ? c('saving') : ar ? 'تثبيت التاريخ' : 'Confirm and lock'}
        </button>
        <button type="button" className={buttonClass} onClick={close} disabled={busy}>{c('cancel')}</button>
      </div>
    </form>
  </Modal>;
}

export default function LedgerStart({ data, business, api, lang, c, refresh }) {
  const [trigger, setTrigger] = useState(null);
  const { start, startConfirmed, closedThrough, latestStart } = data;
  const ar = lang === 'ar';
  if (!start && !business.booksStartedAt) return null;
  return <>
    <div role="note" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{ar ? 'يبدأ دفتر الأستاذ في' : 'The general ledger starts on'}{' '}
          {start ? date(start, lang) : <bdi dir="ltr">{displayDate(business.booksStartedAt, ar ? 'ar' : 'en-GB', { timeZone: business.timezone })}</bdi>}
        </p>
        {startConfirmed ? <span role="status" data-testid="ledger-start-locked" className="inline-flex items-center gap-1.5 font-semibold">
          <LockKeyhole className="size-4" aria-hidden="true"/>{ar ? 'تاريخ البداية مثبّت' : 'Start date locked'}
        </span> : closedThrough ? <p>{ar ? 'يتعذّر تثبيت البداية ما دامت هناك فترة مغلقة.' : 'The start date cannot be confirmed while a period is closed.'}</p> :
          start && latestStart && <button type="button" data-testid="ledger-start-edit" className={buttonClass} onClick={e => setTrigger(e.currentTarget)}>
            <Pencil className="size-4" aria-hidden="true"/>{ar ? 'تحديد تاريخ البداية لمرة واحدة' : 'Set start date once'}
          </button>}
      </div>
      <p>{ar ? 'تعرض الدفاتر المساعدة جميع الحركات، بما فيها ما سبق هذا التاريخ. يعرض دفتر الأستاذ القيود منذ تاريخ البدء وأي أرصدة افتتاحية مُرحّلة. قد تختلف الأرقام بينهما.' :
        'Subledgers include activity before this date. Ledger balances include entries from this date and any posted opening balances. The two figures can differ.'}</p>
    </div>
    {trigger && !startConfirmed && !closedThrough && <ConfirmStart {...{start, latestStart, api, lang, c, refresh}}
      businessId={business.id} close={() => setTrigger(null)} returnFocus={trigger}/>}
  </>;
}
