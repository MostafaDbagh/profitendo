import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../context/LanguageContext';
import { businessCopy } from '../business-v2/copy';
import { InventoryDiscrepancies } from './ProductMovement';
import ProductMovementPage from './ProductMovementPage';

jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), { virtual: true });
jest.mock('../ui/dialog', () => ({
  Dialog: ({ children }) => <div role="dialog">{children}</div>,
  DialogContent: ({ children }) => <div>{children}</div>,
  DialogTitle: ({ children }) => <h2>{children}</h2>,
  DialogDescription: ({ children }) => <p>{children}</p>,
}));

global.IS_REACT_ACT_ENVIRONMENT = true;
const context = {
  business: { id: 'shop' }, activeLocation: { id: 'store' },
  permissions: { 'inventory.view': true, 'locations.view': true, 'catalogue.view': true },
  subscriptionAccess: { active: true, features: { growth: true } },
};
const product = { id: 'milk', name: 'Milk', sku: 'PRD-1AEF88E5-AD08-4F69-AB01-0123456789AB', unit: 'PIECE', active: true };
const manual = { ...product, id: 'tea', name: 'Tea', sku: 'PRD-00123456-SUPPLIER-2026' };
let host, root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function expectShortCode(container) {
  const code = container.querySelector('bdi[title]');
  expect(code.title).toBe(product.sku);
  expect(code.dir).toBe('ltr');
  expect(code.textContent).toBe('PRD-1AEF88E5…');
  expect(container.textContent).not.toContain(product.sku);
}

test.each(['ar','en'])('movement picker and report shorten only generated codes and keep the product ID (%s)', async lang => {
  const c = k => businessCopy[lang][k] ?? k;
  const api = jest.fn(async path => {
    if (path.includes('/mismatches?')) return { total: 0 };
    if (path.includes('/movements/search?')) return { total: 2, pageSize: 25, items: [product, manual] };
    return { reconciliation: { matches: null } };
  });
  await act(async () => root.render(<LanguageProvider><ProductMovementPage {...{context,c,lang,api}}/></LanguageProvider>));
  const rows = host.querySelectorAll('li button');
  expectShortCode(rows[0]);
  expect(rows[1].textContent).toContain(manual.sku);
  await act(async () => rows[0].click());
  expect(api.mock.calls.at(-1)[0]).toBe('/businesses/shop/products/milk/movements?page=1&locationId=store');
  expectShortCode(host.querySelector('h3[tabindex]'));
});

test('discrepancy list and dialog use the compact code too', async () => {
  const c = k => businessCopy.en[k] ?? k;
  const api = async path => path.includes('/mismatches?')
    ? { total: 1, pageSize: 25, items: [{ ...product, difference: '-1' }] }
    : { reconciliation: { matches: null } };
  await act(async () => root.render(<LanguageProvider>
    <InventoryDiscrepancies {...{context,c,api}} initialLocationId="store" lang="en"/>
  </LanguageProvider>));
  expectShortCode(host.querySelector('li'));
  await act(async () => host.querySelector('button[aria-haspopup="dialog"]').click());
  expectShortCode(host.querySelector('[role=dialog]'));
});
