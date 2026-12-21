// Calendar days are not instants. Never shift them into the viewer's timezone.
export function displayDay(value, lang) {
  if (lang !== 'ar' || !value) return value;
  return String(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
}

const isArabic = lang => lang === 'ar' || lang?.startsWith('ar-');

export function dateFormatter(lang, options = {}) {
  if (!isArabic(lang)) return new Intl.DateTimeFormat(lang, options);
  const { timeZone, timeStyle } = options;
  const date = new Intl.DateTimeFormat('en-GB', {
    calendar: 'gregory', numberingSystem: 'latn', timeZone,
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
  if (!timeStyle) return date;
  const time = new Intl.DateTimeFormat(lang, { timeZone, timeStyle, numberingSystem: 'latn' });
  return { format: value => date.format(value) + '، ' + time.format(value) };
}

export function displayDate(value, lang, options) {
  if (!isArabic(lang)) return new Date(value).toLocaleDateString(lang, options);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return displayDay(value, 'ar');
  return dateFormatter(lang, options).format(new Date(value));
}

export function displayTimestamp(value, lang, options) {
  if (!isArabic(lang)) return new Date(value).toLocaleString(lang, options);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return displayDay(value, 'ar');
  return dateFormatter(lang, { timeStyle: 'medium', ...options }).format(new Date(value));
}
