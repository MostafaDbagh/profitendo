// Preserve locale, rounding and separators; override only the currency token.
const formatters = new Map();

export function currencyFormatter(locale, options) {
  const key = JSON.stringify([locale, options]);
  if (formatters.has(key)) return formatters.get(key);
  const formatter = new Intl.NumberFormat(locale, options);
  const currency = options?.currency;
  const result = {
    format(value) {
      return formatter.formatToParts(value).map(part => part.type === 'currency'
        ? currency === 'USD' ? '$' : currency === 'SYP' ? 'SYP' : part.value
        : part.value).join('');
    },
  };
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value);
  formatters.set(key, result);
  return result;
}
