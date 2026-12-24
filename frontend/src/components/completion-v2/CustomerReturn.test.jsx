import {DraftScope} from '../../lib/localDraft';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import CustomerReturn,{ReturnItems,returnCopy} from './CustomerReturn';
import AdjustmentDetail from './AdjustmentDetail';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('@/lib/quantity',()=>({formatQuantity:v=>v}),{virtual:true});
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,done;
const source={id:'sale',locationId:'shop',reference:'SALE-1',lines:[{id:'line',productId:'p',name:'Bottle',unit:'PIECE',remaining:'2.0000'},{id:'used',productId:'p2',name:'Already returned',unit:'PIECE',remaining:'0.0000'}]};
const invoiceForSource=src=>({id:src.id,reference:src.reference,status:'COMPLETED',locationName:'Main shop',customerName:'Mona',currency:'USD',currencyDigits:2,subtotal:'12',total:'12',payment:{method:'CASH',received:'15',change:'3'},lines:src.lines.map(l=>({...l,quantity:'2',total:'6'}))});
beforeEach(()=>{localStorage.clear();Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test'}});localStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>({}));done=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(element,lang='en'){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={{business:{id:"b"},membershipId:"owner",permissions:{"returns.create":true}}}>{element}</DraftScope.Provider></LanguageProvider>));}
const c=returnCopy(k=>k,'en');
function fill(id,value){act(()=>{const input=host.querySelector('#'+id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));});}
async function submit(){await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));}
for(const lang of ['en','ar'])test(`selected return quantities start blank, retain exhausted invoice items without selection controls (${lang})`,async()=>{await render(<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,lang}} c={returnCopy(k=>k,lang)} root="/businesses/b"/>,lang);expect(host.textContent).toContain('Already returned');expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(1);act(()=>host.querySelector('input[type=checkbox]').click());expect(host.querySelector('#return-quantity-0').value).toBe('');expect(host.querySelector('#return-quantity-0').required).toBe(true);expect(api).not.toHaveBeenCalled();});
for(const quantity of ['0','-1','3','abc','0.00001'])test(`rejects invalid return quantity ${quantity}`,async()=>{await render(<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,c}} lang="en" root="/businesses/b"/>);act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0',quantity);fill('return-reason','Wrong size');await submit();expect(api).not.toHaveBeenCalled();expect(host.querySelector('[role=alert]')).not.toBeNull();});
test('partial damaged return saves only selected lines once, without approving or paying',async()=>{await render(<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,c}} lang="en" root="/businesses/b"/>);act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0','0.5');fill('return-reason','Broken bottle');act(()=>{const select=host.querySelector('select');select.value='DAMAGED';select.dispatchEvent(new Event('change',{bubbles:true}));});expect(host.textContent).toContain('not be added to sellable stock');await act(async()=>{host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});expect(api).toHaveBeenCalledTimes(1);expect(api.mock.calls[0][1].body).toEqual({kind:'CUSTOMER_RETURN',sourceId:'sale',locationId:'shop',reason:'Broken bottle',lines:[{productId:'p',sourceLineId:'line',quantity:'0.5',condition:'DAMAGED'}],clientKey:'test'});});
test('failed review preserves entered quantities and reason for retry',async()=>{api.mockRejectedValueOnce(Error('NETWORK_ERROR'));await render(<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,c}} lang="en" root="/businesses/b"/>);act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0','1');fill('return-reason','Wrong size');await submit();expect(host.querySelector('#return-quantity-0').value).toBe('1');expect(host.querySelector('#return-reason').value).toBe('Wrong size');expect(done).not.toHaveBeenCalled();await submit();expect(api.mock.calls[0][1].body.clientKey).toBe(api.mock.calls[1][1].body.clientKey);});
test('opening from original sale reads its returnable items without choosing a location',async()=>{api.mockResolvedValue(source);await render(<CustomerReturn context={{business:{id:'b'}}} {...{api,c}} lang="en" initialSale={invoiceForSource(source)} close={()=>{}}/>);expect(api.mock.calls[0][0]).toBe('/businesses/b/workflows/adjustments/source/sale?kind=CUSTOMER_RETURN');expect(host.textContent).toContain('SALE-1');expect(host.textContent).not.toContain('chooseLocation');});
test('review displays server refund, stock delta and approval restriction',async()=>{await render(<AdjustmentDetail doc={{id:'r',kind:'CUSTOMER_RETURN',status:'DRAFT',reference:'R1',total:'12.34',currency:'USD',capabilities:{confirm:false,cancel:false},lines:[{id:'l',name:'Bottle',quantity:'1',delta:'0',condition:'DAMAGED',unit:'PIECE',amount:'12.34'}]}} {...{api,c}} lang="en" close={()=>{}} done={done}/>);expect(host.textContent).toContain('12.34 USD');expect(host.textContent).toContain('deducts the refund');expect(host.textContent).toContain('Waiting for someone');expect([...host.querySelectorAll('button')].some(b=>b.textContent==='Confirm return')).toBe(false);});
test('approval uses server revision and guards duplicate confirmation clicks',async()=>{const doc={id:'r',businessId:'b',revision:4,kind:'CUSTOMER_RETURN',status:'DRAFT',reference:'R1',total:'12.34',currency:'USD',capabilities:{confirm:true,cancel:false},lines:[]};await render(<AdjustmentDetail {...{doc,api,c,done}} lang="en" close={()=>{}}/>);act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Confirm return').click());expect(api).not.toHaveBeenCalled();expect(host.querySelector('[role=dialog]').textContent).toContain('the refund is deducted');await act(async()=>{host.querySelector('[role=dialog] button').click();host.querySelector('[role=dialog] button').click();});expect(api).toHaveBeenCalledTimes(1);expect(api.mock.calls[0]).toEqual(['/businesses/b/workflows/adjustments/r/status',{method:'POST',body:{revision:4,action:'confirm',confirm:true}}]);});

test('ambiguous save draft restores entered quantities and the original retry key after remount',async()=>{
 let sequence=0;Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=>`key-${++sequence}`}});
 api.mockRejectedValueOnce(Error('SAVE_UNCONFIRMED'));
 const element=<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,c}} lang="en" root="/businesses/b"/>;
 await render(element);act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0','1');fill('return-reason','Wrong size');await submit();const original=api.mock.calls[0][1].body.clientKey;
 act(()=>root.unmount());root=createRoot(host);await render(element);
 expect(host.querySelector('#return-quantity-0').value).toBe('1');expect(host.querySelector('#return-reason').value).toBe('Wrong size');
 await submit();expect(api.mock.calls[1][1].body.clientKey).toBe(original);
});
test('concurrent return rejection refreshes availability without clearing entered work',async()=>{
 api.mockRejectedValueOnce(Error('RETURN_QUANTITY_EXCEEDED')).mockResolvedValueOnce({...source,lines:source.lines.map(l=>({...l,remaining:'1.0000'}))});
 await render(<ReturnItems invoice={invoiceForSource(source)} {...{source,api,done,c}} lang="en" root="/businesses/b"/>);act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0','2');fill('return-reason','Wrong size');await submit();
 expect(host.textContent).toContain('Available to return: 1.0000');expect(host.querySelector('#return-quantity-0').value).toBe('2');expect(host.querySelector('#return-reason').value).toBe('Wrong size');await submit();expect(api).toHaveBeenCalledTimes(2);
});

