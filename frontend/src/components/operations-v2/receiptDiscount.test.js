import { receiptDiscount } from './receiptDiscount';

test('allocates indivisible cents consistently after reordering and handles full discount', () => {
  const rows = ['b', 'a', 'c'].map((productId) => ({ productId, quantity: '1', unitCost: '1' }));
  expect(receiptDiscount(rows, '0.01', 'USD').lines.map((l) => l.total)).toEqual(['1', '0.99', '1']);
  expect(receiptDiscount(rows.slice(1), '0.01', 'USD').lines[0].cost).toBe('0.99');
  expect(receiptDiscount(rows, '3', 'USD').net).toBe('0');
  expect(receiptDiscount(rows, '0.1', 'JPY').error).toBe(true);
  expect(receiptDiscount(rows, '0.001', 'KWD').net).toBe('2.999');
});
