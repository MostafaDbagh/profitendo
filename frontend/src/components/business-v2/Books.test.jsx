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