test('invoice cancellation uses all remaining quantities, including fractions, independently of the partial draft',async()=>{
 const invoice={...source,lines:[...source.lines,{...source.lines[0],id:'third',productId:'p3',remaining:'0.7500'}]};
 const form=fullReturn=><ReturnItems invoice={invoiceForSource(invoice)} key={String(fullReturn)} {...{api,c,done,fullReturn}} source={invoice} lang="en" root="/businesses/b"/>;
 await render(form(false));
 act(()=>host.querySelector('input[type=checkbox]').click());fill('return-quantity-0','0.25');fill('return-reason','Partial selection');
 await render(form(true));
 expect(host.querySelector('input[type=checkbox],input[id^="return-quantity"]')).toBeNull();
 expect(host.textContent).toContain('Already returned');
 expect(host.querySelector('#return-reason').value).toBe('Invoice cancellation');
 expect(host.querySelector('select')).toBeNull();
 await submit();
 expect(api.mock.calls[0][1].body.invoiceCancellation).toBe(true);
 expect(api.mock.calls[0][1].body.lines).toEqual([
  {productId:'p',sourceLineId:'line',quantity:'2.0000',condition:'RESTOCK'},
  {productId:'p3',sourceLineId:'third',quantity:'0.7500',condition:'RESTOCK'},
 ]);
 await render(form(false));
 expect(host.querySelector('#return-quantity-0').value).toBe('0.25');
 expect(host.querySelectorAll('input:checked')).toHaveLength(1);
});

