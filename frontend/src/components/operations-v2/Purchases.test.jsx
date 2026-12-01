import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import Purchases from './Purchases';
import {operationsCopy} from './copy';
import {useResource} from '../business-v2/useBusinessApi';
jest.mock('../business-v2/useBusinessApi',()=>({useResource:jest.fn()}));
jest.mock('./SupplierForm',()=>()=>null);
jest.mock('./RecordPicker',()=>()=>null);
jest.mock('./DocumentEditor',()=>({close})=> <div>Receipt editor<button onClick={close}>إغلاق</button></div>);
jest.mock('./PlannedOrderEditor',()=>()=> <div>Order editor</div>);
jest.mock('./DocumentDetail',()=>()=>null);
jest.mock('../ui/tooltip',()=>{const Wrapper=({children})=><>{children}</>;return {Tooltip:Wrapper,TooltipProvider:Wrapper,TooltipTrigger:Wrapper,TooltipContent:Wrapper};});
jest.mock('../business-v2/UI',()=>({Feedback:()=>null,Pager:()=>null,buttonClass:'',primaryClass:'',Select:({label,children,...props})=><label>{label}<select {...props}>{children}</select></label>,Table:({primaryFilters,filters,children})=><>{primaryFilters}{filters}<table><tbody>{children}</tbody></table></>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root;
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host);useResource.mockReturnValue({data:{items:[{id:'r',kind:'RECEIPT',reference:'RCV-1'},{id:'o',kind:'ORDER',reference:'PO-1'}]},reload:()=>{}});});
afterEach(()=>{act(()=>root.unmount());host.remove();jest.clearAllMocks();});
test('operation filter defaults to all, uses requested Arabic labels and resets incompatible status',()=>{
 act(()=>root.render(<Purchases context={{business:{id:'b'},permissions:{'receiving.create':true,'purchasing.manage':true}}} api={()=>{}} c={k=>operationsCopy.ar[k]||({all:'الكل'}[k])||k} lang="ar"/>));
 const kind=host.querySelector('#document-kind');expect(kind.value).toBe('ALL');expect([...kind.options].map(o=>o.textContent)).toEqual(['الكل','طلبات الشراء','استلام بضاعة']);expect(kind.parentNode.textContent).toContain('نوع العملية');
 expect(useResource.mock.calls.at(-1)[1]).toBe('/businesses/b/operations/purchases?kind=ALL&page=1');
 expect(host.textContent).not.toContain('إنشاء طلب شراء');expect(host.textContent).not.toContain('تسجيل البضاعة المستلمة');
 const status=host.querySelector('#document-state');act(()=>{status.value='COMPLETED';status.dispatchEvent(new Event('change',{bubbles:true}));});
 act(()=>{kind.value='ORDER';kind.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(host.querySelector('#document-state').value).toBe('');expect(useResource.mock.calls.at(-1)[1]).toBe('/businesses/b/operations/purchases?kind=ORDER&page=1');
});

function renderPurchases(props={}){
 act(()=>root.render(<Purchases context={{business:{id:'b'},permissions:{'receiving.create':true,'purchasing.manage':true}}} api={()=>{}} c={k=>operationsCopy.ar[k]||k} lang="ar" {...props}/>));
}
const button=label=>[...host.querySelectorAll('button')].find(el=>el.textContent===label);

test('supplier orders keep the purchase workflow switcher',()=>{
 renderPurchases();
 act(()=>button('طلب من المورد').click());
 expect(host.textContent).toContain('Order editor');
 expect(host.querySelector('h2').textContent).toBe(operationsCopy.ar.purchases);
 expect(host.querySelectorAll('button[aria-pressed]')).toHaveLength(2);
 expect(button('طلب من المورد').getAttribute('aria-pressed')).toBe('true');
 expect(host.querySelector('#document-kind')).toBeNull();
});

test('adding a purchase hides the list header and closing returns to the filtered list',()=>{
 renderPurchases();
 const kind=host.querySelector('#document-kind');
 act(()=>{kind.value='ORDER';kind.dispatchEvent(new Event('change',{bubbles:true}));});
 act(()=>button('استلام مخزون').click());
 expect(host.textContent).toContain('Receipt editor');
 expect(host.textContent).not.toContain(operationsCopy.ar.purchases);
 expect(button('طلب من المورد')).toBeUndefined();
 expect(button('استلام مخزون')).toBeUndefined();
 act(()=>button('إغلاق').click());
 expect(host.querySelector('#document-kind').value).toBe('ORDER');
 expect(button('طلب من المورد')).toBeDefined();
 expect(button('استلام مخزون')).toBeDefined();
});

test('closing a direct new-purchase entry navigates to the purchases route',()=>{
 const onSection=jest.fn();
 renderPurchases({initialAction:'new',onSection});
 expect(button('استلام مخزون')).toBeUndefined();
 act(()=>button('إغلاق').click());
 expect(onSection).toHaveBeenCalledWith('purchases');
 expect(host.querySelector('#document-kind')).not.toBeNull();
});
