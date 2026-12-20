import { currencyPrecision, roundedLineValue } from '../../lib/currencyFormat';
import { formatQuantity } from '../../lib/quantity';

const valid = /^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;
const scaled = (value) =>
  BigInt(value.split('.')[0]) * 10000n + BigInt((value.split('.')[1] || '').padEnd(4, '0'));
const fixed = (value) => formatQuantity(String(value / 10000n) + '.' + String(value % 10000n).padStart(4, '0'));

// Match the API's largest-remainder allocation in whole minor units.
export function receiptDiscount(lines, discount, currency) {
  if (!discount) return null;
  const digits = currencyPrecision(currency),
    step = 10n ** BigInt(4 - digits);
  if (!valid.test(discount) || scaled(discount) % step) return { error: true };
  const reduction = scaled(discount) / step;
  if (!reduction) return null;
  if (lines.some((l) => !valid.test(l.quantity) || !scaled(l.quantity) || !valid.test(l.unitCost)))
    return { error: true };
  const shares = lines.map((l) => ({
    id: l.productId,
    quantity: scaled(l.quantity),
    price: scaled(l.unitCost),
    gross: roundedLineValue(scaled(l.quantity), scaled(l.unitCost), digits) / step,
  }));
  const total = shares.reduce((s, l) => s + l.gross, 0n);
  if (reduction > total) return { error: true };
  let left = reduction;
  for (const l of shares) {
    l.amount = (l.gross * reduction) / total;
    l.remainder = (l.gross * reduction) % total;
    left -= l.amount;
  }
  const ranked = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1,
  );
  for (const l of ranked) {
    if (!left) break;
    l.amount++;
    left--;
  }
  return {
    net: fixed((total - reduction) * step),
    lines: shares.map((l) => {
      const net = (l.gross - l.amount) * step;
      const price = !l.amount ? l.price : (net * 10000n + l.quantity / 2n) / l.quantity;
      return { total: fixed(net), cost: fixed(price < l.price ? price : l.price) };
    }),
  };
}
