import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import Reports from './Reports';
import Payments from './Payments';
import {completionCopy} from './copy';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('@/lib/quantity',()=>({formatQuantity:v=>v}),{virtual:true});
jest.mock('./ClosingReports',()=>()=>null);
jest.mock('./PaymentReversal',()=>()=>null);
jest.mock('../business-v2/OwnerPin',()=>({OwnerPinUnlock:()=> <p>Unlock required</p>}));
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:()=>null,DialogDescription:()=>null}));
jest.mock('./Shared',()=>({LocationChoice:()=>null,DocumentPicker:()=>null,decimalPattern:'[0-9]+',downloadCsv:()=>{},scale:()=>0n,format:String}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,onSection;
beforeEach(()=>{Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test'}});host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>({headers:['reference','supplier','outstanding','refundDue','paid','currency'],items:[{documentId:'receipt-1',reference:'R1',supplier:'Supplier',outstanding:'10',refundDue:'0',paid:'5',currency:'USD'}],page:1,pageSize:25,total:1}));onSection=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(Component,props={}){await act(async()=>root.render(<LanguageProvider><Component context={{business:{id:'b',timezone:'Asia/Dubai',baseCurrency:'USD'},permissions:{'catalogue.cost':true,'purchasing.view':true,'purchasing.manage':true,'payments.view':true,'payments.manage':true}}} c={(key,fallback)=>Component===Reports ? completionCopy.en[key]||fallback||key : fallback||key} lang="en" visibleTabs={['payments']} {...{api,onSection,...props}}/></LanguageProvider>));}
test('supplier balances show clear directions and hide payment calculations in details',async()=>{await render(Reports,{initialAction:'balances'});expect(api.mock.calls[0][0]).toContain('view=balances');expect(host.textContent).toContain('You owe the supplier');expect(host.textContent).toContain('The supplier owes you');expect(host.querySelector('table thead').textContent).not.toContain('Paid');expect(host.querySelector('details table').textContent).toContain('Paid');expect(host.querySelector('details').open).toBe(false);expect(host.querySelector('#report-period')).toBeNull();});
test('refund action opens refund entry rather than supplier payment',async()=>{await render(Reports,{initialAction:'refunds'});act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Record refund').click());expect(onSection).toHaveBeenCalledWith('payments','refund');});
test('locked balances never request or display financial report data',async()=>{await render(Reports,{initialAction:'balances',pinLocked:true});expect(api).not.toHaveBeenCalled();expect(host.textContent).toContain('Unlock required');expect(host.querySelector('table')).toBeNull();});
test('a restricted manager can view purchases but cannot open supplier balances from a link or the report menu',async()=>{
 const context={business:{id:'b',timezone:'Asia/Dubai',baseCurrency:'USD'},permissions:{'catalogue.cost':true,'purchasing.view':true,'payments.view':false}};
 await render(Reports,{context,initialAction:'balances'});
 expect(host.querySelector('#additional-reports option[value=balances]')).toBeNull();
 expect(api.mock.calls[0][0]).toContain('view=sales');
 expect(api.mock.calls.some(([path])=>path.includes('view=balances'))).toBe(false);
 expect(host.textContent).toContain(completionCopy.en.report_purchases);
 expect(host.textContent).not.toContain('Invoice and payment details');
});
test('revoking payment access removes the open balance report and its cached details',async()=>{
 await render(Reports,{initialAction:'balances'});
 expect(host.textContent).toContain('Invoice and payment details');
 await render(Reports,{context:{business:{id:'b',timezone:'Asia/Dubai'},permissions:{'catalogue.cost':true,'purchasing.view':true}}});
 expect(api.mock.calls.at(-1)[0]).toContain('view=sales');
 expect(host.textContent).not.toContain('Invoice and payment details');
});
test('PDF uses the applied date range and all exported sales rows with their original currencies', async()=>{
 const headers=['reference','subtotal','discount','tax','total','currency'];
 const sale={reference:'S1',subtotal:'1200',discount:'10.123',tax:'15.124',total:'1205.001',currency:'USD'};
 api.mockImplementation(async path=>({headers,items:path.includes('format=rows')?[sale,{...sale,reference:'S2',currency:'AED'}]:[sale],page:1,pageSize:25,total:2}));
 const print=jest.spyOn(window,'print').mockImplementation(()=>{});
 try {
  await render(Reports);
  const from=host.querySelector('#report-from').value;
  const to=host.querySelector('#report-to').value;
  expect(host.textContent).toContain(`${from} – ${to}`);
  expect(host.textContent).toContain('10.12 USD');
  await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent==='Save as PDF').click());
  expect(api.mock.calls.at(-1)[0]).toContain(`from=${from}&to=${to}`);
  expect(api.mock.calls.at(-1)[0]).toContain('export=true&format=rows');
  expect(print).toHaveBeenCalledTimes(1);
  const output=document.querySelector('[data-print-report]');
  expect(output.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(output.textContent).toContain('1,205.00 AED');
  expect(output.textContent).toContain(`${from} – ${to}`);
 } finally {
  window.dispatchEvent(new Event('afterprint'));
  print.mockRestore();
 }
});
test('refund entry starts on customer refund without writing anything',async()=>{await render(Payments,{initialAction:'refund'});expect(host.querySelector('#money-kind').value).toBe('CUSTOMER_REFUND');expect(api.mock.calls.every(([,options])=>!options?.method)).toBe(true);});

test.each([
 ['ar','تسجيل سحب نقدي','اختر المتجر'],
 ['en','Record withdrawal','Choose a location'],
])('treasury renders the withdrawal action and location hint in %s',async(lang,withdraw,hint)=>{
 api.mockResolvedValue({items:[],total:0,page:1,pageSize:25});
 const context={business:{id:'b',timezone:'Asia/Dubai'},permissions:{'cash.close':true,'payments.manage':true,'payments.view':true}};
 await render(Payments,{context,lang});
 const button=host.querySelector('header button');
 expect(button.textContent).toBe(withdraw);
 expect(button.disabled).toBe(true);
 expect(host.textContent).toContain(hint);
});

test('both balance tables open the source receipt by ID and relocking hides it',async()=>{
 await render(Reports,{initialAction:'balances'});
 const references=host.querySelectorAll('td button[aria-haspopup="dialog"]');
 expect(references).toHaveLength(2);
 api.mockResolvedValueOnce({kind:'RECEIPT',status:'COMPLETED',supplierName:'Original vendor',lines:[]});
 await act(async()=>references[0].click());
 expect(api.mock.calls.at(-1)[0]).toBe('/businesses/b/operations/purchases/receipt-1');
 expect(host.querySelector('[role=dialog]').textContent).toContain('Original vendor');
 await render(Reports,{initialAction:'balances',pinLocked:true});
 expect(host.querySelector('[role=dialog]')).toBeNull();
});