test('a full return recomputes every remaining quantity after another return is confirmed',async()=>{
 api.mockRejectedValueOnce(Error('RETURN_QUANTITY_EXCEEDED')).mockResolvedValueOnce({...source,lines:[{...source.lines[0],remaining:'0.5000'}]});
 await render(<ReturnItems invoice={invoiceForSource(source)} fullReturn {...{source,c,api,done}} lang="en" root="/businesses/b"/>);
 await submit();await submit();
 expect(api.mock.calls[2][1].body.lines).toEqual([{productId:'p',sourceLineId:'line',quantity:'0.5000',condition:'RESTOCK'}]);
});

async function chooseInvoice(reference){
 const chooser=[...host.querySelectorAll('button')].find(b=>b.textContent==='Choose the original sale');
 await act(async()=>chooser.click());
 expect(host.querySelector('[data-testid="sale-receipt"]')).toBeNull();
 const invoiceButton=[...host.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.includes(reference));
 await act(async()=>invoiceButton.click());
}
test('the returns page waits for an invoice selection, then shows its payment and submits only selected quantities',async()=>{
 const invoice=invoiceForSource(source);
 api.mockImplementation(async(path,options)=>{
  if(path.endsWith('/sales?status=COMPLETED&page=1'))return {items:[{id:'other',reference:'SALE-2'},{id:invoice.id,reference:invoice.reference}],page:1,pageSize:25,total:2};
  if(path.endsWith('/sales/sale'))return invoice;
  if(path.includes('/adjustments/source/'))return source;
  if(options?.method==='POST')return {id:'return'};
  throw new Error('Unexpected request');
 });
 await render(<CustomerReturn embedded context={{business:{id:'b'}}} {...{api,c}} lang="en" onReview={done}/>);
 expect(host.querySelector('[data-testid="sale-receipt"]')).toBeNull();
 expect(api).not.toHaveBeenCalled();
 await chooseInvoice(invoice.reference);
 const receipt=host.querySelector('[data-testid="sale-receipt"]');
 expect(receipt.textContent).toContain('Mona');expect(receipt.textContent).toContain('SALE-1');
 expect(receipt.textContent).toContain('Already returned');expect(receipt.textContent).toContain('Fully returned');
 expect(receipt.textContent).toContain('$15.00');
 expect(receipt.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
 act(()=>receipt.querySelector('input[type=checkbox]').click());fill('return-quantity-0','1');
 expect(receipt.textContent).toContain('$12.00');
 fill('return-reason','Customer returned one');await submit();
 const writes=api.mock.calls.filter(([,options])=>options?.method==='POST');
 expect(writes).toHaveLength(1);
 expect(writes[0][0]).toBe('/businesses/b/workflows/adjustments');
 expect(writes[0][1].body.lines).toEqual([{productId:'p',sourceLineId:'line',quantity:'1',condition:'RESTOCK'}]);
 expect(done).toHaveBeenCalledWith({id:'return'});
});

test('a viewer selects the original sale before seeing its read-only receipt',async()=>{
 api.mockResolvedValueOnce({items:[{id:source.id,reference:source.reference}],page:1,pageSize:25,total:1}).mockResolvedValueOnce(invoiceForSource(source));
 await render(<CustomerReturn embedded readOnly context={{business:{id:'b'}}} {...{api,c}} lang="en"/>);
 expect(api).not.toHaveBeenCalled();
 await chooseInvoice(source.reference);
 expect(host.querySelector('[data-testid="sale-receipt"]').textContent).toContain('Main shop');
 expect(host.querySelector('input')).toBeNull();expect(api).toHaveBeenCalledTimes(2);
});

test.each([
 ['CUSTOMER_RETURN','ar','DRAFT','مراجعة إلغاء الفاتورة'],
 ['CUSTOMER_RETURN','ar','COMPLETED','تم إلغاء الفاتورة'],
 ['CUSTOMER_RETURN','en','CANCELLED','Cancellation request withdrawn'],
 ['SUPPLIER_RETURN','en','DRAFT','Review invoice cancellation'],
 ['SUPPLIER_RETURN','en','COMPLETED','Invoice cancelled'],
 ['SUPPLIER_RETURN','ar','CANCELLED','أُلغي طلب الإلغاء'],
])('distinguishes an invoice reversal from a return or withdrawal (%s %s %s)',async(kind,lang,status,title)=>{
 const doc={id:'r',kind,status,invoiceCancellation:true,reference:'R1',capabilities:{confirm:false,cancel:false},lines:[]};
 await render(<AdjustmentDetail {...{doc,api,c,lang,done}} close={()=>{}}/>,lang);
 expect(host.querySelector('h3').textContent).toBe(title);
 expect(host.textContent).not.toMatch(/Return confirmed|تم تأكيد الإرجاع/);
 if(kind==='SUPPLIER_RETURN'&&status==='DRAFT')expect(host.textContent).toContain('FIFO');
});
