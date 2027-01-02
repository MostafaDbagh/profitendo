import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../context/LanguageContext';
import Books from './Books';
import ChartAccounts from './ChartAccounts';
import { feedbackCopy } from './feedbackCopy';
jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), { virtual: true });
jest.mock('../ui/dialog', () => ({
  Dialog: ({children}) => <div role="dialog">{children}</div>,
  DialogContent: ({children}) => <div>{children}</div>,
  DialogTitle: ({children}) => <h2>{children}</h2>,
  DialogDescription: ({children}) => <p>{children}</p>,
}));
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
    expect(host.querySelector('#show-account-codes')).toBeNull();
    expect(host.textContent).not.toMatch(/1000|1010|2030/);
    act(() => host.querySelector('input[type=checkbox]').click());
    expect(host.querySelectorAll('li')).toHaveLength(2);
    expect(host.textContent).toContain(lang === 'ar' ? 'المبالغ المستحقة' : 'Refunds');
    expect(host.textContent).not.toMatch(/1000|1010|2030/);
    expect(api).toHaveBeenCalledTimes(1);
  });
  test('keeps account codes hidden on the trial balance and chart in ' + lang, async () => {
    const api = jest.fn().mockResolvedValueOnce({ items: accounts }).mockResolvedValueOnce({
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
    expect(host.querySelector('#show-account-codes')).toBeNull();
    expect(host.querySelector('tbody td:last-child').textContent).toBe('45.00');
    api.mockResolvedValueOnce({items:accounts});
    await changeView('chart');
    expect(host.querySelector('li').textContent).not.toContain('1010');
    expect(api).toHaveBeenCalledTimes(3);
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

test.each(['ar','en'])('mirrors partner records under equity without posting or mixing businesses in %s', async lang=>{
  const partner={id:'p1',name:'Partner One',capital:'5000',ownership:'50',currency:'USD',active:true,notes:'Register note'};
  const api=jest.fn(async path=>{
    if(path.endsWith('/accounts'))return {items:[{...accounts[1],purpose:'capital',category:'equity',name:'Capital',nameAr:'رأس المال'}]};
    if(path==='/businesses/shop/partners?page=1')return {items:[partner],page:1,pageSize:1,total:2};
    if(path==='/businesses/shop/partners?page=2')return {items:[{...partner,id:'p2',name:'Partner Two',currency:'SYP',active:false}],page:2,pageSize:1,total:2};
    if(path==='/businesses/shop/partners/p1/transactions?page=1')return {
      partner,balance:'-25.0000',page:1,pageSize:25,total:1,
      items:[{id:'w1',amount:'25',kind:'WITHDRAWAL',day:'2026-12-10',notes:'Withdrawal note'}],
    };
    if(path==='/businesses/other/partners?page=1')return {items:[],page:1,pageSize:25,total:0};
    throw Error(path);
  });
  const show=async id=>act(async()=>root.render(<LanguageProvider>
    <ChartAccounts context={{business:{id}}} api={api} lang={lang} c={k=>k}/>
  </LanguageProvider>));
  await show('shop');
  const equity=()=>host.querySelector('section[aria-labelledby="chart-group-equity"]');
  for(const value of ['Partner One','50%','5000 USD','Register note'])expect(equity().textContent).toContain(value);
  await act(async()=>equity().querySelector('button[aria-expanded]').click());
  expect(equity().textContent).toContain('-25.0000 USD');
  expect(equity().textContent).toContain('5000 USD');
  expect(equity().textContent).not.toContain(lang==='ar'?'تسجيل حركة':'Record transaction');
  expect(equity().querySelector('tbody').textContent).toContain('Withdrawal note');
  await act(async()=>Array.from(equity().querySelectorAll('button')).find(b=>b.textContent==='next').click());
  expect(equity().textContent).toContain('5000 SYP');
  expect(equity().textContent).toContain(lang==='ar'?'غير نشط':'Inactive');
  expect(equity().textContent).not.toContain('Withdrawal note');
  await show('other');
  expect(equity().textContent).not.toContain('Partner Two');
  expect(equity().textContent).toContain(lang==='ar'?'لا يوجد شركاء بعد':'No partners yet');
  expect(api.mock.calls.every(([,options])=>!options.method)).toBe(true);
});

test.each(['ar','en'])('opens the linked expense records and correct ledger currency in %s',async lang=>{
  const record={purpose:'other',source:'expense',currency:'SYP',amount:'8100.0000',count:1};
  const api=jest.fn(async path=>{
    if(path.endsWith('/accounts'))return {
      items:[{...accounts[1],purpose:'other',category:'expenses',name:'Renamed',nameAr:'بند معدّل'}],
      activity:{ledger:true,records:[record,{...record,purpose:'group_expenses'}],counts:{},balances:[{purpose:'other',currency:'USD',amount:'25.0000'}]},
    };
    if(path==='/businesses/shop/workflows/payments?page=1&kind=EXPENSE&expenseCategory=other')
      return {items:[{id:'expense',createdAt:'2026-12-16T00:00:00Z',location:{name:'Store'},amount:'8100',currency:'SYP',reason:'Delivery costs'}],total:1,pageSize:25,page:1};
    if(path==='/businesses/shop/books?account=other&currency=USD&page=1')
      return {currency:'USD',currencies:['USD','SYP'],locations:[],trial:[],entries:[],total:0,page:1,pageSize:25};
    throw Error(path);
  });
  await act(async()=>root.render(<LanguageProvider><ChartAccounts {...{api,context,lang}} c={k=>k}/></LanguageProvider>));
  const button=amount=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent.includes(amount));
  await act(async()=>button('8100 SYP').click());
  expect(host.textContent).toContain('Delivery costs');
  await act(async()=>button('25 USD').click());
  expect(host.querySelector('#ledger-account').value).toBe('other');
  expect(host.querySelector('#books-currency').value).toBe('USD');
});

test.each(['ar','en'])('places the empty activity note beside the %s account name only when no records exist', async lang=>{
  const item={...accounts[1],category:'expenses',purpose:'communications',name:'Phone and internet',nameAr:'اتصالات وإنترنت'};
  const api=jest.fn(async()=>({items:[item,{...item,code:'6080',purpose:'fees',name:'Fees',nameAr:'رسوم'}],
    activity:{counts:{},balances:[],records:[{purpose:'fees',source:'expense',amount:'0',currency:'USD',count:2}]}}));
  await act(async()=>root.render(<LanguageProvider><ChartAccounts {...{api,context,lang}} c={k=>k}/></LanguageProvider>));
  const [empty,corrected]=host.querySelectorAll('li');
  expect(empty.querySelector('span').textContent).toBe(lang==='ar'?'اتصالات وإنترنت (لا توجد حركات مسجلة)':'Phone and internet (No recorded activity)');
  expect(corrected.textContent).not.toMatch(/لا توجد حركات مسجلة|No recorded activity/);
});

test.each([
  ['ar', true, false, 6],
  ['en', true, false, 6],
  ['ar', true, true, 0],
  ['en', false, false, 0],
])('accounting upgrade crowns in %s with active=%s and growth=%s', async (lang, active, growth, count) => {
  const api = jest.fn().mockResolvedValue({ items: [], activity: { ledger: growth } });
  const subscriptionAccess = { active, features: { growth } };
  await act(async () => root.render(
    <LanguageProvider>
      <ChartAccounts {...{ lang, api }} context={{ ...context, subscriptionAccess }} c={k => k} />
    </LanguageProvider>,
  ));
  expect(host.querySelector('nav button:first-child svg')).toBeNull();
  expect(host.querySelectorAll('nav button .lucide-crown')).toHaveLength(count);
  const options = [...host.querySelectorAll('#accounting-view option')];
  expect(options[0].textContent).not.toContain('👑');
  expect(options.filter(option => option.textContent.includes('👑'))).toHaveLength(count);
});

test.each(['ar','en'])('shows the business-local start of the ledger above all-time amounts in %s',async lang=>{
  const api=jest.fn().mockResolvedValue({items:accounts,activity:{ledger:true,counts:{},balances:[],records:[]}});
  const business={...context.business,timezone:'Asia/Dubai',booksStartedAt:'2026-12-13T21:00:00Z'};
  await act(async()=>root.render(<LanguageProvider><ChartAccounts context={{business}} {...{lang,api}} c={k=>k}/></LanguageProvider>));
  expect(host.querySelector('[role=note]').textContent).toContain('14/12/2026');
});

test.each(['en','ar'])('blocks only dates that include an unclosed drawer and refreshes it (%s)', async lang => {
  localStorage.setItem('profitlens_lang',lang);
  const data={
    today:'2026-12-23', latestCloseDay:'2026-12-21', start:'2026-12-01', closedThrough:'2026-12-14',
    currency:'USD', trial:[], locations:[{id:'shop',name:'Main shop'}],
    pendingCashClose:{locationId:'shop',day:'2026-12-18'},
  };
  const api=jest.fn().mockResolvedValueOnce(data).mockResolvedValue({...data,pendingCashClose:null});
  await act(async()=>root.render(<LanguageProvider>
    <Books {...{lang, context, api, accounts}} view="setup" title="Setup" c={key=>key}/>
  </LanguageProvider>));
  expect(api.mock.calls[0][0]).toContain('closing=1');
  const day=host.querySelector('#books-day');
  const submit=day.form.querySelector('button:not([type=button])');
  const change=value=>act(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(day,value);
    day.dispatchEvent(new Event('input',{bubbles:true}));
  });
  expect(day.max).toBe('2026-12-21');
  expect(day.form.textContent).toContain('Main shop');
  change('2026-12-17');
  expect(submit.disabled).toBe(false);
  change('2026-12-18');
  expect(submit.disabled).toBe(true);
  change('2026-12-19');
  act(()=>day.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(api).toHaveBeenCalledTimes(1);
  await act(async()=>day.form.querySelector('button[type=button]').click());
  expect(day.value).toBe('2026-12-19');
  expect(day.form.textContent).not.toContain('Main shop');
  expect(submit.disabled).toBe(false);
});

const yearEnd = {
  day: '2025-12-31', token: 'review-one',
  results: [{ currency: 'USD', profit: '126.0000' }, { currency: 'KWD', profit: '-2.3050' }],
};
const yearData = {
  start: '2025-02-01', today: '2026-02-01', closedThrough: '2026-01-31', reopenToken: 'january-lock', currency: 'USD',
  currencies: ['USD', 'KWD'], locations: [{ id: 'shop', name: 'Main shop' }], trial: [], yearEnd,
};
async function showBooks(api, lang = 'en', view = 'setup') {
  window.history.replaceState(null, '', '/business-v2');
  localStorage.setItem('profitlens_lang', lang);
  await act(async () => root.render(
    <LanguageProvider>
      <Books {...{ lang, context, api, accounts, view }} title="Books" c={key => key} />
    </LanguageProvider>,
  ));
}
const submitForm = input => act(async () => {
  input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});

test.each(['ar', 'en'])('requires fresh approval to close a locked year and warns before reversing it in %s', async lang => {
  const revised = { ...yearEnd, token: 'review-two', results: [{ currency: 'USD', profit: '0.0000' }] };
  const api = jest.fn()
    .mockResolvedValueOnce(yearData)
    .mockRejectedValueOnce(new Error('YEAR_CLOSE_CHANGED'))
    .mockResolvedValueOnce({ ...yearData, yearEnd: revised })
    .mockResolvedValueOnce({ ok: true, entries: [22] })
    .mockResolvedValueOnce({
      ...yearData, yearEnd: null, reopenYearEnds: [revised.day], reopenToken: 'undo-22',
    })
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ...yearData, closedThrough: null, yearEnd: revised });
  await showBooks(api, lang);
  const review = () => host.querySelector('#year-end-reviewed');
  const closeYear = () => host.querySelector('#close-year');
  expect(host.querySelector('#books-day').disabled).toBe(true);
  expect(host.textContent).toContain('126.00 USD');
  expect(host.textContent).toContain('-2.3050 KWD');
  expect(host.textContent).toContain(lang === 'ar' ? 'صافي الخسارة' : 'Net loss');
  expect(closeYear().disabled).toBe(true);
  await submitForm(closeYear());
  expect(api).toHaveBeenCalledTimes(1);
  act(() => review().click());
  expect(closeYear().disabled).toBe(false);
  await submitForm(closeYear());
  expect(api.mock.calls[1]).toEqual(['/businesses/shop/books', { method: 'POST',
    body: { action: 'closeYear', day: yearEnd.day, token: yearEnd.token, expectedStart: yearData.start, confirm: true },
  }]);
  expect(host.querySelector('[role=alert]').textContent).toContain(lang === 'ar' ? 'تغيّرت' : 'changed');
  expect(host.textContent).toContain('0.00 USD');
  expect(review().checked).toBe(false);
  expect(closeYear().disabled).toBe(true);
  act(() => review().click());
  await submitForm(closeYear());
  expect(api.mock.calls[3][1].body.token).toBe(revised.token);
  expect(review()).toBeNull();
  expect(host.querySelector('[role=status]').textContent).toContain(lang === 'ar' ? 'تم ترحيل' : 'posted');
  const warning = host.querySelector('[role=note]').textContent;
  expect(warning).toContain(lang === 'ar' ? 'ستعكس' : 'reverses');
  expect(warning).toContain(lang === 'ar' ? '31/12/2025' : '2025-12-31');
  const reason = host.querySelector('#reopen-reason');
  reason.value = 'Missing invoice';
  await submitForm(reason);
  expect(api.mock.calls[5][1].body).toEqual({
    action: 'reopen', day: yearData.closedThrough, reopenToken: 'undo-22', reason: 'Missing invoice', confirm: true,
  });
  expect(review().checked).toBe(false);
});

test.each([
  [{ needsOpening: true }, true],
  [{ pendingCashClose: { day: '2025-12-31', locationId: 'shop' } }, true],
  [{ pendingCashClose: { day: '2026-01-01', locationId: 'shop' } }, false],
  [{ latestCloseDay: '2025-12-30' }, true],
])('checks the year-end cutoff with %o', async (extra, blocked) => {
  const api = jest.fn().mockResolvedValue({ ...yearData, closedThrough: null, ...extra });
  await showBooks(api);
  const input = host.querySelector('#year-end-reviewed');
  expect(input.disabled).toBe(blocked);
  act(() => input.click());
  expect(host.querySelector('#close-year').disabled).toBe(blocked);
  expect(api).toHaveBeenCalledTimes(1);
});

test('refreshes the warning before reopening when an annual entry was posted from another tab', async () => {
  const api = jest.fn()
    .mockResolvedValueOnce(yearData)
    .mockRejectedValueOnce(new Error('YEAR_CLOSE_CHANGED'))
    .mockResolvedValueOnce({ ...yearData, yearEnd: null, reopenYearEnds: [yearEnd.day], reopenToken: 'new-review' });
  await showBooks(api);
  const reason = host.querySelector('#reopen-reason');
  reason.value = 'Review December';
  await submitForm(reason);
  expect(api.mock.calls[1][1].body).toEqual({
    action: 'reopen', day: yearData.closedThrough, reopenToken: 'january-lock', reason: 'Review December', confirm: true,
  });
  expect(host.querySelector('[role=note]').textContent).toContain('2025-12-31');
  expect(host.querySelector('#reopen-reason').value).toBe('');
  expect(host.querySelector('#close-year')).toBeNull();
  expect(api).toHaveBeenCalledTimes(3);
});

test('a successful year-end post retires the form throughout a slow refresh', async () => {
  let respond;
  const api = jest.fn()
    .mockResolvedValueOnce(yearData)
    .mockResolvedValueOnce({ ok: true, entries: [100] })
    .mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  await showBooks(api);
  act(() => host.querySelector('#year-end-reviewed').click());
  await submitForm(host.querySelector('#close-year'));
  expect(host.textContent).toContain('Year-end entries posted');
  expect(host.querySelector('#year-end-reviewed')).toBeNull();
  expect(host.querySelector('#close-year')).toBeNull();
  expect(host.querySelector('#reopen-reason')).toBeNull();
  await act(async () => respond({ ...yearData, yearEnd: null, reopenToken: 'undo-100', reopenYearEnds: [yearEnd.day] }));
  expect(host.querySelector('[role=note]').textContent).toContain(yearEnd.day);
  expect(api.mock.calls.filter(([, opts]) => opts.method === 'POST')).toHaveLength(1);
});

test.each(['ar', 'en'])('discards a rejected close date while reloading another session’s lock in %s', async lang => {
  let finish;
  const api = jest.fn()
    .mockResolvedValueOnce({ ...yearData, closedThrough: '2025-11-30' })
    .mockRejectedValueOnce(new Error('INVALID_PERIOD'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await showBooks(api, lang);
  const day = host.querySelector('#books-day');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(day, yearEnd.day);
    day.dispatchEvent(new Event('input', { bubbles: true }));
    host.querySelector('#year-end-reviewed').click();
  });
  await submitForm(day);
  expect(api.mock.calls[1][1].body).toEqual({ action: 'close', day: yearEnd.day, expectedStart: yearData.start, expectedClosedThrough:'2025-11-30', confirm: true });
  expect(host.querySelector('#books-day')).toBeNull();
  expect(host.querySelector('#close-year')).toBeNull();
  await act(async () => finish({ ...yearData, closedThrough: yearEnd.day, reopenToken: 'december-lock' }));
  expect(host.querySelector('[role=alert]').textContent).toContain(lang === 'ar' ? 'آخر فترة مقفلة' : 'latest closed period');
  expect(host.querySelector('#books-day').min).toBe('2026-01-01');
  expect(host.querySelector('#books-day').value).toBe('');
  expect(host.querySelector('#year-end-reviewed').checked).toBe(false);
  expect(api.mock.calls.map(([, opts]) => opts.method || 'GET')).toEqual(['GET', 'POST', 'GET']);
});

test.each(['ar', 'en'])('keeps the uncertain save warning and retries only the failed read in %s', async lang => {
  const api = jest.fn()
    .mockResolvedValueOnce(yearData)
    .mockRejectedValueOnce(new Error('SAVE_UNCONFIRMED'))
    .mockRejectedValueOnce(new Error('NETWORK_ERROR'))
    .mockRejectedValueOnce(new Error('NETWORK_ERROR'))
    .mockResolvedValueOnce({ ...yearData, yearEnd: null, reopenYearEnds: [yearEnd.day], reopenToken: 'undo-100' });
  await showBooks(api, lang);
  act(() => host.querySelector('#year-end-reviewed').click());
  await submitForm(host.querySelector('#close-year'));
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(host.querySelector('#close-year')).toBeNull();
    const alert = host.querySelector('[role=alert]');
    expect(alert.textContent).toContain(feedbackCopy[lang].SAVE_UNCONFIRMED);
    expect(alert.textContent).toContain(feedbackCopy[lang].NETWORK_ERROR);
    expect(alert.querySelector('button').textContent).toBe(lang === 'ar' ? 'تحديث السجلات' : 'Refresh records');
    await act(async () => alert.querySelector('button').click());
  }
  expect(api.mock.calls.map(([, opts]) => opts.method || 'GET')).toEqual(['GET', 'POST', 'GET', 'GET', 'GET']);
  for (const [path] of api.mock.calls.slice(2)) expect(path).toBe(api.mock.calls[0][0]);
  expect(host.querySelector('[role=alert]').textContent).toContain(feedbackCopy[lang].SAVE_UNCONFIRMED);
  expect(host.querySelector('[role=alert] button')).toBeNull();
  expect(host.querySelector('[role=note]').textContent).toContain(lang === 'ar' ? '31/12/2025' : yearEnd.day);
  expect(host.querySelector('#close-year')).toBeNull();
});

