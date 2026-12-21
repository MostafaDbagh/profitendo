import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import Purchases from './Purchases';
import {businessCopy} from '../business-v2/copy';
import {useResource} from '../business-v2/useBusinessApi';
import {LanguageProvider} from '../../context/LanguageContext';

jest.mock('../business-v2/useBusinessApi', () => ({useResource: jest.fn()}));
jest.mock('./DocumentEditor', () => ({close}) => <div>Receipt editor<button onClick={close}>إغلاق</button></div>);
jest.mock('./PlannedOrderEditor', () => () => <div>Order editor</div>);
jest.mock('./DocumentDetail', () => ({id, close}) => <div data-invoice={id}><button onClick={close}>رجوع</button></div>);
jest.mock('../ui/dialog', () => ({}));

global.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
const rows = [
  {id: 'r', kind: 'RECEIPT', reference: 'RCV-1', status: 'COMPLETED', supplierName: 'Shop A', documentDate: '2026-11-23'},
  {id: 'o', kind: 'ORDER', reference: 'PO-1', status: 'DRAFT', supplierName: 'Shop B'},
];
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useResource.mockReturnValue({data: {items: rows, page: 1, pageSize: 25, total: 30}, reload: jest.fn()});
});
afterEach(() => { act(() => root.unmount()); host.remove(); jest.clearAllMocks(); });

function renderPurchases({lang = 'ar', ...props} = {}) {
  localStorage.setItem('profitlens_lang', lang);
  act(() => root.render(<LanguageProvider><Purchases
    context={{business: {id: 'b'}, permissions: {'receiving.create': true, 'purchasing.manage': true}}}
    api={jest.fn()} c={key => businessCopy[lang][key]} lang={lang} {...props}/></LanguageProvider>));
}
const button = label => [...host.querySelectorAll('button')].find(el => el.textContent === label);

test.each(['ar','en'])('history opens invoices by ID without showing the internal reference or list tools (%s)', lang => {
  renderPurchases({lang});
  const c = businessCopy[lang];
  expect(host.querySelector('summary').textContent).toBe(c.history);
  expect(host.querySelector('time').textContent).toBe('23/11/2026');
  expect(host.querySelectorAll('input[type=date]')).toHaveLength(2);
  expect(host.querySelector('button[aria-expanded]')).toBeNull();
  expect(host.textContent).not.toMatch(/CSV|RCV-1|PO-1/);
  expect(host.textContent).not.toContain(c.operationType);
  expect(host.textContent).not.toContain(c.reference);
  const actions = [...host.querySelectorAll('tbody button')];
  expect(actions.map(el => el.textContent)).toEqual([c.openInvoice, c.openInvoice]);
  act(() => actions[1].click());
  expect(host.querySelector('[data-invoice]').dataset.invoice).toBe('o');
});

test.each(['ar','en'])('shows recorded terms after the document date, leaving unknown terms unspecified (%s)', lang => {
  const items = [
    {...rows[0], id: 'cash', paymentTerms: 'CASH'},
    {...rows[0], id: 'credit', paymentTerms: 'CREDIT'},
    {...rows[0], paymentTerms: null}, rows[1],
  ];
  useResource.mockReturnValue({data: {items, page: 1, pageSize: 25, total: items.length}});
  renderPurchases({lang});
  const c = businessCopy[lang];
  expect([...host.querySelectorAll('th')].slice(2, 5).map(th => th.textContent))
    .toEqual([c.documentDate, c.purchasePaymentStatus, c.status]);
  expect([...host.querySelectorAll('tbody tr td:nth-child(4)')].map(td => td.textContent))
    .toEqual([c.purchaseCash, c.purchaseCredit, '—', '—']);
});

test('paging a supplier’s history keeps the supplier scope and both document kinds', () => {
  renderPurchases({lang: 'en', initialSupplier: {id: 'supplier', name: 'Shop A'}});
  act(() => button(businessCopy.en.next).click());
  expect(useResource.mock.calls.at(-1)[1]).toBe('/businesses/b/operations/purchases?kind=ALL&page=2&supplierId=supplier');
});

