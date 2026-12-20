import { formatQuantity } from '../../lib/quantity';
import { formatMoneyAmount, currencyPrecision, roundedLineValue } from '../../lib/currencyFormat';
import { unitLabel } from '../catalogue-v2/units';
// Exact decimal display, matching the API's four-decimal quantities/costs.
// Group quantities by base unit; never add kilograms to pieces.
const scaled = (v) => {
  const [w, f = ''] = v.split('.');
  return BigInt(w) * 10000n + BigInt(f.padEnd(4, '0'));
};
const fixed = (n, p) => {
  const scale = 10n ** BigInt(p);
  return `${n / scale}.${String(n % scale).padStart(p, '0')}`;
};
export const formatPurchaseAmount = (value, currency) =>
  formatMoneyAmount(value, undefined, 'en-US', currencyPrecision(currency));
export default function Totals({ lines, c, currency, cost, net, base = false }) {
  const digits = currencyPrecision(currency);
  const totals = new Map();
  let value = 0n,
    valid = true;
  for (const l of lines) {
    const q = base ? l.baseQuantity : l.quantity;
    if (!/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(q || '')) {
      valid = false;
      continue;
    }
    totals.set(l.unit, (totals.get(l.unit) || 0n) + scaled(q));
    if (cost) {
      if (!/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(l.unitCost || '')) {
        valid = false;
        continue;
      }
      value += roundedLineValue(scaled(q), scaled(l.unitCost), digits);
    }
  }
  return (
    <div className="text-sm text-slate-600 space-y-2 text-end">
      {[...totals].map(([unit, total]) => (
        <p key={unit}>
          {c('total')} · {unitLabel(unit, c)}:{' '}
          <span dir="ltr" className="tabular-nums">
            {formatQuantity(fixed(total, 4))}
          </span>
        </p>
      ))}
      {cost && valid && (
        <p className="font-semibold text-slate-900">
          {c(net?'beforeDiscount':'totalValue')}:{' '}
          <span dir="ltr" className="tabular-nums">
            {formatPurchaseAmount(fixed(value, 4), currency)} {currency}
          </span>
        </p>
      )}
      {cost && valid && net && <p aria-live="polite" className="font-bold text-emerald-700">
        {c('afterDiscount')} <bdi dir="ltr">{formatPurchaseAmount(net,currency)} {currency}</bdi>
      </p>}
    </div>
  );
}
