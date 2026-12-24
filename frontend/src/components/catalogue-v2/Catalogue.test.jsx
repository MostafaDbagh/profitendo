import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../context/LanguageContext';
import { businessCopy } from '../business-v2/copy';
import Catalogue from './Catalogue';
import {DraftScope} from '../../lib/localDraft';
import ProductForm from './ProductForm';

jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), { virtual: true });
jest.mock('@/lib/quantity', () => jest.requireActual('../../lib/quantity'), { virtual: true });
jest.mock('@/lib/utils', () => jest.requireActual('../../lib/utils'), { virtual: true });
jest.mock('@/components/CopyableCode', () => jest.requireActual('../CopyableCode'), { virtual: true });
jest.mock('../ui/dialog', () => ({
  Dialog: ({ children }) => <div role="dialog">{children}</div>,
  DialogContent: ({ children }) => <div>{children}</div>,
  DialogTitle: ({ children }) => <h2>{children}</h2>,
  DialogDescription: ({ children }) => <p>{children}</p>,
}));

global.IS_REACT_ACT_ENVIRONMENT = true;
const milk = { id: 'milk', name: 'Milk', sku: '001-MILK', unit: 'PIECE', active: true, sellingPrice: '75.0000', purchasePrice: '50.0000', barcodes: ['00123','00456','00789'] };
const tea = { id: 'tea', name: 'Tea', sku: '002-TEA', unit: 'PIECE', active: false };
let host, root, paths, refreshContext;

beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:require('crypto').randomUUID}});
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  paths = [];
  refreshContext = jest.fn();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  jest.useRealTimers();
});

async function render(lang, canCreate = true, settings = {}) {
  window.history.replaceState({}, '', '/business-v2?tab=catalogue');
  localStorage.setItem('profitlens_lang', lang);
  const context = { business: { id: 'shop', ...settings.business }, permissions: { 'business.edit': Boolean(settings.onPatch), 'catalogue.create': canCreate, 'catalogue.cost': canCreate, ...settings.permissions } };
  const api = async (path, options) => {
    const url = new URL(path, 'https://app.example.test');
    paths.push(url);
    if (url.pathname.endsWith('/insights/export')) return settings.onSelectedExport(options.body);
    if (url.searchParams.get('export') === 'true' && settings.onExport) return settings.onExport();
    if (url.searchParams.get('export') === 'true') return { filename: 'products.csv', csv: 'SKU,Name\r\n001-MILK,Milk' };
    if (url.pathname.endsWith('/product-imports/template')) return { filename: 'product-import-template.' + url.searchParams.get('format'), fileBase64: btoa('template') };
    if (options?.method === 'DELETE') return settings.onDelete(url.pathname,options.body);
    if (options?.method === 'PATCH') return settings.onPatch(options.body);
    if (options?.method === 'POST') {
      expect(options.body.name).toBe('Lemon');
      return { id: 'lemon', sku: '003-LEMON', active: true };
    }
    const products = settings.products || [milk, tea, ...(refreshContext.mock.calls.length ? [{ ...milk, id: 'lemon', sku: '003-LEMON', name: 'Lemon' }] : [])];
    if (url.pathname.endsWith('/barcode')) {
      const code = url.searchParams.get('value');
      if (settings.lookup) return settings.lookup(code, options.signal);
      const found = products.find(product => product.sku === code.toUpperCase() || product.barcodes?.includes(code));
      if (!found) throw new Error('PRODUCT_NOT_FOUND');
      if (!found.active) throw new Error('PRODUCT_INACTIVE');
      return {product: found};
    }
    const term = url.searchParams.get('search')?.toLowerCase() ?? '';
    const items = url.pathname.endsWith('/references') ? [] : products.filter(product =>
      (url.searchParams.get('state')==='deleted' ? product.deletedAt : product.active || url.searchParams.get('state') === 'all') &&
      (product.name.toLowerCase().includes(term) || product.sku.toLowerCase().includes(term) || product.barcodes?.includes(term)));
    const page=Number(url.searchParams.get('page')||1);
    return { items:items.slice((page-1)*25,page*25), page, pageSize:25, total: items.length, currency:'USD' };
  };
  const c = key => businessCopy[lang][key] ?? key;
  await act(async () => root.render(<LanguageProvider><Catalogue {...{ c, lang, api, context }} reload={refreshContext} /></LanguageProvider>));
  return host.querySelector('#catalogue-search');
}

