import {feedbackCopy} from '../business-v2/feedbackCopy';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {PaymentForm} from './Payments';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('./PaymentReversal',()=>()=>null);
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
const shop={id:'shop',name:'Shop',kind:'SHOP'};
let host,root,api,done;
beforeEach(()=>{Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test'}});host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>({items:[shop],total:1}));done=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(lang='en'){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><PaymentForm context={{business:{id:'b',baseCurrency:'USD'},permissions:{}}} {...{api,lang,done}} c={k=>k} expensesOnly close={()=>{}}/></LanguageProvider>));}
function fill(id,value){act(()=>{const input=host.querySelector('#'+id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
for(const lang of ['en','ar'])test(`expense entry skips type choice and only hides optional cash reference (${lang})`,async()=>{await render(lang);expect(host.querySelector('#money-kind')).toBeNull();expect(host.querySelector('#money-reference').required).toBe(false);expect(host.querySelector('#money-reference').closest('details').open).toBe(false);fill('money-reference','receipt-1');act(()=>{const select=host.querySelector('#money-method');select.value='TRANSFER';select.dispatchEvent(new Event('change',{bubbles:true}));});expect(host.querySelector('#money-reference').required).toBe(false);expect(host.querySelector('#money-reference').closest('details')).toBeNull();expect(host.querySelector('#money-reference').value).toBe('receipt-1');});
test('the only store is selected automatically and its ID is used on confirmation',async()=>{
 await render();
 expect(host.querySelector('[aria-pressed="true"]').textContent).toContain(shop.name);
 expect(host.querySelector('button[type=submit]').disabled).toBe(false);
 const category=host.querySelector('#expense-category');
 act(()=>{category.value='utilities';category.dispatchEvent(new Event('change',{bubbles:true}));});
 fill('money-amount','25');fill('money-reason','Electricity bill');
 const writes=()=>api.mock.calls.filter(([,options])=>options?.method==='POST');
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(writes()).toHaveLength(0);
 const save=host.querySelector('[role="dialog"] button');
 await act(async()=>{save.click();save.click();});
 expect(writes()).toHaveLength(1);
 expect(writes()[0][1].body).toMatchObject({kind:'EXPENSE',expenseCategory:'utilities',amount:'25',locationId:shop.id,reason:'Electricity bill',confirm:true});
 expect(done).toHaveBeenCalledTimes(1);
});
test('a fresh expense requires a choice when another store is on the next page',async()=>{
 api.mockResolvedValueOnce({items:[shop],total:2}).mockResolvedValueOnce({items:[{...shop,id:'second',name:'Second shop'}],total:2});
 await render();
 expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
 const review=host.querySelector('button[type=submit]');
 expect(review.disabled).toBe(true);
 act(()=>host.querySelectorAll('[aria-pressed]')[1].click());
 expect(review.disabled).toBe(false);
 expect(host.querySelector('[aria-pressed="true"]').textContent).toContain('Second shop');
});
test('failed save retains amount and reason for another review',async()=>{
 await render();
 api.mockRejectedValueOnce(Error('NETWORK_ERROR'));
 fill('money-amount','25');fill('money-reason','Electricity bill');
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 await act(async()=>host.querySelector('[role="dialog"] button').click());
 expect(host.querySelector('#money-amount').value).toBe('25');
 expect(host.querySelector('#money-reason').value).toBe('Electricity bill');
 expect(host.querySelector('[role="alert"]').textContent).toContain(feedbackCopy.ar.NETWORK_ERROR);
 expect(done).not.toHaveBeenCalled();
});
