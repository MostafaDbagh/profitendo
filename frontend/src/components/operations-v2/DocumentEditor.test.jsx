import {DraftScope,DraftNotifications} from "../../lib/localDraft";
import {feedbackCopy} from '../business-v2/feedbackCopy';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import DocumentEditor from './DocumentEditor';
import {LanguageProvider} from '../../context/LanguageContext';
import {operationsCopy} from './copy';
import {businessCopy} from '../business-v2/copy';
jest.mock('@/lib/quantity',()=>jest.requireActual('../../lib/quantity'),{virtual:true});
jest.mock('@/lib/utils',()=>jest.requireActual('../../lib/utils'),{virtual:true});
jest.mock('@/components/CopyableCode',()=>({__esModule:true,default:({children})=><span>{children}</span>}),{virtual:true});
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
// The public landing route forces Arabic. Use the app route for both languages.
const previousPath = window.location.href;
beforeAll(()=>window.history.replaceState(null,'','/business-v2'));
afterAll(()=>window.history.replaceState(null,'',previousPath));

global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,api,done;
const product={id:'product',productId:'product',name:'Milk',sku:'MILK',unit:'PIECE',baseQuantity:'1',quantity:'1',unitCost:'3',purchasePrice:'3'};
const doc={id:'receipt',revision:0,locationId:'shop',locationName:'Shop',supplierId:'supplier',supplierName:'Supplier',documentDate:'2026-11-23',lines:[product]};
beforeEach(()=>{Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test-uuid'}});host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async()=>doc);done=jest.fn();});
afterEach(()=>{act(()=>root.unmount());host.remove();jest.restoreAllMocks();});
async function render(lang='en',permissions={},editorProps={}){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><DocumentEditor context={{business:{id:'business',baseCurrency:'USD'},permissions:{'catalogue.cost':true,'receiving.confirm':true,...permissions}}} api={api} c={key=>operationsCopy[lang][key]||key} lang={lang} kind="RECEIPT" document={doc} close={()=>{}} done={done} {...editorProps}/></LanguageProvider>));}
function fill(input,value){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}
const button=label=>[...host.querySelectorAll('button')].find(el=>el.textContent===label);
test.each(['ar','en'])('the add-purchase toolbar can close without submitting and locks navigation during a scan (%s)',async lang=>{
 const close=jest.fn();let finishScan;
 api.mockImplementation(path=>path.includes('/products/barcode?')
  ? new Promise(resolve=>{finishScan=()=>resolve({product});})
  : Promise.resolve({items:[],page:1,pageSize:25,total:0}));
 await render(lang,{}, {document:null,embedded:true,close,c:key=>operationsCopy[lang][key]||businessCopy[lang][key]||key});
 const closeButton=button(businessCopy[lang].close),toolbar=closeButton.closest('header');
 expect(closeButton.type).toBe('button');
 expect(toolbar.contains(button(lang==='ar'?'استيراد Excel / CSV':'Import Excel / CSV'))).toBe(true);
 const template=button(businessCopy[lang].downloadImportTemplate);
 expect(toolbar.contains(template)).toBe(true);
 expect(toolbar.querySelector('a')).toBeNull();
 const scanner=host.querySelector('#receipt-scan');
 act(()=>fill(scanner,'MILK'));
 await act(async()=>scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(closeButton.disabled).toBe(true);
 expect(template.disabled).toBe(true);
 act(()=>closeButton.click());expect(close).not.toHaveBeenCalled();
 await act(async()=>finishScan());
 expect(closeButton.disabled).toBe(false);
 act(()=>closeButton.click());expect(close).toHaveBeenCalledTimes(1);
 expect(api.mock.calls.some(([,options])=>options?.method)).toBe(false);
 expect(done).not.toHaveBeenCalled();
});
for(const lang of ['en','ar'])test(`review saves a draft without barcode input or stock transition (${lang})`,async()=>{
 await render(lang);const scanner=host.querySelector('#receipt-scan'),saveForm=button(operationsCopy[lang].reviewReceipt).closest('form');
 const documentDate=host.querySelector('#document-date');
 expect(scanner.closest('details')).toBeNull();expect(scanner.form).not.toBe(saveForm);
 expect(documentDate.form).toBe(saveForm);
 expect(documentDate.dir).toBe(lang==='ar'?'rtl':'ltr');
 act(()=>fill(documentDate,''));
 if(lang==='ar'){
  expect(documentDate.nextElementSibling.textContent).toBe('DD/MM/YYYY');
  expect(documentDate.nextElementSibling.classList.contains('justify-end')).toBe(true);
 }
 expect(saveForm.checkValidity()).toBe(false);
 act(()=>fill(documentDate,'2026-11-22'));
 if(lang==='ar')expect(documentDate.nextElementSibling.textContent).toBe('22/11/2026');
 expect(saveForm.checkValidity()).toBe(true);
 await act(async()=>saveForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledTimes(1);expect(api.mock.calls[0][0]).toBe('/businesses/business/operations/purchases/receipt');
 expect(api.mock.calls[0][1]).toMatchObject({method:'PATCH',body:{revision:0,documentDate:'2026-11-22',lines:[{productId:'product',quantity:'1',unitCost:'3'}]}});
 expect(done).toHaveBeenCalledWith(doc);
});
test('quantity can be cleared and replaced; Enter moves to cost without opening scanner',async()=>{
 await render();const quantity=host.querySelector('#line-quantity-0');
 act(()=>{quantity.focus();fill(quantity,'');});expect(quantity.value).toBe('');expect(quantity.validity.valueMissing).toBe(true);
 act(()=>{fill(quantity,'12');quantity.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));});
 expect(quantity.value).toBe('12');expect(document.activeElement.id).toBe('line-cost-0');expect(host.querySelector('#receipt-scan').closest('details')).toBeNull();
});
test.each(['en','ar'])('edits a prefilled receipt cost without padding or losing precision (%s)',async lang=>{
 const padded={...doc,lines:[{...product,unitCost:'11.0000'}]};
 await render(lang,{}, {document:padded});
 const cost=host.querySelector('#line-cost-0');
 expect(cost.value).toBe('11');
 act(()=>cost.focus());
 expect([cost.selectionStart,cost.selectionEnd]).toEqual([0,2]);
 act(()=>{fill(cost,'');cost.blur();});
 expect(cost.value).toBe('');
 expect(cost.validity.valueMissing).toBe(true);
 act(()=>{cost.focus();fill(cost,'0');cost.blur();});
 expect(cost.value).toBe('0');
 expect(cost.validity.valid).toBe(true);
 act(()=>{cost.focus();fill(cost,'8.');});
 expect(cost.value).toBe('8.');
 act(()=>fill(cost,'8.7500'));
 expect(cost.value).toBe('8.7500');
 act(()=>cost.blur());
 expect(cost.value).toBe('8.75');
 act(()=>{cost.focus();fill(cost,'99999999999999.9999');cost.blur();});
 expect(cost.value).toBe('99999999999999.9999');
 expect(host.textContent).toContain('100,000,000,000,000.00 USD');
 await act(async()=>cost.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls.at(-1)[1].body.lines[0].unitCost).toBe('99999999999999.9999');
});
test('receipt quantity and cost keep the total and the submitted values in sync',async()=>{
 await render();
 const quantity=host.querySelector('#line-quantity-0');
 const cost=host.querySelector('#line-cost-0');
 act(()=>fill(quantity,'0050'));
 act(()=>cost.focus());
 act(()=>fill(cost,'00.0500'));
 expect(quantity.value).toBe('50');
 expect(cost.value).toBe('0.0500');
 expect(host.querySelector('.receipt-line-total').textContent).toContain('2.50 USD');
 act(()=>cost.blur());
 expect(cost.value).toBe('0.05');
 await act(async()=>cost.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls.at(-1)[1].body.lines).toEqual([expect.objectContaining({quantity:'50',unitCost:'0.05'})]);
});
test('scanner still adds products and transfers focus to their quantity',async()=>{
 api.mockResolvedValue({product});await render();const scanner=host.querySelector('#receipt-scan');
 act(()=>{fill(scanner,'MILK');});
 await act(async()=>scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls[0][0]).toBe('/businesses/business/products/barcode?value=MILK');expect(document.activeElement.id).toBe('line-quantity-0');
});
test('inline product search adds a result and focuses quantity without opening a dialog', async () => {
 jest.useFakeTimers();
 try {
  const added={...product,id:'second',name:'حليب',sku:'MILK-2'};
  api.mockResolvedValue({items:[added],page:1,pageSize:25,total:1});
  await render('ar');
  const search=host.querySelector('input[maxlength="160"]');
  act(()=>fill(search,' 0012 '));
  expect(api).not.toHaveBeenCalled();
  await act(async()=>jest.advanceTimersByTime(220));
  expect(api.mock.calls[0][0]).toBe('/businesses/business/products?state=active&page=1&search=0012');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  act(()=>host.querySelector('ul button').click());
  expect(host.textContent).toContain(added.name);
  expect(document.activeElement.id).toBe('line-quantity-0');
  expect([...host.querySelectorAll('.receipt-line h4')].map(el=>el.textContent)).toEqual([added.name,product.name]);
  expect(search.value).toBe('');
 } finally { jest.useRealTimers(); }
});
test('adding a missing product preserves the receipt and adds the created product to its items', async () => {
 const added={...product,id:'second',name:'Tea',sku:'TEA',active:true};
 api.mockImplementation(async(path,options)=>{
  if(options?.method==='POST')return added;
  if(path.includes('/barcode?'))throw Error('PRODUCT_NOT_FOUND');
  return {items:[],page:1,pageSize:25,total:0};
 });
 await render('en',{'catalogue.create':true});
 const search=host.querySelector('input[maxlength="160"]');
 act(()=>fill(search,'Tea'));
 await act(async()=>search.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(host.textContent).toContain('No matching products');
 await act(async()=>button('addProduct').click());
 const name=host.querySelector('#product-name');
 expect(name.value).toBe('Tea');
 act(()=>fill(host.querySelector('#product-purchasePrice'),'3'));
 await act(async()=>name.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls.find(([,options])=>options?.method==='POST')[1].body.name).toBe('Tea');
 expect(host.querySelector('#line-quantity-0').value).toBe('1');
 expect(host.querySelector('#line-quantity-1').value).toBe('1');
 expect(host.textContent).toContain('Tea');
});
test('selecting an inline result for a planned item preserves the source item and outstanding quantity', async () => {
 const seed={id:'order',supplierId:'supplier',supplierName:'Supplier',locationId:'shop',locationName:'Shop',lines:[],
  plannedItems:[{id:'planned',name:'Milk',quantity:'6',receivedQuantity:'2'}]};
 api.mockResolvedValueOnce({items:[product],page:1,pageSize:25,total:1}).mockResolvedValueOnce(doc);
 await render('en',{}, {document:null,seed});
 const search=host.querySelector('input[maxlength="160"]');
 act(()=>fill(search,'Milk'));
 await act(async()=>search.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 act(()=>host.querySelector('ul button').click());
 expect(document.activeElement.id).toBe('line-quantity-0');
 const form=button(operationsCopy.en.reviewReceipt).closest('form');
 await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls[1][1].body).toMatchObject({orderId:'order',lines:[{plannedItemId:'planned',productId:'product',quantity:'4'}]});
});
test('failed draft save preserves entered quantity for retry',async()=>{
 api.mockRejectedValueOnce(Error('NETWORK_ERROR')).mockResolvedValue(doc);await render();const quantity=host.querySelector('#line-quantity-0');
 act(()=>{fill(quantity,'7');});const form=button('Review receipt').closest('form');
 await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(host.querySelector('[role="alert"]').textContent).toContain(feedbackCopy.en.NETWORK_ERROR);expect(quantity.value).toBe('7');expect(done).not.toHaveBeenCalled();
 await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls[1][1].body.lines[0].quantity).toBe('7');expect(done).toHaveBeenCalledTimes(1);
});
test('a receipt requires a selected supplier on credit but allows cash without one',async()=>{
 const supplierless={...doc,supplierId:null,supplierName:''};
 await act(async()=>root.render(<LanguageProvider><DocumentEditor context={{business:{id:'business',baseCurrency:'USD'},permissions:{'catalogue.cost':true}}} api={api} c={key=>operationsCopy.en[key]||key} lang="en" kind="RECEIPT" document={supplierless} close={()=>{}} done={done}/></LanguageProvider>));
 const review=button(operationsCopy.en.reviewReceipt);
 expect(review.disabled).toBe(true);
 expect(host.textContent).toContain(operationsCopy.en.CREDIT_SUPPLIER_REQUIRED);
 await act(async()=>review.closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).not.toHaveBeenCalled();
 act(()=>host.querySelector('input[value="CASH"]').click());
 expect(review.disabled).toBe(false);expect(host.textContent).toContain('Supplier (optional)');
 await act(async()=>review.closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledTimes(1);expect(done).toHaveBeenCalled();
});
test.each(['en','ar'])('CSV recovery uses the real product form and preserves purchase rows (%s)',async lang=>{
 jest.spyOn(Element.prototype,'clientHeight','get').mockReturnValue(392);
 jest.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(49);
 let created=false;
 const added={id:'new-product',sku:'SAFI',name:'Safi milk',unit:'LITRE',purchasePrice:'100',active:true};
 api.mockImplementation(async(path,options)=>{
  if(options?.method==='POST'&&path.endsWith('/products')){created=true;return added;}
  if(path.endsWith('/products/new-product'))return {product:added};
  if(path.includes('/products/barcode?')){if(!created)throw new Error('PRODUCT_NOT_FOUND');return {product:added};}
  return {items:[],page:1,pageSize:25,total:0};
 });
 await render(lang,{'catalogue.create':true});
 const input=host.querySelector('input[type=file]');
 Object.defineProperty(input,'files',{value:[{size:100,text:async()=> 'sku,name,unit,quantity,unit_cost\nsafi,Safi milk,LITRE,3,100'}]});
 await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
 await act(async()=>button(lang==='ar'?'معاينة الأصناف':'Preview items').click());
 const createLabel=lang==='ar'?'إضافة المنتج':'Add product';
 await act(async()=>button(createLabel).click());
 expect(host.querySelector('#product-name').value).toBe('Safi milk');
 expect(host.querySelector('#product-sku').value).toBe('safi');
 expect(host.querySelector('#product-unit').value).toBe('LITRE');
 expect(host.querySelector('#product-purchasePrice').value).toBe('100');
 await act(async()=>host.querySelector('#product-name').form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(host.querySelector('#line-quantity-0').value).toBe('1');
 await act(async()=>button(lang==='ar'?'تأكيد الاستيراد':'Confirm import').click());
 expect(host.querySelector("#line-quantity-0").value).toBe("3");
 expect(host.querySelector("#line-quantity-1").value).toBe("1");
 const writes=api.mock.calls.filter(([,options])=>options?.method);
 expect(writes).toHaveLength(1);expect(writes[0][0]).toBe('/businesses/business/products');
 expect(writes[0][1].body).toMatchObject({name:'Safi milk',sku:'safi',unit:'LITRE',purchasePrice:'100'});
});

test.each(['ar','en'])('purchase scanner puts the selected item first without resetting earlier edits (%s)',async lang=>{
 const tea={...product,id:'tea',sku:'TEA',name:'Tea'};
 api.mockImplementation(async path=>path.includes('/products/barcode?')
  ? {product:path.endsWith('TEA')?tea:product}
  : {items:[],page:1,pageSize:25,total:0});
 await render(lang,{},{document:null});
 const scanner=host.querySelector('#receipt-scan');
 expect(host.querySelector('header h2').textContent).toBe(lang==='ar'?'إضافة أصناف شراء':'Add purchase items');
 expect(scanner.closest('section').querySelector('h3')).toBeNull();
 expect(scanner.labels[0].textContent).toBe(lang==='ar'?'إضافة صنف':'Add item');
 const scan=async sku=>{
  act(()=>fill(scanner,sku));
  await act(async()=>scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(document.activeElement.id).toBe('line-quantity-0');
 };
 await scan('MILK');
 act(()=>fill(host.querySelector('#line-quantity-0'),'7'));
 act(()=>fill(host.querySelector('#line-cost-0'),'4.25'));
 await scan('TEA');
 const names=()=>[...host.querySelectorAll('.receipt-line h4')].map(el=>el.textContent);
 expect(names()).toEqual(['Tea','Milk']);
 await scan('MILK');
 expect(names()).toEqual(['Milk','Tea']);
 expect(host.querySelector('#line-quantity-0').value).toBe('7');
 expect(host.querySelector('#line-cost-0').value).toBe('4.25');
 expect(host.querySelector('[data-testid="product-entry-help"]')).toBeNull();
 expect(host.textContent).not.toContain(operationsCopy[lang].lineAdded);
 expect(host.textContent).not.toContain(operationsCopy[lang].quantitiesBase);
});

test.each([false,true])('only the purchase draft has a popup when a previous import exists (has file: %s)',async hasFile=>{
 const context={business:{id:'business',baseCurrency:'USD'},membershipId:'member',permissions:{'catalogue.cost':true},lang:'ar'};
 const seed=(name,values)=>{
  const key='profitendo:entry:v1:'+JSON.stringify(['business','member',context.permissions,name]);
  localStorage.setItem(key,JSON.stringify({version:1,values}));
  return key;
 };
 const purchase=seed('purchase:RECEIPT:new:0',{clientKey:'p',location:null,supplier:null,date:'2026-11-30',reference:'INV-42',notes:'',lines:[],scan:''});
 const sheets=hasFile?[{name:'CSV',grid:[['sku','quantity'],['MILK','2']]}]:[];
 const review=seed('receipt-import-review',{sheets,sheet:0,mapping:hasFile?['sku','quantity']:[],rows:[],mode:'skip',hasHeaders:true,importKey:'i'});
 api.mockResolvedValue({items:[],total:0});
 try{
  await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={context}><DraftNotifications>
   <DocumentEditor {...{context,api,done}} lang="ar" embedded kind="RECEIPT" close={()=>{}} c={key=>businessCopy.ar[key]||key}/>
  </DraftNotifications></DraftScope.Provider></LanguageProvider>));
  expect(host.querySelectorAll('[data-testid="local-draft-notice"]')).toHaveLength(1);
  expect(host.textContent.includes('تمت استعادة مسودة الاستيراد')).toBe(hasFile);
  expect([...host.querySelectorAll('input')].some(input=>input.value==='INV-42')).toBe(true);
 }finally{
  localStorage.removeItem(purchase);
  localStorage.removeItem(review);
 }
});

test.each(['ar','en'])('saves cash terms when editing a credit receipt (%s)',async lang=>{
 await render(lang,{}, {document:{...doc,paymentTerms:'CREDIT'}});
 expect(host.querySelector('input[value="CREDIT"]').checked).toBe(true);
 await act(async()=>host.querySelector('input[value="CASH"]').click());
 expect(host.textContent).toContain(operationsCopy[lang].purchaseCashHint);
 await act(async()=>host.querySelector('#document-date').form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledWith(expect.stringContaining('/purchases/receipt'),expect.objectContaining({method:'PATCH',body:expect.objectContaining({paymentTerms:'CASH'})}));
});

test.each(['ar','en'])('switching back to credit saves CREDIT without a payment (%s)',async lang=>{
 await render(lang,{}, {document:{...doc,paymentTerms:'CASH'}});
 const credit=host.querySelector('input[value="CREDIT"]');
 expect(credit.closest('label').textContent).toBe(operationsCopy[lang].purchaseCredit);
 await act(async()=>credit.click());
 expect(credit.checked).toBe(true);
 expect(host.textContent).not.toContain(operationsCopy[lang].purchaseCashHint);
 await act(async()=>host.querySelector('#document-date').form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const writes=api.mock.calls.filter(([,options])=>options?.method);
 expect(writes).toEqual([[expect.stringContaining('/purchases/receipt'),expect.objectContaining({method:'PATCH',body:expect.objectContaining({paymentTerms:'CREDIT'})})]]);
});

test.each(['ar','en'])('previews the net unit cost and saves the discount separately from the quote (%s)',async lang=>{
 const line={...product,unit:'GRAM',baseQuantity:'250',unitCost:'0.0480',originalUnitCost:'0.0600'};
 await render(lang,{}, {document:{...doc,lines:[line],discount:'3.0000'}});
 const discount=host.querySelector('#receipt-discount');
 expect(discount.value).toBe('3');
 expect(host.querySelector('#line-cost-0').value).toBe('0.06');
 expect(host.textContent).toContain('0.048 USD');
 expect(host.textContent).toContain('12.00 USD');
 for(const value of ['15.01','-2','1.001']){
  act(()=>fill(discount,value));
  expect(host.querySelector('#discount-error')).not.toBeNull();
  expect(discount.form.querySelector('[type=submit]').disabled).toBe(true);
 }
 act(()=>fill(discount,'1.50'));
 expect(host.textContent).toContain('13.50 USD');
 await act(async()=>discount.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls.at(-1)[1].body).toMatchObject({discount:'1.50',lines:[{unitCost:'0.06',quantity:'250'}]});
});
test('hides invoice discount without cost access',async()=>{
 await render('ar',{'catalogue.cost':false});
 expect(host.querySelector('#receipt-discount')).toBeNull();
 expect(host.querySelector('#receipt-discount-percent')).toBeNull();
});

test.each(['ar','en'])('keeps the last edited discount fixed and submits only the amount (%s)',async lang=>{
 await render(lang);
 const amount=host.querySelector('#receipt-discount'),percent=host.querySelector('#receipt-discount-percent');
 const quantity=host.querySelector('#line-quantity-0');
 act(()=>fill(amount,'1'));
 expect(percent.value).toBe('33.3333');
 act(()=>fill(quantity,'2'));
 expect(amount.value).toBe('1');
 expect(percent.value).toBe('16.6667');
 act(()=>fill(percent,''));
 expect(amount.value).toBe('');
 act(()=>fill(percent,'101'));
 expect(host.querySelector('#discount-error')).not.toBeNull();
 expect(amount.form.querySelector('[type=submit]').disabled).toBe(true);
 act(()=>fill(percent,'12.5'));
 expect(amount.value).toBe('0.75');
 act(()=>fill(quantity,'4'));
 expect(amount.value).toBe('1.5');
 await act(async()=>amount.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const body=api.mock.calls.at(-1)[1].body;
 expect(body.discount).toBe('1.5');
 expect(body).not.toHaveProperty('discountPercent');
});