test.each(['ar', 'en'])('a changed lock in another tab clears the old reversal and refreshes before retry in %s', async lang => {
  const api = jest.fn()
    .mockResolvedValueOnce({ ...yearData, yearEnd: null, reopenYearEnds: [yearEnd.day], reopenToken: 'undo-100' })
    .mockRejectedValueOnce(new Error('REVISION_CONFLICT'))
    .mockResolvedValueOnce({ ...yearData, closedThrough: '2025-11-30', reopenToken: 'november-lock' });
  await showBooks(api, lang);
  const reason = host.querySelector('#reopen-reason');
  reason.value = 'Review missing sale';
  await submitForm(reason);
  expect(host.querySelector('[role=alert]').textContent).toContain(lang === 'ar' ? 'تغيّرت الفترة' : 'period changed');
  expect(host.querySelector('[role=note]')).toBeNull();
  expect(host.querySelector('#reopen-reason').value).toBe('');
  expect(host.querySelector('#year-end-reviewed').checked).toBe(false);
  expect(api.mock.calls.filter(([, opts]) => opts.method === 'POST')).toHaveLength(1);
});

test('requires a fresh token to reopen a period even when no year-end entries are affected', async () => {
  const api = jest.fn()
    .mockResolvedValueOnce({ ...yearData, reopenToken: null })
    .mockResolvedValueOnce(yearData)
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ...yearData, closedThrough: null, reopenToken: null });
  await showBooks(api);
  const reason = () => host.querySelector('#reopen-reason');
  expect(reason().disabled).toBe(true);
  await submitForm(reason());
  expect(api).toHaveBeenCalledTimes(1);
  await act(async () => reason().form.querySelector('button[type=button]').click());
  expect(reason().disabled).toBe(false);
  reason().value = 'Review supplier credit';
  await submitForm(reason());
  expect(api.mock.calls[2][1].body.reopenToken).toBe('january-lock');
  expect(reason()).toBeNull();
});

