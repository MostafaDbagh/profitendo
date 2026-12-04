import TableStatus from '../page-layout/TableStatus';
import Card from '../loyalty/Card';
import CustomizableTable from '../business-v2/CustomizableTable';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import CustomerReturn from '../completion-v2/CustomerReturn';
import { saleStaff } from './saleStaff';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { useRef,useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { Feedback,Modal,Select,Pager,buttonClass,primaryClass,panelClass } from '../business-v2/UI';
import { useResource } from '../business-v2/useBusinessApi';
import Editor from './Editor';
import Receipt,{money} from './Receipt';
function SaleDetail({canViewCustomers,canRedeem,doc,setDoc,path,api,c,lang,edit,close,onReturn,inline=false}){
 const [method,setMethod]=useState('CASH'),[received,setReceived]=useState(doc.total),[reference,setReference]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[cancel,setCancel]=useState(null),key=useRef(crypto.randomUUID()),last=useRef(''),submitting=useRef(false);
 const draft=useLocalDraft(`checkout:${doc.id}:${doc.revision}`,{method,received,reference,clientKey:key.current,fingerprint:last.current},saved=>{setMethod(saved.method);setReceived(saved.received);setReference(saved.reference);key.current=saved.clientKey;last.current=saved.fingerprint;});
 async function complete(e){e.preventDefault();if(busy||submitting.current)return;submitting.current=true;setBusy(true);setError('');const content={revision:doc.revision,expectedTotal:doc.total,confirm:true,payment:{method,received,reference}};const fingerprint=JSON.stringify(content);if(last.current!==fingerprint){key.current=crypto.randomUUID();last.current=fingerprint;}draft.checkpoint({clientKey:key.current,fingerprint:last.current});
 try{const result=await api(`${path}/${doc.id}/checkout`,{method:'POST',body:{...content,clientKey:key.current}});draft.clear();setDoc(result);}catch(e){setError(e.message);}finally{submitting.current=false;setBusy(false);}}
 async function cancelDraft(){setBusy(true);setError('');try{setDoc(await api(`${path}/${doc.id}/cancel`,{method:'POST',body:{revision:doc.revision,confirm:true}}));setCancel(null);}catch(e){setError(e.message);setCancel(null);}finally{setBusy(false);}}
 const gridClass=inline?'grid-cols-1':doc.capabilities.checkout?'lg:grid-cols-2':'grid-cols-1 max-w-2xl mx-auto w-full';
 return <PageLayout as="div"><PageHeader title={c(doc.status==='COMPLETED'?'saleReceipt':'saleQuote')} accessory={<>{doc.status==='COMPLETED'&&onReturn&&<button className={buttonClass} onClick={onReturn}>{lang==='ar'?'إرجاع منتجات':'Return items'}</button>}{doc.status==='COMPLETED'&&<button type="button" className={primaryClass} onClick={()=>window.print()}>{c('printReceipt')}</button>}<button className={buttonClass} disabled={busy} onClick={close}>{c('close')}</button></>}/><Feedback {...{c,error}}/><div className={`grid gap-5 items-start ${gridClass}`}><div className={`${panelClass} ${inline?'order-2':doc.capabilities.checkout?'order-2 lg:order-1':''}`} data-print-invoice={doc.status==='COMPLETED'?true:undefined}><Receipt {...{doc,c,lang}}/></div><div className={inline?"space-y-5 order-1":"space-y-5 order-1 lg:order-2"}>
 {canViewCustomers&&doc.customerId&&<Card {...{api,c,lang}} path={path+'/loyalty'} id={doc.customerId} locationId={canRedeem?doc.locationId:null} saleId={doc.id} completed={doc.status==='COMPLETED'}/>}
 {doc.capabilities.checkout&&<form onSubmit={complete} className={`${panelClass} space-y-4`}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{lang==='ar'?'تحصيل الدفع':'Take payment'}</h3><strong className="text-lg text-emerald-700"><bdi>{money(doc.total,doc,lang)}</bdi></strong></div><LocalDraftNotice {...{draft,lang,busy}}/><fieldset disabled={busy} className="space-y-4"><Select id="sale-method" autoFocus={inline} label={c('salePayment')} value={method} onChange={e=>{setMethod(e.target.value);setReceived(doc.total);}}>{['CASH','CARD','TRANSFER'].map(k=><option key={k} value={k}>{c(k)}</option>)}</Select><Field id="sale-received" label={`${c('saleReceived')} (${doc.currency})`} placeholder={c('saleReceivedPlaceholder')} value={received} onChange={e=>setReceived(e.target.value)} inputMode="decimal" required pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?"/>{method!=='CASH'&&<Field id="sale-payment-reference" label={c('salePaymentReference')} placeholder={c('salePaymentReferencePlaceholder')} value={reference} onChange={e=>setReference(e.target.value)} required maxLength={150}/>}<p className="text-sm text-slate-500">{c('salePaymentHint')}</p><button className={`${primaryClass} w-full`} disabled={busy}>{c(busy?'saving':'completeSale')}</button></fieldset></form>}
 <div className="flex flex-wrap gap-2">{doc.capabilities.edit&&<button className={buttonClass} disabled={busy} onClick={edit}>{c('saleEdit')}</button>}{doc.capabilities.cancel&&<button data-action="cancel" className={buttonClass} disabled={busy} onClick={e=>setCancel(e.currentTarget)}>{c('saleCancel')}</button>}</div></div></div>
 {cancel&&<Modal {...{c,lang,busy}} title={c('saleConfirmCancel')} description={c('saleConfirmCancelHint')} returnFocus={cancel} close={()=>setCancel(null)}><div className="flex gap-2"><button className={buttonClass} disabled={busy} onClick={()=>setCancel(null)}>{c('close')}</button><button className={primaryClass} disabled={busy} onClick={cancelDraft}>{c('confirm')}</button></div></Modal>}</PageLayout>;
}
export default function Sales({context,api,c,lang,initialAction,reload}){
 const path=`/businesses/${context.business.id}/sales`,[page,setPage]=useState(1),[doc,setDoc]=useState(null),[returning,setReturning]=useState(false),[editorStep,setEditorStep]=useState(['new','setup'].includes(initialAction) && context.permissions['sales.create'] ? 'basket' : null),[openFailure,setOpenFailure]=useState(null),[loading,setLoading]=useState(false);
 const [filters,setFilters]=useState({from:'',to:'',status:''});
 const invalidRange=Boolean(filters.from&&filters.to&&filters.from>filters.to);
 const query=new URLSearchParams({page:String(page)});
 for(const [key,value] of Object.entries(filters)) if(value) query.set(key,value);
 const resource=useResource(api,invalidRange?null:`${path}?${query}`);
 function changeFilter(key,value){
  setFilters(current=>({...current,[key]:value}));
  setOpenFailure(null);
  setPage(1);
 }
 const close=()=>{setEditorStep(null);setDoc(null);setOpenFailure(null);resource.reload();};
 async function open(id){setLoading(true);setOpenFailure(null);try{setDoc(await api(`${path}/${id}`));}catch(e){setOpenFailure({id,message:e.message});}finally{setLoading(false);}}
 if(returning&&doc)return <CustomerReturn {...{context,api,c,lang}} initialSale={doc} close={()=>setReturning(false)}/>;
 const review = doc && <SaleDetail key={`${doc.id}-${doc.revision}`} {...{doc,path,api,c,lang}} close={editorStep==='payment'?()=>setEditorStep('basket'):close}
   canViewCustomers={context.permissions['customers.view']} canRedeem={context.permissions['loyalty.redeem']}
   inline={editorStep==='payment'} edit={()=>setEditorStep('basket')}
   setDoc={updated=>{setDoc(updated);setEditorStep(null);resource.reload();}}
   onReturn={context.permissions['returns.create']&&context.permissions['returns.view']?()=>setReturning(true):undefined}/>;
 if(editorStep)return <Editor {...{context,api,c,lang,doc,close}} checkout={editorStep==='payment'?review:null}
   done={saved=>{setDoc(saved);setEditorStep(saved.status==='DRAFT'?'payment':null);resource.reload();}}/>;
 if(doc)return review;
 return <PageLayout as="div" title={c('sales')} actions={[
  {id:'new-sale',label:context.business.actionLabels?.[lang]?.['newSale'] || c('newSale'),variant:'primary',visible:!!context.permissions['sales.create'],onClick:()=>setEditorStep('basket')},
 ]}>
 <div className="grid min-w-0 grid-cols-2 items-end gap-3 sm:grid-cols-3">
  <Field id="sales-from" type="date" wrapperClassName="min-w-0" label={c('dateFrom')} value={filters.from}
    max={filters.to||undefined} onChange={e=>changeFilter('from',e.target.value)}/>
  <Field id="sales-to" type="date" wrapperClassName="min-w-0" label={c('dateTo')} value={filters.to}
    min={filters.from||undefined} aria-invalid={invalidRange} aria-describedby={invalidRange?'sales-date-error':undefined}
    onChange={e=>changeFilter('to',e.target.value)}/>
  <div className="col-span-2 sm:col-span-1"><Select id="sales-status" label={c('saleStatus')} value={filters.status} onChange={e=>changeFilter('status',e.target.value)}>
   <option value="">{c('saleAll')}</option>
   {['DRAFT','COMPLETED','CANCELLED'].map(s=><option key={s} value={s}>{c(s)}</option>)}
  </Select></div>
 </div>
 {invalidRange&&<p id="sales-date-error" role="alert" className="text-sm text-red-700">{lang==='ar'?'اختر تاريخ نهاية يساوي تاريخ البداية أو يأتي بعده.':'Choose an end date on or after the start date.'}</p>}
 <Feedback c={c} error={openFailure?.message || resource.error} retry={openFailure ? () => open(openFailure.id) : resource.reload}/>
 {!invalidRange&&!resource.data&&!resource.error&&<LoadingState>{c('loading')}</LoadingState>}
 <CustomizableTable tableName="sales" actionKey="newSale" {...{context,api,lang}} reload={reload} showRows={!!resource.data} tools={false}
   c={c} headers={['reference','saleShop','saleCustomerName','saleStaff','status','saleTotal','actions']} empty={!resource.data?.items.length}>{resource.data?.items.map(row=><tr key={row.id}><td className="px-5 py-4"><bdi>{row.reference}</bdi></td><td className="px-5 py-4">{row.locationName}</td><td className="px-5 py-4"><bdi>{row.customerName?.trim() || '—'}</bdi></td><td className="px-5 py-4"><bdi className="font-semibold text-emerald-700">{saleStaff(row,c).name}</bdi></td><td className="px-5 py-4"><TableStatus status={row.status}>{c(row.status)}</TableStatus></td><td className="px-5 py-4 whitespace-nowrap">{money(row.total,row,lang)}</td><td className="px-5 py-4"><button className={buttonClass} disabled={loading} onClick={()=>open(row.id)}>{c('openInvoice')}</button></td></tr>)}</CustomizableTable>
 {resource.data&&<Pager data={resource.data} {...{setPage,c}}/>}</PageLayout>;
}
