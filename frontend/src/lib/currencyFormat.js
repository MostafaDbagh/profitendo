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
    decimalSeparator: options?.style === undefined
      ? formatter.formatToParts(1.1).find(part => part.type === 'decimal')?.value
      : undefined,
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

export function formatMoneyAmount(value, currency, locale = 'en-US') {
  const [whole, fraction = ''] = String(value).replace(/^-/, '').split('.');
  const [tenths = '0', hundredths = '0', roundingDigit = '0'] = fraction;
  // Keep the original decimal string exact through rounding.
  const cents = BigInt(whole) * 100n + BigInt(tenths + hundredths) + (roundingDigit >= '5' ? 1n : 0n);
  const sign = cents !== 0n && String(value).startsWith('-') ? '-' : '';
  const wholeFormat = currencyFormatter(locale);
  const integer = wholeFormat.format(cents / 100n);
  const decimal = currencyFormatter(locale, {minimumIntegerDigits:2, useGrouping:false}).format(cents % 100n);
  return `${sign}${integer}${wholeFormat.decimalSeparator}${decimal}${currency ? ` ${currency}` : ''}`;
}
