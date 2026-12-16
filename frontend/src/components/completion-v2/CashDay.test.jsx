import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {CashDay} from './Payments';
import {LanguageProvider} from '../../context/LanguageContext';
import {cashClosingCopy} from './cashClosingCopy';
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('./PaymentReversal',()=>()=>null);
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,totals;
beforeEach(()=>{localStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);totals={inflow:'100.0000',outflow:'20.0000',currency:'USD',closed:null};api=jest.fn(async(path,options)=>options?.method==='POST'?{id:'closed'}:path.includes('/cash?')?totals:{items:[],total:0,page:1,pageSize:25});});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(lang='en'){await act(async()=>root.render(<LanguageProvider><CashDay context={{business:{id:'b',timezone:'Asia/Dubai'},permissions:{'cash.close':true}}} {...{api,lang}} c={k=>k} location={{id:'shop',name:'Shop'}} onDetails={()=>{}}/></LanguageProvider>));}
function fill(id,value){act(()=>{const input=host.querySelector('#'+id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
const writes=()=>api.mock.calls.filter(([,o])=>o?.method==='POST');
async function review(){await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));}
test('closing keeps one cent after gross activity exceeds the amount limit',async()=>{
 totals.inflow='100000000000000.0100';
 totals.outflow='100000000000000.0000';
 totals.breakdown={expenses:totals.outflow,sales:totals.inflow};
 await render();
 expect(host.querySelector('aside').textContent).toContain('$0.01');
 expect(host.querySelector('aside').textContent).toContain('-$100,000,000,000,000.00');
 fill('cash-counted','0.01');
 await review();
 await act(async()=>host.querySelector('[role=dialog] button').click());
 expect(writes()[0][1].body).toMatchObject({expected:'0.0100',counted:'0.01'});
});
test('the limit still applies to the drawer balance and individual counts',async()=>{
 totals.inflow='100000000000000.0000';
 totals.outflow='0';
 await render();
 fill('cash-counted','100000000000000');
 expect(host.querySelector('button[type=submit]').disabled).toBe(true);
 fill('cash-counted','1');
 fill('cash-reason','Checked the drawer');
 await review();
 expect(host.querySelector('[role=alert]')).not.toBeNull();
 expect(host.querySelector('[role=dialog]')).toBeNull();
 expect(writes()).toHaveLength(0);
});
for(const lang of ['ar','en'])test(`plain matching/short/extra messages and blank count (${lang})`,async()=>{await render(lang);expect(host.querySelector('#cash-counted').value).toBe('');expect(host.querySelector('button[type=submit]').disabled).toBe(true);fill('cash-opening','10');fill('cash-counted','90');expect(host.textContent).toContain(cashClosingCopy[lang].match);expect(host.querySelector('#cash-reason').required).toBe(false);fill('cash-counted','89');expect(host.textContent).toContain(cashClosingCopy[lang].short);expect(host.querySelector('#cash-reason').required).toBe(true);fill('cash-counted','91');expect(host.textContent).toContain(cashClosingCopy[lang].extra);expect(host.querySelector('button[type=submit]').disabled).toBe(true);});
test('review is read-only, includes currency and blocks repeated confirmation writes',async()=>{await render();fill('cash-opening','10');fill('cash-counted','89');fill('cash-reason','Recounted shortage');await review();expect(writes()).toHaveLength(0);expect(host.querySelector('[role=dialog]').textContent).toContain('no more cash sales');expect(host.querySelector('[role=dialog]').textContent).toContain('$');await act(async()=>{const confirm=host.querySelector('[role=dialog] button');confirm.click();confirm.click();});expect(writes()).toHaveLength(1);expect(writes()[0][1].body).toMatchObject({locationId:'shop',opening:'10',counted:'89',expected:'90.0000',reason:'Recounted shortage',confirm:true});});
test('failed or stale close preserves counted cash and requires a fresh review',async()=>{await render();fill('cash-opening','10');fill('cash-counted','90');await review();api.mockImplementation(async(path,options)=>{if(options?.method==='POST')throw Error('CASH_TOTAL_CHANGED');return path.includes('/cash?')?{...totals,inflow:'105.0000'}:{items:[],total:0,page:1,pageSize:25};});await act(async()=>host.querySelector('[role=dialog] button').click());expect(host.querySelector('[role=dialog]')).toBeNull();expect(host.querySelector('#cash-counted').value).toBe('90');expect(host.querySelector('#cash-opening').value).toBe('10');expect(host.textContent).toContain(cashClosingCopy.en.short);expect(host.querySelector('#cash-reason').required).toBe(true);});
test('closed day displays saved amounts without another closing form',async()=>{totals.closed={opening:'10',counted:'90',expected:'90',variance:'0',currency:'USD'};await render();expect(host.querySelector('#cash-counted')).toBeNull();expect(host.textContent).toContain(cashClosingCopy.en.cashClosed);expect(writes()).toHaveLength(0);});
test('negative and malformed counts cannot open review; changing day clears count',async()=>{await render();for(const value of ['-1','bad','']){fill('cash-counted',value);await review();expect(host.querySelector('[role=dialog]')).toBeNull();}fill('cash-counted','80');await act(async()=>fill('cash-day','2026-01-01'));expect(host.querySelector('#cash-counted')?.value||'').toBe('');});
test('previous count is opt-in and reconciles the expected total, with separate cash activity rows',async()=>{
 totals.previous={day:'2026-01-01',currency:'USD',counted:'40'};
 totals.breakdown={sales:'0',refunds:'0',expenses:'0',withdrawals:'0',deposits:'100',supplierRefunds:'0',supplierPayments:'20',other:'80'};
 await render();
 expect(host.querySelector('#cash-opening').value).toBe('0');
 expect(host.textContent).toContain(cashClosingCopy.en.supplierPayments);
 expect(host.textContent).toContain(cashClosingCopy.en.deposits);
 expect(host.textContent).not.toContain('Other net cash activity');
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===cashClosingCopy.en.usePrevious).click());
 expect(host.querySelector('#cash-opening').value).toBe('40');
 expect(host.querySelector('aside').textContent).toContain('$120.00');
});
test('only authorized reviewers may confirm and post an outstanding variance once',async()=>{
 totals.closed={id:'close1',day:'2026-01-01',opening:'0',counted:'70',expected:'80',variance:'-10',currency:'USD'};
 totals.canApproveVariance=true;
 await render();
 await act(async()=>host.querySelector('#variance-review').click());
 expect(host.querySelector('#variance-post').disabled).toBe(true);
 fill('variance-approval-reason','Verified shortage');
 expect(writes()).toHaveLength(0);
 await act(async()=>{const button=host.querySelector('#variance-post');button.click();button.click();});
 expect(writes()).toEqual([['/businesses/b/workflows/cash/close1/variance',{method:'POST',body:{variance:'-10',currency:'USD',reason:'Verified shortage',confirm:true}}]]);
});
test('unresolved cash is visible to closers without approval privileges',async()=>{
 totals.closed={opening:'0',counted:'70',expected:'80',variance:'-10',currency:'USD'};
 totals.canApproveVariance=false;
 await render('ar');
 expect(host.textContent).toContain(cashClosingCopy.ar.ownerOnly);
 expect(host.querySelector('#variance-review')).toBeNull();
});
