// Preserve locale, rounding and separators; override only the currency token.
const formatters = new Map();

export function currencyFormatter(locale, options) {
  const key = JSON.stringify([locale, options]);
  if (formatters.has(key)) return formatters.get(key);
  const formatter = new Intl.NumberFormat(locale, options);
  const currency = options?.currency;
  const symbolOverride = currency === 'USD' ? '$' : currency === 'SYP' ? 'SYP' : undefined;
  const result = {
    symbol: symbolOverride ?? (options?.style === 'currency'
      ? formatter.formatToParts(0).find(part => part.type === 'currency')?.value : undefined),
    format(value) {
      return formatter.formatToParts(value).map(part => part.type === 'currency'
        ? symbolOverride ?? part.value
        : part.value).join('');
    },
  };
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value);
  formatters.set(key, result);
  return result;
}
