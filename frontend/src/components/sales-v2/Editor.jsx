import {PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {basketTotal} from './basketTotal';
import {currencyFormatter, unitPriceFormatter} from '../../lib/currencyFormat';
import SaleCatalog from './SaleCatalog';
import { Switch } from '../ui/switch';
import { useResource } from '../business-v2/useBusinessApi';
import { numericInput } from '../../lib/numericInput';
import { ArrowRight, Barcode, ChevronDown, CircleAlert, LockKeyhole, Plus, ShoppingBasket, ShoppingCart, Trash2, X } from 'lucide-react';
import useLocationOptions from '../business-v2/useLocationOptions';
import { formatQuantity } from '../../lib/quantity';
import CopyableCode from '@/components/CopyableCode';
import { percentageRow, discountPayload, priceDiscountPercent, pricePattern } from './discount';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { isMeasuredUnit, measureLabel, unitLabel } from '../catalogue-v2/units';
import { useEffect,useLayoutEffect,useRef,useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { Feedback,buttonClass,primaryClass } from '../business-v2/UI';

const scale=v=>{const [a,b='']=v.split('.');return BigInt(a||0)*10000n+BigInt(b.padEnd(4,'0'));};
const measured=row=>!row.packId&&isMeasuredUnit(row.unit);
const positiveQuantity=value=>pricePattern.test(value)&&/[1-9]/.test(value);
const discountPattern=/^((0|[1-9]\d?)(\.\d{1,4})?|100(\.0{1,4})?)$/;
const invalidDiscount=row=>row.legacyDiscount==null&&!discountPattern.test(row.discountPercent||'0');
// Stock and pack factors both have four decimal places. Only display exact base quantities.
function remainingStock(available,requested){
 if(available==null||requested==null||requested%10000n!==0n)return null;
 const left=scale(String(available))-requested/10000n;
 return left<0n?null:formatQuantity(`${left/10000n}.${String(left%10000n).padStart(4,'0')}`);
}
const plusOne=v=>{const n=scale(v)+10000n;return `${n/10000n}.${String(n%10000n).padStart(4,'0')}`;};
const hasManualPrice = row => row.catalogueUnitPrice != null;
const priceChanged = row => hasManualPrice(row) && formatQuantity(row.unitPrice)!==formatQuantity(row.catalogueUnitPrice);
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
 const localOptions=useLocationOptions(api,doc||context.locationOptions?null:`${root}/locations?state=active`);
 const shops=context.locationOptions??localOptions;
 const selectedShop='activeLocation' in context ? context.activeLocation : shops.items.length===1?shops.items[0]:null;
 const activeShop=selectedShop&&!selectedShop.archivedAt?selectedShop:null;
 const shopMismatch=!doc&&rows.length>0&&requestedShop&&requestedShop.id!==activeShop?.id;
 const shop=doc?{id:doc.locationId,name:doc.locationName}:shopMismatch?null:activeShop;
 const scanner=useRef(null),queue=useRef(Promise.resolve()),key=useRef(crypto.randomUUID()),request=useRef(null);
 const [restoreStock,setRestoreStock]=useState(null),[stockError,setStockError]=useState('');
 const stockLocationId=shop?.id;
 const draft=useLocalDraft(reviewing?null:`sale:${doc?.id||'new'}:${doc?.revision||0}`,{shop:requestedShop??shop,rows:enteredRows,customer,...(linked!== (doc?.customerId??null)?{linked}:{}),...(customerPhone!== (doc?.customerPhone||'')?{customerPhone}:{}),notes,barcode,clientKey:key.current,fingerprint:request.current},saved=>{
  setShop(saved.shop);
  setPriceEditing(saved.rows.some(hasManualPrice));
  const current=new Map(doc?.lines?.map(line=>[line.productId,line.available]));
  const missing=new Set();
  setRows(saved.rows.map(row=>{
   // Local edits own the quantity, never the available stock.
   const available=current.get(row.productId);
   if(available==null)missing.add(row.productId);
   return percentageRow({...row,available,quantity:formatQuantity(row.quantity)});
  }));
  if(missing.size)setRestoreStock([...missing]);
  setLinked('linked' in saved?saved.linked:doc?.customerId??null);setCustomer(saved.customer);setCustomerPhone(saved.customerPhone??doc?.customerPhone??'');setNotes(saved.notes);setBarcode(saved.barcode);key.current=saved.clientKey;request.current=saved.fingerprint;});
 useEffect(()=>{
  if(!restoreStock||!stockLocationId||reviewing)return;
  setStockError('');
  let cancelled=false;
  api(`${path}/availability`,{method:'POST',body:{locationId:stockLocationId,productIds:restoreStock}})
   .then(({items})=>{
    if(cancelled)return;
    const current=new Map(items.map(item=>[item.productId,item.available]));
    setRows(rows=>rows.map(row=>current.has(row.productId)?{...row,available:current.get(row.productId)}:row));
    setRestoreStock(null);
   }).catch(e=>{if(!cancelled)setStockError(e.message);});
  return ()=>{cancelled=true;};
 },[api,path,restoreStock,stockLocationId,reviewing]);
 const change=(id,patch)=>setRows(old=>old.map(r=>r.key===id?{...r,...patch,...(['discountPercent','quantity','unitPrice','packId'].some(k=>k in patch)?{legacyDiscount:undefined}:{})}:r));
 const firstPriceInput=useRef(null),firstMeasureInput=useRef(null);
 const [addedProduct,setAddedProduct]=useState(null);
 useLayoutEffect(()=>{
  if(!addedProduct || pending)return;
  const input=firstMeasureInput.current??firstPriceInput.current;
  if(input && enteredRows[0]?.productId===addedProduct.id){
   input.focus();
   input.select();
   if(input===firstMeasureInput.current && input.getBoundingClientRect().bottom>window.innerHeight-112){
    input.scrollIntoView?.({block:'center'});
   }
  }
  setAddedProduct(null);
 },[addedProduct,pending,enteredRows]);

 function add(p){
  setShop(shop);
  setError('');
  setAddedProduct({id:p.id});
  const newKey=crypto.randomUUID();
  setRows(old=>{
   const same=old.find(row=>row.productId===p.id&&!row.packId);
   if(same){
    // A second scan of a weighed item lets the cashier edit the total weight.
    if(measured(same))return [{...same,available:p.available},...old.filter(row=>row.key!==same.key)];
    if(!/^(0|[1-9]\d{0,12})(\.\d{1,4})?$/.test(same.quantity)){
     setError('VALIDATION_ERROR');
     setAddedProduct(null);
     return old;
    }
    const updated={...same,quantity:formatQuantity(plusOne(same.quantity)),legacyDiscount:undefined};
    return [updated,...old.filter(row=>row.key!==same.key)];
   }
   return [{key:newKey,productId:p.id,name:p.name,sku:p.sku,unit:p.unit,quantity:isMeasuredUnit(p.unit)?'':'1',packId:null,packs:p.packs,unitPrice:p.sellingPrice,available:p.available,discountPercent:'',discountReason:''},...old];
  });
 }
 function selectProduct(product){
  add(product);
  setBarcode('');
  if(!canEditPrice&&!isMeasuredUnit(product.unit))scanner.current?.focus();
 }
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
 const rate=unitPriceFormatter(lang,currency);
 const [expandedLine,setExpandedLine]=useState(null);
 const requested=new Map();
 const available=new Map();
 const imprecisePacks=new Set();
 for(const row of rows){
  if(row.available!==undefined&&!available.has(row.productId))available.set(row.productId,row.available);
  const factor=String(row.packs.find(pack=>pack.id===row.packId)?.baseQuantity??'1');
  if(positiveQuantity(row.quantity)){
   const base=scale(row.quantity)*scale(factor);
   if(base%10000n!==0n)imprecisePacks.add(row.key);
   requested.set(row.productId,(requested.get(row.productId)??0n)+base);
  }
 }
 const exceedsStock=productId=>available.has(productId)&&(requested.get(productId)??0n)>scale(String(available.get(productId)))*10000n;
 const insufficientStock=rows.some(row=>exceedsStock(row.productId));
 const invalidQuantity=imprecisePacks.size>0||rows.some(row=>!positiveQuantity(row.quantity));
 const belowMinimumPrice=row=>!cashier&&!context.permissions['sales.discount']&&row.catalogueUnitPrice!=null&&pricePattern.test(row.unitPrice)&&scale(String(row.unitPrice))<scale(String(row.catalogueUnitPrice));
 const invalidPrice=rows.some(row=>!pricePattern.test(row.unitPrice)||belowMinimumPrice(row));
 const total=basketTotal(rows,context.business);
 const cannotReview=!shop||!!restoreStock||!rows.length||busy||pending>0||insufficientStock||invalidQuantity||invalidPrice||rows.some(invalidDiscount)||total===null;
 async function save(e){e.preventDefault();if(cannotReview||reviewing||saving.current)return;saving.current=true;setBusy(true);setError('');const content={...(linked||doc?.customerId?{customerId:linked}:{}),customerName:customer,...(customerPhone||doc?.customerPhone?{customerPhone}:{}),notes,lines:rows.map(r=>({
  productId:r.productId,packId:r.packId,quantity:r.quantity,unit:r.unit,...discountPayload(r),discountReason:r.discountReason,
  ...(priceChanged(r)?{unitPriceOverride:r.unitPrice}:{}),
 }))};const fingerprint=JSON.stringify({...content,locationId:shop.id});if(request.current!==fingerprint){key.current=crypto.randomUUID();request.current=fingerprint;}draft.checkpoint({clientKey:key.current,fingerprint:request.current});
 try{const result=await api(doc?`${path}/${doc.id}`:path,{method:doc?'PATCH':'POST',body:doc?{...content,revision:doc.revision}:{...content,locationId:shop.id,clientKey:key.current}});draft.clear();
  if(result.status==='DRAFT'){
   setRows(rowsFromDocument(result).map(row=>({...row,available:row.available??available.get(row.productId)})));
   setCustomer(result.customerName??'');setCustomerPhone(result.customerPhone??'');setLinked(result.customerId??null);
  }
  done(result);
  }catch(e){
  setError(e.message);
  if(e.message==='CASHIER_PRICES_LOCKED'){togglePrices(false);policy.reload();}
 }finally{saving.current=false;setBusy(false);}}
 if(reviewing)return checkout;
 const automaticRates=rows.map(row=>{
  if(Number(row.legacyDiscount??row.discountPercent)>0||belowMinimumPrice(row))return null;
  return priceDiscountPercent(row.catalogueUnitPrice,row.unitPrice);
 });
 const canDiscount = Boolean(context.permissions['sales.discount']);
 const hasDiscountColumn = canDiscount || rows.some((row,i)=>automaticRates[i]!=null || Number(row.discountPercent)>0);
 const ar=lang==='ar';
 const unitPriceLabel=ar?'سعر الوحدة':'Unit price';
 const discountLabel=ar?'خصم (%)':'Discount (%)';
 const quantityLabel=ar?'الكمية المباعة':'Qty to sell';
 const addLabel=ar?'إضافة':'Add';
 return <PageLayout as="div" className="mx-auto w-full max-w-screen-2xl"><header dir={ar?'rtl':'ltr'} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
  <h1 className="flex items-center gap-3 text-xl font-bold leading-tight text-slate-900 sm:text-2xl">
   <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><ShoppingCart className="h-6 w-6"/></span>
   {doc?c('saleEdit'):lang==='ar'?'بيع':'Sale'}
  </h1>
  <div className="flex min-w-0 items-center gap-2">
  <button type="button" className={`${buttonClass} shrink-0 !border-slate-300 !bg-white !text-slate-700 hover:!bg-slate-50`} disabled={busy||pending>0} onClick={close}><X aria-hidden="true"/>{c('close')}</button>
  </div>
 </header><Feedback {...{c,error}}/>
   {restoreStock&&stockError&&<Feedback error={stockError} c={c} retry={()=>setRestoreStock([...restoreStock])}/>}
   {!doc&&<Feedback error={shops.error} c={c} retry={shops.reload}/>}
   {!doc&&shops.loading&&<LoadingState className="text-sm text-slate-500">{c('loading')}</LoadingState>}
   {!doc&&!shops.loading&&!shops.error&&!shops.items.length&&<p className="text-sm text-slate-500">{lang==='ar'?'لا توجد مواقع متاحة للبيع.':'No locations are available for sales.'}</p>}
   {shopMismatch&&<p role="status" className="text-sm text-slate-600">{lang==='ar'?'لمتابعة هذه المسودة، اختر متجرها من أعلى الصفحة أو أزل أصنافها.':'Select this draft’s store at the top to continue, or remove its items.'}</p>}
   {!doc&&selectedShop?.archivedAt&&<p role="status">{lang==='ar'?'اختر متجرًا نشطًا من أعلى الصفحة لبدء البيع.':'Select an active store at the top to start a sale.'}</p>}
 <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(17rem,7fr)_minmax(0,13fr)]">
 <section aria-labelledby="sale-products-heading" className="sale-products min-w-0 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
   <h2 id="sale-products-heading" className="flex items-center gap-2 text-base font-semibold text-slate-900">
    <Barcode className="h-5 w-5 text-emerald-700" aria-hidden="true"/>
    <label htmlFor="pos-barcode">{ar?'البحث عن منتج':'Find a product'}</label>
   </h2>
  <div className="mt-3 min-w-0 space-y-3">
   <form onSubmit={scan} className="flex min-w-0 gap-2">
    <input ref={scanner} id="pos-barcode" className="h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-700"
      placeholder={ar?'اسم المنتج أو الباركود':'Name or barcode'}
      value={barcode} onChange={e=>setBarcode(e.target.value)} disabled={!shop||busy} autoComplete="off" maxLength={128}/>
    <button className={`${buttonClass} sale-add shrink-0`} aria-label={addLabel} disabled={!shop||busy||!barcode.trim()}>
     <Plus aria-hidden="true"/><span className="sale-add-label">{addLabel}</span>
    </button>
   </form>
   {pending>0&&<LoadingState className="text-xs text-[#047756]">{c('loading')}</LoadingState>}
   {shop && barcode.trim() && <div id="sale-products-panel" className="space-y-3">
    <SaleCatalog key={shop?.id} {...{api,path,shop,context,c,lang,busy}} add={selectProduct} text={barcode} clear={()=>setBarcode('')}/>
   </div>}
 </div></section>

 <div className="min-w-0 space-y-2">
 <form onSubmit={save} className="sale-basket flex min-w-0 flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
   <h2 id="sale-basket-heading" className="flex items-center gap-2 font-semibold">
    <ShoppingBasket aria-hidden="true" className="h-5 w-5 text-emerald-700"/>
    {ar?'الأصناف':'Sale basket'}
    <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-emerald-50 px-1.5 py-0.5 text-xs font-bold tabular-nums text-emerald-800">{rows.length}</span>
   </h2>
   {priceChangesAllowed ? <div className="flex items-center gap-2">
    <label htmlFor="sale-price-editing" className="-my-2 inline-flex min-h-10 cursor-pointer items-center text-sm font-medium text-slate-700">{ar?'تعديل الأسعار':'Edit prices'}</label>
    <Switch id="sale-price-editing" dir="ltr" checked={priceEditing} onCheckedChange={togglePrices} disabled={busy||pending>0}
      className="data-[state=checked]:bg-emerald-700 data-[state=unchecked]:bg-slate-400"/>
   </div> : <span className="inline-flex items-center gap-1.5 text-xs text-slate-600"><LockKeyhole aria-hidden="true" className="h-4 w-4"/>{lang==='ar'?'أسعار ثابتة':'Fixed prices'}</span>}
  </div>
  {canEditPrice && rows.some(priceChanged) && <p className="text-xs text-slate-600">{ar?'إيقاف تعديل الأسعار يعيد أسعار المنتجات المسجّلة لهذه السلة.':'Turning off price editing restores catalogue prices for this basket.'}</p>}
  <fieldset aria-labelledby="sale-basket-heading" disabled={busy||pending>0} data-discount-column={hasDiscountColumn} className="sale-basket-lines flex min-w-0 flex-col gap-2">
  {!rows.length&&<div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-sm text-slate-600">
   <ShoppingCart className="h-6 w-6 text-slate-400" aria-hidden="true"/>
   <p>{ar?'امسح الباركود أو اختر منتجًا لبدء البيع':'Scan a barcode or choose a product to start'}</p>
  </div>}
 {rows.length>0 && <div className="sale-line-grid sale-line-headings sticky top-14 z-10 items-center rounded-md bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600 lg:top-0">
  <span className="sale-line-name">{ar?'الصنف':'Item'}</span>
  <span id="sale-unit-heading" className="sale-line-unit">{ar?'وحدة القياس':'Unit of measure'}</span>
  <span id="sale-price-heading" className="sale-line-price text-center">{rows.some(row=>row.packId)?c('salePrice'):unitPriceLabel}</span>
  {hasDiscountColumn && <span id="sale-discount-heading" className="sale-line-discount text-center">{discountLabel}</span>}
  <span id="sale-quantity-heading" className={`sale-line-quantity text-center ${rows.some(measured)?'':'sale-line-count'}`}>{quantityLabel}</span>
 </div>}
 {rows.map((r,i)=>{
  const lineTotal=basketTotal([r],context.business);
  const formattedLineTotal=lineTotal==null?'—':money.format(lineTotal);
  const pack=r.packs.find(p=>p.id===r.packId);
  const packBase=pack&&isMeasuredUnit(r.unit)?measureLabel(r.unit,lang,c):null;
  const byMeasure=measured(r);
  const unit=unitLabel(r.unit,c);
  const measure=byMeasure?measureLabel(r.unit,lang,c):null;
  const inStock=available.get(r.productId);
  const remaining=byMeasure&&positiveQuantity(r.quantity)?remainingStock(inStock,requested.get(r.productId)):null;
  const overStock=exceedsStock(r.productId);
  const invalidAmount=(r.quantity!==''&&!positiveQuantity(r.quantity))||imprecisePacks.has(r.key);
  const discountError=invalidDiscount(r);
  const quantityInfoId=`sale-measure-info-${i}`;
  const quantityProps={
   id:`sale-quantity-${i}`, dir:'ltr', inputMode:'decimal',
   required:true, autoComplete:'off', 'data-localized-decimal':'',
   'aria-invalid':invalidAmount||overStock,
   'aria-describedby':byMeasure||invalidAmount||overStock?quantityInfoId:undefined,
   value:r.quantity, ...numericInput(value=>change(r.key,{quantity:value}), {selectAll:true}),
  };
  const automaticRate=automaticRates[i];
  const showDiscount = canDiscount || automaticRate != null || Number(r.discountPercent) > 0;
  const unitTaken = id => rows.some(row => row.key !== r.key && row.productId === r.productId && (row.packId ?? null) === id);
  const hasDetails=Boolean(r.sku||automaticRate!=null);
  const LineHeading=hasDetails?'button':'div';
  const expanded=hasDetails&&expandedLine===r.key;
  const priceId=`sale-price-${i}`;
  const belowMinimum=belowMinimumPrice(r);
  const priceError=!pricePattern.test(r.unitPrice)||belowMinimum;
  const lineError=invalidAmount||overStock||discountError||priceError;
  function changePrice(value){
   const original=r.catalogueUnitPrice??r.unitPrice;
   change(r.key,{unitPrice:value,catalogueUnitPrice:original,...(priceDiscountPercent(original,value)!==null&&{discountPercent:'0'})});
  }
  const validQuantity=pricePattern.test(r.quantity);
  const canDecrease=validQuantity && scale(r.quantity)>10000n;
  const removeLabel=`${c('saleRemove')} · ${r.name}`;
  function removeLine(){setRows(old=>old.filter(line=>line.key!==r.key));}
  function step(delta){
   const next=scale(r.quantity)+delta;
   change(r.key,{quantity:formatQuantity(`${next/10000n}.${String(next%10000n).padStart(4,'0')}`)});
  }
  return <div key={r.key} className={`rounded-lg bg-white px-3 py-2.5 ring-1 ring-inset ${lineError?'ring-red-200':'ring-slate-200 focus-within:bg-emerald-50/40 focus-within:ring-emerald-300'}`}>
   <div className="sale-line-grid items-center" data-measured={byMeasure}>
    <div className="sale-line-product">
    <LineHeading {...(hasDetails && {type:'button','aria-expanded':expanded,'aria-controls':`line-details-${i}`,onClick:()=>setExpandedLine(expanded?null:r.key)})} className="sale-line-name min-h-11 min-w-0 rounded-md text-start focus-visible:ring-2 focus-visible:ring-[#047756]">
     <span className="flex items-center gap-1 text-sm font-semibold text-slate-900"><bdi id={`sale-line-name-${i}`} className="min-w-0 break-words">{r.name}</bdi>{hasDetails&&<ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-slate-500 ${expanded?'rotate-180':''}`}/>}</span>
     <span className="mt-0.5 block break-words text-xs text-slate-600">{ar?'الإجمالي':'Total'} <bdi className="font-semibold tabular-nums">{formattedLineTotal}</bdi>{pack&&` · ${pack.name}`}</span>
    </LineHeading>
    <div className="sale-line-unit min-w-0">
     {r.packs.length ? <select id={`sale-unit-${i}`} aria-labelledby={`sale-unit-heading sale-line-name-${i}`} value={r.packId??''} onChange={e=>{
       const packId=e.target.value||null;
       change(r.key,{packId,...(isMeasuredUnit(r.unit)&&{quantity:packId?'1':''})});
     }}
       className="h-11 w-full max-w-40 rounded-lg border border-slate-300 bg-white px-1 text-sm text-slate-900">
       <option value="" disabled={unitTaken(null)}>{unitLabel(r.unit,c)}</option>
       {r.packs.map(option=><option key={option.id} value={option.id} disabled={unitTaken(option.id)}>{option.name}</option>)}
     </select> : <span className="break-words text-sm font-medium text-slate-700">{unit}</span>}
    </div>
    </div>
    <div className="sale-line-field sale-line-price">
    <label htmlFor={canEditPrice?priceId:undefined} className={packBase?'text-center text-xs text-slate-600':'sale-line-label'}>
     {packBase?(ar?`السعر لكل ${packBase}`:`Price per ${packBase}`):pack?c('salePrice'):unitPriceLabel}
    </label>
    {canEditPrice ? <input ref={i===0?firstPriceInput:null} id={priceId} dir="ltr" type="text" inputMode="decimal" required pattern={pricePattern.source} autoComplete="off"
       aria-label={`${c('salePrice')} · ${unitLabel(r.unit,c)} (${currency}) · ${r.name}`}
       aria-invalid={priceError} aria-describedby={priceError?`${priceId}-error`:undefined}
       className="sale-number-input"
       data-localized-decimal="" value={r.unitPrice} {...numericInput(changePrice)}
       onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/>
    : <bdi className="sale-unit-price text-sm font-semibold leading-tight tabular-nums">{pricePattern.test(r.unitPrice)?rate.format(r.unitPrice).replace(/\u00a0/g,' '):'—'}</bdi>}
    </div>
    {showDiscount && <div className="sale-line-field sale-line-discount">
     <label className="sale-line-label" htmlFor={`sale-discount-${i}`}>{ar?discountLabel:'Disc. (%)'}</label>
     <input id={`sale-discount-${i}`} aria-labelledby={`sale-discount-heading sale-line-name-${i}`} title={automaticRate!=null?(ar?'خصم تلقائي':'Automatic discount'):undefined} dir="ltr" inputMode="decimal" pattern={discountPattern.source} data-localized-decimal=""
       aria-invalid={discountError} aria-describedby={discountError?`sale-discount-error-${i}`:undefined}
       value={automaticRate??r.discountPercent} readOnly={automaticRate!=null||!canDiscount}
       {...numericInput(value=>change(r.key,{discountPercent:value}))}
       placeholder="0" className="sale-number-input sale-discount-input"/>
    </div>}
    <div className={`sale-line-field sale-line-quantity ${byMeasure?'':'sale-line-count'}`}>
     <label htmlFor={`sale-quantity-${i}`} className="sale-line-label">{quantityLabel}</label>
     {byMeasure?<input ref={i===0?firstMeasureInput:null} {...quantityProps}
        aria-label={`${quantityLabel} (${unit}) · ${r.name}`} className="sale-quantity-input sale-number-input"
        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(positiveQuantity(r.quantity)&&!overStock)scanner.current?.focus();}}}/>
     :<div dir="ltr" className={`sale-stepper inline-flex h-11 items-center rounded-lg border bg-white ${invalidAmount||overStock?'border-red-600':'border-slate-300'}`}>
     <button type="button" className="inline-flex h-11 w-9 items-center justify-center font-bold text-[#047756] disabled:text-slate-400"
       aria-label={canDecrease?`${lang==='ar'?'تقليل الكمية':'Decrease quantity'} · ${r.name}`:removeLabel}
       onClick={canDecrease?()=>step(-10000n):removeLine}>
       {canDecrease?'−':<Trash2 aria-hidden="true" className="h-4 w-4"/>}
     </button>
     <input {...quantityProps} aria-label={`${c('saleQuantity')} · ${r.name}`} pattern={pricePattern.source}
       className="sale-quantity-input h-10 w-12 min-w-0 rounded text-center text-sm font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-[#047756]"/>
     <button type="button" className="h-11 w-9 font-bold text-[#047756]" aria-label={`${lang==='ar'?'زيادة الكمية':'Increase quantity'} · ${r.name}`} disabled={!validQuantity} onClick={()=>step(10000n)}>+</button>
    </div>}
    </div>
    {byMeasure&&<button type="button" className="sale-line-remove inline-flex h-11 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 focus-visible:text-red-700" aria-label={removeLabel} onClick={removeLine}>
     <Trash2 aria-hidden="true" className="h-4 w-4"/>
    </button>}
   </div>
   {invalidAmount||overStock ? <p id={quantityInfoId} role="alert" className="mt-2 flex items-start gap-1.5 rounded-md bg-red-50 px-2 py-2 text-xs leading-5 text-red-800">
    <CircleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0"/>
    <span>{imprecisePacks.has(r.key)?(ar?'قلّل المنازل العشرية في عدد العبوات لتصبح الكمية قابلة للخصم من المخزون.':'Use fewer decimal places for the pack quantity to match stock precision.'):
     invalidAmount?(ar?'أدخل كمية أكبر من صفر حتى ٤ منازل عشرية.':'Enter a positive quantity with up to 4 decimal places.'):
     <>{ar?'الكمية تتجاوز المتاح في هذا الموقع.':'Requested quantity exceeds available stock at this location.'}{' '}
       <span className="inline-block">{ar?'المتاح':'Available'}: <bdi dir="ltr" className="font-bold">{formatQuantity(inStock)}</bdi> {unit}</span></>}</span>
   </p> : byMeasure&&<div id={quantityInfoId} aria-live="polite" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-200/80 pt-2 text-xs leading-5 text-slate-600">
    {inStock!=null&&<span>{ar?'المتاح':'Available'}: <bdi dir="ltr" className="font-semibold tabular-nums">{formatQuantity(inStock)}</bdi> {measure}</span>}
    {remaining!=null&&<span className="font-semibold text-emerald-800">{ar?'المتبقي بعد البيع':'After sale'}: <bdi dir="ltr" className="font-bold tabular-nums">{remaining}</bdi> {measure}</span>}
    {!r.quantity&&<span className="font-medium text-emerald-800">{ar?'أدخل الكمية المباعة':'Enter the quantity to sell'}</span>}
   </div>}
   {canEditPrice&&priceError&&<p id={`${priceId}-error`} className="mt-2 text-xs text-red-700">
    {belowMinimum?<>{ar?'الحد الأدنى للسعر':'Minimum price'}: <bdi>{formatQuantity(r.catalogueUnitPrice)} {currency}</bdi></>:
     ar?'أدخل سعرًا صحيحًا بأربع منازل عشرية كحد أقصى.':'Enter a price with up to 4 decimal places.'}
   </p>}
   {discountError&&<p id={`sale-discount-error-${i}`} role="alert" className="mt-2 text-xs text-red-700">{ar?'أدخل نسبة خصم من 0 إلى 100 بأربع منازل عشرية كحد أقصى.':'Enter a discount from 0 to 100% with up to 4 decimal places.'}</p>}
   {canDiscount && automaticRate==null && ((!discountError&&Number(r.discountPercent)>0) || r.discountReason) && <Field wrapperClassName="mt-3" id={`sale-reason-${i}`} label={c('saleReason')} placeholder={c('saleReasonPlaceholder')} value={r.discountReason} onChange={e=>change(r.key,{discountReason:e.target.value})} maxLength={500}/>}
   {hasDetails&&<div id={`line-details-${i}`} hidden={!expanded} className="mt-2">
    <div className="grid items-center gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
     {r.sku&&<CopyableCode>{r.sku}</CopyableCode>}
     {automaticRate!=null && <>
      <p className="text-xs text-slate-600">{lang==='ar'?'سعر الوحدة قبل الخصم':'Original unit price'}: <bdi>{rate.format(r.catalogueUnitPrice)}</bdi></p>
      <Field id={`sale-reason-${i}`} label={c('saleReason')} value={r.discountReason} onChange={e=>change(r.key,{discountReason:e.target.value})} maxLength={500}/>
     </>}
    </div>
   </div>}
  </div>;
 })}
 </fieldset>
 <div className="sale-basket-total flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
  <div className="flex min-w-0 flex-col gap-0.5">
   <span className="text-xs font-medium text-slate-600">{ar?'الإجمالي':'Total'}</span>
   <bdi className="break-words text-lg font-bold leading-snug tabular-nums text-slate-900">{total===null?'—':money.format(total)}</bdi>
  </div>
  <button ref={continueButton} className={primaryClass} disabled={cannotReview}>
   {c(busy?'saving':doc?'refreshSale':'reviewSale')}<ArrowRight aria-hidden="true" className="rtl:rotate-180"/>
  </button>
 </div>
 </form>
 <LocalDraftNotice {...{draft,lang,busy}} inlineSaved/>
 </div></div>
 </PageLayout>;
}
