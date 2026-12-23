import {feedbackCopy} from '../business-v2/feedbackCopy';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import DocumentDetail from './DocumentDetail';
import {downloadCsv} from '../completion-v2/Shared';
import {operationsCopy} from './copy';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('@/lib/quantity',()=>({formatQuantity:v=>String(Number(v))}),{virtual:true});
jest.mock('@/components/CopyableCode',()=>({__esModule:true,default:({children})=><span>{children}</span>}),{virtual:true});
jest.mock('../completion-v2/Shared',()=>({downloadCsv:jest.fn()}));
jest.mock('../ui/tooltip',()=>({}));
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root,doc,api;
const permissions={'receiving.create':true,'receiving.confirm':true,'catalogue.cost':true,'receiving.delete':true};
beforeEach(()=>{
 downloadCsv.mockClear();
 host=document.createElement('div');document.body.append(host);root=createRoot(host);
 doc={id:'receipt',kind:'RECEIPT',status:'DRAFT',revision:0,reference:'REC-1',supplierId:'s',supplierName:'Supplier',locationName:'Shop',documentDate:'2026-11-23',actorName:'Mostafa',currency:'USD',totalValue:'6',lines:[{id:'line',name:'Milk',sku:'MILK',unit:'PIECE',quantity:'2',baseQuantity:'2',unitCost:'3',lineTotal:'6',barcodes:[]}]};
 api=jest.fn(async(path,options={})=>{if(options.method){doc={...doc,revision:1,status:options.body.action==='submit'?'PENDING':'COMPLETED'};}return doc;});
});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(overrides={},lang='en',dateFormat='dmy',role='OPERATIONS_MANAGER'){
 localStorage.setItem('profitlens_lang',lang);
 await act(async()=>root.render(<LanguageProvider><DocumentDetail id="receipt" api={api} context={{role,business:{id:'business',timezone:'UTC',dateFormat},permissions:{...permissions,...overrides}}} c={key=>operationsCopy[lang][key]||key} lang={lang} close={()=>{}} edit={()=>{}} receive={()=>{}}/></LanguageProvider>));
}
const button=(label,within=host)=>[...within.querySelectorAll('button')].find(el=>el.textContent===label);
const writes=()=>api.mock.calls.filter(([,options])=>options?.method);
test.each([['dmy','23/11/2026'],['mdy','11/23/2026'],['ymd','2026-11-23']])('formats the calendar day as %s while keeping its ISO value in CSV',async(format,expected)=>{
 await render({},'en',format);
 const day=host.querySelector('time');
 expect(day.textContent).toBe(expected);
 expect(day.dateTime).toBe(doc.documentDate);
 expect(day.dir).toBe('ltr');
 await render({},'ar',format);
 expect(host.querySelector('time').textContent).toBe('23/11/2026');
 button(operationsCopy.ar.exportDocumentCsv).click();
 expect(downloadCsv.mock.calls[0][0].csv).toContain('"2026-11-23"');
});
test.each(['en','ar'])('exports the open receipt with its reference, escaped line data and authorized totals (%s)',async lang=>{
 doc={...doc,status:'COMPLETED',paymentTerms:'CREDIT',notes:'=note',lines:[{...doc.lines[0],name:'Milk, "fresh"',barcodes:['001234','005678']}]};
 await render({},lang);
 button(operationsCopy[lang].exportDocumentCsv).click();
 const [{filename,csv}]=downloadCsv.mock.calls[0];
 expect(filename).toBe('REC-1.csv');
 expect(csv).toContain('"REC-1"');
 expect(csv).toContain(operationsCopy[lang].COMPLETED);
 expect(csv).toContain(operationsCopy[lang].purchaseCredit);
 expect(host.textContent).toContain(operationsCopy[lang].purchaseCredit);
 expect(csv).toContain('"Milk, ""fresh""","MILK","001234 / 005678"');
 expect(csv).toContain("'=note");
 expect(csv).toContain('"USD"');
 expect(csv).toContain('"6.00"');
 expect(writes()).toHaveLength(0);
});
test('rounds amounts on the invoice while exporting exact costs and totals', async () => {
 doc = {...doc, status:'COMPLETED', totalValue:'5892.59830000',
  lines:[{...doc.lines[0], unitCost:'5892.5983', lineTotal:'5892.59830000'}]};
 await render();
 expect(host.textContent).toContain('5,892.60 USD');
 const cells = host.querySelectorAll('tbody td');
 expect([...cells].slice(-2).map(cell => cell.textContent)).toEqual(['5,892.60', '5,892.60']);
 button(operationsCopy.en.exportDocumentCsv).click();
 const {csv} = downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"5892.5983","5892.5983"');
 expect(csv).not.toContain('5,892.60');
});
test.each(['en','ar'])('displays the amount payable and exports both exact and invoice totals (%s)', async lang=>{
 doc={...doc,status:'COMPLETED',totalValue:'2.01000000',invoiceTotal:'2.0200',
  lines:['first','second'].map(id=>({...doc.lines[0],id,quantity:'1',baseQuantity:'1',unitCost:'1.005',lineTotal:'1.00500000'}))};
 await render({},lang);
 expect(host.textContent).toContain('2.02 USD');
 expect(host.textContent).not.toContain('2.01 USD');
 button(operationsCopy[lang].exportDocumentCsv).click();
 const {csv}=downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"2.01"');
 expect(csv).toContain('"'+operationsCopy[lang].invoiceTotal+'","2.02"');
});
test('exports a cancelled receipt without cost columns, amounts or currency for restricted staff',async()=>{
 doc={...doc,status:'CANCELLED',totalValue:'987.65430000',invoiceTotal:'987.6500'};
 await render({'catalogue.cost':false});
 expect(host.textContent).not.toMatch(/987\.65|USD/);
 button(operationsCopy.en.exportDocumentCsv).click();
 const {csv}=downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"Cancelled"');
 expect(csv).toContain('"Milk"');
 expect(csv).not.toMatch(/Cost per base unit|Total value|987\.6543|USD/);
});
test.each(['ar', 'en'])('abbreviates only automatic SKUs in the purchase document CSV (%s)', async lang => {
 const generated = 'PRD-1AEF88E5-AD08-4F69-AB01-0123456789AB';
 const manual = 'PRD-00123456-SUPPLIER-2026';
 const line = doc.lines[0];
 doc.lines = [
  {...line, name: 'Bracelet', sku: generated, barcodes: ['001234']},
  {...line, id: 'second', name: 'Ring', sku: manual},
  {...line, id: 'third', name: 'Chain', sku: '000123'},
  {...line, id: 'fourth', name: 'Charm', sku: null},
 ];
 await render({}, lang);
 button(operationsCopy[lang].exportDocumentCsv).click();
 const {csv} = downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"Bracelet","PRD-1AEF88E5…","001234"');
 expect(csv).not.toContain(generated);
 expect(csv).toContain(`"Ring","${manual}"`);
 expect(csv).toContain('"Chain","000123"');
 expect(csv).toContain('"Charm",""');
});
test('exports the planned quantities of an unpriced order',async()=>{
 doc={...doc,kind:'ORDER',locationId:null,reference:'PO-2',plannedItems:[{id:'p',name:'Paper',quantity:'12.5000',receivedQuantity:'1.0000'}],lines:[],totalValue:undefined};
 await render();
 button(operationsCopy.en.exportDocumentCsv).click();
 const {filename,csv}=downloadCsv.mock.calls[0][0];
 expect(filename).toBe('PO-2.csv');
 expect(csv).toContain('"Paper","12.5","1"');
 expect(csv).not.toMatch(/Cost per base unit|Total value|USD/);
});
for(const lang of ['en','ar'])test(`authorized receiving requires explicit review confirmation (${lang})`,async()=>{
 const c=operationsCopy[lang];await render({},lang);
 const review=lang==='ar'?'المورد والمتجر والكميات':'supplier, store and quantities';
 expect(host.textContent).toContain(review);
 expect(host.textContent).not.toContain(doc.reference);
 expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
 expect(host.querySelector('input[type="search"]')).toBeNull();
 await act(async()=>button(c.receiveNow).click());
 expect(writes()).toHaveLength(0);
 const dialog=host.querySelector('[role="dialog"]');expect(dialog.textContent).toContain('Supplier');expect(dialog.textContent).toContain('Shop');expect(dialog.textContent).toContain('Milk: 2');
 expect(dialog.textContent).toContain(lang==='ar'?'إلى هذا المتجر':'to this store');
 expect(dialog.textContent).toContain(review);
 await act(async()=>button(c.receiveNow,dialog).click());
 expect(writes()).toHaveLength(1);expect(writes()[0][1].body).toEqual({revision:0,action:'receive',confirm:true});
 expect(host.textContent).toContain(c.receiptCompletedHint);expect(button(c.receiveNow)).toBeUndefined();
});
test('preparers send for approval without posting and cannot see cost data',async()=>{
 await render({'receiving.confirm':false,'catalogue.cost':false});
 expect(button('Confirm & add stock')).toBeUndefined();
 expect(host.textContent).not.toContain('Cost per base unit');
 await act(async()=>button('Send for approval').click());
 expect(writes()[0][1].body.action).toBe('submit');
 expect(host.textContent).toContain(operationsCopy.en.receiptPendingHint);
 expect(button('Confirm & add stock')).toBeUndefined();expect(button('Send for approval')).toBeUndefined();
});
test('approvers without preparation permission can approve pending receipts only',async()=>{
 await render({'receiving.create':false});expect(button('Confirm & add stock')).toBeUndefined();expect(button('Edit draft')).toBeUndefined();
 doc={...doc,status:'PENDING'};await act(async()=>root.unmount());root=createRoot(host);await render({'receiving.create':false});
 await act(async()=>button('Confirm & add stock').click());
 await act(async()=>button('Confirm & add stock',host.querySelector('[role="dialog"]')).click());
 expect(writes()[0][1].body.action).toBe('confirm');
});
test('failed confirmation keeps review visible and retry uses the same receipt revision',async()=>{
 const original=api;let failed=false;
 api=jest.fn(async(path,options)=>{if(options?.method&&!failed){failed=true;throw Error('NETWORK_ERROR');}return original(path,options);});
 await render();await act(async()=>button('Confirm & add stock').click());
 await act(async()=>button('Confirm & add stock',host.querySelector('[role="dialog"]')).click());
 expect(host.querySelector('[role="alert"]').textContent).toContain(feedbackCopy.ar.NETWORK_ERROR);expect(doc.status).toBe('DRAFT');
 await act(async()=>button('Confirm & add stock',host.querySelector('[role="dialog"]')).click());
 expect(writes()).toHaveLength(2);expect(writes()[0][1].body).toEqual(writes()[1][1].body);
 expect(host.textContent).toContain(operationsCopy.en.receiptCompletedHint);
});
test('blocks repeated confirmations while a request is pending',async()=>{
 const original=api;let release;
 api=jest.fn((path,options)=>options?.method?new Promise(resolve=>{release=()=>resolve(original(path,options));}):original(path,options));
 await render();await act(async()=>button('Confirm & add stock').click());
 const confirm=button('Confirm & add stock',host.querySelector('[role="dialog"]'));
 await act(async()=>{confirm.click();confirm.click();});
 expect(writes()).toHaveLength(1);expect(confirm.disabled).toBe(true);
 await act(async()=>release());expect(host.textContent).toContain(operationsCopy.en.receiptCompletedHint);
});

