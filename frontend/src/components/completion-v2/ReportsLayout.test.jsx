import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {LanguageProvider} from '../../context/LanguageContext';
import {printReport} from '../../lib/printReport';
import {completionCopy} from './copy';
import Reports from './Reports';
import {downloadCsv} from './Shared';

jest.mock('react-router-dom', () => ({useNavigate: () => () => {}}), {virtual:true});
jest.mock('@/lib/quantity', () => ({formatQuantity: String}), {virtual:true});
jest.mock('../ui/dialog', () => ({}));
jest.mock('../business-v2/OwnerPin', () => ({OwnerPinUnlock: () => null}));
jest.mock('./ClosingReports', () => () => null);
jest.mock('./Shared', () => ({LocationChoice: () => null, downloadCsv: jest.fn()}));
jest.mock('../../lib/printReport', () => ({printReport: jest.fn()}));

global.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
  jest.clearAllMocks();
});
afterEach(() => act(() => root.unmount()));

async function render(lang, mixedCurrencies = false) {
  const c = key => completionCopy[lang][key] || key;
  const context = {business: {id:'store', timezone:'UTC', name:'Store'}, permissions:{}};
  const api = jest.fn(async path => path.endsWith('&export=true')
    ? {filename:'stock.csv', csv:'sku'}
    : {items:[], headers:['reference'], total:0, page:1, pageSize:25, timeBasis:'Asia/Dubai', mixedCurrencies});
  await act(async () => root.render(<LanguageProvider><Reports {...{context, api, lang, c}} /></LanguageProvider>));
  const button = key => [...host.querySelectorAll('button')].find(b => b.textContent === c(key));
  return {button, api, c};
}

test.each(['ar', 'en'])('report tabs lead the page and exports follow the selected view in %s', async lang => {
  const {button, api, c} = await render(lang);
  const header = host.querySelector('section').firstElementChild;
  expect(header.querySelector('h2.sr-only').textContent).toBe(c('reports'));
  expect(header.querySelector('h3.sr-only').textContent).toBe(c('report_sales'));
  expect(header.querySelector('[aria-pressed="true"]')).toBe(button('report_sales'));
  expect(host.textContent).toContain('Asia/Dubai');
  expect(button('exportPdf').closest('form')).toBeNull();
  expect(button('exportCsv').closest('form')).toBeNull();

  await act(async () => button('report_stock').click());
  expect(header.querySelector('h3.sr-only').textContent).toBe(c('report_stock'));
  expect(host.querySelector('#report-from')).toBeNull();
  expect(host.textContent).toContain(c('reportCurrentStock'));
  await act(async () => button('exportPdf').click());
  expect(printReport).toHaveBeenCalledWith(expect.objectContaining({lang, title:c('report_stock')}));
  await act(async () => button('exportCsv').click());
  expect(api.mock.calls.at(-1)[0]).toMatch(/view=stock.*&export=true$/);
  expect(downloadCsv).toHaveBeenCalledWith({filename:'stock.csv', csv:'sku'});
});

test('both exports remain disabled when the report cannot combine currencies', async () => {
  const {button} = await render('en', true);
  expect(button('exportPdf').disabled).toBe(true);
  expect(button('exportCsv').disabled).toBe(true);
});