function fill(input, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function type(input, value) {
  act(() => { input.focus(); fill(input, value); });
  await act(async () => jest.advanceTimersByTime(220));
}

function press(input, key) {
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
}

test('the Arabic products toolbar keeps search, options and export together while a suggestion is selected', async () => {
  const input = await render('ar');
  const toggle = host.querySelector('button[aria-controls][aria-expanded]');
  const row = toggle.parentElement;
  expect(row.children[0].contains(input)).toBe(true);
  expect(row.children[1]).toBe(toggle);
  expect(row.children[2].querySelector('button').getAttribute('aria-label')).toBe('تصدير كل النتائج CSV');
  await type(input, 'Mil');
  expect(input.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[role="option"]').textContent).toContain('001-MILK');
  press(input, 'ArrowDown');
  expect(host.querySelector('[role="option"][aria-selected="true"]').id).toBe(input.getAttribute('aria-activedescendant'));
  await act(async () => press(input, 'Enter'));
  expect(input.value).toBe('001-MILK');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(paths.at(-1).searchParams.get('search')).toBe('001-MILK');
});

test.each(['ar', 'en'])('generated SKUs stay hidden in suggestions and after selection (%s)', async lang => {
  const sku = 'PRD-10CDFD3F-5A02-4F7D-9567-8752832BE085';
  const input = await render(lang, true, {products: [{...milk, sku}]});
  await type(input, 'Mil');
  const option = host.querySelector('[role="option"]');
  expect(option.textContent).toBe(milk.name);
  await act(async () => option.click());
  expect(input.value).toBe(milk.name);
  expect(host.textContent).not.toContain(sku);
  expect(paths.at(-1).searchParams.get('search')).toBe(sku);
});

const submit = input => act(async () => input.form.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true})));

test.each(['ar','en'])('the search field accepts exact codes and ordinary names (%s)', async lang => {
  const input = await render(lang);
  expect(host.querySelectorAll('input:not([type="checkbox"])')).toHaveLength(1);
  expect(input.labels[0].textContent).toMatch(/scan|امسح/i);
  act(() => { input.focus(); fill(input, '00456'); });
  await submit(input);
  expect(paths.some(url => url.pathname === '/businesses/shop/products/barcode' && url.searchParams.get('value') === '00456')).toBe(true);
  expect(input.form.querySelector('[role=status]').textContent).toContain('Milk');
  expect([input.selectionStart,input.selectionEnd]).toEqual([0,5]);
  await type(input, 'Mil');
  await submit(input);
  expect(input.form.querySelector('[role=alert]')).toBeNull();
  expect(input.form.querySelector('[role=option]').textContent).toContain('Milk');
  await type(input, '002-TEA');
  await submit(input);
  expect(input.form.querySelector('[role=alert]').textContent).toBe(businessCopy[lang].PRODUCT_INACTIVE);
  expect(input.form.querySelector('[role=option]').textContent).toContain('Tea');
  const reads = paths.filter(url => url.pathname.endsWith('/barcode')).length;
  await type(input, 'حليب طازج');
  await submit(input);
  expect(paths.filter(url => url.pathname.endsWith('/barcode'))).toHaveLength(reads);
  expect(input.form.querySelector('[role=alert]')).toBeNull();
});

