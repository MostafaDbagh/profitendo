import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../context/LanguageContext';
import Books from './Books';
import ChartAccounts from './ChartAccounts';
jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), { virtual: true });
jest.mock('../ui/dialog', () => ({}));
global.IS_REACT_ACT_ENVIRONMENT = true;
const accounts = [
  { code: '1000', name: 'Assets', nameAr: 'الأصول', purpose: 'group_assets', category: 'assets' },
  { code: '1010', name: 'Cash drawer', nameAr: 'الصندوق', purpose: 'cash', category: 'assets' },
  { code: '2030', name: 'Refunds', nameAr: 'المبالغ المستحقة', purpose: 'refund', category: 'liabilities' },
].map((a) => ({ ...a, active: true, nature: 'debit' }));
const context = { business: { id: 'shop', baseCurrency: 'USD' } };
let root, host;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));
for (const lang of ['ar', 'en']) {
  test('shows the primary chart once with optional auxiliary accounts in ' + lang, async () => {
    const api = jest.fn().mockResolvedValue({ items: accounts });
    await act(async () =>
      root.render(
        <LanguageProvider>
          <ChartAccounts {...{ lang, context, api }} c={(k) => k} />
        </LanguageProvider>,
      ),
    );
    expect(host.querySelectorAll('h3')).toHaveLength(1);
    expect(host.querySelectorAll('li')).toHaveLength(1);
    expect(host.textContent).toContain(lang === 'ar' ? 'الصندوق' : 'Cash drawer');
    expect(host.textContent).not.toContain('2030');
    act(() => host.querySelector('input[type=checkbox]').click());
    expect(host.querySelectorAll('li')).toHaveLength(2);
    expect(api).toHaveBeenCalledTimes(1);
  });
  test('blocks a second close when yesterday is already locked in ' + lang, async () => {
    const api = jest
      .fn()
      .mockResolvedValue({
        closedThrough: '2026-12-13',
        today: '2026-12-14',
        start: '2026-11-01',
        currency: 'USD',
        trial: [],
      });
    await act(async () =>
      root.render(
        <LanguageProvider>
          <Books {...{ lang, context, api, accounts }} c={(k) => k} view="setup" title="Setup" />
        </LanguageProvider>,
      ),
    );
    const day = host.querySelector('#books-day');
    expect(day.disabled).toBe(true);
    expect(day.closest('form').querySelector('button').disabled).toBe(true);
    expect(host.querySelector('#reopen-reason')).not.toBeNull();
  });
}

for (const lang of ['ar', 'en'])
  test('translates trial headers exactly once in ' + lang, async () => {
    const api = jest
      .fn()
      .mockResolvedValue({
        start: '2026-12-01',
        currency: 'USD',
        currencies: ['USD'],
        locations: [],
        trial: [],
        metrics: {},
      });
    await act(async () =>
      root.render(
        <LanguageProvider>
          <Books {...{ lang, context, api, accounts }} c={() => 'MISSING'} view="trial" title="Trial" />
        </LanguageProvider>,
      ),
    );
    expect(Array.from(host.querySelectorAll('th'), (th) => th.textContent)).toEqual(
      lang === 'ar'
        ? ['الحساب', 'الرصيد الافتتاحي', 'مدين', 'دائن', 'الرصيد الختامي']
        : ['Account', 'Opening balance', 'Debit', 'Credit', 'Closing balance'],
    );
  });