test.each(['ar','en'])('shows discounted unit cost with full precision and exports the invoice discount (%s)',async lang=>{
 doc={...doc,discount:'3.0000',invoiceTotal:'12.0000',totalValue:'12.00000000',
  lines:[{...doc.lines[0],baseQuantity:'250',unitCost:'0.0480',originalUnitCost:'0.0600',lineTotal:'12.00000000'}]};
 await render({},lang);
 expect(host.textContent).toContain('0.048');
 expect(host.textContent).toContain('12.00 USD');
 expect(host.textContent).toContain(operationsCopy[lang].receiptDiscount);
 button(operationsCopy[lang].exportDocumentCsv).click();
 expect(downloadCsv.mock.calls[0][0].csv).toContain('"'+operationsCopy[lang].receiptDiscount+'","3.00"');
});

test('discounted CSV reconciles zero-share lines to the currency-rounded payable',async()=>{
 doc={...doc,discount:'0.0100',invoiceTotal:'0.0200',totalValue:'0.02000000',
  lines:[0,1,2].map(i=>({...doc.lines[0],id:String(i),quantity:'1',baseQuantity:'1',originalUnitCost:'0.0050',
   unitCost:i?'0.0050':'0.0000',lineTotal:i?'0.01000000':'0.00000000'}))};
 await render();
 button(operationsCopy.en.exportDocumentCsv).click();
 const {csv}=downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"Before discount","0.03"');
 expect(csv).toContain('"Invoice discount","0.01"');
 expect(csv).toContain('"Net total","0.02"');
 expect(csv).toContain('"0.0050","0.01","0.01","0.0000","0.00"');
 expect(csv.match(/"0.0050","0.01","0.00","0.0050","0.01"/g)).toHaveLength(2);
});

