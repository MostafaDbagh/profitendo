import { useRef, useState } from 'react';
import { Field, inputClass } from '../auth-v2/Fields';
import { OwnerPinUnlock } from '../business-v2/OwnerPin';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';
import { additionalDiscount } from './receiptDiscount';
import { formatPurchaseAmount } from './Totals';

export function DiscountSummary({ previous, corrected, lang }) {
  const ar = lang === 'ar';
  const { currency, discount, invoiceTotal, refundDue, outstanding } = corrected;
  const rows = [
    [ar ? 'قبل الخصم' : 'Before discount', previous.invoiceTotal],
    [ar ? 'الخصم الإضافي' : 'Additional discount', discount],
    [ar ? 'الإجمالي الجديد' : 'New total', invoiceTotal],
  ];
  if (Number(refundDue) > 0) rows.push([ar ? 'مستحق من المورد' : 'Due from supplier', refundDue]);
  if (Number(outstanding) > 0) rows.push([ar ? 'متبقي للمورد' : 'Due to supplier', outstanding]);
  return (
    <dl className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-2">
          <dt>{label}</dt>
          <dd className="font-semibold tabular-nums">
            <bdi dir="ltr">
              {formatPurchaseAmount(value, currency)} {currency}
            </bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function LateDiscount({ api, context, doc, path, c, lang, saved, reload }) {
  const ar = lang === 'ar';
  const trigger = useRef(null),
    saving = useRef(false);
  const [mode, setMode] = useState('');
  const [entry, setEntry] = useState({ field: 'total', value: '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = ar ? 'خصم بعد اعتماد الفاتورة' : 'Discount after receipt';
  const { currency, invoiceTotal } = doc;
  const values = additionalDiscount(invoiceTotal, currency, entry.field, entry.value);
  const review = mode === 'review';
  function close() {
    setMode('');
    setReason('');
    setError('');
    setEntry({ field: 'total', value: '' });
  }
  async function submit(event) {
    event.preventDefault();
    if (!values.ready || !reason.trim() || saving.current) return;
    if (!review) {
      setMode('review');
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      await api(path + '/discounts', {
        method: 'POST',
        body: {
          revision: doc.revision,
          amount: values.amount,
          reason: reason.trim(),
          confirm: true,
        },
      });
      close();
      saved();
    } catch (e) {
      setError(e.message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  function field(key, label) {
    return (
      <Field
        id={'late-discount-' + key}
        label={label}
        value={values[key]}
        dir="ltr"
        inputMode="decimal"
        wrapperClassName="min-w-0"
        placeholder="0"
        autoComplete="off"
        aria-invalid={entry.field === key && !!entry.value && !values.ready}
        onChange={(e) => setEntry({ field: key, value: e.target.value })}
      />
    );
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`${buttonClass} !border-red-200 !bg-red-50 !text-red-700 hover:!bg-red-100`}
        onClick={() => setMode('edit')}
      >
        {title}
      </button>
      {mode && (
        <Modal
          {...{ c, lang, busy, close }}
          returnFocus={trigger.current}
          title={title + ' · ' + doc.reference}
          description={
            ar
              ? 'يُسجّل الخصم بتاريخ اليوم ويعدّل التكلفة ورصيد المورد دون تغيير الكميات أو المدفوعات.'
              : 'Posted today. Updates costs and the supplier balance without changing quantities or payments.'
          }
        >
          {error === 'OWNER_PIN_REQUIRED' ? (
            <OwnerPinUnlock {...{ context, api, c, lang }} onPinStatus={() => setError('')} />
          ) : (
            <form className="space-y-4" onSubmit={submit}>
              <Feedback {...{ error, c }} retry={error === 'REVISION_CONFLICT' ? reload : undefined} />
              {review ? (
                <>
                  <DiscountSummary
                    previous={doc}
                    corrected={{ currency, discount: values.amount, invoiceTotal: values.total }}
                    lang={lang}
                  />
                  <p className="break-words text-sm">
                    {c('amendReason')} · <bdi>{reason}</bdi>
                  </p>
                  <p className="text-sm text-slate-600">
                    {ar
                      ? 'إذا تجاوز المدفوع الإجمالي الجديد، يُسجّل الفرق كمبلغ مستحق من المورد.'
                      : 'Any overpayment will be recorded as a balance due from the supplier.'}
                  </p>
                </>
              ) : (
                <>
                  <p className="flex flex-wrap justify-between gap-2 font-semibold">
                    {ar ? 'الإجمالي الحالي' : 'Current total'}
                    <bdi dir="ltr">
                      {formatPurchaseAmount(invoiceTotal, currency)} {currency}
                    </bdi>
                  </p>
                  <p className="text-sm text-slate-600">
                    {ar
                      ? 'أدخل الإجمالي الجديد أو مبلغ الخصم أو نسبته. سنحسب الحقلين الآخرين.'
                      : 'Enter the new total, discount amount or percentage. The other fields update automatically.'}
                  </p>
                  {field('total', (ar ? 'الإجمالي الجديد' : 'New total') + ' (' + currency + ')')}
                  <div className="grid grid-cols-2 items-end gap-3">
                    {field('amount', (ar ? 'مبلغ الخصم' : 'Discount amount') + ' (' + currency + ')')}
                    {field('percent', ar ? 'نسبة الخصم (%)' : 'Discount (%)')}
                  </div>
                  {entry.value && !values.ready && (
                    <p role="alert" className="text-sm text-red-700">
                      {ar
                        ? 'أدخل خصماً أكبر من صفر لا يتجاوز الإجمالي، بدقة العملة.'
                        : 'Use a positive discount within the invoice total and currency precision.'}
                    </p>
                  )}
                  <label className="block text-sm font-medium">
                    {c('amendReason')} *
                    <textarea
                      id="late-discount-reason"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      required
                      className={inputClass}
                      rows={2}
                      maxLength={500}
                    />
                  </label>
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className={primaryClass}
                  disabled={!values.ready || !reason.trim() || busy || error === 'REVISION_CONFLICT'}
                >
                  {review ? (ar ? 'اعتماد الخصم' : 'Confirm discount') : c('reviewAmendment')}
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => (review ? setMode('edit') : close())}
                >
                  {c(review ? 'back' : 'cancel')}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
