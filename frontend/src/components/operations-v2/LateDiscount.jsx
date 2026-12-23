import { numericInput } from '../../lib/numericInput';
import { Field } from '../auth-v2/Fields';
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

export default function LateDiscount({ doc, lang, entry, setEntry, values }) {
  const ar = lang === 'ar';
  const {currency, invoiceTotal} = doc;
  const invalid = Boolean(entry.value && !values.ready);
  function field(key, label) {
    return (
      <Field
        id={'late-discount-' + key}
        label={label}
        value={values[key]}
        dir="ltr"
        inputMode="decimal"
        wrapperClassName={key === 'total' ? 'min-w-0 col-span-2 sm:col-span-1' : 'min-w-0'}
        placeholder={key === 'total' ? formatPurchaseAmount(invoiceTotal, currency) : '0'}
        autoComplete="off"
        aria-invalid={entry.field === key && invalid}
        aria-describedby={entry.field === key && invalid ? 'late-discount-error' : 'late-discount-help'}
        {...numericInput(value => setEntry({ field: key, value }), { keepEmpty: true })}
      />
    );
  }
  return (
    <section aria-labelledby="late-discount-title" className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 id="late-discount-title" className="font-semibold">{ar?'خصم إضافي (اختياري)':'Additional discount (optional)'}</h3>
        <span className="text-slate-600">{ar?'الإجمالي الحالي':'Current total'} <bdi className="font-semibold tabular-nums" dir="ltr">{formatPurchaseAmount(invoiceTotal,currency)} {currency}</bdi></span>
      </div>
      <p id="late-discount-help" className="text-slate-600">
        {ar?'أدخل قيمة واحدة لحساب القيمتين الأخريين.':'Enter one value to calculate the other two.'}
      </p>
      <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3">
        {field('total',ar?'الإجمالي الجديد':'New total')}
        {field('amount',ar?'مبلغ الخصم':'Discount amount')}
        {field('percent',ar?'نسبة الخصم (%)':'Discount (%)')}
      </div>
      {invalid && (
        <p id="late-discount-error" role="alert" className="text-red-700">
          {ar
            ? 'أدخل خصماً أكبر من صفر لا يتجاوز الإجمالي، بدقة العملة.'
            : 'Use a positive discount within the invoice total and currency precision.'}
        </p>
      )}
    </section>
  );
}
