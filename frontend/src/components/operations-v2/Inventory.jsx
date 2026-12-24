import ProductMovement, { InventoryDiscrepancies } from '../catalogue-v2/ProductMovement';
import { numericInput } from '../../lib/numericInput';
import { displayTimestamp } from '../../lib/displayDate';
import { Field } from '../auth-v2/Fields';
import TableStatus from '../page-layout/TableStatus';
import {PageLayout, PageSummaryBadge} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { Boxes, ChevronDown, Info, Pencil } from 'lucide-react';
import { currencyFormatter } from '@/lib/currencyFormat';
import { formatQuantity } from '@/lib/quantity';
import CopyableCode from '@/components/CopyableCode';
import { unitLabel } from '../catalogue-v2/units';
import { useRef, useState } from 'react';
import { useLiveSearch, useResource } from '../business-v2/useBusinessApi';
import { buttonClass, Feedback, Modal, Pager, primaryClass, Table } from '../business-v2/UI';
import ProductTableSearch from '../business-v2/ProductTableSearch';
function MovementDetails({row, location, timezone, c, lang, close, returnFocus}) {
 const ar=lang==='ar';
 const fields=[
  [ar?'من':'From', row.from??'—'],
  [ar?'إلى':'To', row.to??'—'],
  [c('selectedLocation'), location.name],
  [c('quantity'), <><bdi>{formatQuantity(row.quantity)}</bdi> {unitLabel(row.product.unit,c)}</>],
  [c('date'), displayTimestamp(row.createdAt, ar?'ar-AE':'en-GB',{timeZone:timezone})],
  [c('reference'), <bdi dir="ltr">{row.reference||'—'}</bdi>],
  [c('sku'), <CopyableCode>{row.product.sku}</CopyableCode>],
  [c('barcodes'), row.product.barcodes?.length ? row.product.barcodes.map(barcode=>(
   <div key={barcode.value}><CopyableCode kind="barcode">{barcode.value}</CopyableCode></div>
  )) : '—'],
 ];
 if(row.notes)fields.push([ar?'ملاحظات':'Notes',row.notes]);
 return <Modal title={ar?'تفاصيل حركة المخزون':'Stock movement details'}
  description={`${row.product.name} · ${c(row.type)}`} {...{c,lang,close,returnFocus}}>
  <dl className="grid gap-3 sm:grid-cols-2">
   {fields.map(([label,value])=>(
    <div key={label} className="min-w-0 break-words rounded-lg bg-slate-50 p-3">
     <dt className="text-xs text-slate-500">{label}</dt>
     <dd className="mt-1 text-sm font-medium text-slate-900">{value}</dd>
    </div>
   ))}
  </dl>
 </Modal>;
}
function EditUnitCost({row,api,context,c,lang,currency,close,returnFocus,reload}){
 const [value,setValue]=useState(()=>formatQuantity(row.unitCost));
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const submitting=useRef(false);
 const conflict=error==='REVISION_CONFLICT';
 async function save(event){
  event.preventDefault();
  if(submitting.current||conflict||value==='')return;
  submitting.current=true;
  setBusy(true);
  setError('');
  try{
   await api(`/businesses/${context.business.id}/products/${row.productId}`,{
    method:'PATCH',body:{revision:row.product.revision,purchasePrice:value},
   });
   close();
   reload();
  }catch(err){setError(err.message);}
  finally{submitting.current=false;setBusy(false);}
 }
 const cancelButton=<button type="button" className={buttonClass} onClick={close} disabled={busy}>{c('cancel')}</button>;
 return <Modal title={`${c('stockUnitCost')} · ${row.product.name}`}
  description={lang==='ar'?'يسري التغيير على جميع المواقع. يُرحّل فرق قيمة المخزون بقيد تسوية دون تغيير تكلفة المبيعات السابقة.':'This changes the cost at all locations. Any change in stock value posts an adjustment. Past sales keep their original costs.'}
  {...{c,lang,busy,close,returnFocus}}>
  <form onSubmit={save} className="space-y-4">
   <Feedback c={c} error={error} retry={conflict?()=>{close();reload();}:undefined}/>
   <Field id="stock-unit-cost" label={`${c('stockUnitCost')} (${currency})`} value={value}
    {...numericInput(setValue,{keepEmpty:true})} required dir="ltr" inputMode="decimal"
    pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?" disabled={busy||conflict}/>
   {/^0(?:\.0{1,4})?$/.test(value)&&Number(row.stockValue)>0&&
    <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
     {lang==='ar'?'قيمة هذا الصنف في الموقع المحدد بعد التأكيد':'Stock value for this item at the selected location after confirmation'}
     {' · '}<bdi>{currencyFormatter(lang,{style:'currency',currency}).format(row.stockValue)}</bdi>
     {' '}{lang==='ar'?'إلى':'to'}{' '}<bdi>{currencyFormatter(lang,{style:'currency',currency}).format(0)}</bdi>
    </p>}
   <div className="flex flex-wrap justify-end gap-2 rtl:justify-start">
    {lang!=='ar'&&cancelButton}
    <button className={primaryClass} disabled={busy||conflict||value===''||Number(value)===Number(row.unitCost)}>{busy?c('saving'):lang==='ar'?'تأكيد تعديل التكلفة':'Confirm cost change'}</button>
    {lang==='ar'&&cancelButton}
   </div>
  </form>
 </Modal>;
}
function StockRows({api,context,pinLocked,c,lang,location,view,setPage,resource,search,setSearch,query,setQuery,valuation,formatValue}){
 const [movement,setMovement]=useState(null),movementTrigger=useRef(null);
 const {data,error,reload}=resource;
 const [editing,setEditing]=useState(null),costTrigger=useRef(null);
 const currentResults=query===search.trim();
 const products=data&&currentResults
  ? {items:[...new Map(data.items.map(({productId,product})=>[productId,{...product,id:productId}])).values()]}
  : null;
 function searchStock(term){
  setSearch(term);
  setQuery(term);
  setPage(1);
 }
 return <div className="space-y-4"><Feedback {...{error,c}} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
 <><Table showRows={!!data} searchContent={<ProductTableSearch id="stock-search" {...{c,lang}}
   value={search} onChange={setSearch} onSearch={searchStock} results={products} failed={currentResults&&Boolean(error)}
   onSelect={product=>searchStock(product.sku||product.name)}/>} c={c} numericHeaders={['stockUnitCost','stockValue']} headers={view==='balances'?['productName','barcodes','unit','onHand','reserved','available',...(valuation?['stockUnitCost','stockValue']:[]),'status']:['date','productName','barcodes','movement','quantity','unit','reference']} empty={!data?.items.length} tableClassName="min-w-[880px]">{data?.items.map(row=><tr key={row.id}>{view==='movements'&&<td className="px-5 py-3 whitespace-nowrap text-start"><bdi>{displayTimestamp(row.createdAt, lang==='ar'?'ar-AE':'en-GB',{timeZone:context.business.reportingTimezone||context.business.timezone})}</bdi></td>}<td className="px-5 py-3 font-semibold">{row.product.name}<span className="block text-xs text-slate-500"><CopyableCode>{row.product.sku}</CopyableCode></span>
 <ProductMovement {...{context,api,c,lang,pinLocked}} product={{...row.product,id:row.productId}} initialLocationId={location.id}/>
 </td><td className="px-5 py-3 text-start">{row.product.barcodes?.length?row.product.barcodes.map(b=><span className="block" key={b.value}><CopyableCode kind="barcode">{b.value}</CopyableCode></span>):'—'}</td>{view==='balances'?<><td className="px-5 py-3">{unitLabel(row.product.unit,c)}</td>{['onHand','reserved','available'].map(k=><td key={k} className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{formatQuantity(row[k])}</bdi></td>)}
 {valuation&&<>
 <td className="whitespace-nowrap px-5 py-3 text-end tabular-nums">{!pinLocked && context.permissions['catalogue.edit'] && context.permissions['inventory.revalue'] && context.permissions['locations.all'] && !context.business.fifoStartedAt && Number.isInteger(row.product.revision)
  ? <button type="button" className="inline-flex min-h-9 items-center gap-2 rounded-md px-2 text-emerald-700 hover:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-500"
     aria-label={`${c('edit')} · ${c('stockUnitCost')} · ${row.product.name}`}
     onClick={event=>{costTrigger.current=event.currentTarget;setEditing(row);}}>
     <bdi>{formatValue(row.unitCost)}</bdi><Pencil aria-hidden="true" className="h-3.5 w-3.5"/>
    </button>
  : <bdi>{formatValue(row.unitCost)}</bdi>}</td>
 <td className="whitespace-nowrap px-5 py-3 text-end font-semibold tabular-nums"><bdi>{formatValue(row.stockValue)}</bdi></td></>}
 <td className="px-5 py-3">{row.lowStock?<TableStatus status="LOW">{c('lowStock')}</TableStatus>:'—'}</td></>:<><td className="px-5 py-3"><div className="flex items-center gap-2">
 <span>{c(row.type)}</span>
 <button type="button" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-emerald-700 hover:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-500"
  aria-label={`${lang==='ar'?'تفاصيل حركة المخزون':'Stock movement details'}: ${row.product.name}`}
  onClick={e=>{movementTrigger.current=e.currentTarget;setMovement(row);}}>
  <Info aria-hidden="true" className="h-4 w-4"/>
 </button>
 </div></td><td className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{formatQuantity(row.quantity)}</bdi></td><td className="px-5 py-3">{unitLabel(row.product.unit,c)}</td><td className="px-5 py-3 break-all min-w-48 text-start"><bdi dir="ltr">{row.reference}</bdi></td></>}</tr>)}</Table>{data&&!data.items.length&&<p className="text-sm text-slate-500">{c('stockEmptyHint')}</p>}{data&&<Pager {...{data,setPage,c}}/>}</>
 {editing&&!pinLocked&&<EditUnitCost row={editing} currency={valuation.currency} returnFocus={costTrigger.current}
  {...{api,context,c,lang,reload}} close={()=>setEditing(null)}/>}
 {movement&&<MovementDetails row={movement} timezone={context.business.reportingTimezone||context.business.timezone}
  {...{location,c,lang}} returnFocus={movementTrigger.current} close={()=>setMovement(null)}/>}
 </div>;
}
function InventorySelect({id,label,value,disabled,onChange,display,children}){
 return <div className="min-w-0">
  <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
  <div className="relative flex h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus-within:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-700">
   <bdi dir="auto" aria-hidden="true" className="truncate">{display}</bdi>
   {!disabled&&<ChevronDown aria-hidden="true" className="ms-auto h-4 w-4 shrink-0 text-slate-600"/>}
   <select id={id} value={value} disabled={disabled} onChange={onChange}
    className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default">{children}</select>
  </div>
 </div>;
}
export default function Inventory({context,api,c,lang,pinLocked}){
 const location=context.activeLocation;
 const locations=context.locationOptions;
 const [view,setView]=useState('balances'),[page,setPage]=useState(1);
 const [search,setSearch]=useState(''),[query,setQuery]=useState('');
 useLiveSearch(search,query,setQuery,setPage);
 const resource=useResource(api,location?`/businesses/${context.business.id}/operations/inventory?locationId=${location.id}&view=${view}&page=${page}&search=${encodeURIComponent(query)}`:null);
 const valuation=context.permissions?.['catalogue.cost']&&resource.data?.stockValuation;
 const formatter=valuation&&currencyFormatter(lang,{style:'currency',currency:valuation.currency,maximumFractionDigits:4});
 const formatValue=value=>value==null?c('stockValueUnavailable'):formatter.format(value);
 const ar=lang==='ar';
 return <PageLayout>
  <header dir={ar?'rtl':'ltr'} className="space-y-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
   <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
   <h2 className="flex items-center gap-3 text-xl font-bold leading-tight text-slate-900 sm:text-2xl">
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><Boxes aria-hidden="true" className="h-6 w-6"/></span>
    {c('inventory')}
   </h2>
   {valuation&&<div className="min-w-0 border-s border-slate-200 ps-4">
    <PageSummaryBadge>
     <span>{c('totalStockValue')}</span>
     <bdi className="whitespace-nowrap font-semibold tabular-nums">{formatValue(valuation.total)}</bdi>
    </PageSummaryBadge>
   </div>}
   </div>
   <div className="max-w-sm">
    <InventorySelect id="stock-view" label={ar?'عرض المخزون':'Inventory view'} value={view} display={c(view)} disabled={!location}
     onChange={e=>{setView(e.target.value);setPage(1);}}>
     {['balances','movements'].map(key=><option key={key} value={key}>{c(key)}</option>)}
    </InventorySelect>
   </div>
  </header>
 {locations?.error&&<Feedback c={c} error={locations.error} retry={locations.reload}/>}
 {locations?.loading&&<LoadingState>{c('loading')}</LoadingState>}
 {!location&&!locations?.loading&&!locations?.error&&<p>{ar?'لا توجد مواقع متاحة.':'No locations available.'}</p>}
 {location&&<InventoryDiscrepancies key={'check-'+location.id} initialLocationId={location.id} {...{api,context,c,lang,pinLocked}}/>}
 {location&&<StockRows key={location.id} {...{api,context,pinLocked,c,lang,location,view,setPage,resource,search,setSearch,query,setQuery,valuation,formatValue}}/>}
 </PageLayout>;
}