test('a later scan wins even if the first lookup finishes last', async () => {
  let finish, firstSignal;
  const lookup = jest.fn((code, signal) => {
    if (code === '0001') {
      firstSignal = signal;
      return new Promise(resolve => { finish = () => resolve({product:milk}); });
    }
    return Promise.resolve({product:{...milk, name:'Coffee'}});
  });
  const input = await render('en', false, {lookup});
  await type(input, '0001');
  await submit(input);
  await type(input, 'COF+01/2');
  await submit(input);
  expect(firstSignal.aborted).toBe(true);
  expect(lookup.mock.calls[1][0]).toBe('COF+01/2');
  await act(async () => finish());
  expect(input.form.querySelector('[role=status]').textContent).toContain('Coffee');
  expect(document.activeElement).toBe(input);
  await type(input, 'missing');
  expect(input.form.querySelector('[role=status]').textContent).toContain('No matching products');
  expect(input.form.textContent).not.toContain('Add product');
});

test('no match opens the product form with the typed name and saves it through the catalogue', async () => {
  const input = await render('en');
  await type(input, 'Lemon');
  const add = [...input.form.querySelectorAll('button')].find(button => button.textContent === 'Add product');
  expect(add).toBeDefined();
  await act(async () => add.click());
  const name = host.querySelector('#product-name');
  expect(name.value).toBe('Lemon');
  act(() => fill(host.querySelector('#product-purchasePrice'), '1'));
  await act(async () => name.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(refreshContext).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('tbody').textContent).toContain('Lemon');
});

test('a product hidden by the active filter is still suggested instead of asking the user to add it', async () => {
  const input = await render('en');
  await type(input, 'Tea');
  expect(input.form.textContent).not.toContain('Add product');
  const suggestion = host.querySelector('[role="option"]');
  expect(suggestion.textContent).toContain('002-TEA');
  await act(async () => suggestion.click());
  expect(paths.at(-1).searchParams.get('state')).toBe('all');
  expect(host.querySelector('tbody').textContent).toContain('Tea');
});

test.each(['ar','en'])('compact catalogue keeps prices, additional barcodes and cost permissions intact (%s)',async lang=>{
 await render(lang);
 const body=host.querySelector('tbody');
 expect(body.textContent).toContain('75.00');
 expect(body.textContent).not.toContain('75.0000');
 expect(body.textContent).toContain('50.00');
 const disclosure=body.querySelector('details');
 expect(disclosure.open).toBe(false);
 act(()=>disclosure.querySelector('summary').click());
 expect(disclosure.open).toBe(true);
 expect(disclosure.textContent).toContain('00456');
 expect(disclosure.textContent).toContain('00789');
 await render(lang,false);
 expect(host.querySelector('thead').textContent).not.toContain(businessCopy[lang].purchasePrice);
 expect(host.querySelector('tbody').textContent).not.toContain('50.00');
});

