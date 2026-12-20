export const builtinUnits = ['PIECE', 'BOX', 'CARTON', 'KG', 'GRAM', 'LITRE', 'METRE'];
const builtin = new Set(builtinUnits);
// Custom unit codes are stable business identifiers, including historical receipts.
export const unitLabel = (unit, translate) => builtin.has(unit) ? translate(unit) : unit;
