import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import ReceiptCsv from './ReceiptCsv';
import {readReceiptWorkbook} from './readReceiptWorkbook';
jest.mock('./readReceiptWorkbook',()=>({readReceiptWorkbook:jest.fn()}));
jest.mock('./ProductSearch',()=>({onSelect})=><button onClick={()=>onSelect({id:'p',sku:'001',active:true,name:'Milk',unit:'LITRE'})}>Match product</button>);
jest.mock('../catalogue-v2/ProductForm',()=>({done,initialName,initialSku})=><button onClick={()=>done(true,{id:'new',sku:initialSku||'NEW',name:initialName,active:true})}>Save product</button>);
jest.mock('../business-v2/UI',()=>({Modal:({children})=><div role="dialog">{children}</div>,buttonClass:'button',primaryClass:'primary'}));
global.IS_REACT_ACT_ENVIRONMENT=true;
Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=> 'test-import-id'}});
let host,root;
const product={id:'p',sku:'001',name:'Milk',unit:'LITRE',purchasePrice:'3',active:true};
const button=label=>[...host.querySelectorAll('button')].find(b=>b.textContent===label);
// jsdom has no layout. Supply a viewport and row heights for the virtual table.
beforeEach(()=>{
 jest.spyOn(Element.prototype,'clientHeight','get').mockReturnValue(392);
 jest.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(49);
});
afterEach(()=>jest.restoreAllMocks());
beforeEach(()=>{jest.clearAllMocks();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
function render(props={}){const api=jest.fn(async path=>({product}));const onImport=jest.fn();act(()=>root.render(<ReceiptCsv api={api} onImport={onImport} onBusy={()=>{}} lang="en" c={key=>key} root="/businesses/b" cost lines={[]} {...props}/>));return {api,onImport};}
async function upload(text,name='items.csv',size=text.length){const input=host.querySelector('input[type=file]');Object.defineProperty(input,'files',{configurable:true,value:[{name,size,text:async()=>text,arrayBuffer:async()=>new ArrayBuffer(4)}]});await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));}
async function click(label){await act(async()=>button(label).click());}
for(const lang of ['en','ar'])test(`missing rows are red and retained (${lang})`,async()=>{
 const api=jest.fn().mockRejectedValue(Error('PRODUCT_NOT_FOUND')),onImport=jest.fn();render({lang,api,onImport,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('sku,name,quantity,unit_cost\nsafi,Safi milk,2,100');await click(lang==='ar'?'معاينة الأصناف':'Preview items');
 expect(host.querySelector('[data-import-row] .bg-red-50').textContent).toContain(lang==='ar'?'المنتج غير موجود':'Product missing');
 expect(button(lang==='ar'?'إضافة الأصناف المراجعة إلى المسودة':'Add reviewed items to draft')).toBeUndefined();
 expect(button(lang==='ar'?'تعديل ربط الأعمدة':'Change column mapping')).toBeUndefined();
 expect(button(lang==='ar'?'تصدير المعاينة CSV':'Export preview CSV')).toBeUndefined();expect(onImport).not.toHaveBeenCalled();
});
test('100 columns ignore extras; recognized fields can be previewed',async()=>{
 const {onImport}=render();const headers=['sku','quantity',...Array.from({length:98},(_,i)=>`extra${i}`)];
 await upload(headers.join(',')+'\n'+['001','2',...Array(98).fill('unused')].join(','));
 expect(host.querySelectorAll('select')).toHaveLength(100);expect([...host.querySelectorAll('select')].filter(s=>s.value==='')).toHaveLength(98);
 await click('Preview items');expect(onImport).not.toHaveBeenCalled();expect(host.textContent).toContain('Ready');
});
test('edits invalidate review and duplicate rows can be excluded',async()=>{
 render();await upload('sku,quantity\n001,1\n001,2');await click('Preview items');
 expect(host.querySelector('[data-import-row="3"] .bg-amber-50').textContent).toBe('Duplicate product in file');
 act(()=>host.querySelector('button[aria-label="Exclude row 3"]').click());expect(button('Recheck rows')).toBeUndefined();expect(button('Confirm import')).toBeDefined();expect(button('Undo exclusions')).toBeDefined();
 expect(host.querySelector('ul[aria-label="Excluded items"] li').textContent).toContain('Milk · Row 3 · Duplicate product in file');
 await click('Undo exclusions');expect(host.querySelector('ul[aria-label="Excluded items"]')).toBeNull();
});
test('Excel supports worksheet selection and maps the selected sheet',async()=>{
 readReceiptWorkbook.mockResolvedValue([{name:'First',grid:[['sku','quantity'],['001','1']]},{name:'Second',grid:[['sku','quantity'],['001','4']]}]);
 render();await upload('xlsx','items.xlsx');const select=host.querySelector('select');
 act(()=>{select.value='1';select.dispatchEvent(new Event('change',{bubbles:true}));});await click('Preview items');expect(host.querySelector('[data-import-row="2"] td:nth-child(5)').textContent).toBe('4');
});
test('file reading is locked against a second selection',async()=>{
 let finish;render();const input=host.querySelector('input');
 Object.defineProperty(input,'files',{configurable:true,value:[{name:'a.csv',size:20,text:()=>new Promise(resolve=>finish=resolve)}]});
 act(()=>input.dispatchEvent(new Event('change',{bubbles:true})));expect(input.disabled).toBe(true);
 await upload('sku,quantity\n001,9');await act(async()=>finish('sku,quantity\n001,2'));await click('Preview items');expect(host.querySelector('[data-import-row="2"] td:nth-child(5)').textContent).toBe('2');
});
test('permission restrictions hide product creation and cost columns',async()=>{
 render({cost:false,api:jest.fn().mockRejectedValue(Error('PRODUCT_NOT_FOUND'))});await upload('sku,quantity,unit_cost\nNEW,1,5');expect([...host.querySelectorAll('select')][2].value).toBe('');await click('Preview items');expect(button('Add product')).toBeUndefined();
});
test('failed lookups retain editable rows and retry succeeds',async()=>{
 let offline=true;const api=jest.fn(async path=>{if(offline)throw Error('NETWORK_ERROR');return ({product});});
 render({api});await upload('sku,quantity\n001,2');await click('Preview items');expect(host.textContent).toContain('Product lookup failed');offline=false;await click('Recheck rows');expect(host.textContent).toContain('Ready');
});
test('recheck detects catalogue changes and never imports an inactive match',async()=>{
 let inactive=false;const api=jest.fn(async path=>({product:{...product,active:!inactive}}));const {onImport}=render({api});
 await upload('sku,quantity\n001,1');await click('Preview items');inactive=true;await click('Confirm import');expect(onImport).not.toHaveBeenCalled();expect(host.textContent).toContain('Product missing from the active catalogue');
});
test.each([
 ['ar','معاينة الأصناف','تعديل الصنف','إخفاء التفاصيل'],
 ['en','Preview items','Edit item','Hide details']
])('row edit button names the next action when toggled (%s)',async(lang,preview,editLabel,hideLabel)=>{
 render({lang});await upload('sku,quantity\n001,1');await click(preview);
 const toggle=host.querySelector('[data-import-row="2"] button[aria-expanded]');
 expect(toggle.textContent).toBe(editLabel);
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 act(()=>toggle.click());
 expect(toggle.textContent).toBe(hideLabel);
 expect(toggle.getAttribute('aria-label')).toContain(hideLabel);
 expect(toggle.getAttribute('aria-expanded')).toBe('true');
 const panel=document.getElementById(toggle.getAttribute('aria-controls'));
 expect(panel.querySelector('input')).toBeTruthy();
 act(()=>toggle.click());
 expect(toggle.textContent).toBe(editLabel);
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 expect(panel.isConnected).toBe(false);
});
test('import edits remove numeric padding while preserving identifiers and empty optional costs',async()=>{
 render();
 await upload('sku,quantity,unit_cost\n001,2,4');
 await click('Preview items');
 act(()=>host.querySelector('[aria-label="Edit item, row 2"]').click());
 function edit(label,value) {
  const input=host.querySelector(`input[aria-label="${label} 2"]`);
  act(()=>{
   input.focus();
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
   input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  act(()=>input.blur());
  return input.value;
 }
 expect(edit('SKU','00023')).toBe('00023');
 expect(edit('Barcode','001234')).toBe('001234');
 expect(edit('Quantity','0050')).toBe('50');
 expect(edit('Selling price','000.05')).toBe('0.05');
 expect(edit('Unit cost','')).toBe('');
});
test('invalid quantity can be corrected in the review table',async()=>{
 render();await upload('sku,quantity\n001,wrong');await click('Preview items');
 act(()=>host.querySelector('[aria-label="Edit item, row 2"]').click());
 const input=host.querySelector('input[aria-label="Quantity 2"]');act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'4');input.dispatchEvent(new Event('input',{bubbles:true}));});
 expect(button('Add reviewed items to draft')).toBeUndefined();await click('Recheck rows');expect(host.querySelector('[data-import-row="2"] td:nth-child(5)').textContent).toBe('4');
});
test('a failed file read unlocks controls and leaves existing preview intact',async()=>{
 render();await upload('sku,quantity\n001,1');await click('Preview items');const input=host.querySelector('input[type=file]');
 Object.defineProperty(input,'files',{configurable:true,value:[{size:20,name:'bad.csv',text:async()=>{throw Error('READ');}}]});await act(async()=>input.dispatchEvent(new Event('change',{bubbles:true})));
 expect(input.disabled).toBe(false);expect(host.querySelector('[data-import-row]')).not.toBeNull();expect(host.querySelector('[role=alert]')).not.toBeNull();
});
for(const lang of ['en','ar'])test(`auto-add creates a product from the row without receiving stock (${lang})`,async()=>{
 let created=null;
 const api=jest.fn(async(path,options)=>{
  if(options?.method==='POST'){created={...options.body,id:'new',sku:'NEW'};return created;}
  if(path.endsWith('/products/new'))return {product:created};
  if(created)return {product:created};
  throw Error('PRODUCT_NOT_FOUND');
 });
 const {onImport}=render({api,lang,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('sku,barcode,name,unit,quantity,unit_cost,selling price\nNEW,00123,New milk,لتر,2,450,600');await click(lang==='ar'?'معاينة الأصناف':'Preview items');
 expect(button(lang==='ar'?'اختيار منتج':'Choose product')).toBeUndefined();
 await click(lang==='ar'?'إضافة تلقائية':'Auto-add');
 expect(api.mock.calls.filter(([,o])=>o?.method==='POST')).toEqual([['/businesses/b/products',{method:'POST',body:{sku:'NEW',name:'New milk',unit:'LITRE',purchasePrice:'450',sellingPrice:'600',barcodes:['00123'],minimumStock:'0',active:true}}]]);
 expect(onImport).not.toHaveBeenCalled();
 const statusCell=host.querySelector('[data-import-row] td:nth-child(6)');
 expect(statusCell.querySelector('span[title]').textContent).toBe(lang==='ar'?'تمت اضافة المنتج بنجاح':'Product added successfully');
 expect(statusCell.querySelector('button').textContent).toBe(lang==='ar'?'استبعاد':'Exclude');
});
test('auto-add rechecks products and avoids creating a duplicate',async()=>{
 let exists=false;const api=jest.fn(async()=>{if(exists)return {product};throw Error('PRODUCT_NOT_FOUND');});
 render({api,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('sku,name,quantity,unit_cost\n001,Milk,2,3');await click('Preview items');exists=true;await click('Auto-add');
 expect(api.mock.calls.some(([,o])=>o?.method==='POST')).toBe(false);
 expect(host.textContent).toContain('Ready');
});
test('auto-add requires name and cost and respects creation permissions',async()=>{
 const api=jest.fn().mockRejectedValue(Error('PRODUCT_NOT_FOUND'));
 render({api,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('sku,quantity\nNEW,1');await click('Preview items');await click('Auto-add');
 expect(host.querySelector('[role=alert]').textContent).toContain('Enter the product name and unit cost');
 expect(api.mock.calls.some(([,o])=>o?.method==='POST')).toBe(false);
 render({api,context:{permissions:{'catalogue.create':false,'catalogue.cost':true}}});expect(button('Auto-add')).toBeUndefined();
});
test('auto-add blocks double clicks and retains rows after a failed save',async()=>{
 let rejectSave;const api=jest.fn(async(path,o)=>{if(o?.method==='POST')return new Promise((resolve,reject)=>{rejectSave=reject;});throw Error('PRODUCT_NOT_FOUND');});
 render({api,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('sku,name,quantity,unit_cost\nNEW,New milk,2,3\nOTHER,Other milk,1,2');await click('Preview items');
 await act(async()=>{button('Auto-add').click();button('Auto-add').click();});
 expect(button('Auto-add').disabled).toBe(true);expect(api.mock.calls.filter(([,o])=>o?.method==='POST')).toHaveLength(1);
 act(()=>host.querySelector('[aria-label="Edit item, row 3"]').click());
 const other=host.querySelector('input[aria-label="Product name 3"]');
 expect(other.disabled).toBe(false);
 act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(other,'Edited milk');other.dispatchEvent(new Event('input',{bubbles:true}));});
 await act(async()=>rejectSave(Error('NETWORK_ERROR')));
 expect(other.value).toBe('Edited milk');
 expect(host.querySelector('[role=alert]').textContent).toContain('Could not add the product');
 expect(host.querySelector('[data-import-row="2"] td:nth-child(4)').textContent).toContain('New milk');expect(button('Auto-add').disabled).toBe(false);
});

test.each(['items.csv','items.xlsx'])('checks the 50 MB file size boundary for %s',async name=>{
 render();
 const csv='sku,quantity\n001,2';
 readReceiptWorkbook.mockResolvedValue([{name:'Items',grid:[['sku','quantity'],['001','2']]}]);
 await upload(csv,name,50_000_000);
 expect(button('Preview items')).toBeDefined();
 readReceiptWorkbook.mockClear();
 await upload(csv,name,50_000_001);
 expect(host.querySelector('[role=alert]').textContent).toContain('50 MB');
 expect(readReceiptWorkbook).not.toHaveBeenCalled();
});

test.each(['ar','en'])('shows preview activity while a lookup is pending (%s)',async lang=>{
 let finish;
 render({lang,api:()=>new Promise(resolve=>{finish=resolve;})});
 await upload('sku,quantity\n001,2');
 await click(lang==='ar'?'معاينة الأصناف':'Preview items');
 const pending=host.querySelector('[data-import-row="2"]');
 expect(pending.cells[3].textContent).toBe('001');
 expect(pending.cells[4].textContent).toBe('2');
 expect(pending.querySelector('span[title]').textContent).toBe(lang==='ar'?'قيد المطابقة':'Matching');
 expect(pending.querySelector('button').disabled).toBe(true);
 expect(host.querySelectorAll('[aria-pressed=true]')).toHaveLength(0);
 expect(button(lang==='ar'?'تأكيد الاستيراد':'Confirm import')).toBeUndefined();
 expect(host.querySelector('progress').max).toBe(1);
 expect(host.querySelector('progress').parentElement.querySelector('[role=status]').textContent)
  .toContain(lang==='ar'?'جارٍ التحقق':'Checking items');
 await act(async()=>finish({product}));
 expect(host.querySelector('progress')).toBeNull();
 expect(host.querySelector('[data-import-row]')).toBeTruthy();
});
test('existing products are skipped unless update by SKU is selected and confirmed',async()=>{
 const existing={...product,revision:3};
 const api=jest.fn(async(path,options)=>options?.method==='PATCH'?{...existing,name:'New milk',revision:4}:{product:existing});
 render({api,context:{permissions:{'catalogue.edit':true,'catalogue.cost':true}}});
 await upload('sku,name,quantity\n001,New milk,2');
 await click('Preview items');
 expect(button('Update product')).toBeUndefined();
 act(()=>host.querySelectorAll('input[name="receipt-duplicate-mode"]')[1].click());
 expect(api.mock.calls.some(([,options])=>options?.method)).toBe(false);
 await click('Update product');
 expect(api).toHaveBeenCalledWith('/businesses/b/products/p',{method:'PATCH',body:{revision:3,name:'New milk'}});
 expect(button('Update product')).toBeUndefined();
});
test.each(['ar','en'])('a matched product with a different unit needs a unit correction (%s)',async lang=>{
 render({lang});
 await upload('sku,quantity,unit\n001,2,PIECE');
 await click(lang==='ar'?'معاينة الأصناف':'Preview items');
 expect(host.textContent).toContain(lang==='ar'?'الوحدة تختلف':'Unit differs');
 expect(button(lang==='ar'?'اختيار منتج':'Choose product')).toBeUndefined();
});
test('successful confirmation shows the imported quantity until dismissed',async()=>{
 const {onImport}=render();
 await upload('sku,quantity\n001,3');
 await click('Preview items');
 await click('Confirm import');
 expect(onImport).toHaveBeenCalledWith([expect.objectContaining({quantity:'3'})]);
 expect(host.querySelector('[role="dialog"] li').textContent).toContain('3 LITRE');
 await click('Done');
 expect(host.querySelector('[role="dialog"]')).toBeNull();
});
test('stock confirmation includes already staged products and retries with the same receipt key',async()=>{
 const postStock=jest.fn().mockRejectedValueOnce(Error('NETWORK_ERROR')).mockResolvedValueOnce();
 render({postStock,lines:[{productId:'p',quantity:'3',unitCost:'3'}]});
 await upload('sku,quantity\n001,3');await click('Preview items');
 await click('Confirm import and receive stock');
 expect(host.querySelector('[role=alert]')).not.toBeNull();
 await click('Confirm import and receive stock');
 expect(postStock.mock.calls[0]).toEqual([[{productId:'p',unit:'LITRE',quantity:'3',unitCost:'3'}],'test-import-id']);
 expect(postStock.mock.calls[1]).toEqual(postStock.mock.calls[0]);
 expect(host.querySelector('[role="dialog"]')).toBeNull();
 expect(host.querySelector('[role="status"]').textContent).toContain('Product stock updated');
});
test('scattered issues open together and ignoring ready rows preserves the issues',async()=>{
 const api=jest.fn(async path=>{
  const sku=path.split('value=')[1];
  if(!sku||sku.startsWith('X'))throw Error('PRODUCT_NOT_FOUND');
  return {product:{...product,id:sku,sku}};
 });
 render({api});
 await upload('sku,quantity\nX1,2\n001,3\nX2,4\n002,5\nX3,6');
 await click('Preview items');
 const visible=()=>Array.from(host.querySelectorAll('[data-import-row]'),row=>row.dataset.importRow);
 expect(visible()).toEqual(['2','4','6']);
 expect(button('Ready (2)')).toBeDefined();
 expect(button('Needs review (3)').getAttribute('aria-pressed')).toBe('true');
 expect(button('Duplicates (0)').disabled).toBe(true);
 await click('Ready (2)');
 expect(visible()).toEqual(['3','5']);
 expect(button('Ignore all ready items')).toBeUndefined();
 for(const row of ['3','5'])act(()=>host.querySelector(`input[aria-label="Include row ${row}"]`).click());
 expect(visible()).toEqual(['2','4','6']);
 expect(button('Ready (0)').disabled).toBe(true);
 expect(button('Needs review (3)').getAttribute('aria-pressed')).toBe('true');
 expect(host.textContent).toContain('Excluded items (2)');
 expect(host.querySelector('ul[aria-label="Excluded items"]').textContent).toContain('Manually excluded');
});
test.each(['en','ar'])('horizontal review slider stays synchronized in %s',async lang=>{
 let measure;
 const original=global.ResizeObserver;
 global.ResizeObserver=class {constructor(callback){this.callback=callback;}observe(el){if(el.tagName==='TABLE')measure=this.callback;}unobserve(){}disconnect(){}};
 try{
  render({lang});await upload('sku,quantity\n001,1');await click(lang==='ar'?'معاينة الأصناف':'Preview items');
  const viewport=host.querySelector('[role="region"]');
  Object.defineProperties(viewport,{scrollWidth:{value:1200},clientWidth:{value:600,configurable:true}});
  act(()=>measure());
  const slider=host.querySelector('input[type=range]');
  expect(slider.max).toBe('600');
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  act(()=>{setter.call(slider,'400');slider.dispatchEvent(new Event('input',{bubbles:true}));});
  expect(viewport.scrollLeft).toBe(lang==='ar'?-400:400);
  act(()=>{viewport.scrollLeft=lang==='ar'?-100:100;viewport.dispatchEvent(new Event('scroll'));});
  expect(slider.value).toBe('100');
  Object.defineProperty(viewport,'clientWidth',{value:1200});
  act(()=>measure());
  expect(host.querySelector('input[type=range]')).toBeNull();
 }finally{global.ResizeObserver=original;}
});
test('bulk adding repeated names shows duplicate rows before confirmation',async()=>{
 const api=jest.fn(async(path,options)=>{
  if(path.endsWith('/products/receipt-items')&&options.method==='POST'){
   return {results:[{product,created:true},{product,created:false}]};
  }
  return {items:[],total:0,pageSize:25};
 });
 render({api,context:{permissions:{'catalogue.create':true,'catalogue.cost':true}}});
 await upload('name,quantity,unit_cost\nMilk,3,2\nMilk,5,3');await click('Preview items');
 await click('Auto-add all missing products (2)');
 expect(button('Ready (1)')).toBeDefined();
 expect(button('Duplicates (1)').getAttribute('aria-pressed')).toBe('true');
 expect(host.querySelector('[data-import-row]').dataset.importRow).toBe('3');
 expect(host.textContent).toContain('Duplicate product in file');
 expect(button('Confirm import')).toBeUndefined();
 expect(api.mock.calls.filter(([,opts])=>opts?.method==='POST')).toHaveLength(1);
});

test('bulk exclusion targets the selected group and confirms only the included quantities',async()=>{
 const postStock=jest.fn(),api=jest.fn(async()=>({product}));
 render({api,postStock});
 await upload('sku,qty,invoice number,supplier\n001,2,INV-29,North shop\n001,3,INV-30,South shop\n001,0,INV-31,South shop\n001,-1,INV-32,South shop');
 await click('Preview items');
 expect(host.querySelectorAll('[data-import-row]')).toHaveLength(2);
 expect(host.querySelector('[data-import-row="4"]').textContent).toContain('Invalid quantity');
 expect(button('Needs review (2)').getAttribute('aria-pressed')).toBe('true');
 expect(button('Ready (1)')).toBeDefined();
 await click('Duplicates (1)');
 const detail=host.querySelector('[data-import-row="3"]');
 expect(button('Duplicates (1)').getAttribute('aria-pressed')).toBe('true');
 expect(host.querySelectorAll('[data-import-row]')).toHaveLength(1);
 expect(detail.textContent).toContain('INV-30');expect(detail.textContent).toContain('South shop');
 const reads=api.mock.calls.length;
 await click('Exclude duplicate items (1)');
 const excluded=host.querySelectorAll('ul[aria-label="Excluded items"] li');
 expect(excluded).toHaveLength(1);
 expect(excluded[0].textContent).toContain('Row 3 · Duplicate product in file');
 expect(button('Duplicates (0)').disabled).toBe(true);
 expect(button('Needs review (2)').getAttribute('aria-pressed')).toBe('true');
 expect(button('Confirm import and receive stock')).toBeUndefined();
 await click('Exclude rows needing review (2)');
 expect(button('Recheck rows')).toBeUndefined();
 await click('Confirm import and receive stock');
 expect(postStock.mock.calls[0][0]).toEqual([{productId:product.id,unit:'LITRE',quantity:'2',unitCost:'3'}]);
 expect(api).toHaveBeenCalledTimes(reads);
});

test('shows the first batch in the table while later matches are pending',async()=>{
 let finish,started;
 const secondBatch=new Promise(resolve=>{started=resolve;});
 const result=keys=>({matches:keys.map(({value})=>({product:{...product,id:value,sku:value}}))});
 const api=jest.fn().mockImplementationOnce(async(path,{body})=>result(body.keys))
  .mockImplementationOnce((path,{body})=>new Promise(resolve=>{finish=()=>resolve(result(body.keys));started();}));
 render({api,postStock:jest.fn()});
 const file='sku,qty\n'+Array.from({length:401},(_,i)=>'SKU-'+i+',1').join('\n');
 await upload(file);await click('Preview items');await act(async()=>{await secondBatch;});
 expect(host.querySelectorAll('[data-import-row]').length).toBeLessThan(50);
 expect(host.querySelector('progress').value).toBe(400);
 expect(button('Confirm import and receive stock')).toBeUndefined();
 expect(host.querySelector('[aria-label="Exclude row 2"]').disabled).toBe(true);
 await act(async()=>finish());
 expect(button('Confirm import and receive stock').disabled).toBe(false);
 expect(button('Next')).toBeUndefined();
 const viewport=host.querySelector('[aria-label="Item review table"]');
 act(()=>{viewport.scrollTop=401*49-392;viewport.dispatchEvent(new Event('scroll'));});
 expect(host.querySelector('[data-import-row="402"]')).toBeTruthy();
 expect(host.querySelectorAll('[data-import-row]').length).toBeLessThan(50);
 act(()=>{viewport.scrollTop=0;viewport.dispatchEvent(new Event('scroll'));});
 expect(host.querySelector('[data-import-row="2"]')).toBeTruthy();
});

test('excluding the first occurrence promotes the next duplicate and undo restores file order',async()=>{
 render();await upload('sku,qty\n001,2\n001,5');await click('Preview items');await click('Ready (1)');
 act(()=>host.querySelector('[aria-label="Exclude row 2"]').click());
 expect(host.querySelector('[data-import-row]').dataset.importRow).toBe('3');
 expect(button('Confirm import')).toBeDefined();await click('Undo exclusions');
 expect(host.querySelector('[data-import-row]').dataset.importRow).toBe('3');
 expect(host.textContent).toContain('Duplicate product in file');expect(button('Confirm import')).toBeUndefined();
});
