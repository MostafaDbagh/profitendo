// Preserve locale, rounding and separators; override only the currency token.
const formatters = new Map();

export function currencyFormatter(locale, options) {
  const key = JSON.stringify([locale, options]);
  if (formatters.has(key)) return formatters.get(key);
  const formatter = new Intl.NumberFormat(locale, options);
  const currency = options?.currency;
  const symbolOverride = currency === 'USD' ? '$' : currency === 'SYP' ? 'SYP' : undefined;
  const result = {
    fractionDigits: formatter.resolvedOptions().maximumFractionDigits,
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

export function currencyPrecision(currency) {
  return currency ? currencyFormatter('en-US', {style:'currency',currency}).fractionDigits : 2;
}

// Catalogue rates can be smaller than one currency minor unit, e.g. $0.004/g.
// Only the extended line and payment amounts use the currency's rounding.
export function unitPriceFormatter(locale, currency) {
  return currencyFormatter(locale, {style:'currency',currency,maximumFractionDigits:4});
}

// Both inputs and the returned amount are in ten-thousandths. Round each
// positive line once before adding it to a receipt or a stock valuation.
export function roundedLineValue(quantity, price, digits) {
  const step = 10n ** BigInt(8 - digits);
  return ((quantity * price + step / 2n) / step) * 10n ** BigInt(4 - digits);
}

export function formatMoneyAmount(value, currency, locale = 'en-US', digits = currencyPrecision(currency)) {
  const [whole, fraction = ''] = String(value).replace(/^-/, '').split('.');
  // Work in whole minor units through rounding, including zero- and three-decimal currencies.
  const divisor = 10n ** BigInt(digits);
  const minor = BigInt(whole) * divisor + BigInt(fraction.slice(0,digits).padEnd(digits,'0')) +
    ((fraction[digits] ?? '0') >= '5' ? 1n : 0n);
  const sign = minor !== 0n && String(value).startsWith('-') ? '-' : '';
  const wholeFormat = currencyFormatter(locale);
  const integer = wholeFormat.format(minor / divisor);
  const decimal = digits ? wholeFormat.decimalSeparator +
    currencyFormatter(locale, {minimumIntegerDigits:digits, useGrouping:false}).format(minor % divisor) : '';
  return `${sign}${integer}${decimal}${currency ? ` ${currency}` : ''}`;
}
