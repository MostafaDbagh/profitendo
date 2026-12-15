import { ApiError } from '../errors.js';
import { scaled, fixed } from '../operations/decimal.js';
export function checked(value:bigint){if(value<0n||value>999999999999999999n)throw new ApiError(422,'MONEY_OVERFLOW','Amount exceeds supported limit');return fixed(value);}
export function exactMoney(value:string,digits:number){const amount=scaled(value);if(amount%(10n**BigInt(4-digits))!==0n)throw new ApiError(422,'MONEY_PRECISION','Use the currency decimal precision');checked(amount);return amount;}
// Nonnegative inputs and result are in ten-thousandths. Keep the arithmetic
// separate from posting limits so that older drafts can always be read.
export function roundedLineValue(quantity:bigint,price:bigint,digits:number){
 const step=10n**BigInt(8-digits);
 return ((quantity*price+step/2n)/step)*10n**BigInt(4-digits);
}
export function lineGross(baseQuantity:string,price:string,digits:number){
 return checked(roundedLineValue(scaled(baseQuantity),scaled(price),digits));
}
export function priceDiscountPercent(cataloguePrice:string,unitPrice:string) {
 const original=scaled(cataloguePrice), difference=original-scaled(unitPrice);
 return difference>0n ? fixed((difference*1000000n+original/2n)/original) : null;
}
export const currencyDigits=(currency:string)=>new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits!;
