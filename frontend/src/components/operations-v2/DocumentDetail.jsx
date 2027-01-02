import { displayTimestamp } from '../../lib/displayDate';
import ReceiptAmendment from './ReceiptAmendment';
import {PageHeader} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { formatQuantity } from '../../lib/quantity';
import { formatBusinessDate } from '../../lib/locale';
import { ArrowRight, Download } from 'lucide-react';
import CopyableCode from '../CopyableCode';
import { unitLabel } from '../catalogue-v2/units';
import { formatPurchaseAmount } from './Totals';
import { downloadCsv } from '../completion-v2/Shared';
import { purchaseDocumentCsv } from './purchaseDocumentCsv';
import { purchaseDiscountSummary } from './receiptDiscount';
import { useRef, useState } from 'react';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, Table, buttonClass, primaryClass, panelClass } from '../business-v2/UI';
export default function DocumentDetail({id,context,api,c,lang,close,edit,receive,notice,initialAmendment,onChanged,readOnly=false}){
 const path=`/businesses/${context.business.id}/operations/purchases/${id}`,{data:doc,error,reload}=useResource(api,path);
 const [initialMode,setInitialMode]=useState(initialAmendment);
 const [action,setAction]=useState(''),[busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[message,setMessage]=useState(notice||''),trigger=useRef(null),changing=useRef(false);
 async function change(next=action){if(changing.current)return;changing.current=true;setBusy(true);setFailure('');try{await api(`${path}/status`,{method:'POST',body:{revision:doc.revision,action:next,confirm:true}});setAction('');setMessage(next==='submit'&&doc.kind==='RECEIPT'?'receiptSent':'documentChanged');reload();}catch(e){setFailure(e.message);}finally{changing.current=false;setBusy(false);}}
 function ask(e,value){trigger.current=e.currentTarget;setFailure('');setAction(value);}
 const manage=doc&&(doc.kind==='ORDER'?context.permissions['purchasing.manage']:context.permissions['receiving.create']);
 const canConfirm=Boolean(context.permissions['receiving.confirm']);
 const posting=action==='receive'||action==='confirm';
 const planned=doc?.kind==='ORDER'&&!doc.locationId;
 const summary=context.permissions['catalogue.cost']?purchaseDiscountSummary(doc):null;
 const discounted=summary?.lineDiscounted;
 const cash=doc?.paymentTerms==='CASH';
 const needsSupplier=doc?.kind==='RECEIPT'&&!cash&&!doc.supplierId&&['DRAFT','PENDING'].includes(doc.status);
 const terms=doc?.paymentTerms&&c(cash?'purchaseCash':'purchaseCredit');
 const fields = doc ? [
   ['selectedSupplier', doc.supplierName],
   ...(terms ? [['paymentTerms',terms]] : []),
   ...(planned ? [] : [['selectedLocation', doc.locationName], ['supplierReference', doc.supplierReference]]),
   [planned ? 'orderDate' : 'documentDate', doc.documentDate], ['createdBy', doc.actorName],
   ...(doc.completedAt ? [['completedBy', doc.completedName], ['completedAt',
     displayTimestamp(doc.completedAt, lang === 'ar' ? 'ar-AE' : 'en-GB', {timeZone: context.business.reportingTimezone||context.business.timezone})]] : []),
 ] : [];
 const active=doc&&['DRAFT','PENDING','OPEN','PARTIAL'].includes(doc.status);
 return <section className="min-w-0 space-y-5"><button type="button" className={`${buttonClass} !bg-emerald-50 !text-emerald-700 !border-emerald-200 hover:!bg-emerald-100`} disabled={busy} onClick={close}><ArrowRight aria-hidden="true" className={`h-4 w-4 ${lang==='ar'?'':'rotate-180'}`} />{c('back')}</button><Feedback {...{error,c}} notice={message} retry={reload}/>{!action&&failure&&<Feedback error={failure} c={c} retry={()=>{setFailure('');reload();}}/>}{!doc&&!error&&<LoadingState>{c('loading')}</LoadingState>}
 {doc&&<><PageHeader title={<>{c(doc.kind)} · {c(doc.status)}</>} actions={[
   {id:'export', icon:Download, label:c('exportDocumentCsv'), disabled:busy,
     onClick:()=>downloadCsv(purchaseDocumentCsv(doc, fields, context.permissions['catalogue.cost'], c))},
 ]} accessory={!readOnly&&<>
 {context.role==='OWNER'&&doc.kind==='RECEIPT'&&doc.status==='COMPLETED'&&
  <ReceiptAmendment {...{doc,context,api,path,c,lang,reload}} initial={initialMode}
    saved={()=>{setInitialMode('');setMessage('amendSaved');reload();onChanged?.();}}/>}
 {manage&&doc.status==='DRAFT'&&<><button className={buttonClass} disabled={busy} onClick={()=>edit(doc)}>{c('editDocument')}</button><button className={primaryClass} disabled={busy||needsSupplier} onClick={e=>doc.kind==='ORDER'?ask(e,'submit'):canConfirm?ask(e,'receive'):change('submit')}>{c(busy?'saving':doc.kind==='ORDER'?'releaseOrder':canConfirm?'receiveNow':'sendForApproval')}</button></>}{doc.kind==='RECEIPT'&&doc.status==='PENDING'&&<>{canConfirm&&<button className={primaryClass} disabled={busy||needsSupplier} onClick={e=>ask(e,'confirm')}>{c('receiveNow')}</button>}{manage&&<button className={buttonClass} disabled={busy} onClick={e=>ask(e,'reopen')}>{c('reopenDraft')}</button>}</>}{doc.kind==='ORDER'&&['OPEN','PARTIAL'].includes(doc.status)&&context.permissions['receiving.create']&&<button className={primaryClass} onClick={()=>receive(doc)}>{c('receiveRemaining')}</button>}{manage&&active&&context.permissions[doc.kind==='ORDER'?'purchasing.delete':'receiving.delete']&&<button data-action="cancel" className={buttonClass} disabled={busy} onClick={e=>ask(e,'cancel')}>{c('cancelDocument')}</button>}</>}/>
 {doc.status==='COMPLETED'&&doc.kind==='RECEIPT'&&(!cash||doc.unassignedBalance)&&!doc.supplierId&&<p role="note" className="text-sm text-amber-800">{c('missingCreditSupplier')}</p>}
 {needsSupplier&&<p role="status" className="text-sm text-amber-800">{c('CREDIT_SUPPLIER_REQUIRED')}</p>}
 {doc.kind==='RECEIPT'&&doc.status!=='CANCELLED'&&<p role="status" className="text-sm text-slate-600">{c(doc.status==='DRAFT'?'receiptReviewHint':doc.status==='PENDING'?'receiptPendingHint':'receiptCompletedHint')}</p>}
 <dl className={`${panelClass} grid gap-4 sm:grid-cols-2`}>{fields.map(([key,value])=><div key={key} className="min-w-0">
   <dt className="text-xs text-slate-500">{c(key)}</dt>
   <dd className="text-sm font-medium mt-1 break-words">{value && (key==='documentDate'||key==='orderDate')
     ? <time dir="ltr" dateTime={value}>{formatBusinessDate(value, context.business.dateFormat, lang)}</time>
     : value || '—'}</dd>
 </div>)}</dl>
 {doc.orderId&&<p className="text-sm text-slate-500 break-all">{c('linkedOrder')}: <span dir="ltr">{doc.orderId}</span></p>}
 {planned?<Table c={c} headers={['productName','quantity','receivedQuantity']}>
  {doc.plannedItems.map(item=><tr key={item.id}>
   <td className="px-5 py-3 font-medium">{item.name}</td>
   <td className="px-5 py-3"><bdi>{formatQuantity(item.quantity)}</bdi></td>
   <td className="px-5 py-3"><bdi>{formatQuantity(item.receivedQuantity)}</bdi></td>
  </tr>)}
 </Table>:<> <p className="text-xs text-slate-500">{c('quantitiesBase')}</p>
 <Table c={c} tools={doc.kind!=='RECEIPT'} tableClassName="min-w-[640px]" headers={['productName','barcodes','unit','baseQuantity',...(doc.kind==='ORDER'?['receivedQuantity']:[]),...(context.permissions['catalogue.cost']?[discounted?'netUnitCost':'unitCost','totalValue']:[])]}>{doc.lines.map(l=><tr key={l.id}><td className="px-5 py-3"><span className="font-semibold">{l.name}</span><span className="block text-xs text-slate-500"><CopyableCode>{l.sku}</CopyableCode></span>{l.packName&&<span className="block text-xs text-slate-500">{formatQuantity(l.quantity)} × {l.packName} ({formatQuantity(l.factor)})</span>}</td><td className="px-5 py-3 text-start">{l.barcodes?.length?l.barcodes.map(barcode=><span key={barcode} className="block text-sm font-mono"><CopyableCode kind="barcode">{barcode}</CopyableCode></span>):'—'}</td><td className="px-5 py-3">{unitLabel(l.unit,c)}</td><td className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{formatQuantity(l.baseQuantity)}</bdi></td>{doc.kind==='ORDER'&&<td className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{formatQuantity(l.receivedQuantity)}</bdi></td>}{context.permissions['catalogue.cost']&&<><td className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{discounted?formatQuantity(l.unitCost):formatPurchaseAmount(l.unitCost,doc.currency)}</bdi></td><td className="px-5 py-3 tabular-nums text-start"><bdi dir="ltr">{formatPurchaseAmount(l.lineTotal,doc.currency)}</bdi></td></>}</tr>)}</Table>
 {summary&&<div className="space-y-2 px-5 text-sm text-slate-600">
  {summary.rows.map(({label,amount,deduction})=>(summary.invoiceDiscounted || deduction) &&
   <div key={label} className="flex flex-wrap items-center justify-between gap-3">
    <span>{c(label)}</span><bdi dir="ltr">{deduction?'−':''}{formatPurchaseAmount(amount,doc.currency)} {doc.currency}</bdi>
   </div>)}
 </div>}
 {context.permissions['catalogue.cost']&&doc.totalValue!==undefined&&<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3 font-semibold"><span>{c(summary?'afterDiscount':'totalValue')}</span><bdi dir="ltr" className="tabular-nums">{formatPurchaseAmount(doc.invoiceTotal??doc.totalValue,doc.currency)} {doc.currency}</bdi></div>}
 </>}
 {doc.notes&&<div className={panelClass}><h3 className="text-sm font-semibold">{c('notes')}</h3><p className="text-sm mt-2 whitespace-pre-wrap break-words">{doc.notes}</p></div>}
 {doc.status==='COMPLETED'&&<p className="text-sm text-slate-500">{c('viewReceiptHint')}</p>}
 </>}
 {action&&<Modal {...{c,lang,busy}} returnFocus={trigger.current} title={c(posting?'receiptConfirmTitle':'confirmAction')} description={c(posting?'confirmReceiptHint':action==='cancel'?'cancelDocumentHint':action==='reopen'?'reopenHint':'submitHint')} close={()=>setAction('')}><Feedback error={failure} c={c} retry={()=>{setAction('');setFailure('');reload();}}/>{posting&&doc&&<div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm space-y-1"><p>{c('selectedSupplier')}: {doc.supplierName}</p><p>{c('selectedLocation')}: {doc.locationName}</p> {terms&&<p className="font-semibold">{terms}{cash&&<> · {c('purchaseCashHint')}</>}</p>}
 {terms&&context.permissions['catalogue.cost']&&doc.invoiceTotal!=null&&<p>{c('totalValue')}: <bdi dir="ltr">{formatPurchaseAmount(doc.invoiceTotal,doc.currency)} {doc.currency}</bdi></p>}
 {doc.lines.map(line=><p key={line.id} className="break-words">{line.name}: <bdi>{formatQuantity(line.baseQuantity)}</bdi> {unitLabel(line.unit,c)}</p>)}</div>}<div className="flex flex-wrap gap-2"><button className={primaryClass} disabled={busy} onClick={()=>change()}>{c(busy?'saving':posting?'receiveNow':'confirm')}</button><button className={buttonClass} disabled={busy} onClick={()=>setAction('')}>{c('close')}</button></div></Modal>}
 </section>;
}