test.each(['ar','en'])('shows an additional discount only on the invoice total and keeps line costs in CSV (%s)',async lang=>{
 const c=operationsCopy[lang];
 doc={...doc,status:'COMPLETED',discount:'90.0000',invoiceDiscount:'90.0000',invoiceTotal:'804.0000',totalValue:'804.00000000',
  lines:[{...doc.lines[0],quantity:'6',baseQuantity:'6',unitCost:'149.0000',lineTotal:'894.00000000'}]};
 await render({},lang);
 expect(host.querySelector('thead').textContent).toContain(c.unitCost);
 expect(host.textContent).not.toContain(c.netUnitCost);
 expect([...host.querySelectorAll('tbody td')].slice(-2).map(cell=>cell.textContent)).toEqual(['149.00','894.00']);
 for(const amount of ['894.00 USD','−90.00 USD','804.00 USD'])expect(host.textContent).toContain(amount);
 button(c.exportDocumentCsv).click();
 const {csv}=downloadCsv.mock.calls[0][0];
 expect(csv).toContain('"'+c.beforeDiscount+'","894.00"');
 expect(csv).toContain('"'+c.receiptDiscount+'","90.00"');
 expect(csv).toContain('"'+c.afterDiscount+'","804.00"');
 expect(csv).toContain('"149.0000","894.00"');
 expect(csv).not.toContain(c.netUnitCost);
 expect(csv).not.toContain(c.itemDiscount);
});