test.each(['ar', 'en'])('shows the earnings breakdown, year-end sources and newly created equity account in %s', async lang => {
  const metrics = { capital: '500.0000', earnings: '98.0000', retainedEarnings: '125.0000', openEarnings: '-27.0000', equity: '598.0000' };
  const entry = {
    number: 22, source: 'YEAR_CLOSE', reference: yearEnd.day, day: yearEnd.day, reversedBy: [{number: 23}], matches: [],
    lines: [{ purpose: 'retained', amount: '-125.0000' }],
  };
  const api = jest.fn().mockResolvedValue({
    ...yearData, metrics, entries: [entry, { ...entry, number: 23, source: 'YEAR_REOPEN', reverses: 22, reversedBy: [] }],
    total: 2, pageSize: 25,
  });
  await showBooks(api, lang, 'balance');
  const label = lang === 'ar' ? 'الأرباح المحتجزة' : 'Retained earnings';
  expect(host.querySelector('dl').textContent).toContain(label);
  expect([...host.querySelectorAll('dd')].map(el => el.textContent)).toEqual(['500.00', '98.00', '125.00', '-27.00', '598.00']);
  await showBooks(api, lang, 'journal');
  expect(host.querySelector('tbody').textContent).toContain(label);
  expect(host.textContent).toContain(lang === 'ar' ? 'قيد الإقفال السنوي' : 'Year-end closing entry');
  expect(host.textContent).toContain(lang === 'ar' ? 'عكس قيد الإقفال السنوي' : 'Year-end closing reversal');
  api.mockResolvedValueOnce({ detail: entry.day, currency: 'USD' });
  await act(async () => host.querySelector('details button').click());
  expect(host.textContent).toContain(lang === 'ar' ? 'نهاية السنة 31/12/2025 · USD' : 'Year ended 2025-12-31 · USD');
  api.mockResolvedValueOnce({ detail: 'Review December', currency: 'USD' });
  await act(async () => host.querySelectorAll('details button')[1].click());
  expect(host.textContent).toContain('Review December');
});