test.each(['ar','en'])('shows document values and replaces the count with purchase totals by currency (%s)', lang => {
  const data = {page: 1, pageSize: 25, total: 30, items: [
    {...rows[0], totalValue: '5892.59830000', currency: 'USD'}, rows[1],
  ], purchaseTotals: [
    {currency: 'USD', value: '10000000000000000.99500000'},
    {currency: 'AED', value: '2.42240000'},
    {currency: 'EUR', value: '0.00000000'},
  ]};
  useResource.mockReturnValue({data, reload: jest.fn()});
  renderPurchases({lang, context: {business: {id: 'b'}, permissions: {'catalogue.cost': true}}});
  const c = businessCopy[lang];
  expect([...host.querySelectorAll('th')].map(th => th.textContent)).toContain(c.purchaseValue);
  expect([...host.querySelectorAll('tbody tr td:nth-child(5)')].map(td => td.textContent)).toEqual(['5,892.60 USD', '—']);
  expect(host.textContent).toContain(c.totalPurchaseValue);
  expect(host.textContent).toContain('10,000,000,000,000,001.00 USD');
  expect(host.textContent).toContain('2.42 AED');
  expect(host.textContent).toContain('0.00 EUR');
  expect(host.textContent).not.toContain(c.page+' 1');
  act(() => button(c.next).click());
  expect(useResource.mock.calls.at(-1)[1]).toContain('page=2&includeValues=true');
  renderPurchases({lang});
  expect(host.textContent).not.toContain(c.purchaseValue);
  expect(host.textContent).not.toContain('5,892.60 USD');
});

test('supplier orders keep the purchase workflow switcher', () => {
  renderPurchases();
  act(() => button('طلب من المورد').click());
  expect(host.textContent).toContain('Order editor');
  expect(host.querySelector('h2').textContent).toBe(businessCopy.ar.purchases);
  expect(host.querySelectorAll('button[aria-pressed]')).toHaveLength(2);
  expect(button('طلب من المورد').getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('summary')).toBeNull();
});

test('closing a new receipt returns to purchase history', () => {
  renderPurchases();
  act(() => button('استلام مخزون').click());
  expect(host.textContent).toContain('Receipt editor');
  expect(button('طلب من المورد')).toBeUndefined();
  act(() => button('إغلاق').click());
  expect(host.querySelector('summary').textContent).toBe(businessCopy.ar.history);
  expect(button('استلام مخزون')).toBeDefined();
});

test('closing a direct new-purchase entry navigates to the purchases route', () => {
  const onSection = jest.fn();
  renderPurchases({initialAction: 'new', onSection});
  expect(useResource.mock.calls.at(-1)[1]).toBeNull();
  act(() => button('إغلاق').click());
  expect(useResource.mock.calls.at(-1)[1]).toBe('/businesses/b/operations/purchases?kind=ALL&page=1');
  expect(onSection).toHaveBeenCalledWith('purchases');
  expect(host.querySelector('summary').textContent).toBe(businessCopy.ar.history);
});

test.each(['ar','en'])('only completed receipts get owner correction actions (%s)', lang=>{
 const c=businessCopy[lang];
 renderPurchases({lang,context:{business:{id:'b'},role:'OWNER',permissions:{}}});
 expect([...host.querySelectorAll('tbody button')].map(el=>el.textContent)).toEqual([
   c.openInvoice,c.amendInvoice,c.amendHistory,c.openInvoice,
 ]);
});

test.each(['ar','en'])('date changes reset pagination, retain supplier, reject reversed ranges and clear (%s)',lang=>{
  renderPurchases({lang, initialSupplier:{id:'supplier'}});
  const c = businessCopy[lang];
  const latest = () => useResource.mock.calls.at(-1)[1];
  const date = (field,value) => act(()=>{
    const input = host.querySelector('#purchases-'+field);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  act(()=>button(c.next).click());
  date('from','2026-11-23');
  expect(latest()).toContain('page=1&supplierId=supplier&from=2026-11-23');
  date('to','2026-11-22');
  expect(latest()).toBeNull();
  expect(host.querySelector('[role=alert]').textContent).toBe(c.dateRangeOrder);
  expect(host.querySelector('table')).toBeNull();
  date('to','2026-11-23');
  act(()=>button(c.next).click());
  expect(latest()).toContain('page=2&supplierId=supplier&from=2026-11-23&to=2026-11-23');
  act(()=>button(c.clearPurchaseDates).click());
  expect(latest()).toBe('/businesses/b/operations/purchases?kind=ALL&page=1&supplierId=supplier');
});