test('separates existing item discounts and the additional invoice discount without deducting either twice',async()=>{
 doc={...doc,status:'COMPLETED',discount:'96.0000',invoiceDiscount:'90.0000',invoiceTotal:'804.0000',totalValue:'804.00000000',
  lines:[{...doc.lines[0],quantity:'6',baseQuantity:'6',unitCost:'149.0000',originalUnitCost:'150.0000',lineTotal:'894.00000000'}]};
 await render();
 button(operationsCopy.en.exportDocumentCsv).click();
 const {csv}=downloadCsv.mock.calls[0][0];
 for(const [label,value] of [['Before discount','900.00'],['Item discounts','6.00'],['Item subtotal','894.00'],
  ['Invoice discount','90.00'],['Net total','804.00']]){
  expect(host.textContent).toContain(label);
  expect(host.textContent).toContain(value+' USD');
  expect(csv).toContain('"'+label+'","'+value+'"');
 }
 expect(csv).toContain('"150.0000","900.00","6.00","149.0000","894.00"');
});

test('hides invoice discounts in both details and CSV when costs are restricted',async()=>{
 doc={...doc,status:'COMPLETED',discount:'1.0000',invoiceDiscount:'1.0000',invoiceTotal:'5.0000',totalValue:'5.00000000'};
 await render({'catalogue.cost':false});
 button(operationsCopy.en.exportDocumentCsv).click();
 for(const text of [host.textContent,downloadCsv.mock.calls[0][0].csv]){
  expect(text).not.toMatch(/Invoice discount|Before discount|Net total|USD/);
 }
});

