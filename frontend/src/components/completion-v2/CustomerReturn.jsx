import { numericInput } from '../../lib/numericInput';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {useLocalDraft,LocalDraftNotice} from '../../lib/localDraft';
import {useRef,useState} from 'react';
import {RotateCcw} from 'lucide-react';
import {Field} from '../auth-v2/Fields';
import {Feedback,Select,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
import {useResource} from '../business-v2/useBusinessApi';
import {DocumentPicker,decimalPattern,scale} from './Shared';
import {unitLabel} from '../catalogue-v2/units';
import {formatQuantity} from '@/lib/quantity';
import Receipt from '../sales-v2/Receipt';
import AdjustmentDetail from './AdjustmentDetail';

export function returnCopy(c,lang){
 const ar=lang==='ar';
 const labels={chooseSource:ar?'اختر فاتورة البيع الأصلية':'Choose the original sale',chooseSourceHint:ar?'اختر الفاتورة التي تحتوي على المنتجات التي يعيدها الزبون.':'Choose the sale containing the items the customer is returning.',returnCredit:ar?'مبلغ الإرجاع':'Return amount',stockChange:ar?'التغيير في المخزون القابل للبيع':'Change in sellable stock',RESTOCK:ar?'سليم — يعود للمخزون':'Sellable — put back in stock',DAMAGED:ar?'تالف — لا يعود للمخزون':'Damaged — keep out of stock',approveRecord:ar?'تأكيد الإرجاع':'Confirm return',approveRecordHint:ar?'عند التأكيد، يُحدَّث المخزون ويُخصم مرتجع الفاتورة النقدية من صندوق المتجر.':'Confirming updates stock. For a cash sale, the refund is deducted from this store’s drawer.'};
 return key=>labels[key]||c(key);
}
export function OriginalSaleReceipt({api,root,saleId,c,lang}){
 const invoice=useResource(api,`${root}/sales/${saleId}`);
 if(invoice.error)return <Feedback c={c} error={invoice.error} retry={invoice.reload}/>;
 if(!invoice.data)return <LoadingState>{c('loading')}</LoadingState>;
 return <div className={panelClass}><Receipt doc={invoice.data} {...{c,lang}}/></div>;
}

export default function CustomerReturn({context,api,c:parentCopy,lang,close,initialSale,defaultSale,onChooseSale,fullReturn=false,embedded=false,readOnly=false,onReview}){
 const c=returnCopy(parentCopy,lang),ar=lang==='ar',root=`/businesses/${context.business.id}`;
 const [busy,setBusy]=useState(false),[chosen,setChosen]=useState(defaultSale||null),[picker,setPicker]=useState(null),[doc,setDoc]=useState(null);
 const listPath=`${root}/sales?status=COMPLETED`;
 const sale=initialSale||chosen;
 const source=useResource(api,sale&&!doc&&!readOnly?`${root}/workflows/adjustments/source/${sale.id}?kind=CUSTOMER_RETURN`:null);
 const detail=useResource(api,sale&&!initialSale?.lines?`${root}/sales/${sale.id}`:null);
 const invoice=initialSale?.lines?initialSale:detail.data;
 const originalTitle=ar?'فاتورة البيع الأصلية':'Original sales invoice';
 if(doc)return <AdjustmentDetail {...{doc,api,c,lang,close}} done={setDoc}>
  {doc.status==='COMPLETED'?<OriginalSaleReceipt {...{api,root,c,lang}} saleId={sale.id}/>:invoice&&<div className={panelClass}><Receipt {...{c,lang}} doc={invoice}/></div>}
 </AdjustmentDetail>;
 return <PageLayout as="div" className={embedded?'w-full':'mx-auto w-full max-w-3xl'}>
  <PageHeader title={embedded?originalTitle:fullReturn?(ar?'إلغاء الفاتورة':'Cancel invoice'):(ar?'إرجاع منتجات من الزبون':'Customer return')} accessory={<>
   {!initialSale&&<button type="button" className={buttonClass} disabled={busy} onClick={e=>setPicker(e.currentTarget)}>{sale?(ar?'اختيار فاتورة أخرى':'Choose another sale'):c('chooseSource')}</button>}
   {!embedded&&<button type="button" className={buttonClass} disabled={busy} onClick={close}>{c('back')}</button>}
  </>}/>
  <Feedback c={c} error={detail.error||source.error} retry={detail.error?detail.reload:source.reload}/>
  {sale&&!invoice&&!detail.error&&<LoadingState>{c('loading')}</LoadingState>}
  {invoice&&(source.data&&!readOnly
   ? <ReturnItems key={sale.id} {...{api,c,lang,root,fullReturn,invoice}} source={{...source.data,id:sale.id}} done={onReview||setDoc} onBusy={setBusy}/>
   : <div className={panelClass}><Receipt doc={invoice} {...{c,lang}}/></div>)}
  {picker&&<DocumentPicker {...{api,c,lang}} path={listPath} returnFocus={picker} close={()=>setPicker(null)} onSelect={row=>{setChosen(row);onChooseSale?.(row);setPicker(null);}}/>}
 </PageLayout>;
}
function returnRows(lines,fullReturn,previous=[]){
 const saved=new Map(previous.map(row=>[row.id,row]));
 return lines.filter(line=>scale(line.remaining)>0n).map(line=>{
  const prior=saved.get(line.id);
  return {...line,selected:fullReturn||!!prior?.selected,quantity:fullReturn?line.remaining:prior?.quantity||'',
   condition:!fullReturn&&prior?.condition==='DAMAGED'?'DAMAGED':'RESTOCK'};
 });
}
export function ReturnItems({source,invoice,api,c,lang,root,done,onBusy=()=>{},fullReturn=false}){
 const ar=lang==='ar',[rows,setRows]=useState(()=>returnRows(source.lines,fullReturn)),[reason,setReason]=useState(fullReturn?(ar?'إلغاء الفاتورة':'Invoice cancellation'):''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const posting=useRef(false),key=useRef(crypto.randomUUID()),fingerprint=useRef('');
 const draft=useLocalDraft(`${fullReturn?'full-customer-return':'customer-return'}:${source.id}`,{rows,reason,clientKey:key.current,fingerprint:fingerprint.current},saved=>{
  setRows(returnRows(source.lines,fullReturn,saved.rows));
  setReason(saved.reason);key.current=saved.clientKey;fingerprint.current=saved.fingerprint;
 });
 const update=(id,patch)=>setRows(old=>old.map(r=>r.id===id?{...r,...patch}:r));
 async function review(e){
  e.preventDefault();if(posting.current)return;
  const selected=rows.filter(r=>r.selected);
  if(!selected.length||selected.some(r=>scale(r.quantity)===null||scale(r.quantity)<=0n||scale(r.quantity)>scale(r.remaining))){setError('RETURN_INPUT_QUANTITY');return;}
  if(reason.trim().length<5){setError('RETURN_INPUT_REASON');return;}
  const body={kind:'CUSTOMER_RETURN',...(fullReturn&&{invoiceCancellation:true}),locationId:source.locationId,sourceId:source.id,reason,lines:selected.map(r=>({productId:r.productId,sourceLineId:r.id,quantity:r.quantity,condition:r.condition}))};
  const next=JSON.stringify(body);if(next!==fingerprint.current){fingerprint.current=next;key.current=crypto.randomUUID();}
  draft.checkpoint({clientKey:key.current,fingerprint:fingerprint.current});
  posting.current=true;setBusy(true);onBusy(true);setError('');
  try{const result=await api(`${root}/workflows/adjustments`,{method:'POST',body:{...body,clientKey:key.current}});draft.clear();done(result);}catch(e){setError(e.message);
   if(e.message==='RETURN_QUANTITY_EXCEEDED')try{const fresh=await api(`${root}/workflows/adjustments/source/${source.id}?kind=CUSTOMER_RETURN`);setRows(old=>returnRows(fresh.lines,fullReturn,old));}catch{/* Keep the original rejection and entered values if refresh is unavailable. */}
  }finally{posting.current=false;setBusy(false);onBusy(false);}
 }
 const byId=new Map(rows.map(row=>[row.id,row]));
 function selection(line,i){
  const r=byId.get(line.id);
  if(!r)return <p className="text-xs text-slate-500">{ar?'تم إرجاع الكمية كاملة':'Fully returned'}</p>;
  const available=`${formatQuantity(r.remaining)} ${unitLabel(r.unit,c)}`;
  return <div className="space-y-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
   <div className="flex flex-wrap items-center justify-between gap-x-3">
    {fullReturn?<span className="font-medium">{ar?'إرجاع الكمية المتبقية':'Return remaining quantity'}</span>:
     <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-medium"><input type="checkbox" className="h-5 w-5 accent-emerald-600" checked={r.selected}
      aria-label={`${ar?'إرجاع':'Return'} ${r.name}`} onChange={e=>update(r.id,{selected:e.target.checked})}/>{ar?'إرجاع الصنف':'Return item'}</label>}
    <span className="text-slate-600">{ar?'المتاح للإرجاع':'Available to return'}: <bdi>{available}</bdi></span>
   </div>
   {r.selected&&!fullReturn&&<><div className="grid gap-3 sm:grid-cols-2">
    <Field id={`return-quantity-${i}`} label={`${ar?'الكمية المرتجعة':'Quantity returned'} (${unitLabel(r.unit,c)})`} required inputMode="decimal" pattern={decimalPattern} value={r.quantity} {...numericInput(value=>update(r.id,{quantity:value}))}/>
    <Select id={`return-condition-${i}`} label={ar?'حالة المنتج':'Item condition'} value={r.condition} onChange={e=>update(r.id,{condition:e.target.value})}>{['RESTOCK','DAMAGED'].map(k=><option value={k} key={k}>{c(k)}</option>)}</Select>
   </div>{r.condition==='DAMAGED'&&<p className="text-xs text-slate-600">{ar?'لن تُضاف هذه الكمية للمخزون القابل للبيع.':'These items will not be added to sellable stock.'}</p>}</>}
  </div>;
 }
 return <form onSubmit={review} className="space-y-4"><Feedback {...{c,error}}/><LocalDraftNotice {...{draft,lang,busy}}/>
  <fieldset disabled={busy} aria-label={ar?'فاتورة البيع الأصلية':'Original sales invoice'} className={`${panelClass} min-w-0`}>
   <Receipt doc={invoice} {...{c,lang}} renderLineDetails={selection}/>
  </fieldset>
  {!rows.length?<p className={panelClass}>{ar?'أُرجعت جميع منتجات هذه الفاتورة. لا توجد كميات أخرى للإرجاع.':'All items from this sale have already been returned.'}</p>:<>
   {fullReturn&&<p className="text-sm text-slate-600">{ar?'عند التأكيد تعود الكميات المتبقية إلى المخزون. للمنتجات التالفة اختر «إرجاع منتجات».':'Confirmation restores the remaining quantities to stock. For damaged products, use Return items.'}</p>}
   <Field id="return-reason" label={fullReturn?(ar?'سبب إلغاء الفاتورة':'Reason for cancellation'):(ar?'لماذا أُرجعت المنتجات؟':'Why were the items returned?')} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy} required minLength={5} maxLength={2000}/>
   <button className={fullReturn?`${buttonClass} !bg-red-700 hover:!bg-red-800 focus-visible:!ring-red-600`:primaryClass}
    disabled={busy||!rows.some(r=>r.selected)}><RotateCcw aria-hidden="true"/>{busy?c('saving'):fullReturn?(ar?'مراجعة إلغاء الفاتورة':'Review cancellation'):(ar?'مراجعة المبلغ والمخزون':'Review refund and stock')}</button>
  </>}
 </form>;
}
