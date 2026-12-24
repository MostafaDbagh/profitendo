import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {useRef,useState} from 'react';
import {ArrowRight} from 'lucide-react';
import {formatQuantity} from '@/lib/quantity';
import {unitLabel} from '../catalogue-v2/units';
import {Feedback,Table,Modal,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
function CancellationStatus({doc,ar}) {
 const purchase=doc.kind==='SUPPLIER_RETURN';
 const [title,hint]=doc.status==='COMPLETED'
  ? [ar?'تم إلغاء الفاتورة':'Invoice cancelled',ar?'سُجّل القيد العكسي للكميات المتبقية.':'The remaining quantities have been reversed.']
  : doc.status==='CANCELLED'
    ? [ar?'أُلغي طلب الإلغاء':'Cancellation request withdrawn',ar?'لم يتغير المخزون أو رصيد الفاتورة.':'The stock and invoice balances are unchanged.']
    : [ar?'مراجعة إلغاء الفاتورة':'Review invoice cancellation',
      purchase
        ? (ar?'عند الاعتماد تُخصم الكميات المتبقية. عند تطبيق FIFO يجب أن تكون متاحة من الدفعة الأصلية.':'Approval removes the remaining units. Under FIFO, they must be available from the original receipt.')
        : (ar?'عند الاعتماد تعود الكميات المتبقية إلى المخزون. إذا كانت الفاتورة نقدية يُخصم المبلغ المسترد من الصندوق.':'Approval restores the remaining units. Cash sales also refund the customer from the drawer.')];
 return <div className={panelClass+' space-y-2'}>
  <h3 className="font-semibold">{title}</h3>
  <p className="text-sm text-slate-600">{hint}</p>
  {doc.status==='DRAFT'&&!doc.capabilities.confirm&&<p className="text-sm">{ar?'بانتظار موافقة شخص مخوّل بإلغاء الفاتورة.':'Waiting for cancellation approval.'}</p>}
 </div>;
}

export default function AdjustmentDetail({doc,api,c,lang,close,done,children}){const [action,setAction]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),posting=useRef(false);async function run(){if(posting.current)return;posting.current=true;setBusy(true);setError('');try{done(await api(`/businesses/${doc.businessId}/workflows/adjustments/${doc.id}/status`,{method:'POST',body:{revision:doc.revision,action:action.kind,confirm:true}}));setAction(null);}catch(e){setError(e.message);setAction(null);}finally{posting.current=false;setBusy(false);}}
 const title=doc.invoiceCancellation?c(doc.kind==='CUSTOMER_RETURN'?'SALE_CANCEL':'PURCHASE_CANCEL'):c(doc.kind);
 const approve=doc.invoiceCancellation?(lang==='ar'?'تأكيد إلغاء الفاتورة':'Confirm invoice cancellation'):c('approveRecord');
 return <PageLayout as="div"><PageHeader title={<>{title} · {c(doc.status)}</>} accessory={<button className={buttonClass} onClick={close}><ArrowRight aria-hidden="true" className={`h-4 w-4 shrink-0 ${lang==='ar'?'':'rotate-180'}`} />{c('back')}</button>}/><Feedback {...{c,error}}/>{children}{doc.invoiceCancellation?<CancellationStatus doc={doc} ar={lang==='ar'}/>:doc.kind==='CUSTOMER_RETURN'&&<div className={`${panelClass} space-y-2`}><h3 className="font-semibold">{lang==='ar'?(doc.status==='DRAFT'?'راجع الإرجاع قبل التأكيد':doc.status==='COMPLETED'?'تم تأكيد الإرجاع':'تم إلغاء الإرجاع'):(doc.status==='DRAFT'?'Review before confirming':doc.status==='COMPLETED'?'Return confirmed':'Return cancelled')}</h3><p className="text-sm text-slate-600">{lang==='ar'?(doc.status==='DRAFT'?'عند اعتماد مرتجع فاتورة نقدية، يُخصم مبلغ الإرجاع من صندوق المتجر.':doc.status==='COMPLETED'?'تم تحديث المخزون. يمكنك مراجعة حركات ردّ المبلغ في الخزينة.':'لم تُضف هذه المنتجات إلى المخزون ولم يُسجّل مبلغ مستحق للزبون.'):(doc.status==='DRAFT'?'Approving a return for a cash sale deducts the refund from this store’s drawer.':doc.status==='COMPLETED'?'Stock has been updated. You can review refund payments in the treasury.':'No stock or customer credit was posted for this cancelled return.')}</p>{doc.status==='DRAFT'&&!doc.capabilities.confirm&&<p className="text-sm">{lang==='ar'?'بانتظار موافقة شخص لديه صلاحية تأكيد الإرجاع.':'Waiting for someone with return approval permission.'}</p>}</div>}<div className={`${panelClass} space-y-2`}><p className="font-semibold break-all"><bdi>{doc.reference}</bdi></p><p>{doc.locationName} · <bdi>{doc.sourceReference}</bdi></p><p className="text-sm text-slate-600">{doc.reason}</p><p className="text-sm">{c('actor')}: {doc.actorName}{doc.completedName&&<> · {c('approvedBy')}: {doc.completedName}</>}</p>{doc.kind.includes('RETURN')&&doc.total!==undefined&&<p className="font-semibold">{c('returnCredit')}: <bdi>{doc.total} {doc.currency}</bdi></p>}</div>
 <Table c={c} headers={['productName',...(doc.kind==='COUNT'?['countExpected','countedQuantity']:['quantity']),...(doc.kind==='CUSTOMER_RETURN'?['itemCondition']:[]),'stockChange',...(doc.kind.includes('RETURN')?['returnCredit']:[])]} empty={!doc.lines.length}>
  {doc.lines.map(l=><tr key={l.id}>
   <td className="px-5 py-4">{l.name}<span className="block text-xs text-slate-500">{unitLabel(l.unit,c)}</span></td>
   {doc.kind==='COUNT'&&<td className="px-5 py-4"><bdi dir="ltr">{formatQuantity(l.expected)}</bdi></td>}
   <td className="px-5 py-4"><bdi dir="ltr">{formatQuantity(l.quantity)}</bdi></td>
   {doc.kind==='CUSTOMER_RETURN'&&<td className="px-5 py-4">{c(l.condition)}</td>}
   <td className="px-5 py-4"><bdi dir="ltr">{formatQuantity(l.delta)}</bdi></td>
   {doc.kind.includes('RETURN')&&<td className="whitespace-nowrap px-5 py-4"><bdi dir="ltr">{l.amount!==undefined?`${l.amount} ${doc.currency}`:'—'}</bdi></td>}
  </tr>)}
 </Table>
 <div className="flex flex-wrap gap-2">{doc.capabilities.confirm&&<button className={primaryClass} disabled={busy} onClick={e=>setAction({kind:'confirm',focus:e.currentTarget})}>{approve}</button>}{doc.capabilities.cancel&&<button className={buttonClass} disabled={busy} onClick={e=>setAction({kind:'cancel',focus:e.currentTarget})}>{c('cancelRecord')}</button>}</div>{action&&<Modal {...{c,lang,busy}} title={action.kind==='confirm'?approve:c('cancelRecord')} description={c(action.kind==='confirm'?'approveRecordHint':'cancelRecordHint')} returnFocus={action.focus} close={()=>setAction(null)}><p className="text-sm mb-4">{doc.reference} · {doc.locationName}</p><button className={primaryClass} disabled={busy} onClick={run}>{c('confirm')}</button></Modal>}</PageLayout>;
}