test.each(['ar','en'])('owner reviews metadata and reason before submitting a completed receipt correction (%s)', async lang=>{
 const c=operationsCopy[lang];
 doc={...doc,status:'COMPLETED',supplierReference:'ABC',invoiceTotal:'6.0000',revision:3};
 await render({},lang);
 expect(button(c.amendInvoice)).toBeUndefined();
 expect(button(c.amendHistory)).toBeUndefined();
 await render({},lang,'dmy','OWNER');
 act(()=>button(c.amendInvoice).click());
 const fill=(el,value)=>act(()=>{
   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
   el.dispatchEvent(new Event('input',{bubbles:true}));
 });
 const submit=()=>host.querySelector('button[type="submit"]');
 fill(host.querySelector('input[type="date"]'),'2026-11-20');
 expect(submit().disabled).toBe(true);
 fill(host.querySelectorAll('textarea')[1],'  Invoice copy  ');
 act(()=>submit().click());
 expect(writes()).toHaveLength(0);
 const modal=host.querySelector('[role=dialog]');
 expect(modal.textContent).toContain('23/11/2026');
 expect(modal.textContent).toContain('20/11/2026');
 expect(modal.textContent).toContain(c.amendImpact);
 expect(modal.querySelectorAll('dt')).toHaveLength(1);
 await act(async()=>button(c.saveAmendment).click());
 expect(writes()).toEqual([['/businesses/business/operations/purchases/receipt/amendments',
   {method:'POST',body:{revision:3,documentDate:'2026-11-20',notes:'',supplierReference:'ABC',reason:'Invoice copy',confirm:true}}]]);
 expect(host.textContent).toContain(c.amendSaved);
});

test('owner history shows author, reason and previous and new reference',async()=>{
 doc={...doc,status:'COMPLETED'};
 api.mockImplementation(async path=>path.includes('/amendments')?{items:[{
   revision:3,createdAt:'2026-11-24T00:00:00Z',actorName:'Owner account',reason:'Duplicate number',
   previous:{supplierReference:'A-123'},corrected:{supplierReference:'A-456'},
 }]}:doc);
 await render({},'en','dmy','OWNER');
 await act(async()=>button(operationsCopy.en.amendHistory).click());
 for(const part of ['Owner account','Duplicate number','A-123','A-456'])expect(host.querySelector('[role=dialog]').textContent).toContain(part);
 expect(writes()).toHaveLength(0);
});

