import CustomerLink from '../loyalty/CustomerLink';
import {PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {basketTotal} from './basketTotal';
import {currencyFormatter} from '../../lib/currencyFormat';
import {DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem} from '../ui/dropdown-menu';
import SaleCatalog from './SaleCatalog';
import { Switch } from '../ui/switch';
import { useResource } from '../business-v2/useBusinessApi';
import {OptionalFields} from '../business-v2/Disclosure';
import { selectInputOnFocus } from '../../lib/selectInputOnFocus';
import { Barcode, ChevronDown, LockKeyhole, Plus, ShoppingBasket, ShoppingCart, Store, Trash2, X } from 'lucide-react';
import useLocationOptions from '../business-v2/useLocationOptions';
import { formatQuantity } from '@/lib/quantity';
import CopyableCode from '@/components/CopyableCode';
import { percentageRow, discountPayload, priceDiscountPercent, pricePattern } from './discount';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { unitLabel } from '../catalogue-v2/units';
import { useEffect,useRef,useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { Feedback,buttonClass,primaryClass } from '../business-v2/UI';

const scale=v=>{const [a,b='']=v.split('.');return BigInt(a||0)*10000n+BigInt(b.padEnd(4,'0'));};
const plusOne=v=>{const n=scale(v)+10000n;return `${n/10000n}.${String(n%10000n).padStart(4,'0')}`;};
const hasManualPrice = row => row.catalogueUnitPrice != null;
function atCataloguePrice(row) {
 return hasManualPrice(row) ? {...row, unitPrice:row.catalogueUnitPrice, catalogueUnitPrice:null} : row;
}
function rowsFromDocument(doc) {
 return (doc?.lines ?? []).map(line => {
  const packs = [...(line.availablePacks ?? [])];
  if (line.packId && !packs.some(pack => pack.id === line.packId)) {
   packs.push({id:line.packId, name:line.packName, baseQuantity:line.factor});
  }
  return percentageRow({...line, packs, quantity:formatQuantity(line.quantity), key:crypto.randomUUID()});
 });
}
export default function Editor({context,api,c,lang,doc,done,close,checkout}){
 const reviewing = Boolean(checkout);
 const [linked,setLinked]=useState(doc?.customerId??null);
 const [productsOpen,setProductsOpen]=useState(true);
 const continueButton=useRef(null), previouslyReviewing=useRef(false), saving=useRef(false);
 useEffect(()=>{
  if(previouslyReviewing.current && !reviewing)continueButton.current?.focus();
  previouslyReviewing.current=reviewing;
 },[reviewing]);
 const root=`/businesses/${context.business.id}`;
 const path=`${root}/sales`,[requestedShop,setShop]=useState(null),[enteredRows,setRows]=useState(()=>rowsFromDocument(doc)),[customer,setCustomer]=useState(doc?.customerName||''),[customerPhone,setCustomerPhone]=useState(doc?.customerPhone||''),[notes,setNotes]=useState(doc?.notes||''),[barcode,setBarcode]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[pending,setPending]=useState(0);
 const cashier = context.role === 'CASHIER';
 const policy = useResource(api, cashier && !reviewing ? root : null);
 const priceChangesAllowed = !cashier || Boolean((policy.data?.business ?? context.business).allowCashierPriceChanges);
 const [priceEditing,setPriceEditing] = useState(()=>Boolean(doc?.lines?.some(hasManualPrice)));
 const canEditPrice = priceChangesAllowed && priceEditing;
 const rows = canEditPrice ? enteredRows : enteredRows.map(atCataloguePrice);
 function togglePrices(enabled) {
  setPriceEditing(enabled);
  if(!enabled)setRows(current=>current.some(hasManualPrice)?current.map(atCataloguePrice):current);
 }
 useEffect(()=>{
  if(cashier && policy.data?.business?.allowCashierPriceChanges===false)togglePrices(false);
 },[cashier,policy.data]);
 const shops=useLocationOptions(api,doc?null:`${root}/locations?state=active`);
 const availableShop=shops.items.find(item=>item.id===requestedShop?.id);
 const shop=doc?{id:doc.locationId,name:doc.locationName}:availableShop;
 const onlyShop=shops.items.length===1?shops.items[0]:null;
 const shopUnavailable=!doc&&requestedShop&&!availableShop&&!shops.loading&&!shops.error;
 useEffect(()=>{
  if(!doc&&!rows.length&&!pending&&!availableShop&&(onlyShop||shopUnavailable))setShop(onlyShop);
 },[doc,rows.length,pending,availableShop,onlyShop,shopUnavailable]);
 const shopLocked=!!doc||rows.length>0||pending>0||busy;
 const scanner=useRef(null),queue=useRef(Promise.resolve()),key=useRef(crypto.randomUUID()),request=useRef(null);
 const draft=useLocalDraft(reviewing?null:`sale:${doc?.id||'new'}:${doc?.revision||0}`,{shop:requestedShop,rows:enteredRows,customer,...(linked!== (doc?.customerId??null)?{linked}:{}),...(customerPhone!== (doc?.customerPhone||'')?{customerPhone}:{}),notes,barcode,clientKey:key.current,fingerprint:request.current},saved=>{setShop(saved.shop);setPriceEditing(saved.rows.some(hasManualPrice));setRows(saved.rows.map(row=>percentageRow({...row,quantity:formatQuantity(row.quantity)})));setLinked('linked' in saved?saved.linked:doc?.customerId??null);setCustomer(saved.customer);setCustomerPhone(saved.customerPhone??doc?.customerPhone??'');setNotes(saved.notes);setBarcode(saved.barcode);key.current=saved.clientKey;request.current=saved.fingerprint;});
 const change=(id,patch)=>setRows(old=>old.map(r=>r.key===id?{...r,...patch,...(['discountPercent','quantity','unitPrice'].some(k=>k in patch)?{legacyDiscount:undefined}:{})}:r));
 function add(p){setError('');setRows(old=>{const same=old.find(r=>r.productId===p.id&&!r.packId);if(same){if(!/^(0|[1-9]\d{0,12})(\.\d{1,4})?$/.test(same.quantity)){setError('VALIDATION_ERROR');return old;}return old.map(r=>r.key===same.key?{...r,quantity:formatQuantity(plusOne(r.quantity)),legacyDiscount:undefined}:r);}return [...old,{key:crypto.randomUUID(),productId:p.id,name:p.name,sku:p.sku,unit:p.unit,quantity:'1',packId:null,packs:p.packs,unitPrice:p.sellingPrice,available:p.available,discountPercent:'0',discountReason:''}];});}
 function scan(e){
  e.preventDefault();
  const value=barcode.trim();
  if(!value||!shop||reviewing||busy)return;
  setBarcode('');setPending(n=>n+1);
  queue.current=queue.current.then(async()=>{
   try{
    const data=await api(`${path}/products?locationId=${shop.id}&barcode=${encodeURIComponent(value)}`);
    if(data.items.length===1)add(data.items[0]);
    else{
     setBarcode(current=>current||value);
     setError(data.items.length>1?'PRODUCT_CODE_AMBIGUOUS':'');
    }
   }catch(e){setBarcode(current=>current||value);setError(e.message);}
   finally{setPending(n=>n-1);}
  });
 }
 const currency=doc?.currency??context.business.baseCurrency;
 const money=currencyFormatter(lang,{style:'currency',currency});
 const [expandedLine,setExpandedLine]=useState(null);
 const requested=new Map();
 const available=new Map();
 for(const row of rows){
  if(row.available!==undefined)available.set(row.productId,row.available);
  const factor=String(row.packs.find(pack=>pack.id===row.packId)?.baseQuantity??'1');
  if(/^\d+(\.\d{1,4})?$/.test(row.quantity)){
   requested.set(row.productId,(requested.get(row.productId)??0n)+scale(row.quantity)*scale(factor));
  }
 }
 const exceedsStock=productId=>available.has(productId)&&(requested.get(productId)??0n)>scale(String(available.get(productId)))*10000n;
 const insufficientStock=rows.some(row=>exceedsStock(row.productId));
 const belowMinimumPrice=row=>!cashier&&!context.permissions['sales.discount']&&row.catalogueUnitPrice!=null&&pricePattern.test(row.unitPrice)&&scale(String(row.unitPrice))<scale(String(row.catalogueUnitPrice));
 const invalidPrice=rows.some(row=>!pricePattern.test(row.unitPrice)||belowMinimumPrice(row));
 async function save(e){e.preventDefault();if(!shop||!rows.length||insufficientStock||invalidPrice||reviewing||pending||saving.current)return;saving.current=true;setBusy(true);setError('');const content={...(linked||doc?.customerId?{customerId:linked}:{}),customerName:customer,...(customerPhone||doc?.customerPhone?{customerPhone}:{}),notes,lines:rows.map(r=>({
  productId:r.productId,packId:r.packId,quantity:r.quantity,...discountPayload(r),discountReason:r.discountReason,
  ...(r.catalogueUnitPrice!=null&&formatQuantity(r.unitPrice)!==formatQuantity(r.catalogueUnitPrice)?{unitPriceOverride:r.unitPrice}:{}),
 }))};const fingerprint=JSON.stringify({...content,locationId:shop.id});if(request.current!==fingerprint){key.current=crypto.randomUUID();request.current=fingerprint;}draft.checkpoint({clientKey:key.current,fingerprint:request.current});
 try{const result=await api(doc?`${path}/${doc.id}`:path,{method:doc?'PATCH':'POST',body:doc?{...content,revision:doc.revision}:{...content,locationId:shop.id,clientKey:key.current}});draft.clear();
  if(result.status==='DRAFT'){
   const availability=new Map(rows.map(row=>[row.productId,row.available]));
   setRows(rowsFromDocument(result).map(row=>({...row,available:availability.get(row.productId)})));
   setCustomer(result.customerName??'');setCustomerPhone(result.customerPhone??'');setLinked(result.customerId??null);
  }
  done(result);
  }catch(e){
  setError(e.message);
  if(e.message==='CASHIER_PRICES_LOCKED'){togglePrices(false);policy.reload();}
 }finally{saving.current=false;setBusy(false);}}
 if(reviewing)return checkout;
 const total=basketTotal(rows,context.business);
 const automaticRates=rows.map(row=>{
  if(Number(row.legacyDiscount??row.discountPercent)>0||belowMinimumPrice(row))return null;
  return priceDiscountPercent(row.catalogueUnitPrice,row.unitPrice);
 });
 return <PageLayout as="div" className="mx-auto w-full max-w-screen-2xl"><header dir={lang==='ar'?'rtl':'ltr'} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 md:flex-row md:items-center md:justify-between">
  <h1 className="flex items-center gap-3 text-xl font-bold leading-tight text-slate-900 sm:text-2xl">
   <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><ShoppingCart className="h-6 w-6"/></span>
   {doc?c('saleEdit'):lang==='ar'?'بيع':'Sale'}
  </h1>
  <div className="flex min-w-0 items-center gap-2">
  <DropdownMenu dir={lang==='ar'?'rtl':'ltr'}>
   <DropdownMenuTrigger id="sale-store" type="button" disabled={shopLocked||shops.loading||!shops.items.length}
    aria-label={[c('chooseLocation'),shop?.name].filter(Boolean).join(' · ')}
    className="group inline-flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-slate-700 enabled:hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-emerald-700">
    <Store aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-700"/>
    <bdi className="min-w-0 truncate text-sm font-semibold">{shop?.name||c('chooseLocation')}</bdi>
    <ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 group-data-[state=open]:rotate-180"/>
   </DropdownMenuTrigger>
   <DropdownMenuContent align="start" sideOffset={6} collisionPadding={8} aria-label={c('chooseLocation')}
    className="w-max min-w-[var(--radix-dropdown-menu-trigger-width)] max-w-[min(22rem,calc(100vw-1rem))] rounded-xl border-slate-200 bg-white p-1.5 shadow-lg">
    <DropdownMenuRadioGroup value={shop?.id||''} onValueChange={id=>setShop(shops.items.find(item=>item.id===id)||null)}>
     {shops.items.map(item=><DropdownMenuRadioItem key={item.id} value={item.id} textValue={item.name}
      className="min-h-11 cursor-pointer rounded-lg text-slate-700 focus:bg-slate-100 data-[state=checked]:bg-emerald-50 data-[state=checked]:text-[#047756] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#047756]">
      <bdi className="break-words">{item.name}</bdi>
     </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
   </DropdownMenuContent>
  </DropdownMenu>
  <button type="button" className={`${buttonClass} shrink-0 !border-slate-300 !bg-white !text-slate-700 hover:!bg-slate-50`} disabled={busy||pending>0} onClick={close}><X aria-hidden="true"/>{c('close')}</button>
  </div>
 </header><LocalDraftNotice {...{draft,lang,busy}}/><Feedback {...{c,error}}/>
   {!doc&&<Feedback error={shops.error} c={c} retry={shops.reload}/>}
   {!doc&&shops.loading&&<LoadingState className="text-sm text-slate-500">{c('loading')}</LoadingState>}
   {!doc&&!shops.loading&&!shops.error&&!shops.items.length&&<p className="text-sm text-slate-500">{lang==='ar'?'لا توجد مواقع متاحة للبيع.':'No locations are available for sales.'}</p>}
   {shopUnavailable&&rows.length>0&&<p role="status" className="text-sm text-slate-600">{lang==='ar'?'لم يعد موقع المسودة متاحًا. أزل أصنافها لاختيار موقع آخر.':'The draft location is no longer available. Remove its items to choose another location.'}</p>}
 <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
 <section aria-labelledby="sale-products-heading" className="overflow-hidden rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
  <div className="flex items-center justify-between gap-3">
   <h2 id="sale-products-heading" className="flex items-center gap-2 text-sm font-semibold text-slate-900"><ShoppingBasket className="h-4 w-4 text-[#047756]" aria-hidden="true"/>{lang==='ar'?'المنتجات':'Products'}</h2>
   <button type="button" aria-expanded={productsOpen} aria-controls="sale-products-panel" onClick={()=>setProductsOpen(open=>!open)}
    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-600">
    {productsOpen?(lang==='ar'?'إخفاء المنتجات':'Hide products'):(lang==='ar'?'إظهار المنتجات':'Show products')}
    <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 ${productsOpen?'rotate-180':''}`}/>
   </button>
  </div>
  <div className="mt-3 min-w-0 space-y-3">
   <form ref={scanner} onSubmit={scan} className="min-w-0">
    <label htmlFor="pos-barcode" className="mb-1.5 block text-xs font-medium text-slate-600">{lang==='ar'?'امسح الباركود أو ابحث عن منتج':'Scan barcode or search products'}</label>
    <div className="flex gap-2"><div className="relative min-w-0 flex-1"><Barcode aria-hidden="true" className="pointer-events-none absolute start-3 top-3.5 h-5 w-5 text-slate-400"/><input id="pos-barcode" className="h-12 w-full rounded-lg border border-slate-200 bg-white ps-10 pe-3 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#047756]" placeholder={lang==='ar'?'امسح الباركود أو اكتب الرمز':'Scan barcode or enter code'} value={barcode} onChange={e=>setBarcode(e.target.value)} disabled={!shop||busy} autoComplete="off" maxLength={128}/></div>
    <button className={`${buttonClass} h-12 shrink-0`} disabled={!shop||busy||!barcode.trim()}><Plus className="h-4 w-4" aria-hidden="true"/>{lang==='ar'?'إضافة':'Add'}</button></div>
   </form>
   {pending>0&&<LoadingState className="text-xs text-[#047756]">{c('loading')}</LoadingState>}
   <div id="sale-products-panel" hidden={!productsOpen} className="space-y-3">
    <SaleCatalog key={shop?.id} {...{api,root,path,shop,context,c,lang,add,busy}} text={barcode} clear={()=>setBarcode('')}/>
   </div>
 </div></section>

 <div className="min-w-0 space-y-4">
 <form onSubmit={save} className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[#047756] pb-3">
   <h2 id="sale-basket-heading" className="font-semibold">{lang==='ar'?'سلة البيع':'Sale basket'} ({rows.length})</h2>
   {priceChangesAllowed ? <div className="flex items-center gap-2">
    <label htmlFor="sale-price-editing" className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-slate-700">{lang==='ar'?'تعديل الأسعار':'Edit prices'}</label>
    <Switch id="sale-price-editing" dir="ltr" checked={priceEditing} onCheckedChange={togglePrices} disabled={busy||pending>0}
      className="data-[state=checked]:bg-emerald-700 data-[state=unchecked]:bg-slate-400"/>
   </div> : <span className="inline-flex items-center gap-1.5 text-xs text-slate-600"><LockKeyhole aria-hidden="true" className="h-4 w-4"/>{lang==='ar'?'أسعار ثابتة':'Fixed prices'}</span>}
  </div>
  {canEditPrice && rows.some(hasManualPrice) && <p className="text-xs text-slate-600">{lang==='ar'?'إيقاف تعديل الأسعار يعيد أسعار المنتجات المسجّلة لهذه السلة.':'Turning off price editing restores catalogue prices for this basket.'}</p>}
  <fieldset aria-labelledby="sale-basket-heading" disabled={busy||pending>0} className="min-w-0 max-h-[min(32rem,48dvh)] space-y-1 overflow-y-auto">{!rows.length&&<div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-5 py-6 text-sm text-slate-500"><ShoppingBasket className="h-6 w-6 shrink-0 text-slate-400" aria-hidden="true"/><p>{lang==='ar'?'السلة فارغة':'Basket is empty'}</p></div>}
 {rows.map((r,i)=>{
  const lineTotal=basketTotal([r],context.business);
  const formattedLineTotal=lineTotal==null?'—':money.format(lineTotal);
  const pack=r.packs.find(p=>p.id===r.packId);
  const automaticRate=automaticRates[i];
  const hasDetails=Boolean(r.sku||context.permissions['sales.discount']||automaticRate!=null);
  const LineHeading=hasDetails?'button':'div';
  const expanded=hasDetails&&expandedLine===r.key;
  const priceId=`sale-price-${i}`;
  const belowMinimum=belowMinimumPrice(r);
  function changePrice(value){
   const original=r.catalogueUnitPrice??r.unitPrice;
   change(r.key,{unitPrice:value,catalogueUnitPrice:original,...(priceDiscountPercent(original,value)!==null&&{discountPercent:'0'})});
  }
  const validQuantity=/^\d{1,14}(\.\d{1,4})?$/.test(r.quantity);
  const canDecrease=validQuantity && scale(r.quantity)>10000n;
  const removeLabel=`${c('saleRemove')} · ${r.name}`;
  function removeLine(){setRows(old=>old.filter(line=>line.key!==r.key));}
  function step(delta){
   const next=scale(r.quantity)+delta;
   change(r.key,{quantity:formatQuantity(`${next/10000n}.${String(next%10000n).padStart(4,'0')}`)});
  }
  return <div key={r.key} className="rounded-lg bg-[#047756]/[0.04] px-2 py-2 even:bg-[#047756]/[0.08] sm:px-3">
   <div className="flex w-full flex-wrap items-center justify-between gap-2">
    <LineHeading {...(hasDetails && {type:'button','aria-expanded':expanded,'aria-controls':`line-details-${i}`,onClick:()=>setExpandedLine(expanded?null:r.key)})} className="min-h-11 min-w-[5rem] max-w-full flex-1 rounded-md text-start focus-visible:ring-2 focus-visible:ring-[#047756] sm:flex-initial">
     <span className="flex items-center gap-1 text-sm font-semibold"><bdi className="break-words">{r.name}</bdi>{hasDetails&&<ChevronDown aria-hidden="true" className="h-3 w-3 shrink-0 text-slate-500"/>}</span>
     <span className="text-xs text-slate-500">{canEditPrice
       ? <>{lang==='ar'?'الإجمالي':'Total'} <bdi>{formattedLineTotal}</bdi></>
       : <bdi>{r.quantity||'—'} × {pricePattern.test(r.unitPrice)?money.format(Number(r.unitPrice)*Number(pack?.baseQuantity??1)):'—'}</bdi>}{pack&&` · ${pack.name}`}</span>
     {automaticRate!=null&&<span className="block text-xs font-semibold text-emerald-700">{lang==='ar'?'خصم':'Discount'} <bdi dir="ltr">{automaticRate}%</bdi></span>}
    </LineHeading>
    {canEditPrice ? <label htmlFor={priceId}
      className="flex min-h-11 w-28 cursor-text flex-col justify-center rounded-md border border-slate-200 bg-white px-2 py-1 focus-within:ring-2 focus-within:ring-emerald-700">
     <input id={priceId} dir="ltr" type="text" inputMode="decimal" required pattern={pricePattern.source} autoComplete="off"
       aria-label={`${c('salePrice')} · ${unitLabel(r.unit,c)} (${currency}) · ${r.name}`}
       aria-invalid={!pricePattern.test(r.unitPrice)||belowMinimum} aria-describedby={belowMinimum?`${priceId}-minimum`:undefined}
       className="w-full min-w-0 cursor-text bg-transparent text-sm font-semibold tabular-nums"
       value={r.unitPrice} onChange={e=>changePrice(e.target.value)}
       onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/>
     <span className="text-xs text-slate-500"><bdi>{currency}</bdi> / {unitLabel(r.unit,c)}</span>
    </label> : <bdi className="whitespace-nowrap px-1 text-sm font-bold tabular-nums">{formattedLineTotal}</bdi>}
    <div dir="ltr" className="inline-flex shrink-0 items-center rounded-lg border border-slate-200">
     {canDecrease&&<button type="button" aria-label={removeLabel} onClick={removeLine}
       className="inline-flex h-11 w-9 items-center justify-center rounded-lg text-slate-500 hover:text-red-700 focus-visible:ring-2 focus-visible:ring-red-500"><Trash2 aria-hidden="true" className="h-4 w-4"/></button>}
     <button type="button" className="inline-flex h-11 w-9 items-center justify-center font-bold text-[#047756] disabled:text-slate-400"
       aria-label={canDecrease?`${lang==='ar'?'تقليل الكمية':'Decrease quantity'} · ${r.name}`:removeLabel}
       onClick={canDecrease?()=>step(-10000n):removeLine}>
       {canDecrease?'−':<Trash2 aria-hidden="true" className="h-4 w-4"/>}
     </button>
     <input id={`sale-quantity-${i}`} {...selectInputOnFocus} aria-label={`${c('saleQuantity')} · ${r.name}`} className="sale-quantity-input h-10 w-12 min-w-0 rounded text-center text-sm font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-[#047756]" value={r.quantity} onChange={e=>change(r.key,{quantity:e.target.value})} inputMode="decimal" pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?" required/>
     <button type="button" className="h-11 w-9 font-bold text-[#047756]" aria-label={`${lang==='ar'?'زيادة الكمية':'Increase quantity'} · ${r.name}`} disabled={!validQuantity} onClick={()=>step(10000n)}>+</button>
    </div>
   </div>
   {canEditPrice&&belowMinimum&&<p id={`${priceId}-minimum`} className="text-xs text-red-700">{lang==='ar'?'الحد الأدنى للسعر':'Minimum price'}: <bdi>{formatQuantity(r.catalogueUnitPrice)} {currency}</bdi></p>}
 {exceedsStock(r.productId)&&<p role="alert" className="text-sm text-red-700">
  {lang==='ar'?'الكمية المطلوبة أكبر من المتاح في هذا الموقع.':'Requested quantity exceeds available stock at this location.'}{' '}
  {c('saleAvailable')}: <bdi>{formatQuantity(available.get(r.productId))}</bdi> {unitLabel(r.unit,c)}
 </p>}
   {hasDetails&&<div id={`line-details-${i}`} hidden={!expanded} onInvalidCapture={()=>setExpandedLine(r.key)}>
    <div className="grid items-center gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
     {r.sku&&<CopyableCode>{r.sku}</CopyableCode>}
     {automaticRate!=null ? <div className="grid gap-4 rounded-lg border border-slate-200 bg-white p-3 sm:col-span-2 sm:grid-cols-2">
       <Field id={`sale-discount-${i}`} label={lang==='ar'?'خصم تلقائي (%)':'Automatic discount (%)'} value={automaticRate} readOnly dir="ltr"
         hint={<>{lang==='ar'?'سعر الوحدة قبل الخصم':'Original unit price'}: <bdi>{money.format(r.catalogueUnitPrice)}</bdi></>}/>
       <Field id={`sale-reason-${i}`} label={lang==='ar'?'سبب الخصم (اختياري)':'Discount reason (optional)'} value={r.discountReason} onChange={e=>change(r.key,{discountReason:e.target.value})} maxLength={500}/>
     </div> : context.permissions['sales.discount']&&<OptionalFields className="sm:col-span-2 " title={lang==='ar'?'إضافة خصم (اختياري)':'Add discount (optional)'} hasValue={Boolean(Number(r.discountPercent)||Number(r.legacyDiscount)||r.discountReason)}><div className="grid gap-4 sm:grid-cols-2"><Field id={`sale-discount-${i}`} label={`${c('saleDiscount')} (%)`} placeholder="0" value={r.discountPercent} onChange={e=>change(r.key,{discountPercent:e.target.value})} onFocus={e=>{if(Number(e.currentTarget.value)===0)e.currentTarget.select();}} inputMode="decimal" pattern="(0|[1-9][0-9]?)(\.[0-9]{1,4})?|100(\.0{1,4})?" hint={lang==='ar'?'نسبة من إجمالي الصنف قبل الضريبة، من 0 إلى 100%.':'Percentage of the item subtotal before tax, from 0 to 100%.'} required/><Field id={`sale-reason-${i}`} label={c('saleReason')} placeholder={c('saleReasonPlaceholder')} value={r.discountReason} onChange={e=>change(r.key,{discountReason:e.target.value})} required={Number(r.discountPercent)>0} minLength={Number(r.discountPercent)>0?5:undefined} maxLength={500}/></div></OptionalFields>}
    </div>
   </div>}
  </div>;
 })}
 </fieldset>
 <fieldset disabled={busy||pending>0} className="min-w-0 shrink-0">
  <OptionalFields title={[lang==='ar'?'العميل والخصم والملاحظات':'Customer, discount and notes',linked&&customer].filter(Boolean).join(' · ')}>
   {context.permissions['customers.view'] ?
    <CustomerLink {...{api,c,lang,linked}} path={path+'/loyalty'} phone={customerPhone} setPhone={setCustomerPhone} name={customer} setName={setCustomer} locationId={context.permissions['loyalty.redeem']?shop?.id:null} onLink={item=>{setLinked(item?.id??null);setCustomer(item?.name??'');setCustomerPhone(item?.phone??'');}}/> :
    <div className="grid grid-cols-2 items-end gap-3">
     <Field id="sale-customer-phone" label={lang==='ar'?'رقم الهاتف':'Phone number'} type="tel" value={customerPhone} maxLength={40} onChange={e=>setCustomerPhone(e.target.value)}/>
     <Field id="sale-customer" label={c('saleCustomer')} value={customer} maxLength={150} onChange={e=>setCustomer(e.target.value)}/>
    </div>}
   {canEditPrice&&rows.map((row,i)=>Number(row.catalogueUnitPrice??row.unitPrice)>0&&<Field key={row.key} id={`sale-summary-discount-${i}`}
     label={[`${c('saleDiscount')} (%)`,row.name,row.packs.find(pack=>pack.id===row.packId)?.name].filter(Boolean).join(' · ')}
     value={automaticRates[i]??row.discountPercent} dir="ltr" readOnly/>)}
   <Field id="sale-notes" label={c('saleNotes')} placeholder={c('saleNotesPlaceholder')} value={notes} onChange={e=>setNotes(e.target.value)} maxLength={2000}/>
  </OptionalFields>
 </fieldset><div className="flex flex-wrap items-center justify-between gap-3 shrink-0 rounded-xl border border-[#047756]/25 bg-white p-4"><span className="text-sm text-slate-600">{lang==='ar'?'الإجمالي':'Total'}: <bdi className="font-bold text-slate-900">{total===null?'—':money.format(total)}</bdi></span><button ref={continueButton} className={`${primaryClass} !bg-[#047756] hover:!brightness-90 min-h-11`} disabled={!shop||!rows.length||busy||pending>0||insufficientStock||invalidPrice}>{c(busy?'saving':doc?'refreshSale':'reviewSale')}</button></div></form>
 </div></div>
 </PageLayout>;
}