const chart = {
  items: accounts, activity: { ledger: true, counts: {}, balances: [], records: [] },
  start: '2026-12-14', startConfirmed: false, latestStart: '2026-12-17', closedThrough: null,
};
const lockedChart = { ...chart, start: '2026-12-03', startConfirmed: true };
const control = name => host.querySelector('[data-testid="ledger-start-' + name + '"]');
async function showChart(api, lang = 'en') {
  localStorage.setItem('profitlens_lang', lang);
  const business = { ...context.business, booksStartedAt: '2026-12-14T12:00:00Z', timezone: 'Asia/Dubai' };
  await act(async () => root.render(<LanguageProvider>
    <ChartAccounts {...{api, lang}} context={{business}} c={key => key} />
  </LanguageProvider>));
}
function enterStart(day) {
  const input = host.querySelector('#ledger-start-day');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, day);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test.each(['ar','en'])('requires explicit approval for the final date and locks the chart once (%s)', async lang => {
  const api = jest.fn().mockResolvedValueOnce(chart).mockResolvedValueOnce({ok:true}).mockResolvedValue(lockedChart);
  await showChart(api, lang);
  act(() => control('edit').click());
  expect(control('save').disabled).toBe(true);
  expect(host.querySelector('#ledger-start-day').max).toBe(chart.latestStart);
  act(() => control('approve').click());
  enterStart('2026-12-18');
  expect(control('approve').checked).toBe(false);
  expect(control('approve').disabled).toBe(true);
  enterStart(lockedChart.start);
  expect(control('approve').parentElement.textContent).toContain(lang === 'ar' ? '03/12/2026' : '3 December 2026');
  expect(control('save').disabled).toBe(true);
  act(() => control('approve').click());
  const form = control('save').form;
  await act(async () => {
    for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { bubbles:true, cancelable:true }));
  });
  expect(api.mock.calls.filter(([, opts]) => opts?.method)).toEqual([['/businesses/shop/books', {
    method:'POST', body:{ action:'confirmStart', expectedStart:chart.start, day:lockedChart.start, confirm:true },
  }]]);
  expect(control('edit')).toBeNull();
  expect(control('locked')).not.toBeNull();
  expect(host.querySelector('[role=note]').textContent).toContain('03/12/2026');
});