test.each(['ar','en'])('reviews and posts the discount and document details once in the same editor (%s)', async lang=>{
 const c=operationsCopy[lang];
 doc={...doc,status:'COMPLETED',supplierReference:'OLD',revision:4,invoiceTotal:'1000.0000',currency:'SYP'};
 await render({},lang,'dmy','OWNER');
 expect(button(lang==='ar'?'خصم بعد اعتماد الفاتورة':'Discount after receipt')).toBeUndefined();
 act(()=>button(c.amendInvoice).click());
 const field=selector=>host.querySelector('[role=dialog] '+selector);
 const fill=(selector,value)=>act(()=>{
   const el=field(selector);
   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
   el.dispatchEvent(new Event('input',{bubbles:true}));
 });
 fill('#amend-supplierReference','NEW');
 fill('textarea:not(#amend-notes)','  Supplier rebate  ');
 fill('#late-discount-percent','110');
 expect(button(c.reviewAmendment).disabled).toBe(true);
 fill('#late-discount-total','900');
 expect(field('#late-discount-amount').value).toBe('100');
 expect(field('#late-discount-percent').value).toBe('10');
 act(()=>button(c.reviewAmendment).click());
 expect(writes()).toHaveLength(0);
 const modal=host.querySelector('[role=dialog]');
 expect(modal.textContent).toContain(c.amendDiscountImpact);
 for(const part of ['OLD','NEW','900 SYP','100 SYP','Supplier rebate'])expect(modal.textContent).toContain(part);
 act(()=>button(c.back,modal).click());
 expect(field('#late-discount-total').value).toBe('900');
 act(()=>button(c.reviewAmendment).click());
 await act(async()=>button(c.saveAmendment).click());
 expect(writes()).toEqual([['/businesses/business/operations/purchases/receipt/discounts',
   {method:'POST',body:{revision:4,amount:'100',reason:'Supplier rebate',confirm:true,
     details:{documentDate:doc.documentDate,notes:'',supplierReference:'NEW'}}}]]);
});

test.each([[false,'6.00'],[true,'0.00']])('hides discount controls for cost access %s and invoice total %s',async(cost,invoiceTotal)=>{
 doc={...doc,status:'COMPLETED',invoiceTotal};
 await render({'catalogue.cost':cost},'en','dmy','OWNER');
 act(()=>button(operationsCopy.en.amendInvoice).click());
 expect(host.querySelector('#late-discount-total')).toBeNull();
 expect(host.querySelector('#amend-documentDate')).not.toBeNull();
});

test('combined amendment history includes both the reference and the supplier credit',async()=>{
 doc={...doc,status:'COMPLETED',invoiceTotal:'900.0000',currency:'SYP'};
 api.mockImplementation(async path=>path.includes('/amendments')?{items:[{
   revision:5,createdAt:'2026-11-24T00:00:00Z',actorName:'Owner account',reason:'Supplier rebate',
   previous:{invoiceTotal:'1000.0000',supplierReference:'OLD'},
   corrected:{invoiceTotal:'900.0000',supplierReference:'NEW',discount:'100.0000',currency:'SYP',refundDue:'100.0000',eventId:'event'},
 }]}:doc);
 await render({},'en','dmy','OWNER');
 await act(async()=>button(operationsCopy.en.amendHistory).click());
 for(const part of ['OLD','NEW','900 SYP','100 SYP','Due from supplier'])expect(host.querySelector('article').textContent).toContain(part);
 expect(writes()).toHaveLength(0);
});

test.each(['DRAFT','PENDING'])('blocks an old credit receipt without a supplier before posting %s',async status=>{
 Object.assign(doc,{status,paymentTerms:'CREDIT',supplierId:null,supplierName:''});
 await render();
 expect(button(operationsCopy.en.receiveNow).disabled).toBe(true);
 expect(host.textContent).toContain(operationsCopy.en.CREDIT_SUPPLIER_REQUIRED);
 expect(writes()).toEqual([]);
});

