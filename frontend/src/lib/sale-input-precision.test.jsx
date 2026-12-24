import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../context/LanguageContext';
import Editor from '../components/sales-v2/Editor';
import { basketTotal } from '../components/sales-v2/basketTotal';
import { installNumericInputGuard, normalizeNumericEntry } from './numericInput';
import { unitPriceFormatter } from './currencyFormat';

jest.mock('@/lib/quantity', () => jest.requireActual('./quantity'), { virtual: true });
jest.mock('@/lib/utils', () => jest.requireActual('./utils'), { virtual: true });
jest.mock('@/components/CopyableCode', () => ({__esModule:true, default:({children}) => children}), {virtual:true});
jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), {virtual:true});
jest.mock('../components/ui/dialog', () => ({
  Dialog: ({children}) => children, DialogContent: ({children}) => children,
  DialogTitle: ({children}) => children, DialogDescription: ({children}) => children,
}));
global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class { observe(){} unobserve(){} disconnect(){} };

test('preserves a Persian unit rate beyond floating point precision before rounding the USD line once', () => {
  const unitPrice = normalizeNumericEntry('۰۰۹۰۰۷۱۹۹۲۵۴۷۴۰۹٫۹۹۴۹');
  expect(unitPriceFormatter('en', 'USD').format(unitPrice)).toBe('$90,071,992,547,409.9949');
  expect(basketTotal([{ quantity: '1', unitPrice, packs: [] }], { baseCurrency: 'USD' }))
    .toBe('90071992547409.9900');
});

test('rejects fractional pack dust and rounds a KWD half-fils line before applying discount and tax', () => {
  const pack = { id:'box', baseQuantity:'0.25' };
  const quote = quantity => basketTotal([{
    packId:pack.id, packs:[pack], quantity:normalizeNumericEntry(quantity),
    unitPrice:normalizeNumericEntry('٠٫٠١٠٠'), discountPercent:'50',
  }], { baseCurrency:'KWD', salesTaxRate:'10' });
  expect(quote('۰٫۰۰۰۱')).toBeNull();
  // Nine packs at 2.5 fils round to 23, less 12 discount plus 1 tax.
  expect(quote('۰۹')).toBe('0.0120');
});

test('after server revokes price editing, retry keeps the localized quantity and drops the stale price override', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  document.body.appendChild(host);
  const uninstall = installNumericInputGuard();
  const originalCrypto = window.crypto;
  let key = 0;
  Object.defineProperty(window, 'crypto', { configurable:true, value:{randomUUID:() => 'audit-' + ++key} });
  let unlocked = true;
  const submitted = [];
  const api = jest.fn(async (path, options) => {
    if (options?.method === 'PATCH') {
      submitted.push(options.body);
      if (unlocked) {
        unlocked = false;
        throw new Error('CASHIER_PRICES_LOCKED');
      }
      return { status:'COMPLETED' };
    }
    return {business: {allowCashierPriceChanges:unlocked}};
  });
  const context = { role:'CASHIER', business:{id:'b',baseCurrency:'USD',allowCashierPriceChanges:true}, permissions:{'sales.create':true} };
  const doc = {
    id:'sale', revision:2, currency:'USD', locationId:'shop', locationName:'Shop',
    lines:[{ productId:'p', name:'Rice', sku:'R', unit:'KG', packId:null, quantity:'1',
      unitPrice:'2.50', catalogueUnitPrice:'3', discountPercent:'0', available:'8' }],
  };
  const done = jest.fn();
  try {
    await act(async () => root.render(<LanguageProvider>
      <Editor {...{context, doc, api, done}} lang="ar" c={k => k} close={() => {}} />
    </LanguageProvider>));
    const qty = host.querySelector('#sale-quantity-0');
    const form = qty.form;
    const send = () => act(async () => { form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); });
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(qty, '۰۰۲٫۱۲۵۰');
      qty.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await send();
    expect(done).not.toHaveBeenCalled();
    expect(submitted[0].lines[0]).toMatchObject({unitPriceOverride:'2.50', quantity:'2.1250'});
    expect(host.querySelector('#sale-price-0')).toBeNull();
    await send();
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toMatchObject({revision:2, lines:[{unit:'KG',quantity:'2.1250'}]});
    expect(submitted[1].lines[0]).not.toHaveProperty('unitPriceOverride');
    expect(done).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    host.remove();
    uninstall();
    Object.defineProperty(window, 'crypto', { configurable:true, value:originalCrypto });
  }
});