test('cancelling does not consume confirmation, and a competing device refreshes the date', async () => {
  const api = jest.fn().mockResolvedValueOnce(chart).mockRejectedValueOnce(Error('BOOKS_START_LOCKED')).mockResolvedValue(lockedChart);
  await showChart(api);
  act(() => control('edit').click());
  act(() => control('save').form.querySelector('button[type=button]').click());
  expect(api).toHaveBeenCalledTimes(1);
  act(() => control('edit').click());
  act(() => control('approve').click());
  await submitForm(control('save'));
  expect(control('edit')).toBeNull();
  expect(host.querySelector('[role=alert]').textContent).toContain('already confirmed');
  expect(host.querySelector('[role=note]').textContent).toContain('03/12/2026');
});

test('an uncertain confirmation survives a failed status check and only retries the read', async () => {
  const api = jest.fn().mockResolvedValueOnce(chart).mockRejectedValueOnce(Error('SAVE_UNCONFIRMED'))
    .mockRejectedValueOnce(Error('NETWORK_ERROR')).mockResolvedValue(lockedChart);
  await showChart(api);
  act(() => control('edit').click());
  enterStart(lockedChart.start);
  act(() => control('approve').click());
  await submitForm(control('save'));
  const alert = host.querySelector('[role=alert]');
  expect(alert.textContent).toContain(feedbackCopy.en.SAVE_UNCONFIRMED);
  expect(alert.textContent).toContain(feedbackCopy.en.NETWORK_ERROR);
  await act(async () => alert.querySelector('button').click());
  expect(api.mock.calls.filter(([, opts]) => opts?.method)).toHaveLength(1);
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(control('locked')).not.toBeNull();
});

