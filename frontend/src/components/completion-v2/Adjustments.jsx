import CountSheet,{validCount} from './CountSheet';
import { displayDay } from '../../lib/displayDate';
import TableStatus from '../page-layout/TableStatus';
import DateRangeFields from '../business-v2/DateRangeFields';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import CustomerReturn,{OriginalSaleReceipt,returnCopy} from './CustomerReturn';
import Detail from './AdjustmentDetail';
import { Select as StyledSelect, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { numericInput } from '../../lib/numericInput';
import { ArrowRight } from 'lucide-react';
import { formatQuantity } from '@/lib/quantity';
import CopyableCode from '@/components/CopyableCode';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { unitLabel } from '../catalogue-v2/units';
import {useRef,useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {useResource} from '../business-v2/useBusinessApi';
import {Feedback,Table,Pager,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
import ProductSearch from '../operations-v2/ProductSearch';
import PurchaseInvoices from './PurchaseInvoices';
import {LocationChoice,decimalPattern} from './Shared';
function Editor({context,api,c,lang,kind,done,close,initialSupplier,embedded=false,readOnly=false}){
 const root=`/businesses/${context.business.id}`,[chosen,setLocation]=useState(()=>kind==='COUNT'&&!context.activeLocation?.archivedAt?context.activeLocation??null:null),[source,setSource]=useState(null),[rows,setRows]=useState([]),[reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),key=useRef(crypto.randomUUID()),last=useRef('');const returns=kind==='SUPPLIER_RETURN';
 const ar=lang==='ar';
 const location=returns?context.activeLocation:chosen;
 const full=!!source?.full;
 const count=kind==='COUNT';
 const complete=count?validCount(rows):rows.length>0 && (returns ? rows.some(r=>r.quantity!=='') : rows.every(r=>r.quantity!==''));
 const [invoicePage,setInvoicePage]=useState(1);
 const [invoiceFilters,setInvoiceFilters]=useState({from:'',to:'',reference:''});
 const draftKey=`adjustment:${kind}:${initialSupplier?.id||'all'}`+(returns?':'+location?.id:'');
 const draft=useLocalDraft(readOnly?null:draftKey,{location,source,rows,reason,clientKey:key.current,fingerprint:last.current},saved=>{setLocation(saved.location);setSource(saved.source);setRows(count?saved.rows.filter(row=>row.quantity!==''):saved.rows);setReason(saved.reason);key.current=saved.clientKey;last.current=saved.fingerprint;});
 async function selectSource(row,whole,cancelInvoice=false){
  if(busy)return;
  setBusy(true);
  setError('');
  try{
   const original=await api(`${root}/workflows/adjustments/source/${row.id}?kind=${kind}`);
   if(original.locationId!==location.id)throw new Error('SOURCE_LOCATION_MISMATCH');
   const remaining=original.lines.filter(line=>Number(line.remaining)>0);
   const partial=original.lines.some(line=>line.quantity!==line.remaining);
   setSource({id:row.id,reference:original.reference,remainingToken:original.remainingToken,full:whole,partial,cancelInvoice});
   setRows(remaining.map(line=>({...line,sourceLineId:line.id,quantity:whole?line.remaining:'',condition:'RESTOCK'})));
   setReason(cancelInvoice?c('PURCHASE_CANCEL'):whole?(partial?(ar?'إرجاع الكميات المتبقية':'Return all remaining quantities'):(ar?'إرجاع الفاتورة كاملة':'Return entire invoice')):'');
  }catch(e){setError(e.message);}finally{setBusy(false);}
 }
 function chooseAnother(){
  if(draft.status==='conflict')return;
  draft.reset();
  setError('');
 }
 function addProduct(p){
  setRows(old=>old.some(r=>r.productId===p.id)?old:[...old,{productId:p.id,name:p.name,sku:p.sku,unit:p.unit,quantity:'',condition:'RESTOCK'}]);
 }
 async function save(e){
  e.preventDefault();
  if(!location||busy||!complete)return;
  setError('');
  setBusy(true);
  const body={
   kind,locationId:location.id,...(source?{sourceId:source.id}:{}),reason,
   ...(source?.cancelInvoice&&{invoiceCancellation:true}),
   ...(full&&source.remainingToken?{remainingToken:source.remainingToken}:{
    lines:rows.filter(r=>r.quantity!=='').map(r=>({
     productId:r.productId,
     ...(r.sourceLineId?{sourceLineId:r.sourceLineId}:{}),
     ...(kind==='COUNT'?{expected:r.expected,snapshotToken:r.snapshotToken,unit:r.unit}:{}),
     quantity:r.quantity,condition:r.condition,
    })),
   }),
  };
  const fingerprint=JSON.stringify(body);
  if(last.current!==fingerprint){last.current=fingerprint;key.current=crypto.randomUUID();}
  draft.checkpoint({clientKey:key.current,fingerprint});
  try{
   const result=await api(`${root}/workflows/adjustments`,{method:'POST',body:{...body,clientKey:key.current}});
   draft.clear();
   done(result);
  }catch(e){setError(e.message);}finally{setBusy(false);}
 }
 return <PageLayout as="div">{!embedded&&<PageHeader title={kind==='DAMAGE'?c(kind):<>{c(returns?'newReturn':'newRecord')} · {c(kind)}</>} accessory={<button className={buttonClass} disabled={busy} onClick={close}><ArrowRight aria-hidden="true" className={`h-4 w-4 shrink-0 ${lang==='ar'?'':'rotate-180'}`} />{c('back')}</button>}/>}<LocalDraftNotice {...{draft,lang,busy}}/><Feedback {...{c,error}}/><div className={`${panelClass} space-y-4`}>
 {returns ? !source ?
   <PurchaseInvoices {...{context,location,api,root,c,lang,initialSupplier,busy,selectSource,readOnly,invoiceFilters,setInvoiceFilters}} page={invoicePage} setPage={setInvoicePage}/> :
   <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <strong>{c(source.cancelInvoice?'PURCHASE_CANCEL':'SUPPLIER_RETURN')} · <bdi>{source.reference}</bdi></strong>
     <button type="button" className={buttonClass} onClick={chooseAnother} disabled={busy||draft.status==='conflict'}>{ar?'اختيار فاتورة أخرى':'Choose another invoice'}</button>
    </div>
    <p role="status" className="text-sm text-slate-600">{!rows.length?
     (ar?'سبق إرجاع جميع أصناف هذه الفاتورة.':'All items on this invoice have already been returned.'):
     source.cancelInvoice?(ar?'عند الاعتماد تُخصم كل الكميات المتبقية ويُسجّل قيد عكسي مرتبط بالفاتورة.':'Approval removes all remaining quantities and records a reversal linked to this invoice.'):
     full?(source.partial?(ar?'سيتم إرجاع الكميات المتبقية فقط بعد خصم المرتجعات السابقة.':'Only the remaining quantities will be returned.'):
      (ar?'تم تحديد جميع أصناف الفاتورة وكمياتها.':'All invoice items and quantities are selected.')):c('returnEntryHint')}</p>
    {full&&rows.length>0&&<ul className="divide-y divide-slate-100">{rows.map(row=>
     <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
      <bdi className="break-words">{row.name}</bdi><span><bdi>{formatQuantity(row.remaining)}</bdi> {unitLabel(row.unit,c)}</span>
     </li>)}</ul>}
   </div> : <>
  {kind==='COUNT'&&<p className="text-sm text-slate-500">{c('countEntryHint')}</p>}
  <LocationChoice {...{context,api,c,lang}} defaultSingle={count} value={location} onChange={setLocation} disabled={busy||rows.length>0}/>
  {!location&&rows.length>0&&<div className="space-y-2">
   <p role="status" className="text-sm text-slate-600">{ar?'لم يعد موقع هذه الأصناف متاحًا.':'The location for these items is no longer available.'}</p>
   <button type="button" className={buttonClass} disabled={busy} onClick={()=>setRows([])}>
    {ar?'إزالة الأصناف واختيار موقع آخر':'Clear items and choose another location'}
   </button>
  </div>}
  {location&&count&&<CountSheet key={location.id} {...{api,root,location,c,lang,rows,setRows,busy}}/>}
  {location&&!count&&<ProductSearch {...{api,root,c,lang,context}} disabled={busy} onSelect={addProduct}/>}
 </>}</div>
 {(!returns||rows.length>0)&&
 <form onSubmit={save} className="space-y-4"><fieldset disabled={busy} className="space-y-4 min-w-0">{!count&&!full&&rows.map((r,i)=><div key={r.sourceLineId||r.productId} className={`${panelClass} space-y-3`}><h3 className="font-semibold break-words">{r.name} <CopyableCode className="text-xs text-slate-500">{r.sku}</CopyableCode></h3><p className="text-sm text-slate-500">{c('unit')}: {unitLabel(r.unit,c)}{returns&&<> · {c('returnRemaining')}: <bdi>{formatQuantity(r.remaining)}</bdi></>}</p><div className="grid sm:grid-cols-2 gap-4"><Field id={`adjust-quantity-${i}`} label={c('quantity')} value={r.quantity} {...numericInput(value=>setRows(old=>old.map((x,j)=>i===j?{...x,quantity:value}:x)), {selectAll:true,keepEmpty:returns})} placeholder={c('quantityExample')} inputMode="decimal" pattern={decimalPattern} required={!returns}/></div>{!returns&&<button type="button" className={buttonClass} onClick={()=>setRows(old=>old.filter((_,j)=>j!==i))}>{c('saleRemove')}</button>}</div>)}<Field id="adjust-reason" label={c('recordReason')} value={reason} onChange={e=>setReason(e.target.value)} placeholder={c('recordReasonExample')} required minLength={5} maxLength={2000}/></fieldset><button className={primaryClass} disabled={busy||!location||!complete}>{c(busy?'saving':'saveDraft')}</button></form>}</PageLayout>;
}
export default function Adjustments({context,api,c,lang,mode='returns',initialSupplier,initialAction}){
 const options=initialSupplier?['SUPPLIER_RETURN']:mode==='counts'?['COUNT']:mode==='damage'?['DAMAGE']:[...(context.permissions['sales.view']?['CUSTOMER_RETURN']:[]),...(context.permissions['purchasing.view']?['SUPPLIER_RETURN']:[])],available=options.length?options:['CUSTOMER_RETURN'];const requestedKind = initialAction === 'customer' ? 'CUSTOMER_RETURN' : initialAction === 'supplier' ? 'SUPPLIER_RETURN' : null;
 const startReturn = mode === 'returns' && options.includes(requestedKind) && !!context.permissions['returns.create'];
 const [kind,setKind]=useState(startReturn ? requestedKind : available[0]),[page,setPage]=useState(1),[doc,setDoc]=useState(null),[edit,setEdit]=useState(startReturn),[openFailure,setOpenFailure]=useState(null),[busy,setBusy]=useState(false);
 const [dates,setDates]=useState({from:'',to:''});
 const invalidRange=!!(dates.from&&dates.to&&dates.from>dates.to);
 const query=new URLSearchParams({kind,page:String(page)});
 if(initialSupplier)query.set('supplierId',initialSupplier.id);
 if(dates.from)query.set('from',dates.from);
 if(dates.to)query.set('to',dates.to);
 const {data,error:loadError,reload}=useResource(api,invalidRange?null:`/businesses/${context.business.id}/workflows/adjustments?${query}`);
 const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:context.business.reportingTimezone||context.business.timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'});
 function changeDate(field,value){
  setDates(current=>({...current,[field]:value}));
  setPage(1);
  setOpenFailure(null);
 }
 const close=()=>{setDoc(null);setEdit(false);setOpenFailure(null);reload();};const shared={context,api,c,lang,initialSupplier};async function open(id){setBusy(true);setOpenFailure(null);try{setDoc(await api(`/businesses/${context.business.id}/workflows/adjustments/${id}`));}catch(e){setOpenFailure({id,message:e.message});}finally{setBusy(false);}}
 const [lastSale,setLastSale]=useState(null);
 const isCustomerReturn=kind==='CUSTOMER_RETURN';
 const showSale=isCustomerReturn&&context.permissions['sales.view'];
 if(edit&&kind==='CUSTOMER_RETURN')return <CustomerReturn {...shared} close={close}/>;
 const showPurchases=kind==='SUPPLIER_RETURN'&&context.permissions['purchasing.view'];
 const optionsState=context.locationOptions;
 const editor=showPurchases&&(!context.activeLocation||context.activeLocation.archivedAt)?
  (optionsState?.loading?<LoadingState>{c('loading')}</LoadingState>:optionsState?.error?<Feedback error={optionsState.error} c={c} retry={optionsState.reload}/>:
   <p>{lang==='ar'?'اختر متجراً نشطاً من أعلى الصفحة.':'Choose an active location at the top of the page.'}</p>):
  <Editor key={showPurchases?context.activeLocation.id:kind} {...shared} {...{kind,close}}
    embedded={!edit} readOnly={showPurchases&&!context.permissions['returns.create']}
    done={d=>{setDoc(d);setEdit(false);}}/>;
 if(edit)return editor;
 if(doc)return <Detail {...{doc,api,lang,close}} c={doc.kind==='CUSTOMER_RETURN'?returnCopy(c,lang):c} done={setDoc}>{showSale&&doc.sourceId&&<OriginalSaleReceipt key={doc.revision} {...{api,c,lang}} root={`/businesses/${context.business.id}`} saleId={doc.sourceId}/>}</Detail>;
 const actions=[{id:'create',label:c(mode==='counts'?'newCount':mode==='damage'?'newDamage':'newReturn'),
   variant:'primary',visible:!showSale&&!showPurchases&&!!context.permissions[`${mode}.create`],onClick:()=>setEdit(true)}];
 const kindFilter=available.length>1&&<div className="max-w-sm">
   <label htmlFor="adjust-kind" className="mb-1.5 block text-sm font-medium text-slate-700">{c('recordType')}</label>
   <StyledSelect dir={lang==='ar'?'rtl':'ltr'} value={kind} onValueChange={value=>{setOpenFailure(null);setKind(value);setPage(1);}}>
    <SelectTrigger id="adjust-kind" className="h-11 gap-2 rounded-lg border-slate-200 bg-white text-start shadow-none focus:ring-2 focus:ring-emerald-500">
     <SelectValue />
    </SelectTrigger>
    <SelectContent align="start" className="rounded-lg border-slate-200 bg-white shadow-md">
     {available.map(value=><SelectItem key={value} value={value}
      className="min-h-10 cursor-pointer rounded-md ps-3 pe-8 data-[state=checked]:font-semibold data-[state=checked]:text-emerald-800 rtl:[&>span:first-child]:left-2 rtl:[&>span:first-child]:right-auto">
      {c(value)}
     </SelectItem>)}
    </SelectContent>
   </StyledSelect>
  </div>;
 return <PageLayout as="div" title={c(mode)} actions={actions}><Feedback c={c} error={openFailure?.message || loadError} retry={openFailure ? () => open(openFailure.id) : reload}/>{!invalidRange&&!data&&!loadError&&<LoadingState>{c('loading')}</LoadingState>}{kindFilter}
  {showPurchases&&editor}
  {showSale&&<CustomerReturn {...shared} embedded defaultSale={lastSale} onChooseSale={setLastSale} readOnly={!context.permissions['returns.create']} onReview={setDoc}/>}
  {(showSale||showPurchases)&&<h3 className="font-semibold">{lang==='ar'?'سجل المرتجعات':'Return history'}</h3>}
  <Table showRows={!!data} searchable={false} filters={false} primaryFilters={<DateRangeFields id="adjustments" {...dates} c={c} onChange={changeDate}/>} c={c} headers={['reference',...(isCustomerReturn?['saleInvoiceReference']:[]),'documentDate','selectedLocation','status','actions']} empty={!data?.items.length}>
   {data?.items.map(r=><tr key={r.id}>
    <td className="p-4"><bdi>{r.reference}</bdi>
      {r.invoiceCancellation&&<span className="block text-xs text-slate-600">{c(isCustomerReturn?'SALE_CANCEL':'PURCHASE_CANCEL')}</span>}
    </td>
    {isCustomerReturn&&<td className="p-4 whitespace-nowrap"><bdi dir="ltr">{r.sourceReference||'—'}</bdi></td>}
    <td className="p-4 whitespace-nowrap tabular-nums">{r.createdAt?<time dateTime={r.createdAt} dir="ltr">{displayDay(dateFormat.format(new Date(r.createdAt)), lang)}</time>:'—'}</td>
    <td className="p-4">{r.locationName}</td>
    <td className="p-4"><TableStatus status={r.status}>{c(r.status)}</TableStatus></td>
    <td className="p-4"><button className={buttonClass} disabled={busy} onClick={()=>open(r.id)}>{c('openInvoice')}</button></td>
   </tr>)}
  </Table>
  {data&&<Pager {...{data,setPage,c}}/>}</PageLayout>;
}
