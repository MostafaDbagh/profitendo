// Preserve the decimal string while accepting Arabic and Persian keyboards.
export function normalizeDecimal(value) {
  return String(value ?? '').trim()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) - (digit <= '٩' ? 0x660 : 0x6f0)))
    .replace(/٫/g, '.');
}

// Format decimal quantities without rounding or converting through Number.
// Monetary values and editable input strings use their own formatting.
export function formatQuantity(value) {
  return String(value ?? '0').replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
}
