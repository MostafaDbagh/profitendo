import useBusinessDay from '../business-v2/useBusinessDay';
import CalendarInput from '../CalendarInput';
import { displayDay } from '../../lib/displayDate';
import { Pencil, Trash2 } from 'lucide-react';
import TableStatus from '../page-layout/TableStatus';
import CustomerLink from '../loyalty/CustomerLink';
import {OptionalFields} from '../business-v2/Disclosure';
import Card from '../loyalty/Card';
import CustomizableTable from '../business-v2/CustomizableTable';
import {PageHeader, PageLayout, PageSummaryBadge} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import CustomerReturn from '../completion-v2/CustomerReturn';
import { saleStaff } from './saleStaff';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react';
import { Field } from '../auth-v2/Fields';
import DateRangeFields from '../business-v2/DateRangeFields';
import { Feedback,Modal,Select,Pager,buttonClass,primaryClass,panelClass } from '../business-v2/UI';
import { useResource } from '../business-v2/useBusinessApi';
import Editor from './Editor';
import Receipt,{money} from './Receipt';
function SaleDetail({initialDetails,rememberDetails,canViewCustomers,canRedeem,doc,setDoc,onDateSaved,path,api,c,lang,edit,close,onReturn,focusPayment=false}){
 const [method,setMethod]=useState('CASH'),[received,setReceived]=useState(doc.total),[reference,setReference]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[cancel,setCancel]=useState(null),key=useRef(crypto.randomUUID()),last=useRef(''),submitting=useRef(false);
 const [customerDetails,setCustomerDetails]=useState(initialDetails);
 const [linking,setLinking]=useState(false);
 const [dateEditing,setDateEditing]=useState(false),[dateValue,setDateValue]=useState(''),[dateBusy,setDateBusy]=useState(false);
 const maxInvoiceDate=useBusinessDay(doc.timezone)+'T23:59';
 const futureDate=dateValue>maxInvoiceDate;
 const invoiceDate=doc.invoiceDate||doc.completedAt||doc.createdAt;
 function localDateTime(value){
  const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:doc.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const parts=Object.fromEntries(formatter.formatToParts(new Date(value)).map(p=>[p.type,p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
 }
 const changedDate=useRef(false);
 async function saveInvoiceDate(){
  if(futureDate||!dateValue||dateBusy||busy)return;
  setDateBusy(true);setError('');
  try{
   const updated=await api(`${path}/${doc.id}/invoice-date`,{method:'PATCH',body:{revision:doc.revision,invoiceDate:dateValue}});
   draft.clear();
   changedDate.current=true;
   onDateSaved(updated);
   setDateEditing(false);
  }catch(e){setError(e.message);}finally{setDateBusy(false);}
 }
 const details=customerDetails??{customerId:doc.customerId??null,customerName:doc.customerName??'',customerPhone:doc.customerPhone??'',notes:doc.notes??''};
 function changeDetails(patch){setCustomerDetails({...details,...patch});}
 function leave(action){rememberDetails(customerDetails);action();}
 const draft=useLocalDraft(`checkout:${doc.id}:${doc.revision}`,{method,received,reference,...(customerDetails&&{customerDetails}),clientKey:key.current,fingerprint:last.current},saved=>{if(saved.customerDetails)setCustomerDetails(saved.customerDetails);setMethod(saved.method);setReceived(saved.received);setReference(saved.reference);key.current=saved.clientKey;last.current=saved.fingerprint;});
 // A date-only edit changes the draft revision, not the payment or customer.
 // Persist the entered fields under the new revision, without replaying an old checkout.
 useLayoutEffect(()=>{
  if(!changedDate.current)return;
  changedDate.current=false;
  key.current=crypto.randomUUID();
  last.current='';
  draft.checkpoint({clientKey:key.current,fingerprint:''});
 },[draft]);
 async function complete(e){e.preventDefault();if(busy||linking||dateBusy||submitting.current)return;submitting.current=true;setBusy(true);setError('');const content={revision:doc.revision,expectedTotal:doc.total,...(customerDetails&&{customerDetails}),confirm:true,payment:{method,received,reference}};const fingerprint=JSON.stringify(content);if(last.current!==fingerprint){key.current=crypto.randomUUID();last.current=fingerprint;}draft.checkpoint({clientKey:key.current,fingerprint:last.current});
 try{const result=await api(`${path}/${doc.id}/checkout`,{method:'POST',body:{...content,clientKey:key.current}});draft.clear();setDoc(result);}catch(e){setError(e.message);}finally{submitting.current=false;setBusy(false);}}
 async function cancelDraft(){setBusy(true);setError('');try{setDoc(await api(`${path}/${doc.id}/cancel`,{method:'POST',body:{revision:doc.revision,confirm:true}}));setCancel(null);}catch(e){setError(e.message);setCancel(null);}finally{setBusy(false);}}
 const titleKey=doc.status==='DELETED'?'saleDeletedReceipt':doc.status==='COMPLETED'?'saleReceipt':'saleQuote';
 const gridClass=doc.capabilities.checkout?'lg:grid-cols-2':'grid-cols-1 max-w-2xl mx-auto w-full';
 return <PageLayout as="div"><PageHeader title={c(titleKey)} accessory={<>{doc.status==='COMPLETED'&&onReturn&&doc.invoiceStatus!=='FULLY_RETURNED'&&<>
   <button type="button" className={buttonClass} onClick={()=>onReturn('partial')}>{lang==='ar'?'إرجاع منتجات':'Return items'}</button>
   <button type="button" data-action="cancel" className={buttonClass} onClick={()=>onReturn('full')}>{lang==='ar'?'إلغاء الفاتورة':'Cancel invoice'}</button>
  </>}{doc.status==='COMPLETED'&&<button type="button" className={primaryClass} onClick={()=>window.print()}>{c('printReceipt')}</button>}<button className={buttonClass} disabled={busy||linking} onClick={()=>leave(close)}>{c('close')}</button></>}/>{!dateEditing&&<Feedback {...{c,error}}/>}<div className={`grid gap-5 items-start ${gridClass}`}><div className={`${panelClass} ${doc.capabilities.checkout?'order-2 lg:order-1':''}`} data-print-invoice={doc.status==='COMPLETED'?true:undefined}><Receipt doc={doc.capabilities.checkout?{...doc,...details,invoiceDate}: {...doc,invoiceDate}} {...{c,lang}} onEditInvoiceDate={!busy&&!linking&&doc.status==='DRAFT'&&doc.capabilities.edit?()=>{setError('');setDateValue(localDateTime(invoiceDate));setDateEditing(true);}:undefined}/></div><div className="space-y-5 order-1 lg:order-2">
 {!doc.capabilities.checkout&&canViewCustomers&&doc.customerId&&doc.status!=='DELETED'&&<Card {...{api,c,lang}} path={path+'/loyalty'} id={doc.customerId} locationId={canRedeem?doc.locationId:null} saleId={doc.id} completed={doc.status==='COMPLETED'}/>}
 {doc.capabilities.checkout&&<form onSubmit={complete} className={`${panelClass} space-y-4`}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{lang==='ar'?'تحصيل الدفع':'Take payment'}</h3><strong className="text-lg text-emerald-700"><bdi>{money(doc.total,doc,lang)}</bdi></strong></div><LocalDraftNotice {...{draft,lang,busy}}/><fieldset disabled={busy} className="space-y-4"><Select id="sale-method" autoFocus={focusPayment} label={c('salePayment')} value={method} onChange={e=>{setMethod(e.target.value);setReceived(doc.total);}}>{['CASH','CARD','TRANSFER'].map(k=><option key={k} value={k}>{c(k)}</option>)}</Select><Field id="sale-received" label={`${c('saleReceived')} (${doc.currency})`} placeholder={c('saleReceivedPlaceholder')} value={received} onChange={e=>setReceived(e.target.value)} inputMode="decimal" required pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?"/>{method!=='CASH'&&<Field id="sale-payment-reference" label={c('salePaymentReference')} placeholder={c('salePaymentReferencePlaceholder')} value={reference} onChange={e=>setReference(e.target.value)} required maxLength={150}/>}<OptionalFields title={lang==='ar'?'العميل والملاحظات':'Customer and notes'} hasValue={Boolean(details.customerName||details.customerPhone||details.notes)}>
   {canViewCustomers ? <CustomerLink {...{api,c,lang}} path={path+'/loyalty'} linked={details.customerId} name={details.customerName} phone={details.customerPhone}
     setName={customerName=>changeDetails({customerName})} setPhone={customerPhone=>changeDetails({customerPhone})} onPendingChange={setLinking}
     locationId={canRedeem?doc.locationId:null} onLink={item=>setCustomerDetails(current=>({...current??details,customerId:item?.id??null,customerName:item?.name??'',customerPhone:item?.phone??''}))}/>
    : <div className="grid grid-cols-2 items-end gap-3">
      <Field id="sale-customer-phone" label={lang==='ar'?'رقم الهاتف':'Phone number'} type="tel" value={details.customerPhone} maxLength={40} onChange={e=>changeDetails({customerPhone:e.target.value})}/>
      <Field id="sale-customer" label={c('saleCustomer')} value={details.customerName} maxLength={150} onChange={e=>changeDetails({customerName:e.target.value})}/>
    </div>}
   <Field id="sale-notes" label={c('saleNotes')} placeholder={c('saleNotesPlaceholder')} value={details.notes} maxLength={2000} onChange={e=>changeDetails({notes:e.target.value})}/>
  </OptionalFields><p className="text-sm text-slate-500">{c('salePaymentHint')}</p><button className={`${primaryClass} w-full`} disabled={busy||linking}>{c(busy?'saving':'completeSale')}</button></fieldset></form>}
 <div className="flex flex-wrap gap-2">{doc.capabilities.edit&&<button className={buttonClass} disabled={busy||linking} onClick={()=>leave(edit)}>{c('saleEdit')}</button>}{doc.capabilities.cancel&&<button data-action="cancel" className={buttonClass} disabled={busy||linking} onClick={e=>setCancel(e.currentTarget)}>{c('saleCancel')}</button>}</div></div></div>
 {dateEditing&&<Modal {...{c,lang}} title={lang==='ar'?'تاريخ ووقت الفاتورة':'Invoice date and time'} close={()=>setDateEditing(false)}><div className="grid gap-5"><label className="grid gap-1.5 text-sm font-medium text-slate-700"><span>{lang==='ar'?'تاريخ ووقت الفاتورة':'Invoice date and time'} <bdi>{doc.timezone}</bdi></span><CalendarInput type="datetime-local" dir="ltr" value={dateValue} max={maxInvoiceDate} onChange={e=>{setError('');setDateValue(e.target.value);}} className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900 focus-visible:ring-2 focus-visible:ring-emerald-600"/></label>
 <Feedback c={c} error={futureDate?'FUTURE_INVOICE_DATE':error}/>
 <div className="flex flex-wrap gap-2"><button type="button" className={primaryClass} disabled={dateBusy||!dateValue||futureDate} onClick={saveInvoiceDate}>{lang==='ar'?'حفظ':'Save'}</button><button type="button" className={buttonClass} disabled={dateBusy} onClick={()=>setDateEditing(false)}>{lang==='ar'?'إلغاء':'Cancel'}</button></div></div></Modal>}{cancel&&<Modal {...{c,lang,busy}} title={c('saleConfirmCancel')} description={c('saleConfirmCancelHint')} returnFocus={cancel} close={()=>setCancel(null)}><div className="flex gap-2"><button className={buttonClass} disabled={busy} onClick={()=>setCancel(null)}>{c('close')}</button><button className={primaryClass} disabled={busy} onClick={cancelDraft}>{c('confirm')}</button></div></Modal>}</PageLayout>;
}
export default function Sales({context,api,c,lang,initialAction,reload}){
 const path=`/businesses/${context.business.id}/sales`,[doc,setDoc]=useState(null),[returning,setReturning]=useState(false),[editorStep,setEditorStep]=useState(['new','setup'].includes(initialAction) && context.permissions['sales.create'] ? 'basket' : null),[openFailure,setOpenFailure]=useState(null),[loading,setLoading]=useState(false);
 const [reviewDetails,setReviewDetails]=useState(null);
 const timezone=context.business.reportingTimezone||context.business.timezone||'UTC';
 const calendar=useMemo(()=>new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}),[timezone]);
 const [filters,setFilters]=useState(()=>{
  if(initialAction==='chart-history')return {from:'',to:'',followToday:false,status:'',page:1};
  const today=calendar.format(new Date());
  return {from:today,to:today,followToday:true,status:'',page:1};
 });
 const {from,to,status,page,followToday}=filters;
 const invalidRange=Boolean(from&&to&&from>to);
 const [deleteTarget,setDeleteTarget]=useState(null),[deleteError,setDeleteError]=useState('');
 const deleting=useRef(false);
 useEffect(()=>{
  if(!followToday)return;
  let timer;
  function syncToday(){
   clearTimeout(timer);
   const now=new Date(),today=calendar.format(now);
   setFilters(current=>current.followToday&&current.from!==today?{...current,from:today,to:today,page:1}:current);
   timer=setTimeout(syncToday,60000-(now.getTime()%60000));
  }
  syncToday();
  window.addEventListener('focus',syncToday);
  return ()=>{clearTimeout(timer);window.removeEventListener('focus',syncToday);};
 },[calendar,followToday]);
 const query=new URLSearchParams({page:String(page)});
 if(from)query.set('from',from);
 if(to)query.set('to',to);
 if(status)query.set('invoiceStatus',status);
 const resource=useResource(api,invalidRange||editorStep||doc?null:`${path}?${query}`);
 const setPage=next=>setFilters(current=>({...current,page:next}));
 function changeFilters(update){
  setFilters(current=>({...current,...update,page:1}));
  setOpenFailure(null);
  setDeleteError('');
 }
 function chooseDate(field,value){
  const today=calendar.format(new Date());
  const otherDate=field==='from'?to:from;
  changeFilters({[field]:value,followToday:value===today&&otherDate===today});
 }
 const close=()=>{setReviewDetails(null);setEditorStep(null);setDoc(null);setOpenFailure(null);resource.reload();};
 async function deleteOrder(){
  if(!deleteTarget||deleting.current)return;
  deleting.current=true;setLoading(true);setDeleteError('');
  const {row}=deleteTarget;
  try{
   await api(`${path}/${row.id}/delete`,{method:'POST',body:{revision:row.revision,confirm:true}});
   if(status&&resource.data?.items.length===1&&page>1)setPage(page-1);
  }catch(e){setDeleteError(e.message);}
  finally{deleting.current=false;setLoading(false);setDeleteTarget(null);resource.reload();}
 }
 async function open(id){setLoading(true);setOpenFailure(null);try{setDoc(await api(`${path}/${id}`));}catch(e){setDoc(null);setOpenFailure({id,message:e.message});}finally{setLoading(false);}}
 if(returning&&doc)return <CustomerReturn {...{context,api,c,lang}} initialSale={doc} fullReturn={returning==='full'} close={async()=>{await open(doc.id);setReturning(false);resource.reload();}}/>;
 const review = doc && <SaleDetail key={`${doc.id}-${doc.status}`} onDateSaved={setDoc} {...{doc,path,api,c,lang}} close={editorStep==='payment'?()=>setEditorStep('basket'):close}
   initialDetails={reviewDetails} rememberDetails={setReviewDetails}
   canViewCustomers={context.permissions['customers.view']} canRedeem={context.permissions['loyalty.redeem']}
   focusPayment={editorStep==='payment'} edit={()=>setEditorStep('basket')}
   setDoc={updated=>{setReviewDetails(null);setDoc(updated);setEditorStep(null);resource.reload();}}
   onReturn={context.permissions['returns.create']&&context.permissions['returns.view']?setReturning:undefined}/>;
 if(editorStep)return <Editor {...{context,api,c,lang,doc,close}} checkout={editorStep==='payment'?review:null}
   done={saved=>{setDoc(saved);setEditorStep(saved.status==='DRAFT'?'payment':null);resource.reload();}}/>;
 if(doc)return review;
 const totals=resource.data?.salesTotals;
 return <PageLayout as="div" title={c('sales')} titleMeta={totals?.length>0&&
  <PageSummaryBadge>
   <span>{c('salesListTotal')}</span>
   {totals.map(total=><bdi key={total.currency} className="whitespace-nowrap font-semibold tabular-nums">{money(total.value,total,lang)}</bdi>)}
  </PageSummaryBadge>} actions={[
  {id:'new-sale',label:context.business.actionLabels?.[lang]?.['newSale'] || c('newSale'),variant:'primary',visible:!!context.permissions['sales.create'],onClick:()=>setEditorStep('basket')},
 ]}>
 <div className="grid min-w-0 grid-cols-2 gap-3 sm:max-w-3xl sm:grid-cols-3">
  <DateRangeFields id="sales" {...{from,to,c}} onChange={chooseDate}/>
  <div className="col-span-2 sm:col-span-1"><Select id="sales-status" label={c('saleStatus')} value={status} onChange={e=>changeFilters({status:e.target.value})}>
   <option value="">{c('saleAll')}</option>
   {['DRAFT','COMPLETED','PARTIALLY_RETURNED','FULLY_RETURNED','CANCELLED','DELETED'].map(s=><option key={s} value={s}>{c(s)}</option>)}
  </Select></div>
 </div>
 <Feedback c={c} error={openFailure?.message || resource.error} retry={openFailure ? () => open(openFailure.id) : resource.reload}/>
 <Feedback c={c} error={deleteError}/>
 {!invalidRange&&!resource.data&&!resource.error&&<LoadingState>{c('loading')}</LoadingState>}
 <CustomizableTable tableName="sales" actionKey="newSale" {...{context,api,lang}} reload={reload} showRows={!!resource.data} tools={false}
   c={c} headers={['reference','saleDate','saleShop','saleCustomerName','saleStaff','status','saleTotal','actions']} empty={!resource.data?.items.length}>{resource.data?.items.map(row=>{
    const timestamp=row.invoiceDate||row.completedAt||row.createdAt;
    const invoiceStatus=row.invoiceStatus||row.status;
    return <tr key={row.id}><td className="px-5 py-4"><bdi>{row.reference}</bdi></td>
   <td className="px-5 py-4 whitespace-nowrap tabular-nums">{timestamp?<time dateTime={timestamp} dir="ltr">{displayDay(row.invoiceDay?.slice(0,10)||calendar.format(new Date(timestamp)), lang)}</time>:'—'}</td><td className="px-5 py-4">{row.locationName}</td><td className="px-5 py-4"><bdi>{row.customerName?.trim() || '—'}</bdi></td><td className="px-5 py-4"><bdi className="font-semibold text-emerald-700">{saleStaff(row,c).name}</bdi></td><td className="px-5 py-4"><TableStatus status={invoiceStatus}>{c(invoiceStatus)}</TableStatus></td><td className="px-5 py-4 whitespace-nowrap">{money(row.total,row,lang)}</td><td className="px-5 py-4"><div className="flex items-center gap-2 whitespace-nowrap">
    <button className={buttonClass} disabled={loading} onClick={()=>open(row.id)}>{c('openInvoice')}</button>
    {row.canDelete&&<button type="button" title={c('saleDelete')} aria-label={`${c('saleDelete')} · ${row.reference}`} disabled={loading}
      onClick={e=>{setOpenFailure(null);setDeleteError('');setDeleteTarget({row,trigger:e.currentTarget});}}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 focus-visible:bg-red-50 focus-visible:text-red-700 focus-visible:ring-2 focus-visible:ring-red-600">
      <Trash2 className="h-4 w-4" aria-hidden="true"/>
    </button>}
   </div></td></tr>;})}</CustomizableTable>
 {deleteTarget&&<Modal {...{c,lang}} busy={loading} close={()=>setDeleteTarget(null)} returnFocus={deleteTarget.trigger}
   title={`${c('saleDelete')} · ${deleteTarget.row.reference}`} description={c('saleDeleteHint')}>
   <div className="flex flex-wrap gap-2">
    <button type="button" className={buttonClass} disabled={loading} onClick={()=>setDeleteTarget(null)}>{c('close')}</button>
    <button type="button" className={`${buttonClass} !bg-red-700 !text-white hover:!bg-red-800`} disabled={loading} onClick={deleteOrder}>{c('saleDelete')}</button>
   </div>
 </Modal>}
 {resource.data&&<Pager data={resource.data} {...{setPage,c}}/>}</PageLayout>;
}
