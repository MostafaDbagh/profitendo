import { currencyPrecision, roundedLineValue } from '../../lib/currencyFormat';
import { formatQuantity } from '../../lib/quantity';

const valid = /^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;
const scaled = (value) =>
  BigInt(value.split('.')[0]) * 10000n + BigInt((value.split('.')[1] || '').padEnd(4, '0'));
const fixed = (value) => formatQuantity(String(value / 10000n) + '.' + String(value % 10000n).padStart(4, '0'));

// Keep the last edited value as the source. Never feed a rounded display
// percentage back into a discount entered in the invoice currency.
export function linkedDiscount(lines, value, currency, byPercent = false) {
  const fields = {discount: byPercent ? '' : value, percent: byPercent ? value : '', preview: null};
  if (!value) return fields;
  const digits = currencyPrecision(currency);
  const step = 10n ** BigInt(4 - digits);
  const hundred = 100n * 10000n;
  const invalid = {...fields, preview: {error: true}};
  if (!valid.test(value)) return invalid;
  const input = scaled(value);
  if (byPercent ? input > hundred : input % step !== 0n) return invalid;
  if (lines.some((l) => !valid.test(l.quantity) || !scaled(l.quantity) || !valid.test(l.unitCost)))
    return input ? invalid : fields;
  const shares = lines.map((l) => ({
    id: l.productId,
    quantity: scaled(l.quantity),
    price: scaled(l.unitCost),
    gross: roundedLineValue(scaled(l.quantity), scaled(l.unitCost), digits) / step,
  }));
  const total = shares.reduce((s, l) => s + l.gross, 0n);
  const reduction = byPercent ? (total * input + hundred / 2n) / hundred : input / step;
  if (reduction > total) return invalid;
  if (byPercent) {
    fields.discount = fixed(reduction * step);
    if (!valid.test(fields.discount)) return invalid;
  } else if (total) {
    fields.percent = fixed((reduction * hundred + total / 2n) / total);
  }
  if (reduction) fields.preview = allocate(shares, total, reduction, step);
  return fields;
}

export function receiptDiscount(lines, discount, currency) {
  return linkedDiscount(lines, discount, currency).preview;
}

// Match the API's largest-remainder allocation in whole minor units.
function allocate(shares, total, reduction, step) {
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

// The total discount includes any amount already reflected in the item costs.
// Only the invoice-only portion still needs to be deducted from the displayed items.
export function purchaseDiscountSummary(doc) {
  if (!doc?.discount || doc.invoiceTotal == null) return null;
  const total = scaled(doc.discount);
  if (!total) return null;
  const invoice = scaled(doc.invoiceDiscount ?? '0');
  const lines = total - invoice;
  const net = scaled(doc.invoiceTotal);
  const rows = [{label:'beforeDiscount', amount:fixed(net + total)}];
  if (invoice && lines) {
    rows.push({label:'itemDiscount', amount:fixed(lines), deduction:true},
      {label:'itemSubtotal', amount:fixed(net + invoice)});
  }
  rows.push({label:'receiptDiscount', amount:fixed(invoice || total), deduction:true});
  return {rows, lineDiscounted:lines > 0n, invoiceDiscounted:invoice > 0n};
}

// An additional discount applies only to the current rounded invoice total.
export function additionalDiscount(total, currency, field, value) {
  const result = {amount:'',percent:'',total:'',ready:false};
  if (!value) return result;
  result[field] = value;
  if (!valid.test(value) || !valid.test(total)) return result;
  const step = 10n ** BigInt(4 - currencyPrecision(currency));
  const current = scaled(total), input = scaled(value);
  if (!current) return result;
  const hundred = 1000000n;
  const amount = field === 'percent' ? ((current / step * input + hundred/2n) / hundred) * step :
    field === 'total' ? current - input : input;
  if (amount <= 0n || amount > current || amount % step || (field === 'percent' && input > hundred)) return result;
  return {
    amount: field === 'amount' ? value : fixed(amount),
    percent: field === 'percent' ? value : fixed((amount * hundred + current/2n) / current),
    total: field === 'total' ? value : fixed(current - amount),
    ready:true,
  };
}
