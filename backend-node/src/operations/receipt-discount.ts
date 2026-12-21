import { ApiError } from '../errors.js';
import { checked, currencyDigits, exactMoney, roundedLineValue } from '../sales/money.js';
import { scaled } from './decimal.js';
import type { PurchaseLine } from '../generated/prisma/client.js';

type Quote = { productId: string; baseQuantity: string; unitCost: string; netAmount?: string };

export function receiptDiscount(lines: PurchaseLine[], currency: string) {
  const digits = currencyDigits(currency);
  return lines.reduce(
    (sum, l) =>
      l.originalUnitCost && l.netAmount
        ? sum +
          roundedLineValue(scaled(l.baseQuantity.toFixed(4)), scaled(l.originalUnitCost.toFixed(4)), digits) -
          scaled(l.netAmount.toFixed(4))
        : sum,
    0n,
  );
}

// Allocate in whole minor units. Break equal remainders by product ID so a
// draft opened in a different row order keeps exactly the same allocations.
export function discountLines<T extends Quote>(lines: T[], discount: string, currency: string, canCost: boolean) {
  if (!canCost) throw new ApiError(403, 'FORBIDDEN', 'Cost permission required');
  const digits = currencyDigits(currency),
    step = 10n ** BigInt(4 - digits);
  const reduction = exactMoney(discount, digits) / step;
  if (!reduction) return lines;
  const entries = lines.map((l) => ({
    line: l,
    gross: (l.netAmount !== undefined ? scaled(l.netAmount) : roundedLineValue(scaled(l.baseQuantity), scaled(l.unitCost), digits)) / step,
  }));
  const sum = entries.reduce((s, e) => s + e.gross, 0n);
  if (reduction > sum) throw new ApiError(422, 'RECEIPT_DISCOUNT_INVALID', 'Discount exceeds purchase total');
  const shares = entries.map(({ line, gross }) => ({
    line,
    gross,
    amount: (gross * reduction) / sum,
    remainder: (gross * reduction) % sum,
  }));
  let left = reduction - shares.reduce((s, e) => s + e.amount, 0n);
  const ranked = [...shares].sort((a, b) =>
    a.remainder === b.remainder
      ? a.line.productId.localeCompare(b.line.productId)
      : a.remainder > b.remainder
        ? -1
        : 1,
  );
  for (const entry of ranked) {
    if (!left) break;
    entry.amount++;
    left--;
  }
  return shares.map(({ line, gross, amount }) => {
    const net = (gross - amount) * step,
      qty = scaled(line.baseQuantity);
    const cost = (net * 10000n + qty / 2n) / qty;
    return {
      ...line,
      originalUnitCost: line.unitCost,
      netAmount: checked(net),
      unitCost: amount > 0n && cost < scaled(line.unitCost) ? checked(cost) : line.unitCost,
    };
  });
}
