import {currencyFormatter, formatMoneyAmount, roundedLineValue} from './currencyFormat';
test.each([
  [10000n,10050n,2,10100n],
  [10000n,5000n,0,10000n],
  [10000n,5n,3,10n],
  [5000n,1n,4,1n],
  [999999999999999999n,10000n,2,1000000000000000000n],
])('rounds quantity %s and cost %s once at %s decimals', (quantity, cost, digits, expected)=>{
  expect(roundedLineValue(quantity,cost,digits)).toBe(expected);
});
test.each(['ar','en'])('formats plain numbers in %s when currency options are omitted', locale => {
  expect(currencyFormatter(locale).format(1234)).toBe(new Intl.NumberFormat(locale).format(1234));
});
test.each(['ar','en'])('currency labels in %s',locale=>{
 const dollars=currencyFormatter(locale,{style:'currency',currency:'USD'}).format(123.45);
 expect(dollars).toContain('$');expect(dollars).not.toMatch(/USD|US\$/);
 expect(currencyFormatter(locale,{style:'currency',currency:'SYP'}).format(123)).toContain('SYP');
});

test.each([
  ['0.0005','KWD','0.001 KWD'],
  ['-0.0001','JOD','0.000 JOD'],
  ['-1.5000','JPY','-2 JPY'],
  ['10000000000000000.9945','BHD','10,000,000,000,000,000.995 BHD'],
  ['10000000000000000.9950','USD','10,000,000,000,000,001.00 USD'],
])('rounds %s to the minor unit of %s without floating point', (value,currency,expected)=>{
  expect(formatMoneyAmount(value,currency)).toBe(expected);
});
