// Use the browser's text layout and PDF printer for selectable Arabic and English.
export function printReport({lang, title, business, details = [], headers, rows, note, empty}) {
  document.querySelector('[data-print-report]')?.remove();
  const report = document.createElement('main');
  report.dataset.printReport = headers.length >= 7 ? 'wide' : 'standard';
  report.lang = lang;
  report.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const add = (parent, tag, text) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    parent.append(element);
    return element;
  };
  if (business) add(report, 'p', business);
  add(report, 'h1', title);
  for (const detail of details) add(report, 'p', detail);
  if (rows.length) {
    const table = add(report, 'table');
    const head = add(add(table, 'thead'), 'tr');
    for (const label of headers) add(head, 'th', label).scope = 'col';
    const body = add(table, 'tbody');
    for (const cells of rows) {
      const row = add(body, 'tr');
      for (const cell of cells) add(add(row, 'td'), 'bdi', cell ?? '—');
    }
  } else if (empty) add(report, 'p', empty);
  if (note) add(report, 'p', note);

  const cleanup = () => report.remove();
  window.addEventListener('afterprint', cleanup, {once:true});
  document.body.append(report);
  try {
    window.print();
  } catch (error) {
    window.removeEventListener('afterprint', cleanup);
    cleanup();
    throw error;
  }
}
