import { dateFormatter, displayTimestamp, displayDay } from '../../lib/displayDate';
import DateRangeFields from '../business-v2/DateRangeFields';
import TableStatus from '../page-layout/TableStatus';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {cashClosingCopy} from './cashClosingCopy';
import Disclosure,{OptionalFields} from '../business-v2/Disclosure';
import {paymentFormCopy} from './paymentFormCopy';
import { Plus } from 'lucide-react';
import { currencyFormatter } from '../../lib/currencyFormat';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import PaymentReversal from './PaymentReversal';
import {useRef,useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {useResource} from '../business-v2/useBusinessApi';
import {Feedback,Modal,Select,Table,Pager,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
import {LocationChoice,DocumentPicker,decimalPattern,scale,scaleTotal,format} from './Shared';
export function PaymentForm({context,api,c:parentCopy,lang,close,done,expensesOnly,withdrawalLocation,initialKind}){
 const text=paymentFormCopy[lang==='ar'?'ar':'en'],c=key=>text[key]||parentCopy(key),posting=useRef(false);
 const root=`/businesses/${context.business.id}`,supplier=context.permissions['catalogue.cost']&&context.permissions['purchasing.manage'],options=withdrawalLocation?['CASH_OUT']:expensesOnly?['EXPENSE']:[...(supplier?['SUPPLIER_PAYMENT','SUPPLIER_REFUND']:[]),'CUSTOMER_REFUND','EXPENSE','CASH_IN','CASH_OUT'];const [kind,setKind]=useState(options.includes(initialKind)?initialKind:options[0]),[location,setLocation]=useState(withdrawalLocation??null),[source,setSource]=useState(null),[balance,setBalance]=useState(null),[amount,setAmount]=useState(''),[method,setMethod]=useState('CASH'),[reference,setReference]=useState(''),[reason,setReason]=useState(''),[picker,setPicker]=useState(null),[review,setReview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),key=useRef(crypto.randomUUID()),last=useRef('');const linked=kind.includes('SUPPLIER')||kind==='CUSTOMER_REFUND';
 const [category,setCategory]=useState('other'),[cashPurpose,setCashPurpose]=useState('owner');
 const categories=lang==='ar'?{rent:'إيجار',utilities:'كهرباء ومياه',payroll:'رواتب وأجور',marketing:'تسويق وإعلانات',communications:'اتصالات وإنترنت',transport:'نقل وشحن',maintenance:'صيانة',fees:'مصاريف بنكية',other:'مصروفات أخرى'}:{rent:'Rent',utilities:'Electricity and water',payroll:'Salaries and wages',marketing:'Marketing and advertising',communications:'Phone and internet',transport:'Transport and shipping',maintenance:'Maintenance',fees:'Bank fees',other:'Other expenses'};
 const purposes=lang==='ar'?{owner:kind==='CASH_IN'?'إيداع المالك':'سحب المالك',bank:'تحويل بين البنك والصندوق'}:{owner:kind==='CASH_IN'?'Owner contribution':'Owner withdrawal',bank:'Transfer between bank and till'};
 const draft=useLocalDraft(`payment:${withdrawalLocation ? `withdrawal:${withdrawalLocation.id}` : expensesOnly?'expense':initialKind||'all'}`,{kind,location,source,amount,method,reference,reason,category,cashPurpose,clientKey:key.current,fingerprint:last.current},saved=>{setCategory(saved.category||'other');setCashPurpose(saved.cashPurpose||'owner');setKind(withdrawalLocation?'CASH_OUT':expensesOnly?'EXPENSE':options.includes(saved.kind)?saved.kind:options[0]);setLocation(withdrawalLocation??saved.location);setSource(saved.source);setAmount(saved.amount);setMethod(saved.method);setReference(saved.reference);setReason(saved.reason);setReview(null);key.current=saved.clientKey;last.current=saved.fingerprint;});
 async function choose(r){setBusy(true);setError('');try{const b=await api(`${root}/workflows/balances/${r.id}?kind=${kind.startsWith('SUPPLIER')?'SUPPLIER':'CUSTOMER'}`);setSource(r);setBalance(b);setAmount(kind==='SUPPLIER_REFUND'?b.refundDue:b.outstanding);setPicker(null);}catch(e){setError(e.message);}finally{setBusy(false);}}
 async function save(){if(posting.current)return;posting.current=true;setBusy(true);setError('');const body={locationId:location.id,kind,...(kind==='EXPENSE'&&category!=='other'?{expenseCategory:category}:kind.startsWith('CASH_')&&cashPurpose==='bank'?{expenseCategory:'bank'}:{}),...(linked?{sourceId:source.id}:{}),amount,method,reference,reason,confirm:true};if(last.current!==JSON.stringify(body)){last.current=JSON.stringify(body);key.current=crypto.randomUUID();}draft.checkpoint({clientKey:key.current,fingerprint:last.current});try{await api(`${root}/workflows/payments`,{method:'POST',body:{...body,clientKey:key.current}});draft.clear();done();}catch(e){setError(e.message);setReview(null);}finally{posting.current=false;setBusy(false);}}
 return <PageLayout as="div" className="mx-auto w-full max-w-3xl"><PageHeader title={withdrawalLocation ? treasuryCopy[lang === 'ar' ? 'ar' : 'en'].withdraw : expensesOnly?c('EXPENSE'):c('recordPayment')} accessory={<button className={buttonClass} disabled={busy} onClick={close}>{c('close')}</button>}/><LocalDraftNotice {...{draft,lang,busy}}/><Feedback {...{c,error}}/><form className={`${panelClass} space-y-6`} onSubmit={e=>{e.preventDefault();if(!busy&&location&&(!linked||source))setReview(e.nativeEvent.submitter||e.currentTarget.querySelector('button[type=submit]'));}}><fieldset disabled={busy} className="space-y-4 min-w-0"><p className="text-sm text-slate-500">{c('paymentEntryHint')}</p>{!withdrawalLocation && !expensesOnly && <Select id="money-kind" label={c('recordType')} value={kind} onChange={e=>{setKind(e.target.value);setSource(null);setBalance(null);setAmount('');if(e.target.value.startsWith('CASH_'))setMethod('CASH');}}>{options.map(k=><option key={k} value={k}>{c(k)}</option>)}</Select>}{withdrawalLocation ? <p className="font-medium">{withdrawalLocation.name}</p> : <LocationChoice defaultSingle {...{context,api,c,lang}} value={location} onChange={l=>{setLocation(l);setSource(null);setBalance(null);if(linked)setAmount('');}}/>}{linked&&location&&<button type="button" className={`${buttonClass} ms-2`} onClick={e=>setPicker(e.currentTarget)}>{source?.reference||c(kind==='CUSTOMER_REFUND'?'chooseReturn':'chooseReceipt')}</button>}{balance&&<div className="bg-slate-50 rounded-lg p-3 text-sm">{c(kind==='SUPPLIER_REFUND'?'refundDue':'outstanding')}: <bdi>{kind==='SUPPLIER_REFUND'?balance.refundDue:balance.outstanding} {balance.currency}</bdi></div>}
 {kind==='EXPENSE'&&<Select id="expense-category" label={lang==='ar'?'نوع المصروف':'Expense category'} value={category} onChange={e=>setCategory(e.target.value)}>{Object.entries(categories).map(([value,label])=><option key={value} value={value}>{label}</option>)}</Select>}
 {kind.startsWith('CASH_')&&<Select id="cash-purpose" label={lang==='ar'?'سبب حركة النقد':'Purpose of cash movement'} value={cashPurpose} onChange={e=>setCashPurpose(e.target.value)}>{Object.entries(purposes).map(([value,label])=><option key={value} value={value}>{label}</option>)}</Select>}
 <div className="grid sm:grid-cols-2 gap-5 border-t border-slate-100 pt-5"><div className="[&_input]:text-xl [&_input]:font-semibold [&_input]:tabular-nums"><Field id="money-amount" label={`${c('amount')} (${context.business.baseCurrency})`} placeholder={c('moneyExample')} value={amount} onChange={e=>setAmount(e.target.value)} pattern={decimalPattern} inputMode="decimal" required/></div><Select id="money-method" label={c('salePayment')} value={method} disabled={kind.startsWith('CASH_')} onChange={e=>setMethod(e.target.value)}>{['CASH','CARD','TRANSFER'].map(k=><option key={k} value={k}>{c(k)}</option>)}</Select><div className="sm:col-span-2"><Field id="money-reason" label={c(kind==='EXPENSE'?'expenseReason':'recordReason')} placeholder={c(kind==='EXPENSE'?'expenseExample':'paymentReasonExample')} value={reason} onChange={e=>setReason(e.target.value)} required minLength={5} maxLength={2000}/></div></div>{method==='CASH'?<OptionalFields hasValue={Boolean(reference)}><Field id="money-reference" label={c('paymentReference')} placeholder={c('salePaymentReferencePlaceholder')} value={reference} onChange={e=>setReference(e.target.value)} maxLength={150}/></OptionalFields>:<Field id="money-reference" label={c('paymentReference')} placeholder={c('salePaymentReferencePlaceholder')} value={reference} onChange={e=>setReference(e.target.value)} maxLength={150}/>}</fieldset><div className="border-t border-slate-100 pt-5 flex justify-end"><button type="submit" className={`${primaryClass} w-full sm:w-auto`} disabled={busy||!location||linked&&!source}>{c('reviewPayment')}</button></div></form>
 {picker&&<DocumentPicker {...{api,c,lang}} path={kind==='CUSTOMER_REFUND'?`${root}/workflows/adjustments?kind=CUSTOMER_RETURN&status=COMPLETED&locationId=${location.id}`:`${root}/operations/purchases?kind=RECEIPT&status=COMPLETED&locationId=${location.id}`} returnFocus={picker} close={()=>setPicker(null)} onSelect={choose}/>}{review&&<Modal {...{c,lang,busy}} title={c('reviewPayment')} description={c('paymentConfirmHint')} returnFocus={review} close={()=>setReview(null)}><dl className="space-y-3 text-sm"><div>{c(kind)} · {location.name}</div>{kind==='EXPENSE'&&<div>{categories[category]}</div>}{kind.startsWith('CASH_')&&<div>{purposes[cashPurpose]}</div>}<div className="font-bold text-lg"><bdi>{amount} {context.business.baseCurrency}</bdi></div><div>{c(method)} · {reference}</div><div>{source?.reference}</div><div>{reason}</div></dl><button className={`${primaryClass} mt-5`} disabled={busy} onClick={save}>{c(busy?'saving':'savePayment')}</button></Modal>}</PageLayout>;
}
const treasuryCopy = {
 ar: { withdraw:'تسجيل سحب نقدي', sales:'مبيعات نقدية', refunds:'مرتجعات نقدية', expenses:'مصروفات نقدية', withdrawals:'مسحوبات نقدية', current:'الرصيد الحالي', other:'صافي الحركات النقدية الأخرى', history:'سجل الإقفالات', noClosings:'لا توجد إقفالات بعد', withdrawalList:'المسحوبات', noWithdrawals:'لا توجد مسحوبات', locationHint:'اختر المتجر لعرض الرصيد والإقفالات والمسحوبات.' },
 en: { withdraw:'Record withdrawal', sales:'Cash sales', refunds:'Cash refunds', expenses:'Cash expenses', withdrawals:'Cash withdrawals', current:'Current balance', other:'Other net cash activity', history:'Closing history', noClosings:'No closings yet', withdrawalList:'Withdrawals', noWithdrawals:'No withdrawals yet', locationHint:'Choose a location to see its balance, closings, and withdrawals.' },
};

function CashHistory({api,c,text,location,root,money,selectDay,busy,lang}) {
 const [page,setPage] = useState(1);
 const {data,error,reload} = useResource(api,`${root}/cash/history?locationId=${location.id}&page=${page}`);
 return <section className={`${panelClass} min-w-0 space-y-4`}>
  <h3 className="text-lg font-bold">{text.history}</h3>
  <Feedback {...{error,c}} retry={reload} />
  {!data && !error && <LoadingState>{c('loading')}</LoadingState>}
  {data?.total === 0 && <p className="text-sm text-slate-500">{text.noClosings}</p>}
  {data?.items.length > 0 && <>
   <Table tools={false} headers={['cashDay','expected','counted','variance','status']} c={c}>
    {data.items.map(row => <tr key={row.id}>
     <td className="whitespace-nowrap p-3"><bdi>{displayDay(row.day, lang)}</bdi></td>
     {['expected','counted','variance'].map(key => <td key={key} className="whitespace-nowrap p-3"><bdi>{money(row[key],row.currency)}</bdi></td>)}
     <td className="p-3">{row.varianceEntry ? c('posted')+' #'+row.varianceEntry : scale(row.variance)===0n ? c('match') : <button className={buttonClass} type="button" disabled={busy} onClick={()=>selectDay(row.day)}>{c('reviewVariance')}</button>}</td>
    </tr>)}
   </Table>
   {data.total > data.pageSize && <Pager {...{data,setPage,c}} />}
  </>}
 </section>;
}

function paymentStatusBadge(row, c) {
 if (row.reversalOfId) return <TableStatus status="REVERSAL">{c('reversalEntry')}</TableStatus>;
 if (row.reversedBy) return <TableStatus status="REVERSED">{c('paymentReversed')}</TableStatus>;
 return <TableStatus status="POSTED">{c('paymentPosted')}</TableStatus>;
}
function WithdrawalHistory({api,c,text,location,root,money,timezone,lang,onDetails}) {
 const [page,setPage] = useState(1);
 const {data,error,reload} = useResource(api,`${root}/payments?locationId=${location.id}&kind=CASH_OUT&page=${page}`);
 return <section className={`${panelClass} min-w-0 space-y-4`}>
  <h3 className="text-lg font-bold">{text.withdrawalList}</h3>
  <Feedback {...{error,c}} retry={reload} />
  {!data && !error && <LoadingState>{c('loading')}</LoadingState>}
  {data?.total === 0 && <p className="text-sm text-slate-500">{text.noWithdrawals}</p>}
  {data?.items.length > 0 && <>
   <Table tools={false} headers={['cashDay','amount','recordReason','status','actions']} c={c}>
    {data.items.map(row => <tr key={row.id}>
     <td className="whitespace-nowrap p-3"><bdi>{displayTimestamp(row.createdAt, lang,{timeZone:timezone})}</bdi></td>
     <td className="whitespace-nowrap p-3"><bdi>{money(row.amount,row.currency)}</bdi></td>
     <td className="min-w-32 break-words p-3">{row.reason}</td>
     <td className="p-3">{paymentStatusBadge(row, c)}</td>
     <td className="p-3"><button type="button" className={buttonClass} onClick={event => onDetails({entry:row,returnFocus:event.currentTarget})}>{c('paymentDetails')}</button></td>
    </tr>)}
   </Table>
   {data.total > data.pageSize && <Pager {...{data,setPage,c}} />}
  </>}
 </section>;
}

export function CashDay({context,api,c:parentCopy,lang,location,onDetails}) {
 const words=cashClosingCopy[lang==='ar'?'ar':'en'],c=key=>words[key]||parentCopy(key),posting=useRef(false);
 const {timezone} = context.business;
 const text = treasuryCopy[lang === 'ar' ? 'ar' : 'en'];
 const root = `/businesses/${context.business.id}/workflows`;
 const today = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const [day,setDay]=useState(today),[opening,setOpening]=useState('0'),[counted,setCounted]=useState(''),[reason,setReason]=useState('');
 const [review,setReview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[historyVersion,setHistoryVersion]=useState(0);
 const {data,error:loadError,reload}=useResource(api,`${root}/cash?locationId=${location.id}&day=${day}`);
 const money = (value,currency) => currencyFormatter(lang,{style:'currency',currency}).format(value);
 const openingValue=scale(opening),countedValue=scale(counted);
 const inflow=scaleTotal(data?.inflow),outflow=scaleTotal(data?.outflow);
 const expectedValue=openingValue!==null && inflow!==null && outflow!==null ? openingValue+inflow-outflow : null;
 const expected=expectedValue===null ? null : format(expectedValue);
 const variance=expectedValue!==null && countedValue!==null ? countedValue-expectedValue : null;
 const overflow=(expected!==null && scale(expected)===null) || (variance!==null && scale(format(variance))===null);
 const needsReason=variance!==null && variance!==0n;
 const canReview=!busy && !overflow && expected!==null && openingValue>=0n && countedValue!==null && countedValue>=0n && (!needsReason||reason.trim().length>=5);
 const cashDraft=useLocalDraft(`cash:${location.id}`,{day,opening,counted,reason},saved=>{
  setDay(saved.day);setOpening(saved.opening);setCounted(saved.counted);setReason(saved.reason);setReview(null);
 });
 async function save() {
  if(posting.current)return;posting.current=true;
  setBusy(true);setError('');
  try {
   await api(`${root}/cash`,{method:'POST',body:{locationId:location.id,day,opening,counted,expected,reason,confirm:true}});
   cashDraft.clear();setHistoryVersion(version=>version+1);
  } catch(failure) { setError(failure.message); }
  finally {posting.current=false;setReview(null);reload();setBusy(false);}
 }
 const [approval,setApproval]=useState(null),[approvalReason,setApprovalReason]=useState('');
 const closed=data?.closed, previous=data?.previous;
 function selectDay(next) {
  if(!next||next===day||busy)return;
  setDay(next);setOpening('0');setCounted('');setReason('');setError('');setApproval(null);
 }
 async function approve(){
  if(posting.current||approvalReason.trim().length<5)return;
  posting.current=true;setBusy(true);setError('');
  try{
   await api(root+'/cash/'+closed.id+'/variance',{method:'POST',body:{currency:closed.currency,variance:closed.variance,reason:approvalReason.trim(),confirm:true}});
   setHistoryVersion(v=>v+1);
  }catch(e){setError(e.message);}
  finally{posting.current=false;setBusy(false);setApproval(null);reload();}
 }
 const breakdown=data?.breakdown;
 const other=breakdown?.deposits==null?breakdown?.other:breakdown?.restrictedNet;
 const expenseValue = value => {
  const total=scaleTotal(value);
  return total===null ? null : format(-total);
 };
 const cards=data ? [
  [c('opening'),data.closed?.opening??(openingValue===null?null:opening)],
  [text.sales,breakdown?.sales],[text.refunds,expenseValue(breakdown?.refunds)],
  [text.expenses,expenseValue(breakdown?.expenses)],[text.withdrawals,expenseValue(breakdown?.withdrawals)],
  ...(breakdown?.deposits!=null ? [[words.deposits,breakdown.deposits]] : []),
  ...(breakdown?.supplierPayments!=null ? [[words.supplierPayments,expenseValue(breakdown.supplierPayments)],[words.supplierRefunds,breakdown.supplierRefunds]] : []),
  [text.current,data.closed?.counted??expected],
 ] : [];
 return <>
  <div className="min-w-0 sm:w-64"><Field id="cash-day" type="date" label={c('cashDay')} disabled={busy} value={day} max={today} required onChange={event=>{
   selectDay(event.target.value);
  }}/></div>
  <div className="col-span-full min-w-0 space-y-4">
  <Feedback c={c} error={error||loadError} retry={reload} />
  {data?.pendingDay && data.pendingDay!==day && <button type="button" className={buttonClass} disabled={busy} onClick={()=>selectDay(data.pendingDay)}>{words.older} <bdi>{displayDay(data.pendingDay, lang)}</bdi></button>}
  {!data && !loadError && <LoadingState>{c('loading')}</LoadingState>}
  <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
  {data && <aside className={`${panelClass} min-w-0 space-y-4 lg:col-start-2 lg:row-start-1`}>
   <p className="text-sm font-medium text-slate-600">{c('expected')}</p>
   <p className="break-words text-3xl font-bold tabular-nums"><bdi>{data.closed ? money(data.closed.expected,data.closed.currency) : expected===null?'—':money(expected,data.currency)}</bdi></p>
   <Disclosure title={words.breakdown} className="!rounded-none !border-x-0 !border-b-0 [&>summary]:px-0">
   <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
    {cards.map(([label,value],index)=><div key={label} className={`min-w-0 rounded-xl border p-3 shadow-sm sm:p-4 ${index===cards.length-1?'border-emerald-700 bg-emerald-700 text-white':'border-slate-200 bg-white text-slate-900'}`}>
     <dt className={`text-sm ${index===cards.length-1?'text-emerald-50':'text-slate-600'}`}>{label}</dt>
     <dd className="mt-2 break-words text-base font-bold sm:text-lg"><bdi>{value==null?'—':money(value,data.currency)}</bdi></dd>
    </div>)}
   </dl>
   {other && scaleTotal(other)!==0n && <p className="text-sm text-slate-600">{text.other} <bdi>{money(other,data.currency)}</bdi></p>}
  </Disclosure></aside>}
  <div className="min-w-0 lg:col-start-1 lg:row-start-1">
   <section className={`${panelClass} min-w-0 space-y-4`}>
    <h3 className="text-lg font-bold">{c('closeCashDay')}</h3><p className="text-sm text-slate-600">{words.intro}</p>
    <LocalDraftNotice draft={cashDraft} {...{lang,busy}} />
    {data?.closed ? <div className="space-y-2 text-sm">
     <p className="font-semibold text-emerald-800">{c('cashClosed')}</p>
     {['expected','counted','variance'].map(key=><p key={key}>{c(key)} <bdi>{money(data.closed[key],data.closed.currency)}</bdi></p>)}
     {closed.reason && <p className="break-words">{closed.reason}</p>}
     {scale(closed.variance)!==0n && (closed.varianceEntry ?
      <p role="status" className="font-medium text-emerald-800">{words.posted} <bdi>#{closed.varianceEntry}</bdi></p> :
      <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-amber-900">
       <p role="status">{words.pending}</p>
       {data.varianceLocked ? <p>{words.locked}</p> : data.canApproveVariance ? <button type="button" id="variance-review" className={buttonClass} disabled={busy} onClick={e=>{setApprovalReason('');setApproval(e.currentTarget);}}>{words.reviewVariance}</button> : <p>{words.ownerOnly}</p>}
      </div>)}
     {approval && <Modal {...{c,lang,busy}} title={words.reviewVariance} description={words.approvalHint} returnFocus={approval} close={()=>setApproval(null)}>
      <div className="space-y-4">
       <p>{location.name} · <bdi>{displayDay(closed.day, lang)}</bdi></p>
       <p className="font-bold">{words.variance} <bdi>{money(closed.variance,closed.currency)}</bdi></p>
       <p className="break-words">{closed.reason}</p>
       <Field id="variance-approval-reason" label={words.approveReason} value={approvalReason} onChange={e=>setApprovalReason(e.target.value)} minLength={5} maxLength={500} required disabled={busy}/>
       <button type="button" id="variance-post" className={primaryClass} disabled={busy||approvalReason.trim().length<5} onClick={approve}>{words.approve}</button>
      </div>
     </Modal>}
    </div> : data && <form className="space-y-4" onSubmit={event=>{event.preventDefault();if(canReview)setReview(event.nativeEvent.submitter||event.currentTarget.querySelector('button[type=submit]'));}}>
     <fieldset disabled={busy} className="min-w-0 space-y-4">
      {previous && <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
       <p>{words.previous} <bdi>{displayDay(previous.day, lang)}</bdi> · <bdi>{money(previous.counted,previous.currency)}</bdi></p>
       {previous.currency===data.currency && <button type="button" className={buttonClass} onClick={()=>setOpening(String(previous.counted))}>{words.usePrevious}</button>}
       {previous.currency===data.currency && openingValue!==null && openingValue!==scale(previous.counted) && <p className="text-amber-800">{words.openingMismatch}</p>}
      </div>}
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
       <Field id="cash-opening" label={c('opening')} value={opening} onChange={event=>setOpening(event.target.value)} pattern={decimalPattern} inputMode="decimal" hint={words.openingHint} required />
       <Field id="cash-counted" placeholder="0.00" label={c('counted')} value={counted} onChange={event=>setCounted(event.target.value)} pattern={decimalPattern} inputMode="decimal" required />
      </div>
      {needsReason?<Field id="cash-reason" label={c('varianceReason')} placeholder={c('varianceExample')} value={reason} onChange={event=>setReason(event.target.value)} required minLength={5} maxLength={2000} />:<OptionalFields><Field id="cash-reason" label={words.note} value={reason} onChange={event=>setReason(event.target.value)} maxLength={2000}/></OptionalFields>}
     </fieldset>
     {variance!==null && <p role="status" className={variance===0n?'text-sm text-emerald-800':'text-sm text-amber-800'}>{variance===0n?words.match:<>{variance<0n?words.short:words.extra} <bdi>{money(format(variance<0n?-variance:variance),data.currency)}</bdi></>}</p>}
     {overflow && <p role="alert" className="text-sm text-red-700">{c('MONEY_OVERFLOW')}</p>}
     <button type="submit" className={`${primaryClass} w-full`} disabled={!canReview}>{words.review}</button>
    </form>}
   </section>
  </div>
  </div>
  <Disclosure title={words.history}><CashHistory key={historyVersion} {...{api,c,text,location,root,money,selectDay,busy,lang}} /><WithdrawalHistory {...{api,c,text,location,root,money,timezone,lang,onDetails}} /></Disclosure>
  {review && <Modal {...{c,lang,busy}} title={c('closeCashDay')} description={c('cashCloseConfirm')} returnFocus={review} close={()=>setReview(null)}>
   <p><bdi>{displayDay(day, lang)}</bdi> · {location.name}</p>
   <dl className="my-4 space-y-3">{[['expected',expected],['counted',counted],['variance',variance===null?null:format(variance)]].map(([label,value])=><div key={label} className="flex flex-wrap justify-between gap-2"><dt>{c(label)}</dt><dd className="font-semibold"><bdi>{value===null?'—':money(value,data.currency)}</bdi></dd></div>)}</dl>{reason&&<p className="mb-4 text-sm text-slate-600">{reason}</p>}
   <button type="button" className={primaryClass} disabled={busy} onClick={save}>{c('confirm')}</button>
  </Modal>}
 </div></>;
}
export default function Payments({context,api,c,lang,mode,initialAction}){const expensesOnly=mode==='expenses';const [selected,setSelected]=useState(null),[success,setSuccess]=useState(''),[editing,setEditing]=useState(context.permissions['payments.manage']&&['new','refund'].includes(initialAction)?initialAction:false),[view,setView]=useState(initialAction!=='chart-history'&&!expensesOnly&&context.permissions['cash.close']?'cash':'entries'),[location,setLocation]=useState(null),[cashVersion,setCashVersion]=useState(0),[page,setPage]=useState(1);
 const text=treasuryCopy[lang==='ar'?'ar':'en'];
 const [dates,setDates]=useState({from:'',to:''});
 const invalidRange=!!(dates.from&&dates.to&&dates.from>dates.to);
 const query=new URLSearchParams({page:String(page)});
 if(expensesOnly)query.set('kind','EXPENSE');
 if(dates.from)query.set('from',dates.from);
 if(dates.to)query.set('to',dates.to);
 const {data,error,reload}=useResource(api,invalidRange?null:`/businesses/${context.business.id}/workflows/payments?${query}`);
 const shared={context,api,c,lang,expensesOnly};
 function changeDate(field,value){
  setDates(current=>({...current,[field]:value}));
  setPage(1);
 }
 const entryDate = dateFormatter(lang, {timeZone:context.business.reportingTimezone||context.business.timezone,year:'numeric',month:'2-digit',day:'2-digit'});
 const locations=useResource(api,view==='cash'?`/businesses/${context.business.id}/locations?state=active`:null);
 const selectedLocation=location??(locations.data?.total===1?locations.data.items[0]:null);
 if(editing)return <PaymentForm {...shared} initialKind={editing==='refund'?'CUSTOMER_REFUND':undefined} withdrawalLocation={editing==='withdrawal'?selectedLocation:undefined} close={()=>setEditing(false)} done={()=>{setEditing(false);setCashVersion(version=>version+1);reload();}}/>;
 return <PageLayout as="div"><PageHeader title={c(expensesOnly?'expenses':'payments')} accessory={context.permissions['payments.manage']&&(view==='cash'?<button type="button" className={primaryClass} disabled={!selectedLocation} onClick={()=>setEditing('withdrawal')}><Plus className="h-4 w-4" aria-hidden="true"/>{text.withdraw}</button>:<button className={primaryClass} onClick={()=>setEditing(true)}>{c('recordPayment')}</button>)}/>{!expensesOnly&&context.permissions['cash.close']&&<div className="flex border-b border-slate-200">{[['entries','paymentHistory'],['cash','dailyCash']].map(([key,label])=><button key={key} type="button" aria-pressed={view===key} className={`min-h-11 border-b-2 px-3 text-sm font-semibold focus-visible:outline-emerald-600 ${view===key?'border-emerald-600 text-emerald-700':'border-transparent text-slate-700'}`} onClick={()=>setView(key)}>{c(label)}</button>)}</div>}{view==='cash'?<div className="grid min-w-0 items-end gap-4 sm:grid-cols-[fit-content(60%)_minmax(0,1fr)]"><LocationChoice {...shared} value={selectedLocation} onChange={setLocation} all/>{selectedLocation ? <CashDay key={`${selectedLocation.id}:${cashVersion}`} {...shared} location={selectedLocation} onDetails={setSelected}/> : <p className="text-sm text-slate-600">{text.locationHint}</p>}</div>:<><Feedback notice={success} {...{c,error}} retry={reload}/>
 {!invalidRange&&!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
 <Table c={c} showRows={!!data} primaryFilters={<DateRangeFields id="payments" {...dates} c={c} onChange={changeDate}/>}
  headers={['recordType','date','selectedLocation','amount','salePayment','paymentReference','recordReason','status','actions']} empty={!data?.items.length}>{data?.items.map(r=><tr key={r.id}><td className="p-4">{c(r.kind)}</td>
 <td className="p-4 whitespace-nowrap"><bdi>{r.createdAt ? entryDate.format(new Date(r.createdAt)) : '—'}</bdi></td>
 <td className="p-4">{r.location.name}</td><td className="p-4 whitespace-nowrap"><bdi>{r.amount} {r.currency}</bdi></td><td className="p-4">{c(r.method)}</td><td className="p-4">{r.reference||'—'}</td><td className="p-4">{r.reason}</td><td className="p-4">{paymentStatusBadge(r, c)}</td><td className="p-4"><button className={buttonClass} onClick={e=>setSelected({entry:r,returnFocus:e.currentTarget})}>{c(!r.reversalOfId&&!r.reversedBy&&context.permissions['payments.reverse']&&context.permissions['payments.manage']&&(!r.kind.startsWith('SUPPLIER')||(context.permissions['catalogue.cost']&&context.permissions['purchasing.manage']))?'reversePayment':'paymentDetails')}</button></td></tr>)}</Table>
 {data&&<Pager {...{data,setPage,c}}/>}</>}{selected&&<PaymentReversal {...shared} {...selected} close={()=>setSelected(null)} done={()=>{setSelected(null);setSuccess('reversalSaved');setCashVersion(version=>version+1);reload();}}/>}</PageLayout>;
}
