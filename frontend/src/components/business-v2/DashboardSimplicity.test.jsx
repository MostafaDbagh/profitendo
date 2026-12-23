import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import Dashboard from './Dashboard';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('./SetupProgressCard',()=>()=>null);
jest.mock('./MySalesDay',()=>()=>null);
jest.mock('./DashboardCharts',()=>({__esModule:true,default:({data})=><div data-testid="charts">{JSON.stringify(data)}</div>}));
jest.mock('../ui/popover',()=>({Popover:({children})=><div>{children}</div>,PopoverTrigger:({children})=><div>{children}</div>,PopoverContent:({children})=><div>{children}</div>}));
jest.mock('../ui/dialog',()=>({Dialog:()=>null,DialogContent:()=>null,DialogTitle:()=>null,DialogDescription:()=>null}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,navigate;
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>({currency:'USD',sales:'100',netSales:'90',netTax:'10',expenses:'10',estimatedProfit:'30',purchases:'50'}));navigate=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(lang='en',pinLocked=false,permissions={},timezone='Asia/Dubai'){
  localStorage.setItem('profitlens_lang',lang);
  const context = {
    business: {id:'b', name:'Shop', timezone},
    permissions: {'reports.view':true, 'payments.view':true, 'catalogue.cost':true, 'purchasing.view':true, ...permissions},
  };
  await act(async()=>root.render(<LanguageProvider><Dashboard {...{context,api,lang,pinLocked}} c={k=>k} onSection={navigate} visibleTabs={['reports','payments']}/></LanguageProvider>));
}
test.each([
  ['en', 'UTC', '2026-11-30'],
  ['ar', 'Asia/Dubai', '2026-12-01'],
])('uses %s business dates without displaying the timezone', async (lang, timezone, date) => {
  jest.useFakeTimers();
  try {
    jest.setSystemTime(new Date('2026-11-30T22:30:00Z'));
    await render(lang, false, {}, timezone);
    expect(host.textContent).not.toContain(timezone);
    const query = new URLSearchParams(api.mock.calls[0][0].split('?')[1]);
    expect(query.get('from')).toBe(date);
    expect(query.get('to')).toBe(date);
  } finally {
    jest.useRealTimers();
  }
});
for(const lang of ['en','ar'])test(`today is default and month remains available (${lang})`,async()=>{await render(lang);const query=new URLSearchParams(api.mock.calls[0][0].split('?')[1]);expect(query.get('from')).toBe(query.get('to'));expect(host.querySelectorAll('dl>div')).toHaveLength(4);expect(host.querySelector('details').open).toBe(false);await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===(lang==='ar'?'هذا الشهر':'This month')).click());expect(api.mock.calls.at(-1)[0]).toMatch(/from=\d{4}-\d{2}-01/);});
test('money links open the correct reports without inventing customer receivables',async()=>{await render();act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Customer refunds to pay').click());expect(navigate).toHaveBeenCalledWith('reports','refunds');expect(host.textContent).not.toContain('Customers owe you');});
test('locked dashboard removes sensitive figures and chart data',async()=>{await render('en',true);expect(host.querySelectorAll('dl>div')).toHaveLength(1);expect(host.querySelector('[data-testid="charts"]')).toBeNull();});
test.each(['catalogue.cost','purchasing.view','payments.view'])('supplier link requires %s', async permission=>{
  await render('en',false,{[permission]:false});
  expect(host.textContent).not.toContain('What you owe suppliers');
  if(permission==='payments.view')expect(host.textContent).not.toContain('Money to follow up');
});

test.each([
  ['19963','20000','0','99.82%'],
  ['-12','100','20','-15%'],
  ['0','100','20','0%'],
  ['-10','0','0','profitUnavailable'],
  ['-10','-50','0','profitUnavailable'],
  [null,'100','0','profitUnavailable'],
])('formats margin from estimated profit %s, sales after returns %s and net tax %s',async(estimatedProfit,netSales,netTax,expected)=>{
  api.mockResolvedValue({currency:'USD',sales:'25000',estimatedProfit,netSales,netTax});
  await render();
  const margin=[...host.querySelectorAll('dt')].find(node=>node.textContent==='Profit margin');
  expect(margin.nextElementSibling.textContent).toBe(expected);
});
test('Today follows midnight in the business time zone while the dashboard stays open',async()=>{
 jest.useFakeTimers();
 try {
  jest.setSystemTime(new Date('2026-12-21T19:59:59Z'));
  await render('ar',false,{},'Asia/Dubai');
  expect(api.mock.calls.at(-1)[0]).toContain('from=2026-12-21&to=2026-12-21');
  await act(async()=>jest.advanceTimersByTime(1001));
  expect(api.mock.calls.at(-1)[0]).toContain('from=2026-12-22&to=2026-12-22');
 } finally {jest.useRealTimers();}
});
test('the margin is hidden when the summary omits profit',async()=>{
  api.mockResolvedValue({currency:'USD',sales:'100',netSales:'80'});
  await render('en',false,{'catalogue.cost':false});
  expect(host.textContent).not.toContain('Profit margin');
});

test.each([
  ['ar', '-1', 'خسارة'],
  ['en', '-0.0001', '$0.00'],
  ['en','-0.005','Loss'],
  ['en','0.0000','$0.00'],
  ['en', '-0.00', '$0.00'],
  ['en', '12.50', '$12.50'],
  ['en', null, 'profitUnavailable'],
])('displays estimated profit %s %s as %s', async (lang, estimatedProfit, expected) => {
  api.mockResolvedValue({ currency:'USD', sales:'100', netSales:'100', netTax:'0', estimatedProfit });
  await render(lang);
  const label = lang === 'ar' ? 'الربح التقديري' : 'Estimated profit';
  const term = [...host.querySelectorAll('dt')].find(node => node.textContent.startsWith(label));
  expect(term.nextElementSibling.textContent).toBe(expected);
});

test.each([['en','3','Cash shortage included'],['ar','-3','فائض الصندوق']])('explains approved drawer differences and respects the PIN lock in %s',async(lang,amount,label)=>{
  api.mockResolvedValue({currency:'USD',expenses:amount,cashVarianceExpense:amount});
  await render(lang);
  expect(host.querySelector('dd').textContent).toContain(label);
  await render(lang,true);
  expect(host.textContent).not.toContain(label);
});
test('charts load on first expansion and keep their state across toggles', async()=>{
  await render();
  const details = host.querySelector('details');
  const chart = () => host.querySelector('[data-testid="charts"]');
  expect(chart()).toBeNull();
  await act(async()=>{
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  const loaded = chart();
  expect(loaded).not.toBeNull();
  act(()=>{
    details.open = false;
    details.dispatchEvent(new Event('toggle'));
  });
  expect(chart()).toBe(loaded);
});

test('reconciles cost and signed stock changes in the visible summary and hides them when locked',async()=>{
  api.mockResolvedValue({currency:'USD',netSalesExTax:'200',estimatedCost:'62.16',grossProfit:'137.84',
    expenses:'6.47',stockProfitImpact:'-1.16',estimatedProfit:'130.21'});
  await render();
  const amounts=[...host.querySelectorAll('dl')[1].querySelectorAll('dd')].map(el=>el.textContent);
  expect(amounts).toEqual(['$200.00','-$62.16','$137.84','-$6.47','-$1.16','$130.21']);
  await render('en',true);
  expect(host.textContent).not.toContain('62.16');
  expect(host.textContent).not.toContain('1.16');
});
test('an empty day is neutral even in Arabic',async()=>{
  api.mockResolvedValue({currency:'USD',netSales:'0',sales:'0',expenses:'0',estimatedProfit:'0.0000'});
  await render('ar');
  expect(host.textContent).not.toContain('خسارة');
});