test.each([
 ['20000.0000','11.0000','20000','11'],
 ['99999999999999.0100','0.0001','99999999999999.01','0.0001'],
 ['0.0000','1.2300','0','1.23'],
])('opens the product editor with exact, unpadded prices for %s and %s', async (sellingPrice,purchasePrice,sale,cost) => {
 const api=jest.fn(async()=>({items:[]}));
 const product={...milk,revision:2,sellingPrice,purchasePrice};
 await act(async()=>root.render(<LanguageProvider><ProductForm product={product} cost path="/products" api={api}
   lang="ar" c={key=>key} close={()=>{}} done={()=>{}}/></LanguageProvider>));
 const saleInput=host.querySelector('#product-sellingPrice');
 expect(saleInput.value).toBe(sale);
 expect(host.querySelector('#product-purchasePrice').value).toBe(cost);
 await act(async()=>saleInput.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledWith('/products/milk',{method:'PATCH',body:expect.objectContaining({
  revision:2,sellingPrice:sale,purchasePrice:cost,
 })});
});

test('saves normalized costs and stock without changing barcode zeros or price precision', async () => {
  const api = jest.fn(async () => ({items: []}));
  await act(async () => root.render(<LanguageProvider><ProductForm product={{...milk,revision:2}} cost
    path="/products" api={api} lang="en" c={key=>key} close={()=>{}} done={()=>{}}/></LanguageProvider>));
  const price = host.querySelector('#product-sellingPrice');
  const cost = host.querySelector('#product-purchasePrice');
  const minimum = host.querySelector('#product-minimumStock');
  act(() => fill(price, '000.0500'));
  act(() => fill(cost, '0005.0'));
  act(() => fill(minimum, '0050'));
  expect(price.form.checkValidity()).toBe(true);
  act(() => cost.focus());
  act(() => fill(cost, ''));
  expect(cost.value).toBe('');
  expect(cost.validity.valueMissing).toBe(true);
  act(() => cost.blur());
  expect(cost.value).toBe('');
  expect(price.form.checkValidity()).toBe(false);
  act(() => {cost.focus();fill(cost, '0');cost.blur();});
  expect(cost.value).toBe('0');
  expect(price.form.checkValidity()).toBe(true);
  await act(async () => price.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(api).toHaveBeenCalledWith('/products/milk',{method:'PATCH',body:expect.objectContaining({
    sellingPrice:'0.0500',purchasePrice:'0',minimumStock:'50',barcodes:milk.barcodes,
  })});
});

describe('product unit corrections', () => {
  async function editor(lang, unit='PIECE') {
    localStorage.setItem('profitlens_lang',lang);
    const items=[
      {kind:'UNIT',code:'BOTTLE',name:'Bottle',active:true},
      {kind:'UNIT',code:'BAG',name:'Bag',active:false},
    ];
    const api=jest.fn(async (path, options)=>{
      if (options.method!=='PATCH') return {items};
      return options.body;
    });
    const product={...milk,unit,revision:2};
    const done=jest.fn();
    await act(async()=>root.render(<LanguageProvider>
      <ProductForm product={product} cost={false} path="/products" api={api}
        lang={lang} c={key=>businessCopy[lang][key]??key} close={()=>{}} done={done}/>
    </LanguageProvider>));
    const select=host.querySelector('#product-unit');
    const change=value=>act(()=>{
      select.value=value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    const save=()=>act(async()=>select.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    return {api,done,select,change,save};
  }

  test.each(['ar','en'])('edits Piece to Gram without writing a cost or SKU (%s)',async lang=>{
    const {api,select,change,save,done}=await editor(lang);
    expect(select.labels[0].textContent).toBe(businessCopy[lang].unit);
    expect(select.value).toBe('PIECE');
    expect(select.querySelector('[value=BAG]')).toBeNull();
    change('GRAM');
    expect(select.selectedOptions[0].textContent).toBe(businessCopy[lang].GRAM);
    await save();
    expect(api).toHaveBeenLastCalledWith('/products/milk',{method:'PATCH',body:expect.objectContaining({unit:'GRAM',revision:2})});
    const body=api.mock.calls.at(-1)[1].body;
    expect(body).not.toHaveProperty('purchasePrice');
    expect(body).not.toHaveProperty('sku');
    expect(done).toHaveBeenCalledWith(true,body);
  });

  test('keeps an existing retired unit and allows switching to an active custom unit',async()=>{
    const {api,select,change,save}=await editor('en','BAG');
    expect(select.selectedOptions[0].textContent).toBe('Bag');
    await save();
    expect(api.mock.calls.at(-1)[1].body).not.toHaveProperty('unit');
    change('BOTTLE');
    await save();
    expect(api.mock.calls.at(-1)[1].body.unit).toBe('BOTTLE');
  });

  test('saves the corrected unit and product name in one edit',async()=>{
    const {api,change,save,done}=await editor('ar');
    act(()=>fill(host.querySelector('#product-name'),'Fresh milk'));
    change('GRAM');
    await save();
    expect(api.mock.calls.at(-1)[1].body).toMatchObject({name:'Fresh milk',unit:'GRAM'});
    expect(done).toHaveBeenCalledTimes(1);
  });
});

test('restoring an edit draft preserves the price being typed and formats the untouched price', async () => {
 const context={business:{id:'shop'},membershipId:'owner',permissions:{}};
 const product={...milk,revision:2};
 const key='profitendo:entry:v1:'+JSON.stringify(['shop','owner',{},'product:milk:2']);
 localStorage.setItem(key,JSON.stringify({version:1,values:{form:{...product,barcodes:'',sellingPrice:'9.'}}}));
 await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={context}>
   <ProductForm product={product} cost path="/products" api={async()=>({items:[]})}
     lang="en" c={key=>key} close={()=>{}} done={()=>{}}/>
 </DraftScope.Provider></LanguageProvider>));
 expect(host.querySelector('#product-sellingPrice').value).toBe('9.');
 expect(host.querySelector('#product-purchasePrice').value).toBe('50');
});

test('a restored product form reuses its submission key after an unknown response', async () => {
  const context = {business:{id:'shop'},membershipId:'owner',permissions:{}};
  const api = jest.fn(async (path,options) => {
    if (options?.method) throw new Error('NETWORK_ERROR');
    return {items:[]};
  });
  const form = () => (
    <LanguageProvider><DraftScope.Provider value={context}>
      <ProductForm cost path="/products" api={api} lang="en" c={key=>key} close={()=>{}} done={()=>{}}/>
    </DraftScope.Provider></LanguageProvider>
  );
  await act(async()=>root.render(form()));
  act(()=>{fill(host.querySelector('#product-name'),'Lemon');fill(host.querySelector('#product-purchasePrice'),'1');});
  const submit = () => act(async()=>host.querySelector('#product-name').form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await submit();
  await act(async()=>root.render(null));
  await act(async()=>root.render(form()));
  expect(host.querySelector('#product-name').value).toBe('Lemon');
  await submit();
  act(()=>fill(host.querySelector('#product-purchasePrice'),'2'));
  await submit();
  const keys=api.mock.calls.filter(([,options])=>options?.method==='POST').map(([,options])=>options.body.clientKey);
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

test('the catalogue rename action saves table and button labels together and displays them after reload', async () => {
  const onPatch=jest.fn();
  await render('ar',true,{business:{revision:3},onPatch});
  const trigger=Array.from(host.querySelectorAll('button')).find(button=>button.textContent==='إعادة تسمية أعمدة الجدول');
  act(()=>trigger.click());
  const form=document.querySelector('#label-catalogue_catalogue').form;
  act(()=>{
    fill(form.querySelector('#label-catalogue_catalogue'),'خدمات الحلاقة');
    fill(form.querySelector('#label-catalogue_productName'),'الخدمة');
    fill(form.querySelector('#label-addProduct'),'أضف حلاقة');
  });
  await act(async ()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  const patch=onPatch.mock.calls[0][0];
  expect(patch.revision).toBe(3);
  expect(patch.actionLabels.ar).toEqual({catalogue_catalogue:'خدمات الحلاقة',catalogue_productName:'الخدمة',addProduct:'أضف حلاقة'});
  await render('ar',true,{business:patch});
  expect(host.querySelector('h1,h2').textContent).toContain('خدمات الحلاقة');
  expect(host.querySelector('th').textContent).toContain('الخدمة');
  expect(Array.from(host.querySelectorAll('button')).some(button=>button.textContent.includes('أضف حلاقة'))).toBe(true);
});

test.each([false,true])('uses the standard export and import templates with custom catalogue labels enabled=%s', async custom => {
  const overrides = { catalogue_catalogue:'خدمات الحلاقة', catalogue_productName:'الخدمة',
    catalogue_exportCsv:'تصدير الخدمات', catalogue_importProducts:'استيراد الخدمات' };
  await render('ar',true,{business:{actionLabels:{ar:custom ? overrides : {}}}});
  const button = label => Array.from(document.querySelectorAll('button')).find(element =>
    element.getAttribute('aria-label') === label || element.textContent === label);
  const blobs = [];
  const downloads = [];
  const original = URL.createObjectURL;
  URL.createObjectURL = blob => { blobs.push(blob); return 'blob:test'; };
  const click = jest.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function () { downloads.push(this.download); });
  try {
    await act(async () => button(custom ? overrides.catalogue_exportCsv : 'تصدير كل النتائج CSV').click());
    await act(async () => button(custom ? overrides.catalogue_importProducts : businessCopy.ar.importProducts).click());
    await act(async () => button(businessCopy.ar.downloadImportTemplate).click());
    await act(async () => button('تنزيل قالب CSV').click());
    expect(paths.slice(-3).map(url => url.pathname + url.search)).toEqual([
      '/businesses/shop/products/insights?page=1&state=active&search=&filter=all&export=true&lang=ar',
      '/businesses/shop/product-imports/template?format=xlsx&lang=ar',
      '/businesses/shop/product-imports/template?format=csv&lang=ar',
    ]);
    expect(downloads).toEqual(['products.csv','product-import-template.xlsx','product-import-template.csv']);
    const csv = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(blobs[0]);
    });
    expect(csv).toBe('SKU,Name\r\n001-MILK,Milk');
  } finally {
    click.mockRestore();
    if (original) URL.createObjectURL = original;
    else delete URL.createObjectURL;
  }
});

test('retry after a failed export requests the CSV again', async () => {
  const onExport = jest.fn().mockRejectedValue(new Error('SERVER_UNAVAILABLE'));
  await render('en', true, {onExport});
  const exportButton = host.querySelector('button[aria-label="Export all results CSV"]');
  await act(async () => exportButton.click());
  await act(async () => host.querySelector('[role="alert"] button').click());
  expect(onExport).toHaveBeenCalledTimes(2);
});

test('selected CSV keeps choices across pages and searches and clears back to all-results export', async () => {
  const products=Array.from({length:26},(_,index)=>({...milk,id:String(index),name:'Item '+index,sku:'SKU-'+index}));
  const onSelectedExport=jest.fn().mockRejectedValue(new Error('SERVER_UNAVAILABLE'));
  const search=await render('en',true,{products,onSelectedExport});
  const pageToggle=()=>host.querySelector('thead input[type=checkbox]');
  const selectRow=()=>host.querySelector('tbody input[type=checkbox]').click();
  act(selectRow);
  expect(pageToggle().indeterminate).toBe(true);
  await act(async()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent===businessCopy.en.next).click());
  expect(pageToggle().checked).toBe(false);
  act(()=>pageToggle().click());
  expect(pageToggle().checked).toBe(true);
  await type(search,'Item 8');
  expect(pageToggle().checked).toBe(false);
  act(selectRow);
  const button=host.querySelector('button[aria-label="Export selected CSV (3)"]');
  await act(async()=>button.click());
  expect(onSelectedExport).toHaveBeenCalledWith({productIds:['0','25','8'],lang:'en'});
  expect(paths.some(url=>url.searchParams.get('export')==='true')).toBe(false);
  act(()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Clear selection').click());
  expect(pageToggle().checked).toBe(false);
  expect(host.querySelector('button[aria-label="Export all results CSV"]')).not.toBeNull();
});

test.each(['ar','en'])('scoped editor sees purchase cost without submitting a shared price (%s)',async lang=>{
 const api=jest.fn(async()=>({items:[]}));
 await act(async()=>root.render(<LanguageProvider>
   <ProductForm product={{...milk,revision:2}} cost canEditCost={false} path="/products" api={api}
     lang={lang} c={key=>businessCopy[lang][key]} close={()=>{}} done={()=>{}}/>
 </LanguageProvider>));
 const price=host.querySelector('#product-purchasePrice');
 expect(price.readOnly).toBe(true);
 expect(price.value).toBe('50');
 act(()=>fill(host.querySelector('#product-name'),'Fresh milk'));
 await act(async()=>price.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const body=api.mock.calls.at(-1)[1].body;
 expect(body.name).toBe('Fresh milk');
 expect(body).not.toHaveProperty('purchasePrice');
});

const deletionPermissions={
  'catalogue.edit':true,'catalogue.delete':true,'locations.all':true,'locations.view':true,
  'inventory.view':true,'counts.approve':true,
};
const stocked={...milk,revision:7,onHand:'250.1250',available:'250.1250',category:'Dairy'};
const deleteButton=()=>host.querySelector('button[aria-label="Delete product: Milk"],button[aria-label="حذف المنتج: Milk"]');
const dialogButtons=()=>host.querySelectorAll('[role=dialog] button:not([aria-label])');

test.each(['ar','en'])('deleting requires confirmation, clears stock selection and opens a searchable read-only history (%s)',async lang=>{
  const products=[{...stocked}];
  let finish;
  const onDelete=jest.fn(()=>new Promise(resolve=>{finish=resolve;}));
  await render(lang,true,{products,permissions:deletionPermissions,onDelete});
  act(()=>host.querySelector('tbody input[type=checkbox]').click());
  act(()=>deleteButton().click());
  const dialog=host.querySelector('[role=dialog]');
  expect(dialog.textContent).toContain('250.125');
  expect(dialog.textContent).toContain('Dairy');
  expect(dialog.textContent).toContain('Milk');
  act(()=>dialogButtons()[0].click());
  expect(onDelete).not.toHaveBeenCalled();
  expect(host.querySelector('[role=dialog]')).toBeNull();
  act(()=>deleteButton().click());
  const confirm=dialogButtons()[1];
  act(()=>{confirm.click();confirm.click();});
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onDelete).toHaveBeenCalledWith('/businesses/shop/products/milk',{revision:7,confirm:true,onHand:'250.1250'});
  expect(confirm.disabled).toBe(true);
  expect(host.querySelector('tbody').textContent).toContain('Milk');
  products[0].active=false;
  products[0].deletedAt='2026-12-22T12:00:00Z';
  await act(async()=>finish({id:'milk',deletedAt:products[0].deletedAt}));
  expect(host.querySelector('tbody').textContent).not.toContain('Milk');
  expect(host.textContent).toContain(businessCopy[lang].productDeleted);
  expect(host.textContent).not.toMatch(/Clear selection|إلغاء التحديد/);
  await act(async()=>press(host.querySelectorAll('[role="tab"]')[1],'Enter'));
  expect(paths.at(-1).searchParams.get('state')).toBe('deleted');
  expect(host.querySelector('tbody').textContent).toContain('Milk');
  expect(deleteButton()).toBeNull();
  expect(host.querySelector('input[type=checkbox]')).toBeNull();
  const search=host.querySelector('#deleted-product-search');
  await type(search,'Missing');
  expect(host.textContent).toMatch(/No matching deleted products|لا توجد منتجات محذوفة مطابقة/);
  await type(search,'00123');
  expect(host.querySelector('tbody').textContent).toContain('Milk');
});

test.each(['catalogue.delete','locations.all','locations.view','inventory.view','counts.approve'])(
  'stocked product deletion is hidden without %s',async permission=>{
    await render('en',true,{products:[stocked],permissions:{...deletionPermissions,[permission]:false}});
    expect(deleteButton()).toBeNull();
    expect(host.querySelector('button[aria-label="Edit product: Milk"]')).toBeTruthy();
  });

test('stale stock cannot be deleted again without reloading the row',async()=>{
  const onDelete=jest.fn().mockRejectedValue(new Error('REVISION_CONFLICT'));
  await render('en',true,{products:[stocked],permissions:deletionPermissions,onDelete});
  act(()=>deleteButton().click());
  await act(async()=>dialogButtons()[1].click());
  expect(host.querySelector('[role=alert]').textContent).toContain('Reload');
  expect(dialogButtons()[1].textContent).toBe(businessCopy.en.reload);
  await act(async()=>dialogButtons()[1].click());
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(host.querySelector('tbody').textContent).toContain('Milk');
});
