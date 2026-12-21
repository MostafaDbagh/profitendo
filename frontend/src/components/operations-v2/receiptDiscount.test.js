import { additionalDiscount, linkedDiscount, receiptDiscount } from './receiptDiscount';

test('allocates indivisible cents consistently after reordering and handles full discount', () => {
  const rows = ['b', 'a', 'c'].map((productId) => ({ productId, quantity: '1', unitCost: '1' }));
  expect(receiptDiscount(rows, '0.01', 'USD').lines.map((l) => l.total)).toEqual(['1', '0.99', '1']);
  expect(receiptDiscount(rows.slice(1), '0.01', 'USD').lines[0].cost).toBe('0.99');
  expect(receiptDiscount(rows, '3', 'USD').net).toBe('0');
  expect(receiptDiscount(rows, '0.1', 'JPY').error).toBe(true);
  expect(receiptDiscount(rows, '0.001', 'KWD').net).toBe('2.999');
});

test('rounds a percentage once on the gross of currency-rounded lines', () => {
  const row = {productId:'one',quantity:'1',unitCost:'0.05'};
  expect(linkedDiscount([row], '10', 'USD', true)).toMatchObject({discount:'0.01',preview:{net:'0.04'}});
  expect(linkedDiscount([row], '0.5', 'USD', true).discount).toBe('0');
  expect(linkedDiscount([row], '1', 'KWD', true).discount).toBe('0.001');
  const rows = [row,{...row,productId:'two'}].map(l=>({...l,unitCost:'0.005'}));
  expect(linkedDiscount(rows, '50', 'USD', true).discount).toBe('0.01');
  expect(linkedDiscount([{...row,unitCost:'1000'}], '200', 'SYP').percent).toBe('20');
  expect(linkedDiscount([{...row,unitCost:'3'}], '1', 'USD')).toMatchObject({percent:'33.3333',discount:'1',preview:{net:'2'}});
  expect(linkedDiscount([row], '100', 'USD', true).preview.net).toBe('0');
  for(const value of ['100.0001','-1','1.00001','abc'])expect(linkedDiscount([row],value,'USD',true).preview.error).toBe(true);
});

test('a later discount links all three inputs without feeding the rounded percentage back',()=>{
  const calc=(field,value)=>additionalDiscount('894.0000','USD',field,value);
  const expected={total:'804',amount:'90',percent:'10.0671',ready:true};
  expect(calc('total','804')).toEqual(expected);
  expect(calc('amount','90')).toEqual(expected);
  expect(calc('percent','10')).toMatchObject({amount:'89.4',total:'804.6'});
  expect(calc('total','0')).toMatchObject({amount:'894',percent:'100',ready:true});
  for(const v of ['','-1','894','900','1.001'])expect(calc('total',v).ready).toBe(false);
  expect(calc('percent','100.0001').ready).toBe(false);
  expect(calc('amount','0').ready).toBe(false);
});
