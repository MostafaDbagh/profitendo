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
    const codes = host.querySelector('#show-account-codes');
    expect(codes.checked).toBe(false);
    expect(host.textContent).not.toMatch(/1000|1010|2030/);
    act(() => codes.click());
    expect(host.querySelector('h3').textContent).toContain('1000');
    expect(host.querySelector('li').textContent).toContain('1010');
    expect(host.textContent).not.toContain('2030');
    act(() => host.querySelector('input[type=checkbox]').click());
    expect(host.querySelectorAll('li')).toHaveLength(2);
    expect(host.textContent).toContain('2030');
    act(() => codes.click());
    expect(host.textContent).not.toMatch(/1000|1010|2030/);
    expect(host.querySelectorAll('li')).toHaveLength(2);
    expect(api).toHaveBeenCalledTimes(1);
  });
  test('shares account code visibility with the trial balance without reloading data in ' + lang, async () => {
    const api = jest.fn().mockResolvedValueOnce({ items: accounts }).mockResolvedValue({
      currency: 'USD', currencies: ['USD'], locations: [], metrics: { debit: '45.00', credit: '45.00' },
      trial: [{ purpose: 'cash', opening: '0.00', debit: '45.00', credit: '0.00', balance: '45.00' }],
    });
    await act(async () => root.render(
      <LanguageProvider><ChartAccounts {...{ lang, context, api }} c={k => k} /></LanguageProvider>,
    ));
    const changeView = async view => {
      const section = host.querySelector('#accounting-view');
      section.value = view;
      await act(async () => { section.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    await changeView('trial');
    const name = lang === 'ar' ? 'الصندوق' : 'Cash drawer';
    expect(host.querySelector('tbody td').textContent).toBe(name);
    act(() => host.querySelector('#show-account-codes').click());
    expect(host.querySelector('tbody td').textContent).toBe('1010 · ' + name);
    expect(host.querySelector('tbody td:last-child').textContent).toBe('45.00');
    await changeView('chart');
    expect(host.querySelector('#show-account-codes').checked).toBe(true);
    expect(host.querySelector('li').textContent).toContain('1010');
    expect(api).toHaveBeenCalledTimes(2);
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
