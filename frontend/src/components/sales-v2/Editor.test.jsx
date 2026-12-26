import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import Editor from './Editor';
import Sales from './Sales';
import Receipt from './Receipt';
import {businessCopy} from '../business-v2/copy';
import {feedbackCopy} from '../business-v2/feedbackCopy';
import {LanguageProvider} from '../../context/LanguageContext';
import {DraftScope} from '../../lib/localDraft';
jest.mock('@/lib/quantity',()=>({formatQuantity:v=>String(Number(v))}),{virtual:true});
jest.mock('@/lib/utils',()=>jest.requireActual('../../lib/utils'),{virtual:true});
jest.mock('@/components/CopyableCode',()=>({__esModule:true,default:({children})=><span>{children}</span>}),{virtual:true});
jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div>{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
global.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
let host,root,api,done;
const product={id:'p',name:'Milk',sku:'001',unit:'PIECE',sellingPrice:'2',available:'3',packs:[]};
beforeEach(()=>{let id=0;Object.defineProperty(window,'crypto',{configurable:true,value:{randomUUID:()=>`key-${++id}`}});localStorage.clear();host=document.createElement('div');document.body.append(host);root=createRoot(host);done=jest.fn();api=jest.fn(async(path,options)=>{if(options?.method)throw new Error('NETWORK_ERROR');return path.includes('/locations')?{items:[{id:'shop',name:'Shop'}],total:1,page:1,pageSize:25}:{items:[product]};});});
afterEach(()=>{act(()=>root.unmount());host.remove();});
function fill(input,value){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}
async function searchProducts(){
 jest.useFakeTimers();
 try{
  act(()=>fill(host.querySelector('#pos-barcode'),'001'));
  await act(async()=>jest.runOnlyPendingTimers());
 }finally{jest.useRealTimers();}
}
async function render(lang,c=k=>k){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><Editor context={{business:{id:'b',baseCurrency:'USD'},permissions:{}}} {...{api,done,lang,c}} close={()=>{}}/></LanguageProvider>));}
test('local-only basket rows wait for fresh availability, including a failed request and retry',async()=>{
 const shop={id:'shop',name:'Shop'};
 const context={business:{id:'b',baseCurrency:'USD'},membershipId:'member',permissions:{},activeLocation:shop,locationOptions:{items:[shop]}};
 const key='profitendo:entry:v1:'+JSON.stringify(['b','member',{},'sale:new:0']);
 localStorage.setItem(key,JSON.stringify({version:1,values:{
  shop,rows:[{...product,productId:'p',key:'row',quantity:'2',unitPrice:'2',discountPercent:'0',discountReason:''}],
  customer:'',notes:'',barcode:'',clientKey:'saved',fingerprint:null,
 }}));
 api.mockRejectedValueOnce(new Error('NETWORK_ERROR')).mockResolvedValueOnce({items:[{productId:'p',available:'1.0000'}]});
 await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={context}><Editor {...{context,api,done}} lang="en" c={k=>k} close={()=>{}}/></DraftScope.Provider></LanguageProvider>));
 const button=label=>[...host.querySelectorAll('button')].find(b=>b.textContent===label);
 expect(button('reviewSale').disabled).toBe(true);
 await act(async()=>button('retry').click());
 expect(api).toHaveBeenLastCalledWith('/businesses/b/sales/availability',{method:'POST',body:{locationId:'shop',productIds:['p']}});
 expect(host.querySelector('#sale-quantity-0').value).toBe('2');
 expect(button('reviewSale').disabled).toBe(true);
 act(()=>fill(host.querySelector('#sale-quantity-0'),'1'));
 expect(button('reviewSale').disabled).toBe(false);
});
test('a restored sale cannot use a location removed from the current assignment',async()=>{
 const context={business:{id:'b',baseCurrency:'USD'},membershipId:'member',permissions:{}};
 const key='profitendo:entry:v1:'+JSON.stringify(['b','member',{},'sale:new:0']);
 localStorage.setItem(key,JSON.stringify({version:1,values:{
  shop:{id:'old',name:'Former shop'},rows:[{...product,productId:'p',key:'row',quantity:'1',unitPrice:'2',discountPercent:'0',discountReason:''}],
  customer:'',notes:'',barcode:'',clientKey:'saved',fingerprint:null,
 }}));
 await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={context}><Editor {...{context,api,done}} lang="en" c={k=>k} close={()=>{}}/></DraftScope.Provider></LanguageProvider>));
 expect(host.textContent).not.toContain('Former shop');
 expect(host.querySelector('#pos-barcode').disabled).toBe(true);
 expect(host.querySelector('#sale-quantity-0').value).toBe('1');
 expect([...host.querySelectorAll('button')].find(b=>b.textContent==='reviewSale').disabled).toBe(true);
});
for(const lang of ['en','ar'])test(`scan, stock limit and failed save preserve sale entries (${lang})`,async()=>{
 await render(lang);const barcode=host.querySelector('#pos-barcode');expect(barcode.disabled).toBe(false);
 await act(async()=>{fill(barcode,'001');barcode.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 expect(api.mock.calls.some(([path])=>path==='/businesses/b/sales/products?locationId=shop&barcode=001')).toBe(true);
 expect(host.textContent).toContain('Milk');const quantity=host.querySelector('#sale-quantity-0');
 const review=()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='reviewSale');
 act(()=>fill(quantity,'4'));expect(review().disabled).toBe(true);
 act(()=>fill(quantity,'2'));expect(review().disabled).toBe(false);
 await act(async()=>review().closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(done).not.toHaveBeenCalled();expect(quantity.value).toBe('2');expect(host.textContent).toContain('Milk');
 const writes=api.mock.calls.filter(([,options])=>options?.method);expect(writes).toHaveLength(1);expect(writes[0][1].body.lines[0].quantity).toBe('2');
});

test.each([
 ['ar','GRAM','250','٥٠','50','200'],
 ['en','KG','2.5','.25','0.25','2.25'],
 ['ar','LITRE','3','١٫٥','1.5','1.5'],
 ['en','METRE','4.75','0.7501','0.7501','3.9999'],
])('requires an explicit measured sale and previews the exact balance (%s %s)',async(lang,unit,available,typed,quantity,remaining)=>{
 await render(lang,k=>businessCopy[lang][k]||k);
 const scanner=host.querySelector('#pos-barcode');
 const scan=async()=>{
  api.mockResolvedValueOnce({items:[{...product,unit,available}]});
  await act(async()=>{fill(scanner,'001');scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 };
 act(()=>host.querySelector('#sale-price-editing').click());
 await scan();
 const input=host.querySelector('#sale-quantity-0');
 expect(document.activeElement).toBe(input);
 expect(input.value).toBe('');
 const review=[...input.form.querySelectorAll('button')].find(b=>b.textContent===businessCopy[lang].reviewSale);
 expect(review.disabled).toBe(true);
 expect(host.querySelector('#sale-quantity-heading').parentElement).toBe(host.querySelector('#sale-discount-heading')?.parentElement??host.querySelector('#sale-price-heading').parentElement);
 for(const invalid of ['0','-1','1.00001','501','1.2.3','']){
  act(()=>fill(input,invalid));
  expect(review.disabled).toBe(true);
  await act(async()=>input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 }
 expect(api.mock.calls.filter(([,options])=>options?.method)).toHaveLength(0);
 act(()=>fill(input,typed));
 expect(input.value).toBe(quantity);
 expect(review.disabled).toBe(false);
 expect([...host.querySelectorAll('#sale-measure-info-0 bdi')].map(el=>el.textContent)).toEqual([available,remaining]);
 await scan();
 expect(input.value).toBe(quantity);
 expect(input.selectionEnd-input.selectionStart).toBe(quantity.length);
 expect(host.querySelector('#sale-quantity-1')).toBeNull();
 await act(async()=>review.click());
 const writes=api.mock.calls.filter(([,options])=>options?.method);
 expect(writes).toHaveLength(1);
 expect(writes[0][1].body.lines).toEqual([expect.objectContaining({quantity,unit,packId:null})]);
});

test.each([
 ['0.004', '$0.004', '$1.00'],
 ['0.0125', '$0.0125', '$3.13'],
 ['0.01', '$0.01', '$2.50'],
])('keeps the quoted per-gram rate %s in search and basket, rounding only the line total', async (sellingPrice, rate, total)=>{
 await render('en');
 api.mockResolvedValueOnce({items:[{...product,unit:'GRAM',available:'500',sellingPrice}]});
 await searchProducts();
 const match=host.querySelector('#sale-products-panel li button');
 expect(match.textContent).toContain(rate);
 act(()=>match.click());
 act(()=>fill(host.querySelector('#sale-quantity-0'),'250'));
 expect(host.querySelector('.sale-unit-price').textContent).toBe(rate);
 expect(host.querySelector('.sale-basket-total bdi').textContent).toBe(total);
});

test('measured base amounts and counted packs share the same available stock',async()=>{
 await render('en');
 const scanner=host.querySelector('#pos-barcode');
 const scan=async()=>{
  api.mockResolvedValueOnce({items:[{...product,unit:'GRAM',available:'250',packs:[{id:'box',name:'Box',baseQuantity:'100'}]}]});
  await act(async()=>{fill(scanner,'001');scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 };
 await scan();
 const unit=host.querySelector('#sale-unit-0');
 act(()=>{unit.value='box';unit.dispatchEvent(new Event('change',{bubbles:true}));});
 expect(host.querySelector('#sale-quantity-0').value).toBe('1');
 await scan();
 const amount=host.querySelector('#sale-quantity-0');
 expect(amount.value).toBe('');
 act(()=>fill(amount,'50'));
 expect(host.querySelector('#sale-measure-info-0').textContent).toContain('After sale: 100');
 act(()=>fill(amount,'151'));
 expect(host.querySelector('[role="alert"]').textContent).toContain('exceeds available stock');
 act(()=>host.querySelector('.sale-line-remove').click());
 expect(host.querySelector('#sale-quantity-0').value).toBe('1');
});

test('keeps Arabic price, discount and quantity entries valid before starting payment',async()=>{
 const context={business:{id:'b',baseCurrency:'SYP'},permissions:{'sales.discount':true}};
 await act(async()=>root.render(<LanguageProvider><Editor {...{context,api,done}} lang="ar" c={k=>k} close={()=>{}}/></LanguageProvider>));
 await searchProducts();
 act(()=>host.querySelector('#sale-products-panel li button').click());
 act(()=>host.querySelector('#sale-price-editing').click());
 const discount=host.querySelector('#sale-discount-0');
 const review=[...discount.form.querySelectorAll('button')].find(el=>el.textContent==='reviewSale');
 act(()=>fill(host.querySelector('#sale-price-0'),'١٢٥٠'));
 act(()=>fill(host.querySelector('#sale-quantity-0'),'٢'));
 for(const invalid of ['١٠١','100.0001','2.12345']){
  act(()=>fill(discount,invalid));
  expect(discount.getAttribute('aria-invalid')).toBe('true');
  expect(discount.getAttribute('aria-describedby')).toBe(host.querySelector('[role=alert]').id);
  expect(review.disabled).toBe(true);
  await act(async()=>discount.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 }
 expect(api.mock.calls.some(([,options])=>options?.method)).toBe(false);
 for(const valid of ['','٠','١٠٠','٥٫٥']){
  act(()=>fill(discount,valid));
  expect(review.disabled).toBe(false);
  expect(host.querySelector('[role=alert]')).toBeNull();
 }
 await act(async()=>review.click());
 const [,options]=api.mock.calls.find(([,options])=>options?.method);
 expect(options.body.lines[0]).toMatchObject({unitPriceOverride:'1250',discountPercent:'5.5',quantity:'2'});
});

test('explains fractional packs that cannot be represented in base stock units',async()=>{
 await render('en');
 const scanner=host.querySelector('#pos-barcode');
 api.mockResolvedValueOnce({items:[{...product,unit:'KG',packs:[{id:'bag',name:'500 g',baseQuantity:'0.5'}]}]});
 await act(async()=>{fill(scanner,'001');scanner.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 const unit=host.querySelector('#sale-unit-0');
 act(()=>{unit.value='bag';unit.dispatchEvent(new Event('change',{bubbles:true}));});
 const amount=host.querySelector('#sale-quantity-0');
 const review=[...amount.form.querySelectorAll('button')].find(el=>el.textContent==='reviewSale');
 act(()=>fill(amount,'0.0001'));
 expect(review.disabled).toBe(true);
 expect(amount.getAttribute('aria-describedby')).toBe(host.querySelector('[role=alert]').id);
 act(()=>fill(amount,'0.0002'));
 expect(host.querySelector('[role=alert]')).toBeNull();
 expect(review.disabled).toBe(false);
});

test('moves each scanned product to the top and selects its editable price',async()=>{
 await render('ar');
 const barcode=host.querySelector('#pos-barcode');
 async function scan(item){
  api.mockResolvedValueOnce({items:[item]});
  await act(async()=>{
   fill(barcode,item.sku);
   barcode.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
 }
 await scan(product);
 act(()=>host.querySelector('#sale-price-editing').click());
 const lipstick={...product,id:'lipstick',sku:'002',name:'حمرة صيني',sellingPrice:'1000'};
 for(const item of [lipstick,product]){
  await scan(item);
  expect(host.querySelector('#sale-line-name-0').textContent).toBe(item.name);
  const price=host.querySelector('#sale-price-0');
  expect(document.activeElement).toBe(price);
  expect([price.selectionStart,price.selectionEnd]).toEqual([0,item.sellingPrice.length]);
 }
 expect(host.querySelector('#sale-quantity-0').value).toBe('2');
 expect(host.querySelector('#sale-line-name-1').textContent).toBe(lipstick.name);
 expect(host.querySelector('#sale-quantity-2')).toBeNull();
});

test('decreasing the cart quantity from two to one replaces minus with an enabled remove button',async()=>{
 await render('en');
 const barcode=host.querySelector('#pos-barcode');
 await act(async()=>{fill(barcode,'001');barcode.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 const quantity=host.querySelector('#sale-quantity-0');
 act(()=>quantity.nextElementSibling.click());
 expect(quantity.value).toBe('2');
 const decrease=quantity.previousElementSibling;
 expect(quantity.parentElement.querySelectorAll('button')).toHaveLength(2);
 expect(decrease.textContent).toBe('−');
 act(()=>decrease.click());
 expect(quantity.value).toBe('1');
 expect(decrease.getAttribute('aria-label')).toBe('saleRemove · Milk');
 expect(decrease.querySelector('svg')).not.toBeNull();
 act(()=>decrease.click());
 expect(host.querySelector('#sale-quantity-0')).toBeNull();
 expect([...host.querySelectorAll('button')].find(b=>b.textContent==='reviewSale').disabled).toBe(true);
});

test('shows the shop’s available base quantity and unit for every catalogue row', async () => {
 const items = [
  {...product, available: '11.0000', packs:[{id:'box',name:'Box',baseQuantity:'6'}]},
  {...product, id: 'spice', unit: 'KG', available: '2.7500'},
  {...product, id: 'empty', available: '0.0000'},
 ];
 api.mockImplementation(async path => path.includes('/locations')
  ? {items: [{id: 'shop', name: 'Shop'}], total: 1, page: 1, pageSize: 25}
  : {items, total: items.length, page: 1, pageSize: 25});
 await render('ar',key=>businessCopy.ar[key]||key);
 await searchProducts();
 expect(api.mock.calls.some(([path]) => path.includes('/products?locationId=shop&'))).toBe(true);
 const rows = [...host.querySelectorAll('#sale-products-panel li button')];
 const stockLabels = rows.map(row => row.querySelector('small').textContent);
 expect(stockLabels[0]).toBe('11 قطعة');
 expect(stockLabels[1]).toBe('2.75 كيلوغرام');
 expect(stockLabels[2]).toBe('0 قطعة · نفد المخزون');
 expect(rows[2].disabled).toBe(true);
 act(()=>rows[0].click());
 act(()=>host.querySelector('[aria-controls="line-details-0"]').click());
 const details=host.querySelector('#line-details-0');
 expect(details.querySelector('select')).toBeNull();
 expect(details.textContent).not.toContain('إجمالي الكمية المتاحة في الموقع');
 expect(details.querySelector('button[aria-label*="حذف"],button[aria-label*="إزالة"]')).toBeNull();
 const quantity=host.querySelector('#sale-quantity-0');
 const remove=quantity.parentElement.querySelector('button[aria-label^="'+businessCopy.ar.saleRemove+'"]');
 expect(remove).not.toBeNull();
 act(()=>remove.click());
 expect(host.querySelector('#sale-quantity-0')).toBeNull();

});

test('editing a saved pack line retains its selected unit and total',async()=>{
 const doc={id:'old-sale',revision:2,locationId:'shop',locationName:'Shop',currency:'USD',
  lines:[{productId:'p',name:'Milk',sku:'001',unit:'PIECE',packId:'pack',packName:'Six bottles',factor:'6.0000',
   unitPrice:'2',quantity:'2',discountPercent:'0',discountReason:''}]};
 const context={business:{id:'b',baseCurrency:'USD'},permissions:{}};
 await act(async()=>root.render(<LanguageProvider><Editor {...{context,api,done,doc}} lang="en" c={k=>k} close={()=>{}}/></LanguageProvider>));
 act(()=>host.querySelector('[aria-controls="line-details-0"]').click());
 expect(host.querySelector('#sale-unit-0').value).toBe('pack');
 expect(host.querySelector('[aria-controls="line-details-0"]').textContent).toContain('Six bottles');
 const quantity=host.querySelector('#sale-quantity-0');
 act(()=>fill(quantity,'3'));
 expect(quantity.form.textContent).toContain('36.00');
 act(()=>host.querySelector('#sale-price-editing').click());
 const price=host.querySelector('#sale-price-0');
 expect(price.value).toBe('2');
 act(()=>fill(price,'2.50'));
 expect(host.querySelector('[aria-controls="line-details-0"]').textContent).toContain('45.00');
 await act(async()=>quantity.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledWith('/businesses/b/sales/old-sale',expect.objectContaining({method:'PATCH',body:expect.objectContaining({
  lines:[expect.objectContaining({packId:'pack',quantity:'3',unitPriceOverride:'2.50'})],
 })}));
});

test.each(['en','ar'])('shows products only while searching (%s)',async lang=>{
 await render(lang);
 const input=host.querySelector('#pos-barcode');
 const panel=()=>host.querySelector('#sale-products-panel');
 expect(panel()).toBeNull();
 act(()=>fill(input,'   '));
 expect(panel()).toBeNull();
 expect(api.mock.calls.some(([path])=>path.includes('/products?'))).toBe(false);
 await searchProducts();
 expect(api.mock.calls.some(([path])=>path.endsWith('&search=001'))).toBe(true);
 act(()=>panel().querySelector('li button').click());
 expect(host.querySelector('#sale-quantity-0').value).toBe('1');
 expect(input.value).toBe('');
 expect(document.activeElement).toBe(input);
 expect(panel()).toBeNull();
 expect(host.querySelector('button[aria-controls="sale-products-panel"]')).toBeNull();
});

test('retains a failed or ambiguous scan for selection without adding a basket line',async()=>{
 await render('en');
 const input=host.querySelector('#pos-barcode');
 expect(input.maxLength).toBe(128);
 const code='0'.repeat(128);
 for(const result of ['NETWORK_ERROR','ambiguous']){
  if(result==='ambiguous')api.mockResolvedValueOnce({items:[product,{...product,id:'other'}]});
  else api.mockRejectedValueOnce(new Error(result));
  await act(async()=>{fill(input,code);input.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  expect(input.value).toBe(code);
  expect(host.querySelector('#sale-quantity-0')).toBeNull();
 }
});

test('a zero-priced gram sale accepts 02 as 2 and submits the same values used for the total', async () => {
 await render('ar');
 act(()=>host.querySelector('#sale-price-editing').click());
 api.mockResolvedValueOnce({items:[{...product,unit:'GRAM',sellingPrice:'0',available:'250'}]});
 await searchProducts();
 act(()=>host.querySelector('#sale-products-panel li button').click());
 const price=host.querySelector('#sale-price-0');
 const quantity=host.querySelector('#sale-quantity-0');
 const review=host.querySelector('.sale-basket-total button');
 act(()=>fill(quantity,'٠٠٥٠'));
 expect(quantity.value).toBe('50');
 act(()=>price.focus());
 expect(price.value).toBe('0');
 act(()=>fill(price,'02'));
 expect(price.value).toBe('2');
 expect(price.validity.valid).toBe(true);
 expect(price.getAttribute('aria-invalid')).toBe('false');
 expect(host.querySelector('.sale-basket-total').textContent).toContain('100.00');
 expect(review.disabled).toBe(false);
 act(()=>fill(price,''));
 expect(price.value).toBe('');
 expect(review.disabled).toBe(true);
 act(()=>price.blur());
 expect(price.value).toBe('0');
 act(()=>fill(price,'٠٠٫٠٥'));
 expect(price.value).toBe('0.05');
 expect(host.querySelector('.sale-basket-total').textContent).toContain('2.50');
 act(()=>fill(price,'02'));
 act(()=>quantity.focus());
 act(()=>fill(quantity,''));
 expect(quantity.value).toBe('');
 act(()=>quantity.blur());
 expect(quantity.value).toBe('0');
 expect(review.disabled).toBe(true);
 act(()=>fill(quantity,'0050'));
 await act(async()=>review.click());
 const writes=api.mock.calls.filter(([,options])=>options?.method);
 expect(writes).toHaveLength(1);
 expect(writes[0][1].body.lines[0]).toMatchObject({unitPriceOverride:'2',quantity:'50',unit:'GRAM'});
});

test('edits a basket price, validates it against cashier permissions and can restore catalogue pricing',async()=>{
 await render('en');
 await searchProducts();
 await act(async()=>host.querySelector('#sale-products-panel li button').click());
 act(()=>host.querySelector('#sale-price-editing').click());
 const review=[...host.querySelectorAll('button')].find(el=>el.textContent==='reviewSale');
 const price=host.querySelector('#sale-price-0');
 const heading=host.querySelector('[aria-controls="line-details-0"]');
 act(()=>price.focus());
 expect(price.closest('[hidden]')).toBeNull();
 expect(document.activeElement).toBe(price);
 expect(price.selectionStart).toBe(price.selectionEnd);
 expect(heading.getAttribute('aria-expanded')).toBe('false');
 for(const value of ['', '-1', '0.99', '2.00001']){
  act(()=>fill(price,value));
  expect(review.disabled).toBe(true);
 }
 act(()=>fill(price,'3.50'));
 expect(heading.textContent).toContain('3.50');
 expect(heading.getAttribute('aria-expanded')).toBe('false');
 await act(async()=>review.click());
 const writes=()=>api.mock.calls.filter(([,options])=>options?.method);
 expect(writes()[0][1].body.lines[0].unitPriceOverride).toBe('3.50');
 act(()=>fill(price,'2.0000'));
 await act(async()=>review.click());
 expect(writes()[1][1].body.lines[0]).not.toHaveProperty('unitPriceOverride');
 expect(writes()[1][1].body.clientKey).not.toBe(writes()[0][1].body.clientKey);
});

test('cashier pricing follows the saved business setting and turning editing off restores catalogue prices',async()=>{
 const context={role:'CASHIER',business:{id:'b',baseCurrency:'USD',allowCashierPriceChanges:false},permissions:{'sales.create':true}};
 const view=()=> <LanguageProvider><Editor {...{context,api,done}} lang="en" c={k=>k} close={()=>{}}/></LanguageProvider>;
 await act(async()=>root.render(view()));
 await searchProducts();
 await act(async()=>host.querySelector('#sale-products-panel li button').click());
 expect(host.textContent).toContain('Fixed prices');
 expect(host.querySelector('#sale-price-editing')).toBeNull();
 expect(host.querySelector('#sale-price-0')).toBeNull();
 context.business.allowCashierPriceChanges=true;
 await act(async()=>root.render(view()));
 const toggle=host.querySelector('#sale-price-editing');
 expect(toggle.getAttribute('aria-checked')).toBe('false');
 act(()=>toggle.click());
 act(()=>fill(host.querySelector('#sale-price-0'),'1.25'));
 act(()=>fill(host.querySelector('#sale-quantity-0'),'2'));
 const review=[...host.querySelectorAll('button')].find(el=>el.textContent==='reviewSale');
 await act(async()=>review.click());
 const writes=()=>api.mock.calls.filter(([,options])=>options?.method);
 expect(writes()[0][1].body.lines[0].unitPriceOverride).toBe('1.25');
 act(()=>toggle.click());
 expect(host.querySelector('#sale-price-0')).toBeNull();
 expect(host.querySelector('#sale-quantity-0').value).toBe('2');
 await act(async()=>review.click());
 expect(writes()[1][1].body.lines[0]).not.toHaveProperty('unitPriceOverride');
 act(()=>toggle.click());
 expect(host.querySelector('#sale-price-0').value).toBe('2');
});

test('lowering the unit price replaces a manual discount and updates the percentage from the catalogue price',async()=>{
 const context={role:'OWNER',business:{id:'b',baseCurrency:'SYP'},permissions:{'sales.discount':true}};
 api.mockImplementation(async(path,options)=>{
  if(options?.method)throw new Error('NETWORK_ERROR');
  return path.includes('/locations')?{items:[{id:'shop',name:'Shop'}],total:1,page:1,pageSize:25}:{items:[{...product,sellingPrice:'100000'}]};
 });
 await act(async()=>root.render(<LanguageProvider><Editor {...{context,api,done}} lang="ar" c={k=>k} close={()=>{}}/></LanguageProvider>));
 await searchProducts();
 act(()=>host.querySelector('#sale-products-panel li button').click());
 act(()=>host.querySelector('#sale-price-editing').click());
 const price=host.querySelector('#sale-price-0'), rate=()=>host.querySelector('#sale-discount-0');
 expect(host.querySelector('#sale-notes')).toBeNull();
 const heading=host.querySelector('[aria-controls="line-details-0"]');
 act(()=>heading.click());
 act(()=>fill(rate(),'10'));
 act(()=>heading.click());
 act(()=>fill(price,'80000'));

 expect(rate().value).toBe('20');expect(rate().readOnly).toBe(true);
 expect(host.querySelector('#sale-reason-0').required).toBe(false);
 expect(heading.getAttribute('aria-expanded')).toBe('false');
 expect(heading.textContent).toContain('80,000');
 expect(rate().closest('[hidden]')).toBeNull();
 await act(async()=>price.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const [,opts]=api.mock.calls.find(([,opts])=>opts?.method);
 expect(opts.body.lines[0]).toMatchObject({unitPriceOverride:'80000',discountPercent:'0',discountReason:''});
 act(()=>fill(price,'70000'));expect(rate().value).toBe('30');
 act(()=>fill(price,'0'));expect(rate().value).toBe('100');
 act(()=>fill(price,'100000'));expect(rate().value).toBe('0');expect(rate().readOnly).toBe(false);
 act(()=>fill(price,'110000'));expect(rate().readOnly).toBe(false);
});

test('a product with a zero catalogue price keeps its manual discount as the entered price changes',async()=>{
 const context={role:'OWNER',business:{id:'b',baseCurrency:'SYP'},permissions:{'sales.discount':true}};
 api.mockImplementation(async(path,options)=>{
  if(options?.method)throw new Error('NETWORK_ERROR');
  return path.includes('/locations')?{items:[{id:'shop',name:'Shop'}],total:1,page:1,pageSize:25}:{items:[{...product,sellingPrice:'0.0000'}]};
 });
 await act(async()=>root.render(<LanguageProvider><Editor {...{context,api,done}} lang="en" c={k=>k} close={()=>{}}/></LanguageProvider>));
 await searchProducts();
 act(()=>host.querySelector('#sale-products-panel li button').click());
 act(()=>host.querySelector('#sale-price-editing').click());
 const price=host.querySelector('#sale-price-0');
 act(()=>fill(price,'100000'));
 act(()=>host.querySelector('[aria-controls="line-details-0"]').click());

 const manual=host.querySelector('#sale-discount-0');
 expect(manual.readOnly).toBe(false);
 act(()=>fill(manual,'5'));
 act(()=>fill(host.querySelector('#sale-reason-0'),'Approved discount'));
 act(()=>fill(price,'80000'));
 expect(manual.value).toBe('5');
 expect(host.querySelector('#sale-summary-discount-0')).toBeNull();
 await act(async()=>price.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const [,opts]=api.mock.calls.find(([,opts])=>opts?.method);
 expect(opts.body.lines[0]).toMatchObject({unitPriceOverride:'80000',discountPercent:'5'});
});

test.each([['FULLY_RETURNED','مرتجع كامل'],['PARTIALLY_RETURNED','مرتجع جزئي']])('shows the approved return status %s in sales history and on the original receipt',async(invoiceStatus,label)=>{
 const doc={id:'s',reference:'SALE-42',status:'COMPLETED',invoiceStatus,currency:'SYP',currencyDigits:0,total:'0',subtotal:'0',locationName:'Shop',lines:[],capabilities:{}};
 const context={business:{id:'b'},permissions:{'returns.create':true,'returns.view':true}};
 api.mockImplementation(async path=>path.endsWith('/s')?doc:{items:[doc],page:1,pageSize:25,total:1});
 await act(async()=>root.render(<LanguageProvider><Sales {...{api,context}} c={key=>businessCopy.ar[key]} lang="ar"/></LanguageProvider>));
 const row=host.querySelector('tbody tr');
 expect(row.textContent).toContain(label);
 expect(row.textContent).not.toContain('مكتمل');
 await act(async()=>row.querySelector('button').click());
 const receipt=host.querySelector('[data-testid="sale-receipt"]');
 expect(receipt.querySelector('header .rounded-full').textContent).toBe(label);
 expect(receipt.textContent).not.toContain('ملغي');
 expect(receipt.textContent).not.toContain('مكتمل');
 expect(host.textContent.includes('إلغاء الفاتورة')).toBe(invoiceStatus==='PARTIALLY_RETURNED');
});
test.each(['UTC','Asia/Dubai'])('invoice timestamps use the shop zone %s', timezone=>{
 const createdAt='2026-12-04T22:19:14.623Z';
 const doc={reference:'SALE-42',status:'DRAFT',timezone,createdAt,lines:[],currency:'SYP',subtotal:'0',total:'0'};
 act(()=>root.render(<Receipt doc={doc} c={key=>key} lang="ar"/>));
 const timestamp=host.querySelector('time');
 expect(timestamp.dateTime).toBe(createdAt);
 const local = new Date(createdAt);
 const date = local.toLocaleDateString('en-GB',{timeZone:timezone,day:'2-digit',month:'2-digit',year:'numeric'});
 const time = local.toLocaleTimeString('ar',{timeZone:timezone,timeStyle:'short',numberingSystem:'latn'});
 expect(timestamp.textContent).toBe(date+'، '+time);
});
test('sales default to the business day and filter every page by both dates and status',async()=>{
 jest.useFakeTimers();
 try{
  jest.setSystemTime(new Date('2026-12-04T21:00:00Z'));
  const context={business:{id:'b',timezone:'Asia/Dubai'},permissions:{}};
  const row={id:'s',reference:'SALE-42',currency:'USD',total:'10',status:'COMPLETED',createdAt:'2026-12-03T18:00:00Z',completedAt:'2026-12-04T20:15:00Z'};
  api.mockImplementation(async path=>{
   const query=new URL(path,'https://example.test').searchParams;
   return {items:[row],page:Number(query.get('page')),pageSize:25,total:51,salesTotals:[{currency:'USD',currencyDigits:2,value:query.get('invoiceStatus')==='DRAFT'?'0':'510'}]};
  });
  await act(async()=>root.render(<LanguageProvider><Sales {...{api,context}} c={key=>key} lang="en"/></LanguageProvider>));
  const from=host.querySelector('#sales-from'),to=host.querySelector('#sales-to'),status=host.querySelector('#sales-status');
  const lastPath=()=>api.mock.calls.at(-1)[0];
  expect(lastPath()).toBe('/businesses/b/sales?page=1&from=2026-12-05&to=2026-12-05');
  const headerAmount=()=>host.querySelector('header bdi')?.textContent;
  expect(headerAmount()).toBe('$510.00');
  expect(from.value).toBe('2026-12-05');
  expect(to.value).toBe(from.value);
  expect(host.querySelector('time').textContent).toBe(to.value);
  expect(host.querySelector('time').dateTime).toBe(row.completedAt);
  const next=()=>[...host.querySelectorAll('button')].find(el=>el.textContent==='next').click();
  await act(async()=>next());
  expect(lastPath()).toBe('/businesses/b/sales?page=2&from=2026-12-05&to=2026-12-05');
  await act(async()=>fill(from,'2026-12-01'));
  expect(lastPath()).toBe('/businesses/b/sales?page=1&from=2026-12-01&to=2026-12-05');
  await act(async()=>fill(to,'2026-12-03'));
  await act(async()=>{status.value='DRAFT';status.dispatchEvent(new Event('change',{bubbles:true}));});
  await act(async()=>next());
  expect(lastPath()).toBe('/businesses/b/sales?page=2&from=2026-12-01&to=2026-12-03&invoiceStatus=DRAFT');
  expect(headerAmount()).toBe('$0.00');
  const requestCount=api.mock.calls.length;
  await act(async()=>fill(to,'2026-11-30'));
  expect(api.mock.calls).toHaveLength(requestCount);
  expect(host.querySelector('#sales-date-error')).not.toBeNull();
  expect(headerAmount()).toBeUndefined();
  expect(host.querySelector('tbody tr time')).toBeNull();
  await act(async()=>fill(to,''));
  expect(lastPath()).toBe('/businesses/b/sales?page=1&from=2026-12-01&invoiceStatus=DRAFT');
  jest.setSystemTime(new Date('2026-12-05T19:59:59Z'));
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(from.value).toBe('2026-12-01');
  await act(async()=>fill(from,''));
  expect(lastPath()).toBe('/businesses/b/sales?page=1&invoiceStatus=DRAFT');
  await act(async()=>fill(to,'2026-12-05'));
  expect(lastPath()).toBe('/businesses/b/sales?page=1&to=2026-12-05&invoiceStatus=DRAFT');
  await act(async()=>fill(from,'2026-12-05'));
  await act(async()=>next());
  await act(async()=>jest.advanceTimersByTime(1000));
  expect(lastPath()).toBe('/businesses/b/sales?page=1&from=2026-12-06&to=2026-12-06&invoiceStatus=DRAFT');
 }finally{jest.useRealTimers();}
});

test.each(['close','saleEdit'])('opens a separate payment review, returns via %s and retries the same checkout safely',async backAction=>{
 let revision=0, failPayment=true;
 const writes=[];
 api.mockImplementation(async (url, options)=>{
  if(!options?.method){
   if(url.includes('/locations?'))return {items:[{id:'shop',name:'Shop'}],total:1,page:1,pageSize:25};
   if(url.includes('/products?'))return {items:[product],total:1,page:1,pageSize:25};
   return {items:[],total:0,page:1,pageSize:25};
  }
  writes.push([url,options]);
  const checkout=url.endsWith('/checkout');
  if(checkout&&failPayment){failPayment=false;throw Error('NETWORK_ERROR');}
  const quantity=checkout?'2':options.body.lines[0].quantity;
  const total=String(Number(quantity)*2);
  return {id:'id1',revision:++revision,status:checkout?'COMPLETED':'DRAFT',locationId:'shop',locationName:'Shop',
   reference:'SALE-1',currency:'USD',total,subtotal:total,discount:'0',
   lines:[{id:'line',productId:product.id,name:'Milk',quantity,unitPrice:'2',unit:'PIECE',total}],
   capabilities:{checkout:!checkout,edit:!checkout}};
 });
 const context={business:{id:'b',baseCurrency:'USD'},permissions:{'sales.create':true}};
 await act(async()=>root.render(<LanguageProvider><Sales {...{api,context}} lang="en" c={k=>k} initialAction="new"/></LanguageProvider>));
 const button=label=>[...host.querySelectorAll('button')].find(el=>el.textContent===label);
 await searchProducts();
 await act(async()=>host.querySelector('#sale-products-panel li button').click());
 const expectReview=()=>{
  expect(host.querySelector('[data-testid="sale-receipt"]')).not.toBeNull();
  expect(host.querySelector('#sale-method')).not.toBeNull();
  expect(host.querySelector('#sale-basket-heading, #sale-products-heading, #pos-barcode')).toBeNull();
 };
 await act(async()=>button('reviewSale').click());
 expectReview();
 const section=host.querySelector('#sale-notes').closest('details');
 expect(section.querySelector('summary').textContent).toBe('Customer and notes');
 expect(section.querySelector('[id*="discount"]')).toBeNull();
 act(()=>section.querySelector('summary').click());
 await act(async()=>fill(host.querySelector('#sale-customer'),'Sara'));
 await act(async()=>fill(host.querySelector('#sale-notes'),'Delivery'));
 expect(host.querySelector('#sale-received').value).toBe('2');
 expect(writes.map(([url])=>url)).toEqual(['/businesses/b/sales']);
 await act(async()=>button(backAction).click());
 expect(host.querySelector('#sale-method')).toBeNull();
 expect(host.querySelector('[data-testid="sale-receipt"]')).toBeNull();
 expect(host.querySelector('#sale-products-heading')).not.toBeNull();
 expect(host.querySelector('#sale-quantity-0').value).toBe('1');
 await act(async()=>fill(host.querySelector('#sale-quantity-0'),'4'));
 expect(button('refreshSale').disabled).toBe(true);
 await act(async()=>fill(host.querySelector('#sale-quantity-0'),'2'));
 await act(async()=>button('refreshSale').click());
 expect(writes[1][0]).toBe('/businesses/b/sales/id1');
 expect(writes[1][1].method).toBe('PATCH');
 expect(host.querySelector('#sale-notes').value).toBe('Delivery');
 expect(host.querySelector('#sale-received').value).toBe('4');
 await act(async()=>button('completeSale').click());
 expectReview();
 await act(async()=>button('completeSale').click());
 expect(writes.slice(2).map(([url])=>url)).toEqual(Array(2).fill('/businesses/b/sales/id1/checkout'));
 expect(writes[2][1].body).toEqual(writes[3][1].body);
 expect(writes[3][1].body).toMatchObject({expectedTotal:'4',revision:2,confirm:true,customerDetails:{customerName:'Sara',notes:'Delivery'}});
 expect(button('printReceipt')).toBeDefined();
 expect(host.querySelector('#sale-basket-heading, #sale-products-heading, #sale-method')).toBeNull();
 expect(api.mock.calls.some(([url])=>url.startsWith('/businesses/b/sales?'))).toBe(false);
});

test.each(['en','ar'])('invoice editor blocks future days on the reporting clock (%s)',async lang=>{
 jest.useFakeTimers();
 try{
  jest.setSystemTime(new Date('2026-12-21T21:00:00Z'));
  localStorage.setItem('profitlens_lang',lang);
  const doc={id:'s',reference:'SALE-42',status:'DRAFT',timezone:'Asia/Dubai',createdAt:new Date().toISOString(),
    currency:'USD',total:'0',subtotal:'0',locationName:'Shop',lines:[],capabilities:{edit:true}};
  const context={business:{id:'b',timezone:'UTC',reportingTimezone:'Asia/Dubai'},permissions:{}};
  api.mockImplementation(async path=>path.endsWith('/s')?doc:{items:[doc],page:1,pageSize:25,total:1});
  await act(async()=>root.render(<LanguageProvider><Sales {...{api,context,lang}} c={key=>businessCopy[lang][key]}/></LanguageProvider>));
  await act(async()=>host.querySelector('tbody tr button').click());
  act(()=>host.querySelector('button[aria-label="'+(lang==='ar'?'تعديل تاريخ الفاتورة':'Edit invoice date')+'"]').click());
  const field=host.querySelector('input[type="datetime-local"]');
  const save=[...host.querySelectorAll('button')].find(b=>b.textContent===(lang==='ar'?'حفظ':'Save'));
  expect(field.max).toBe('2026-12-22T23:59');
  act(()=>fill(field,'2026-12-23T00:00'));
  expect(save.disabled).toBe(true);
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  act(()=>fill(field,'2026-12-22T12:00'));
  expect(save.disabled).toBe(false);
 }finally{jest.useRealTimers();}
});

async function openCompletedReceipt(lang='en',options={}){
 localStorage.setItem('profitlens_lang',lang);
 const doc={id:'s',reference:'SALE-42',status:'COMPLETED',timezone:'Asia/Dubai',completedAt:'2025-03-05T22:15:00Z',
   invoiceDay:'2025-03-06',revision:4,currency:'USD',total:'8',subtotal:'8',locationName:'Shop',lines:[],
   capabilities:{editInvoiceDate:true},...options};
 const context={business:{id:'b',timezone:'UTC'},permissions:{'sales.view':true}};
 api.mockImplementation(async path=>path.endsWith('/s')?doc:{items:[doc],page:1,pageSize:25,total:1});
 const url=window.location.href;
 window.history.replaceState(null,'','/business-v2');
 try{
  await act(async()=>root.render(<LanguageProvider><DraftScope.Provider value={{...context,membershipId:'m'}}>
   <Sales {...{api,context,lang}} c={key=>businessCopy[lang][key]}/>
  </DraftScope.Provider></LanguageProvider>));
 }finally{window.history.replaceState(null,'',url);}
 await act(async()=>host.querySelector('tbody tr button').click());
 return doc;
}
const dateButton=()=>host.querySelector('article button');
const invoiceField=()=>host.querySelector('input[type="datetime-local"]');
const dateReason=()=>host.querySelector('#sale-date-reason');
const saveDate=()=>dateReason().form.querySelector('button[type=submit]');

test.each(['ar','en'])('corrects a paid receipt twice with the new revision and reloads the list (%s)',async lang=>{
 const doc=await openCompletedReceipt(lang);
 const stamp=()=>host.querySelector('article time').dateTime;
 expect(host.querySelector('#sale-method')).toBeNull();
 expect(dateButton().classList.contains('print:hidden')).toBe(true);
 act(()=>dateButton().click());
 expect(invoiceField().value).toBe('2025-03-06T02:15');
 act(()=>fill(dateReason(),'Correct date'));
 expect(saveDate().disabled).toBe(true);
 act(()=>fill(invoiceField(),'2025-03-03T08:30'));
 act(()=>fill(dateReason(),' a '));
 expect(saveDate().disabled).toBe(true);
 act(()=>fill(dateReason(),'  Correct date  '));
 const corrected={...doc,invoiceDate:'2025-03-03T04:30:00Z',invoiceDay:'2025-03-03',revision:5};
 api.mockResolvedValueOnce(corrected);
 await act(async()=>saveDate().click());
 expect(api).toHaveBeenLastCalledWith('/businesses/b/sales/s/invoice-date',{
   method:'PATCH',body:{revision:4,invoiceDate:'2025-03-03T08:30',reason:'Correct date',confirm:true},
 });
 expect(stamp()).toBe(corrected.invoiceDate);
 act(()=>dateButton().click());
 expect(invoiceField().value).toBe('2025-03-03T08:30');
 expect(dateReason().value).toBe('');
 act(()=>fill(invoiceField(),'2025-03-04T00:30'));
 act(()=>fill(dateReason(),'Correct once more'));
 const final={...corrected,invoiceDate:'2025-03-03T20:30:00Z',invoiceDay:'2025-03-04',revision:6};
 api.mockResolvedValueOnce(final);
 await act(async()=>saveDate().click());
 expect(api.mock.calls.at(-1)[1].body).toMatchObject({revision:5,invoiceDate:'2025-03-04T00:30'});
 expect(stamp()).toBe(final.invoiceDate);
 expect(Object.keys(localStorage).some(k=>k.includes('checkout:'))).toBe(false);
 api.mockResolvedValueOnce({items:[final],page:1,pageSize:25,total:1});
 await act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===businessCopy[lang].close).click());
 expect(api.mock.calls.at(-1)[0]).toMatch(/^\/businesses\/b\/sales\?/);
 expect(host.querySelector('tbody time').dateTime).toBe(final.invoiceDate);
});

test('paid receipt editing requires the dedicated capability',async()=>{
 await openCompletedReceipt('en',{capabilities:{editInvoiceDate:false}});
 expect(dateButton()).toBeNull();
 expect(host.querySelector('article time')).not.toBeNull();
});

test('retains a correction through owner PIN unlock and a closed period, then reloads on conflict',async()=>{
 const doc=await openCompletedReceipt();
 act(()=>dateButton().click());
 act(()=>fill(invoiceField(),'2025-03-03T08:30'));
 act(()=>fill(dateReason(),'Correct date'));
 api.mockRejectedValueOnce(Error('OWNER_PIN_REQUIRED'));
 await act(async()=>saveDate().click());
 const pin=host.querySelector('#owner-pin-unlock');
 api.mockResolvedValueOnce({enabled:true});
 await act(async()=>fill(pin,'123456'));
 expect(api.mock.calls.at(-1)[0]).toBe('/businesses/b/owner-pin/unlock');
 expect(invoiceField().value).toBe('2025-03-03T08:30');
 expect(dateReason().value).toBe('Correct date');
 api.mockRejectedValueOnce(Error('PERIOD_CLOSED'));
 await act(async()=>saveDate().click());
 expect(host.querySelector('[role=alert]').textContent).toContain('accounting period is closed');
 expect(host.querySelector('article time').dateTime).toBe(doc.completedAt);
 act(()=>fill(invoiceField(),'2025-03-04T08:30'));
 api.mockRejectedValueOnce(Error('REVISION_CONFLICT'));
 await act(async()=>saveDate().click());
 expect(invoiceField().disabled).toBe(true);
 const reload=()=>[...host.querySelectorAll('button')].find(b=>b.textContent===businessCopy.en.reload).click();
 api.mockRejectedValueOnce(Error('NETWORK_ERROR'));
 await act(async()=>reload());
 expect(invoiceField().disabled).toBe(true);
 const current={...doc,revision:5,invoiceDate:'2025-03-04T09:30:00Z'};
 api.mockResolvedValueOnce(current);
 await act(async()=>reload());
 expect(api).toHaveBeenLastCalledWith('/businesses/b/sales/s');
 expect(host.querySelector('article time').dateTime).toBe(current.invoiceDate);
});

test.each(['en','ar'])('explains date limits without changing a paid receipt on rejection (%s)',async lang=>{
 const doc=await openCompletedReceipt(lang);
 act(()=>dateButton().click());
 act(()=>fill(invoiceField(),'2025-03-03T08:30'));
 act(()=>fill(dateReason(),'Correct date'));
 for(const code of ['INVOICE_BEFORE_OPENING','INVOICE_AFTER_RETURN','INVOICE_UNCHANGED']){
  api.mockRejectedValueOnce(Error(code));
  await act(async()=>saveDate().click());
  const key=code==='INVOICE_BEFORE_OPENING'?'CORRECTION_BEFORE_OPENING':code;
  expect(host.querySelector('[role=alert]').textContent).toContain(businessCopy[lang][key]);
  expect(host.querySelector('article time').dateTime).toBe(doc.completedAt);
 }
});

test.each(['en','ar'])('identifies the ledger start and refreshes a newly locked day without losing the correction (%s)',async lang=>{
 const ar=lang==='ar';
 const doc=await openCompletedReceipt(lang,{ledger_start:'2025-03-05',ledger_start_confirmed:false});
 act(()=>dateButton().click());
 expect(invoiceField().hasAttribute('aria-describedby')).toBe(false);
 act(()=>fill(invoiceField(),'2025-03-03T08:30'));
 act(()=>fill(dateReason(),'Correct date'));
 const hint=host.querySelector('#invoice-ledger-start');
 expect(invoiceField().getAttribute('aria-describedby')).toBe(hint.id);
 expect(hint.textContent).toContain(ar?'05/03/2025':'2025-03-05');
 expect(hint.textContent).toContain(ar?'دليل الحسابات':'Chart of accounts');
 expect(saveDate().disabled).toBe(false);
 api.mockRejectedValueOnce(Error('INVOICE_BEFORE_OPENING'))
   .mockResolvedValueOnce({...doc,ledger_start:'2025-03-04',ledger_start_confirmed:true});
 await act(async()=>saveDate().click());
 expect(api).toHaveBeenLastCalledWith('/businesses/b/sales/s');
 const alert=host.querySelector('[role=alert]').textContent;
 expect(alert).toContain(ar?'04/03/2025':'2025-03-04');
 expect(alert).toContain(ar?'مثبّت':'locked');
 expect(alert).not.toContain(ar?'دليل الحسابات':'Chart of accounts');
 expect(invoiceField().value).toBe('2025-03-03T08:30');
 expect(dateReason().value).toBe('Correct date');
 act(()=>fill(invoiceField(),'2025-03-04T00:00'));
 expect(host.querySelector('[role=alert],#invoice-ledger-start')).toBeNull();
 expect(saveDate().disabled).toBe(false);
});

test('an original day before the ledger start is explained even if the new day is valid',async()=>{
 const doc=await openCompletedReceipt('en',{invoiceDay:'2025-03-06T00:00:00.000Z',ledger_start:'2025-03-10',ledger_start_confirmed:false});
 act(()=>dateButton().click());
 act(()=>fill(invoiceField(),'2025-03-12T10:00'));
 act(()=>fill(dateReason(),'Correct date'));
 expect(host.querySelector('#invoice-ledger-start').textContent).toContain('original invoice date 2025-03-06');
 api.mockRejectedValueOnce(Error('INVOICE_BEFORE_OPENING')).mockRejectedValueOnce(Error('NETWORK_ERROR'));
 await act(async()=>saveDate().click());
 expect(host.querySelector('[role=alert]').textContent).toContain('2025-03-10');
 expect(host.querySelector('article time').dateTime).toBe(doc.completedAt);
 expect(api.mock.calls.filter(([,options])=>options?.method==='PATCH')).toHaveLength(1);
});

test('a draft date before opening can be moved to the first valid day',async()=>{
 await openCompletedReceipt('en',{status:'DRAFT',capabilities:{edit:true},createdAt:'2025-03-05T22:15:00Z',
   completedAt:null,invoiceDay:null,ledger_start:'2025-03-10',ledger_start_confirmed:true});
 act(()=>dateButton().click());
 expect(host.querySelector('#invoice-ledger-start').textContent).toContain('Choose that day or a later date');
 act(()=>fill(invoiceField(),'2025-03-10T00:00'));
 expect(host.querySelector('#invoice-ledger-start')).toBeNull();
 expect(invoiceField().form.querySelector('button[type=submit]').disabled).toBe(false);
});

test.each(['ar','en'])('preserves the uncertain correction warning through a failed reload (%s)',async lang=>{
 const doc=await openCompletedReceipt(lang);
 act(()=>dateButton().click());
 act(()=>fill(invoiceField(),'2025-03-03T08:30'));
 act(()=>fill(dateReason(),'Receipt checked'));
 api.mockRejectedValueOnce(Error('SAVE_UNCONFIRMED'));
 await act(async()=>saveDate().click());
 const reload=()=>[...dateReason().form.querySelectorAll('button')].find(b=>b.textContent===businessCopy[lang].reload).click();
 api.mockRejectedValueOnce(Error('NETWORK_ERROR'));
 await act(async()=>reload());
 const message=host.querySelector('[role=alert]').textContent;
 expect(message).toContain(feedbackCopy[lang].SAVE_UNCONFIRMED);
 expect(message).toContain(feedbackCopy[lang].NETWORK_ERROR);
 expect(invoiceField().disabled).toBe(true);
 expect(dateReason().value).toBe('Receipt checked');
 api.mockResolvedValueOnce({...doc,revision:5,invoiceDate:'2025-03-03T04:30:00Z'});
 await act(async()=>reload());
 expect(api.mock.calls.filter(([,opts])=>opts?.method==='PATCH')).toHaveLength(1);
 expect(host.querySelector('article time').dateTime).toBe('2025-03-03T04:30:00Z');
});
