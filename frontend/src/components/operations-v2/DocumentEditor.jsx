import {linkedDiscount} from './receiptDiscount';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {EmptyState} from '../page-layout/PageResults';
import LocationChips from '../business-v2/LocationChips';
import ReceiptCsv from './ReceiptCsv';
import RequiredMark from '../RequiredMark';
import { numericInput } from '../../lib/numericInput';
import SupplierForm from './SupplierForm';
import { formatQuantity } from '@/lib/quantity';
import CopyableCode from '@/components/CopyableCode';
import { ArrowRight, Plus, ShoppingBag, ShoppingBasket, Trash2, X } from 'lucide-react';
import ProductSearch from './ProductSearch';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { unitLabel } from '../catalogue-v2/units';
import Totals, {formatPurchaseAmount} from './Totals';
import { useEffect, useId, useRef, useState } from 'react';
import { Field, inputClass } from '../auth-v2/Fields';
import { Feedback, buttonClass, primaryClass, panelClass } from '../business-v2/UI';
import SupplierSearch from './SupplierSearch';
import './receipt-line.css';
const scaled=v=>{const [w,f='']=v.split('.');return BigInt(w)*10000n+BigInt(f.padEnd(4,'0'));};
const fixed=n=>`${n/10000n}.${String(n%10000n).padStart(4,'0')}`;
const amountPattern=/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;
function formatUnitCost(value) {
 return amountPattern.test(value) ? formatQuantity(value) : value ?? '';
}
export default function DocumentEditor({context,api,c,lang,kind,document:doc,seed,close,done,embedded=false,onBusyChange}){
 const formId=useId(),productSearchRef=useRef(null);
 const cost=context.permissions['catalogue.cost'],root=`/businesses/${context.business.id}`,source=doc||seed;
 const [clientKey,setClientKey]=useState(()=>crypto.randomUUID()),[location,setLocation]=useState(source?.locationId?{id:source.locationId,name:source.locationName}:null),[supplier,setSupplier]=useState(source?.supplierId?{id:source.supplierId,name:source.supplierName}:null);
 const currency=doc?.currency||context.business.baseCurrency;
 const originalDiscount=Number(doc?.discount)?formatQuantity(doc.discount):'';
 const [discountInput,setDiscountInput]=useState({value:originalDiscount,byPercent:false});
 const [paymentTerms,setPaymentTerms]=useState(doc?.paymentTerms||'CREDIT');
 const [date,setDate]=useState(doc?.documentDate||new Date().toLocaleDateString('en-CA',{timeZone:context.business.reportingTimezone||context.business.timezone||'UTC'})),[reference,setReference]=useState(doc?.supplierReference||''),[notes,setNotes]=useState(doc?.notes||'');
 const [lines,setLines]=useState(()=>source?.lines.map(l=>({...l,productId:l.productId,quantity:formatQuantity(doc?l.baseQuantity:fixed(scaled(l.baseQuantity)-scaled(l.receivedQuantity))),unitCost:formatUnitCost(l.originalUnitCost??l.unitCost)})).filter(l=>scaled(l.quantity)>0n)||[]);
 const canDiscount=kind==='RECEIPT'&&cost;
 const {discount,percent,preview}=linkedDiscount(lines,canDiscount?discountInput.value:'',currency,discountInput.byPercent);
 const discountError=Boolean(preview?.error&&lines.length);
 const [scan,setScan]=useState(''),[scanning,setScanning]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [addingSupplier,setAddingSupplier]=useState(false);
 const [importing,setImporting]=useState(false);
 const discountProps={inputMode:'decimal',dir:'ltr',placeholder:'0',disabled:busy||importing,
  'aria-describedby':discountError?'discount-error':undefined};
 useEffect(()=>{onBusyChange?.(busy||scanning||importing);return ()=>onBusyChange?.(false);},[busy,scanning,importing,onBusyChange]);
 const plannedReceipt=Boolean(seed?.plannedItems?.length||doc?.lines.some(line=>line.plannedItemId));
 const canChooseSupplier=!source?.supplierId&&(!doc||kind==='RECEIPT');
 const supplierRequired=kind==='ORDER'||paymentTerms==='CREDIT';
 const missingSupplier=supplierRequired&&!supplier?.id;
 const [focusProduct,setFocusProduct]=useState('');
 const scannedProduct=useRef(null),scanLock=useRef(false),scanQueue=useRef([]),trigger=useRef(null),quantityRefs=useRef({});
 useEffect(()=>{if(focusProduct&&quantityRefs.current[focusProduct]){quantityRefs.current[focusProduct].focus();quantityRefs.current[focusProduct].select();setFocusProduct('');}},[focusProduct,lines]);
 const draft=useLocalDraft(`purchase:${kind}:${doc?.id||seed?.id||'new'}:${doc?.revision||0}`,{clientKey,location,supplier,paymentTerms,discount,discountPercent:discountInput.byPercent?percent:null,date,reference,notes,lines,scan},saved=>{
  setClientKey(saved.clientKey);setLocation(saved.location);setSupplier(saved.supplier);
  setDiscountInput({value:saved.discountPercent??saved.discount??originalDiscount,byPercent:saved.discountPercent!=null});
  setPaymentTerms(saved.paymentTerms||doc?.paymentTerms||'CREDIT');
  setDate(saved.date);setReference(saved.reference);setNotes(saved.notes);setScan(saved.scan);
  setLines(saved.lines.map(line=>({
   ...line,quantity:formatQuantity(line.quantity),
   // Older drafts may contain a padded database cost. Keep shorter edits such as "0.00" editable.
   unitCost:/\.\d{4}$/.test(line.unitCost)?formatUnitCost(line.unitCost):(line.unitCost??''),
  })));
 },undefined,{discount:originalDiscount,discountPercent:null,paymentTerms:doc?.paymentTerms||'CREDIT'});
 function add(product){
  setError('');
  setLines(old=>{
   const existing=old.find(line=>line.productId===product.id);
   if(existing)return [existing,...old.filter(line=>line!==existing)];
   return [{productId:product.id,name:product.name,sku:product.sku,unit:product.unit,quantity:'1',unitCost:formatUnitCost(product.purchasePrice)},...old];
  });
  setFocusProduct(product.id);
 }
 function addPlannedProduct(item, product) {
  if (lines.some(line => line.productId === product.id)) {
   setError('duplicatePlannedProduct');
   return;
  }
  setError('');
  setLines(current => [{
   productId: product.id, plannedItemId: item.id, name: product.name, sku: product.sku, unit: product.unit,
   quantity: formatQuantity(fixed(scaled(item.quantity) - scaled(item.receivedQuantity))),
   unitCost: formatUnitCost(product.purchasePrice),
  }, ...current]);
  setFocusProduct(product.id);
 }
 async function lookup(barcode,searchInstead){
  if(busy||importing)return;
  if(barcode.length>128){searchInstead();return;}
  scanQueue.current.push({barcode,searchInstead});
  if(scanLock.current)return;
  scanLock.current=true;setScanning(true);setError('');
  try{while(scanQueue.current.length){
   const next=scanQueue.current.shift();
   try{draft.checkpoint({});const result=await api(`${root}/products/barcode?value=${encodeURIComponent(next.barcode)}`);scannedProduct.current=result.product.id;add(result.product);}
   catch(e){if(['PRODUCT_NOT_FOUND','PRODUCT_CODE_AMBIGUOUS'].includes(e.message))next.searchInstead();else setError(e.message);}
  }}finally{scanLock.current=false;setScanning(false);}
 }
 function edit(index,key,value){setLines(old=>old.map((l,i)=>i===index?{...l,[key]:value}:l));}
 function importLines(items) {
  setLines(previous=>[
   ...items.filter(item=>!previous.some(line=>line.productId===item.productId))
    .map(item=>({...item,unitCost:formatUnitCost(item.unitCost)})),
   ...previous,
  ]);
 }
 async function save(e){e.preventDefault();if(busy||scanning||importing||preview?.error)return;if(missingSupplier)return;if(!lines.length){setError('noLines');return;}setBusy(true);setError('');
  try{const common={...(canDiscount&&(discount||originalDiscount)?{discount:discount||'0'}:{}),...(kind==='RECEIPT'?{paymentTerms}:{}),documentDate:date,supplierReference:reference,notes,lines:lines.map(l=>({productId:l.productId,unit:l.unit,quantity:l.quantity,...(l.plannedItemId?{plannedItemId:l.plannedItemId}:{}),...(cost?{unitCost:l.unitCost}:{} )}))};
   const result=await api(doc?`${root}/operations/purchases/${doc.id}`:`${root}/operations/purchases`,{method:doc?'PATCH':'POST',body:doc?{...common,revision:doc.revision,...(canChooseSupplier&&supplier?.id?{supplierId:supplier.id}:{})}:{...common,clientKey,kind,locationId:location?.id,supplierId:supplier?.id,...(seed?{orderId:seed.id}:{})}});
   draft.clear();done(result);
  }catch(e){setError(e.message);}finally{setBusy(false);}
 }
 async function postImportedStock(items,importKey){
  if(!location?.id)throw Error('IMPORT_LOCATION');
  if(missingSupplier)throw Error('CREDIT_SUPPLIER_REQUIRED');
  const path=`${root}/operations/purchases`;
  const receipt=await api(path,{method:'POST',body:{
   clientKey:importKey,paymentTerms,kind:'RECEIPT',locationId:location.id,supplierId:supplier?.id,
   documentDate:date,supplierReference:reference,notes,
   lines:items.map(({productId,quantity,unitCost,unit})=>({productId,unit,quantity,...(cost?{unitCost}:{})})),
  }});
  // A retried import can return the current version of a previously edited draft.
  if(receipt.paymentTerms!==paymentTerms)throw Error('REVISION_CONFLICT');
  if(receipt.status!=='COMPLETED'){
   if(receipt.status!=='DRAFT'||receipt.revision!==0)throw Error('REVISION_CONFLICT');
   const posted=await api(`${path}/${receipt.id}/status`,{method:'POST',body:{revision:receipt.revision,action:'receive',confirm:true}});
   if(posted.status!=='COMPLETED')throw Error('IMPORT_UNCONFIRMED');
  }
  const received=new Set(items.map(item=>item.productId));
  setLines(previous=>previous.filter(item=>!received.has(item.productId)));
 }
 const lineTotal=line=>{
  if(!amountPattern.test(line.quantity)||!amountPattern.test(line.unitCost))return '—';
  const value=scaled(line.quantity)*scaled(line.unitCost);
  return formatPurchaseAmount(`${value/100000000n}.${String(value%100000000n).padStart(8,'0')}`,currency);
 };
 const validNumber='(0|[1-9][0-9]{0,13})([.][0-9]{1,4})?';
 const addingPurchase=kind==='RECEIPT'&&!doc&&!seed;
 const navigationBusy=busy||scanning||importing;
 const outlinedButtonClass=`${buttonClass} !border-slate-300 !bg-white !text-slate-700 hover:!bg-slate-50`;
 const navigationAction=embedded&&kind==='ORDER'?<a href={navigationBusy?undefined:'?tab=purchases'} aria-disabled={navigationBusy} className="text-sm font-semibold text-emerald-700 underline underline-offset-4 hover:text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-500 aria-disabled:opacity-50" onClick={event=>{
     if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
     event.preventDefault();if(!navigationBusy)close();
   }}>{lang==='ar'?'عرض سجل المشتريات':'Show purchase history'}</a>:<button type="button" className={buttonClass} disabled={navigationBusy} onClick={close}>
   <ArrowRight aria-hidden="true" className={`h-4 w-4 ${lang==='ar'?'':'rotate-180'}`}/>
   {c('back')}
  </button>;
 function renderPurchaseToolbar(importButtons){
  return <header dir={lang==='ar'?'rtl':'ltr'} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
   <h2 className="col-start-1 row-start-1 flex items-center gap-3 text-xl font-bold leading-tight text-slate-900 sm:text-2xl">
    <span aria-hidden="true" className="relative grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
     <ShoppingBag className="h-6 w-6"/><Plus className="absolute bottom-1.5 right-1.5 h-3.5 w-3.5 rounded-full bg-emerald-700 p-0.5 text-white ring-2 ring-emerald-50" strokeWidth={3}/>
    </span>
    {lang==='ar'?'إضافة أصناف شراء':'Add purchase items'}
   </h2>
   <div className="col-span-full row-start-2 flex flex-wrap gap-2 [&>*]:flex-auto md:col-span-1 md:col-start-2 md:row-start-1 md:[&>*]:flex-none">
    {importButtons}
   </div>
   <button type="button" className={`${outlinedButtonClass} col-start-2 row-start-1 md:col-start-3`} disabled={navigationBusy} onClick={close}>
    <X aria-hidden="true"/>{c('close')}
   </button>
  </header>;
 }
 const paymentField=(group,disabled)=>kind==='RECEIPT'&&<fieldset disabled={disabled} className="min-w-0 space-y-2">
  <legend className="text-sm font-medium text-slate-700">{c('paymentTerms')}</legend>
  <div className="grid grid-cols-2 gap-2">
   {['CASH','CREDIT'].map(term=><label key={term} className={`flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border text-sm font-semibold focus-within:ring-2 focus-within:ring-emerald-500 ${paymentTerms===term?'border-emerald-500 bg-emerald-50 text-emerald-800':'border-slate-200 bg-white text-slate-700'}`}>
    <input type="radio" name={formId+group} value={term} checked={paymentTerms===term} onChange={()=>setPaymentTerms(term)} className="accent-emerald-600"/>
    {c(term==='CASH'?'purchaseCash':'purchaseCredit')}
   </label>)}
  </div>
  {group==='importTerms'&&supplierRequired&&<SupplierSearch {...{api,c,lang,disabled}} required path={root+'/operations/suppliers'} value={supplier} onSelect={setSupplier}/>}
  {missingSupplier&&<p role="status" className="text-xs leading-5 text-amber-800">{c('CREDIT_SUPPLIER_REQUIRED')}</p>}
  {paymentTerms==='CASH'&&<p className="text-xs leading-5 text-slate-500">{c('purchaseCashHint')}</p>}
 </fieldset>;
 return <PageLayout className="mx-auto w-full max-w-screen-2xl">
 {!addingPurchase&&<header className="flex flex-wrap items-center justify-between gap-3">
  {!embedded&&<PageHeader title={c(kind==='ORDER'?'newOrder':'newReceipt')}/>}
  {navigationAction}
 </header>}
 {kind==='RECEIPT'&&!seed&&!plannedReceipt&&<ReceiptCsv {...{api,root,lang,cost,lines,context,c}} paymentField={paymentField('importTerms',busy)} missingSupplier={missingSupplier} renderToolbar={addingPurchase?renderPurchaseToolbar:undefined} disabled={busy||scanning} postStock={!doc&&!preview&&context.permissions['receiving.confirm']?postImportedStock:undefined} onBusy={setImporting} onImport={importLines}/>}
 <div dir={lang==='ar'?'rtl':'ltr'} className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,12fr)_minmax(0,7fr)]">
 <div className={`${panelClass} grid min-w-0 gap-4 sm:grid-cols-2 lg:order-last lg:grid-cols-1`}>
 <LocationChips {...{context,api,c,lang}} defaultSingle value={location} onChange={setLocation} disabled={busy||importing} documentLocation={source?.locationId?{id:source.locationId,name:source.locationName}:null} required/>
 <div className="min-w-0 space-y-2">
  <SupplierSearch {...{api,c,lang}} path={`${root}/operations/suppliers`} value={supplier} onSelect={setSupplier}
   disabled={busy||importing||!canChooseSupplier} required={supplierRequired}
   labelAction={canChooseSupplier&&context.permissions['suppliers.create']&&<button type="button" disabled={busy||scanning||importing}
   className="rounded text-sm font-semibold text-emerald-700 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50"
   onClick={e=>{trigger.current=e.currentTarget;setAddingSupplier(true);}}>{c('addSupplier')}</button>}/>
 </div>
 {paymentField('terms',busy||importing)}
 <Field id="document-date" dir={lang==='ar'?'rtl':'ltr'} form={formId} label={c('documentDate')} type="date" className={`${inputClass} min-h-11`}
  value={date} disabled={busy||importing} required onChange={e=>setDate(e.target.value)}/>
 <Field id="supplier-reference" wrapperClassName="min-w-0 sm:col-start-1" form={formId} label={c('supplierReference')} placeholder={c('supplierReferencePlaceholder')}
  value={reference} maxLength={120} disabled={busy||importing} onChange={e=>setReference(e.target.value)}/>
 <div className="min-w-0">
  <label htmlFor="document-notes" className="mb-1.5 block text-sm font-medium text-slate-700">{c('notes')}</label>
  <input id="document-notes" form={formId} className={inputClass} placeholder={c('notesPlaceholder')}
   maxLength={2000} value={notes} disabled={busy||importing} onChange={e=>setNotes(e.target.value)}/>
 </div>
 </div>
 <div className="min-w-0 space-y-5">
 {seed?.plannedItems?.length>0&&<div className={`${panelClass} space-y-3`}>
  <h3 className="font-semibold">{lang==='ar'?'أصناف طلب الشراء':'Planned items'}</h3>
  <p className="text-sm text-slate-600">{lang==='ar'?'اختر منتج المخزون المقابل لكل صنف استلمته.':'Choose the inventory product for each planned item you received.'}</p>
  {seed.plannedItems.filter(item=>scaled(item.quantity)>scaled(item.receivedQuantity)).map(item=><div key={item.id} className="space-y-2 border-t border-slate-100 pt-3">
   <p id={`planned-product-${item.id}`} className="text-sm font-medium">{item.name} · <bdi>{formatQuantity(fixed(scaled(item.quantity)-scaled(item.receivedQuantity)))}</bdi></p>
   {!lines.some(line=>line.plannedItemId===item.id) &&
    <ProductSearch {...{api,root,c,lang,context}} disabled={busy} describedBy={`planned-product-${item.id}`} onSelect={product=>addPlannedProduct(item,product)}/>}
  </div>)}
 </div>}
 <section className={`${panelClass} space-y-4`}>
 {!addingPurchase&&<h3 className="font-bold text-slate-900">{lang==='ar'?'إضافة أصناف الشراء':'Add purchase items'}</h3>}
 {!seed&&!plannedReceipt&&<div className="space-y-3">
 <ProductSearch {...{api,root,c,lang,context}} disabled={busy||importing} inputRef={productSearchRef}
  value={scan} onTextChange={setScan} onScan={lookup} onSelect={product=>{scannedProduct.current=null;add(product);}}
  label={lang==='ar'?'إضافة صنف':'Add item'}
  placeholder={lang==='ar'?'امسح الباركود أو اكتب الاسم أو الرمز':'Scan barcode or type a name or SKU'}/>
 </div>}
 <LocalDraftNotice {...{draft,lang}} busy={busy||importing}/><Feedback {...{error,c}}/>
 <form id={formId} onSubmit={save} className="space-y-5">
 {lines.length>0?<ul className="space-y-3">
  {lines.map((line,index)=><li key={line.productId} data-cost={cost?'visible':'hidden'} className="receipt-line grid items-start gap-x-3 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
   <div className="receipt-line-product min-w-0">
    <h4 className="break-words font-semibold">{line.name}</h4>
    <p className="mt-1 text-xs text-slate-500"><CopyableCode>{line.sku}</CopyableCode> · {unitLabel(line.unit,c)}</p>
   </div>
   <div className="receipt-line-field [grid-area:quantity]">
    <label htmlFor={`line-quantity-${index}`} className="mb-1.5 block text-sm font-medium text-slate-700">{c('quantity')}<RequiredMark/></label>
    <input ref={el=>quantityRefs.current[line.productId]=el} id={`line-quantity-${index}`}
     className={inputClass} dir="ltr" inputMode="decimal" pattern={validNumber} placeholder={c('lineQuantityPlaceholder')}
     required value={line.quantity} disabled={busy||importing} {...numericInput(value=>edit(index,'quantity',value), {selectAll:true})}
     onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(scannedProduct.current===line.productId)productSearchRef.current?.focus();else if(cost)document.getElementById(`line-cost-${index}`)?.focus();}}}/>
   </div>
   {cost&&<>
    <Field wrapperClassName="receipt-line-field [grid-area:cost]" id={`line-cost-${index}`} label={c('unitCost')} placeholder={c('costPlaceholder')} dir="ltr" inputMode="decimal"
     pattern={validNumber} required value={line.unitCost} disabled={busy||importing} {...numericInput(value=>edit(index,'unitCost',value), {selectAll:true, keepEmpty:true, formatOnBlur:formatUnitCost})}/>
    <div className="receipt-line-total min-w-0 text-sm">
     <p className="text-slate-500">{c('total')}</p>
     <p className="flex min-h-[var(--page-control-height)] items-center font-bold tabular-nums [overflow-wrap:anywhere]"><bdi dir="ltr">{preview?.lines?formatPurchaseAmount(preview.lines[index].total,currency):lineTotal(line)} {currency}</bdi></p>
     {preview?.lines&&<p className="text-xs font-medium text-emerald-800">{c('netUnitCost')} <bdi dir="ltr">{preview.lines[index].cost} {currency}</bdi></p>}
    </div>
   </>}
   <button type="button" className="[grid-area:remove] inline-flex size-[var(--page-control-height)] items-center justify-center justify-self-end self-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50"
    disabled={busy||importing} aria-label={`${c('remove')} ${line.name}`} onClick={()=>setLines(old=>old.filter((_,j)=>index!==j))}>
    <Trash2 className="h-4 w-4" aria-hidden="true"/>
   </button>
  </li>)}
 </ul>:<EmptyState icon={ShoppingBasket} className="grid min-h-40 content-center rounded-xl border border-dashed border-slate-200 bg-slate-50 px-5 py-6">
  {c('noLines')}
 </EmptyState>}
 {canDiscount&&<div className="border-t border-slate-200 pt-4">
  <div className="grid max-w-[28.75rem] grid-cols-2 items-end gap-3">
   <Field {...discountProps} id="receipt-discount" wrapperClassName="min-w-0" label={c('receiptDiscount')+' ('+currency+')'}
    value={discount} aria-invalid={discountError&&!discountInput.byPercent}
    {...numericInput(value=>setDiscountInput({value,byPercent:false}), {keepEmpty:true})}/>
   <Field {...discountProps} id="receipt-discount-percent" wrapperClassName="min-w-0" label={c('receiptDiscount')+' (%)'}
    value={percent} aria-invalid={discountError&&discountInput.byPercent}
    {...numericInput(value=>setDiscountInput({value,byPercent:true}), {keepEmpty:true})}/>
  </div>
  {discountError&&<p role="alert" id="discount-error" className="mt-1 text-sm text-red-700">
   {discountInput.byPercent?(lang==='ar'?'أدخل نسبة من 0 إلى 100 بأربع منازل عشرية كحد أقصى.':'Enter a percentage from 0 to 100 with up to four decimal places.'):c('RECEIPT_DISCOUNT_INVALID')}
  </p>}
 </div>}
 <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
  <button type="submit" className={primaryClass} disabled={preview?.error||busy||scanning||importing||!location||missingSupplier||!lines.length}>
   {c(busy?'saving':kind==='RECEIPT'?'reviewReceipt':'saveDraft')}
  </button>
  {lines.length>0&&<Totals {...{lines,c,cost,currency}} net={preview?.net}/>}
 </div></form>
 </section>
 </div>
 </div>
 {addingSupplier&&<SupplierForm path={`${root}/operations/suppliers`} {...{api,c,lang}}
  returnFocus={trigger.current} close={()=>setAddingSupplier(false)}
  done={saved=>{setSupplier(saved);setAddingSupplier(false);}}/>}
 </PageLayout>;
}
