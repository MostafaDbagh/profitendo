export const builtinUnits = ['PIECE', 'BOX', 'CARTON', 'KG', 'GRAM', 'LITRE', 'METRE'];
const builtin = new Set(builtinUnits);
const measuredUnits = new Map([['GRAM','g'], ['KG','kg'], ['LITRE','L'], ['METRE','m']]);
export const isMeasuredUnit = unit => measuredUnits.has(unit);
export const measureLabel = (unit, lang, translate) => lang==='ar' ? translate(unit) : measuredUnits.get(unit);
// Custom unit codes are stable business identifiers, including historical receipts.
export const unitLabel = (unit, translate) => builtin.has(unit) ? translate(unit) : unit;