test.each(['ar','en'])('selects the actual supplier on a completed credit invoice before saving (%s)',async lang=>{
 const c=operationsCopy[lang];
 const supplier={id:'vendor-1',code:'VEN-012',phone:'+971 555 0101',name:lang==='ar'?'شركة الورد':'Rose Company'};
 doc={...doc,status:'COMPLETED',revision:2,paymentTerms:'CREDIT',supplierId:null,supplierName:'',
   supplierReference:supplier.name,invoiceTotal:'17.5000'};
 api.mockImplementation(async(path,options={})=>{
   if(path.includes('/operations/suppliers?'))return {items:[{...supplier,id:'other',code:'VEN-019',phone:''},supplier],total:2,pageSize:25};
   if(options.method){
     doc={...doc,revision:3,supplierId:supplier.id,supplierName:supplier.name};
     return {revision:3};
   }
   return doc;
 });
 await render({'suppliers.view':true,'suppliers.create':true},lang,'dmy','OWNER');
 expect(host.textContent).toContain(c.missingCreditSupplier);
 act(()=>button(c.amendInvoice).click());
 const dialog=()=>host.querySelector('[role=dialog]');
 const fill=(selector,value)=>act(()=>{
   const el=dialog().querySelector(selector);
   Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
   el.dispatchEvent(new Event('input',{bubbles:true}));
 });
 expect(dialog().textContent).toContain(c.amendSupplierHint);
 expect(button(c.addSupplier)).toBeDefined();
 fill('textarea:not(#amend-notes)','Missed supplier');
 expect(button(c.reviewAmendment).disabled).toBe(true);
 const search='input[placeholder="'+c.supplierSearchPlaceholder+'"]';
 expect(dialog().querySelector(search).required).toBe(true);
 expect(dialog().querySelector(search).value).toBe('');
 fill(search,supplier.name);
 await act(async()=>new Promise(resolve=>setTimeout(resolve,280)));
 expect(button(c.reviewAmendment).disabled).toBe(true);
 const options=[...dialog().querySelectorAll('li button')];
 expect(options).toHaveLength(2);
 expect(options[0].textContent).toContain('VEN-019');
 expect(options[1].textContent).toContain(supplier.code);
 expect(options[1].textContent).toContain(supplier.phone);
 act(()=>dialog().querySelector(search).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
 expect(button(c.reviewAmendment).disabled).toBe(true);
 act(()=>options[1].click());
 expect(dialog().textContent).toContain(supplier.code);
 act(()=>button(c.reviewAmendment).click());
 expect(dialog().textContent).toContain(c.supplierName);
 expect(dialog().textContent).toContain(supplier.name);
 expect(dialog().textContent).toContain(supplier.code);
 expect(dialog().textContent).not.toContain('VEN-019');
 expect(writes()).toEqual([]);
 await act(async()=>button(c.saveAmendment).click());
 expect(writes()).toEqual([['/businesses/business/operations/purchases/receipt/amendments',
   {method:'POST',body:{revision:2,supplierId:supplier.id,documentDate:doc.documentDate,
     supplierReference:supplier.name,notes:'',reason:'Missed supplier',confirm:true}}]]);
 expect(host.textContent).not.toContain(c.missingCreditSupplier);
 expect(host.querySelector('dl dd').textContent).toBe(supplier.name);
 act(()=>button(c.amendInvoice).click());
 expect(dialog().querySelector(search)).toBeNull();
});

test('a cash invoice requires a supplier only when a discount creates a credit',async()=>{
 const c=operationsCopy.en;
 doc={...doc,status:'COMPLETED',paymentTerms:'CASH',supplierId:null,supplierName:'',invoiceTotal:'17.5000'};
 await render({'suppliers.view':true},'en','dmy','OWNER');
 expect(host.textContent).not.toContain(c.missingCreditSupplier);
 act(()=>button(c.amendInvoice).click());
 const supplier=host.querySelector('input[placeholder="'+c.supplierSearchPlaceholder+'"]');
 expect(supplier.required).toBe(false);
 const amount=host.querySelector('#late-discount-amount');
 act(()=>{
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(amount,'2');
   amount.dispatchEvent(new Event('input',{bubbles:true}));
 });
 expect(supplier.required).toBe(true);
 expect(host.textContent).toContain('Select a supplier to record the discount');
 expect(button(c.reviewAmendment).disabled).toBe(true);
});