test('closed books do not offer confirmation and opening balances are tied to the displayed day', async () => {
  await showChart(jest.fn().mockResolvedValue({ ...chart, closedThrough: '2026-12-20' }));
  expect(control('edit')).toBeNull();
  const data = { ...yearData, closedThrough: null, canOpen: true, yearEnd: null };
  const api = jest.fn().mockResolvedValueOnce(data).mockRejectedValueOnce(Error('REVISION_CONFLICT'))
    .mockResolvedValue({ ...data, start:'2025-01-01' });
  await showBooks(api);
  const cash = host.querySelector('#initial-cash');
  cash.value = '40';
  await submitForm(cash);
  expect(api.mock.calls[1][1].body).toMatchObject({action:'open', expectedStart: data.start, cash:'40'});
  expect(host.querySelector('[role=alert]').textContent).toContain('opening date or balances changed');
  expect(host.querySelector('#initial-cash').value).toBe('0');
  expect(host.textContent).toContain('2025-01-01');
});

test('a locked start does not suppress an uncertain account update', async () => {
  const custom = { ...accounts[1], name:'Custom drawer', code:'A9', revision:0, purpose:null };
  const api = jest.fn().mockResolvedValueOnce({ ...lockedChart, items:[...accounts,custom] })
    .mockRejectedValueOnce(Error('SAVE_UNCONFIRMED'));
  await showChart(api);
  await act(async () => host.querySelector('[aria-label="Deactivate · Custom drawer"]').click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain(feedbackCopy.en.SAVE_UNCONFIRMED);
  expect(api.mock.calls[1][1].method).toBe('PATCH');
});

test('reports a different winning date when another device wins an uncertain confirmation', async () => {
  const api = jest.fn().mockResolvedValueOnce(chart).mockRejectedValueOnce(Error('SAVE_UNCONFIRMED'))
    .mockResolvedValue(lockedChart);
  await showChart(api);
  act(() => control('edit').click());
  enterStart('2026-12-01');
  act(() => control('approve').click());
  await submitForm(control('save'));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('different start date');
  expect(host.querySelector('[role=note]').textContent).toContain('03/12/2026');
  expect(control('edit')).toBeNull();
  expect(api.mock.calls.filter(([, opts]) => opts?.method)).toHaveLength(1);
});

test('an old close form loses its approval and reloads the new ledger boundary', async () => {
  const data = { ...yearData, closedThrough: null };
  const api = jest.fn().mockResolvedValueOnce(data).mockRejectedValueOnce(Error('REVISION_CONFLICT'))
    .mockResolvedValue({ ...data, start:'2025-01-01' });
  await showBooks(api);
  act(() => host.querySelector('#year-end-reviewed').click());
  await submitForm(host.querySelector('#close-year'));
  expect(api.mock.calls[1][1].body.expectedStart).toBe(yearData.start);
  expect(host.querySelector('#year-end-reviewed').checked).toBe(false);
  expect(host.querySelector('#books-day').min).toBe('2025-01-01');
  expect(host.querySelector('[role=alert]').textContent).toContain('ledger dates changed');
});

test.each(['journal','ledger'])('opens the exact transaction by entry number from a %s reference',async view=>{
  const entry={number:44,source:'RECEIPT',reference:'RCV-0012',day:'2026-01-01',matches:[],reversedBy:[],lines:[]};
  const api=jest.fn(async path=>path.endsWith('/source')?{actor:'Receiving staff'}:
    {...yearData,entries:[entry,{...entry,number:45}],total:2,pageSize:25});
  await showBooks(api,'en',view);
  const buttons=host.querySelectorAll('summary button');
  expect(buttons).toHaveLength(2);
  await act(async()=>buttons[1].click());
  expect(api.mock.calls.at(-1)[0]).toBe('/businesses/shop/books/45/source');
  expect(host.querySelector('[role=dialog]').textContent).toContain('Receiving staff');
});

test.each(['ar', 'en'])('opens the filtered trial account and restores the original report in %s', async lang => {
  const api = jest.fn(async path => {
    if (path.endsWith('/accounts')) return { items: accounts };
    const query = new URL(path, 'http://localhost').searchParams;
    return {
      currency: query.get('currency') || 'USD', currencies: ['USD', 'SYP'],
      locations: [{ id: 'shop', name: 'Main shop' }], metrics: { debit: '45', credit: '45' },
      trial: [{ purpose: 'refund', opening: '0', debit: '0', credit: '45', balance: '-45' }],
      entries: [], total: 0, page: 1, pageSize: 25,
    };
  });
  await act(async () => root.render(
    <LanguageProvider><ChartAccounts {...{ lang, context, api }} c={key => key} /></LanguageProvider>,
  ));
  const select = async (id, value) => {
    const field = host.querySelector('#' + id);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
    await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const query = () => Object.fromEntries(new URL(api.mock.calls.at(-1)[0], 'http://localhost').searchParams);
  await select('accounting-view', 'trial');
  await select('books-from', '2026-12-01');
  await select('books-to', '2026-12-31');
  await select('books-location', 'shop');
  await select('books-currency', 'SYP');
  const filters = { from: '2026-12-01', to: '2026-12-31', locationId: 'shop', currency: 'SYP', page: '1' };
  await act(async () => host.querySelector('tbody button').click());
  expect(query()).toEqual({ ...filters, account: 'refund' });
  expect(host.querySelector('#ledger-account').value).toBe('refund');
  await select('books-location', '');
  const back = [...host.querySelectorAll('button')].find(button =>
    !button.closest('nav') && button.textContent === (lang === 'ar' ? 'ميزان المراجعة' : 'Trial balance'));
  await act(async () => back.click());
  expect(query()).toEqual(filters);
  expect(host.querySelector('#books-location').value).toBe('shop');
});
