import { displayDate } from '../../lib/displayDate';
import PaymentDetails from './PaymentDetails';
import TableStatus from '../page-layout/TableStatus';
import Subscribers from './Subscribers';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { currencyFormatter } from '../../lib/currencyFormat';
import ActivateSubscription from './ActivateSubscription';
import {useRef,useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {useLiveSearch, useResource} from '../business-v2/useBusinessApi';
import {Feedback,Table,Pager,Select,Modal,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
import {translator} from '../support-v2/copy';
const name=(plan,lang)=>lang==='ar'?plan?.nameAr:plan?.name;
function Decision({row,status,api,c,lang,close,done,returnFocus}){
 const instructions=status==='instructions';
 const access=['pause','resume','block'].includes(status);
 const [note,setNote]=useState(instructions?row.instructions || '':''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const action=access || instructions ? status : 'reject';
 async function submit(event){
  event.preventDefault();setBusy(true);setError('');
  try{
   if(access)await api(`/platform/businesses/${row.id}/status`,{method:'PATCH',body:{active:status==='resume',blocked:status==='block',reason:note,revision:row.revision}});
   else if(instructions)await api(`/billing/approvals/${row.id}/instructions`,{method:'PATCH',body:{instructions:note,revision:row.revision}});
   else await api(`/billing/approvals/${row.id}`,{method:'PATCH',body:{status:'REJECTED',reason:note,revision:row.revision}});
   done();
  }catch(e){setError(e.message);}finally{setBusy(false);}
 }
 return <Modal title={c(action)} description={c(access?'accessHint':'instructionsHint')} {...{busy,close,c,lang,returnFocus}}>
  <p className="font-semibold">{row.businessName || row.name}{row.paymentMethod && <> · {c(row.paymentMethod)}</>}</p>
  <form className="space-y-4" onSubmit={submit}><Feedback error={error} c={c}/>
   <Field id="subscription-decision" label={c(instructions?'paymentInstructions':'reason')} required minLength={instructions?1:5} maxLength={instructions?1000:500} value={note} onChange={e=>setNote(e.target.value)}/>
   <button disabled={busy || note.trim().length<(instructions?1:5)} className={primaryClass}>{c(action)}</button>
  </form></Modal>;
}
export default function Commercial({kind,api,lang}){
 const c=translator(lang),[page,setPage]=useState(1),[status,setStatus]=useState('ALL'),[month,setMonth]=useState(new Date().toISOString().slice(0,7)),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[decision,setDecision]=useState(null),[activation,setActivation]=useState(null),trigger=useRef(null);
 useLiveSearch(query,search,setSearch,setPage);
 const trials=kind==='trials';
 const subscribers=kind==='subscribers'||trials;
 const path=kind==='approvals'?`/billing/approvals?page=${page}&status=${status}`:kind==='revenue'?`/platform/revenue?page=${page}&month=${month}`:`/platform/subscribers?page=${page}&q=${encodeURIComponent(search)}${trials?'&view=trials':''}`;
 const {data,error,reload}=useResource(api,path,{retainOnReload:subscribers});
 function openAction(row, action, button) {
  trigger.current = button;
  if (action === 'activate') {
   setActivation(row);
  } else if (action === 'approve') {
   const current = row.currentPayment;
   setActivation({
    id: row.businessId, name: row.businessName, requestedPlan: row.plan, approvalId: row.id,
    upgrade: row.upgrade, approvalRevision: row.revision, requestedPlanId: row.requestedPlanId || row.planId, paymentMethod: row.paymentMethod,
    manualPaymentId: current?.id, currentPlanId: current?.planId,
    status: current && new Date(current.endsAt) > new Date() ? 'ACTIVE' : 'EXPIRED',
   });
  } else {
   setDecision({ row, status: action });
  }
 }
 return <PageLayout><PageHeader title={c(kind)} accessory={kind==='approvals'&&
   <PaymentDetails details={data?.paymentDetails} preview={data?.paymentPreview?.[lang]} {...{api,c,lang,reload}}/>}/>{kind==='approvals'?<Select id="approval-filter" label={c('status')} value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}>{['ALL','PENDING','APPROVED','REJECTED','CANCELLED'].map(s=><option key={s} value={s}>{c(s)}</option>)}</Select>:kind==='revenue'?<><p className="text-sm text-slate-500">{c('revenueHint')}</p><div className="max-w-xs"><Field id="revenue-month" label={c('month')} type="month" required value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setPage(1);}}}/></div></>:null}
 <Feedback error={error} c={c} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
 {kind==='revenue'&&data&&<><p className="text-sm text-slate-600">{c(data.configured?data.mode:'notConfigured')}</p><div className="flex flex-wrap gap-4">{data.totals.map(t=><div key={t.currency} className={panelClass}><p className="text-sm text-slate-500">{c('gross')} · {t.currency}</p><p className="text-2xl font-bold tabular">{currencyFormatter(lang,{style:'currency',currency:t.currency}).format(t.amountMinor/100)}</p></div>)}</div></>}
 {subscribers ? <Subscribers {...{ data, c, lang, trials, query, setQuery }} onAction={openAction}
  onSearch={() => { setSearch(query); setPage(1); }} />
  : data && <Table tableClassName="min-w-[680px]" c={c} empty={!data.items.length}
    headers={kind === 'approvals' ? ['business','plan','status','requestNote','actions'] : ['business','plan','amount','date','reference']}>
    {data.items.map(row => <tr key={row.id}>
     <td className="px-5 py-3 font-semibold">{row.businessName || row.name}</td>
     <td className="px-5 py-3">{name(row.plan,lang) || (row.kind ? c(row.kind) : '—')}
      {row.paymentMethod && <span className="block text-xs text-slate-600">{c(row.paymentMethod)}</span>}
     </td>
     {kind === 'revenue' ? <>
      <td className="whitespace-nowrap px-5 py-3">{currencyFormatter(lang,{style:'currency',currency:row.currency}).format(row.amountMinor/100)}</td>
      <td className="whitespace-nowrap px-5 py-3">{displayDate(row.paidAt, lang,{timeZone:'UTC'})}</td>
      <td className="px-5 py-3"><bdi>{row.reference}</bdi></td>
     </> : <>
      <td className="px-5 py-3"><TableStatus status={row.status}>{c(row.status)}</TableStatus></td>
      <td className="max-w-xs break-words px-5 py-3">{row.reason || row.instructions || '—'}</td>
      <td className="px-5 py-3">{row.status === 'PENDING' && <div className="flex flex-wrap gap-2">
       {['instructions','approve','reject'].map(action => <button key={action} className={buttonClass}
        disabled={action === 'approve' && !!row.suspendedAt} onClick={event => openAction(row, action, event.currentTarget)}>{c(action)}</button>)}
      </div>}</td>
     </>}
    </tr>)}
   </Table>}
 {data && <Pager data={data} setPage={setPage} c={c} />}
 {activation&&<ActivateSubscription row={activation} {...{api,c,lang}} returnFocus={trigger.current} close={()=>setActivation(null)} done={()=>{setActivation(null);reload();}}/>}
 {decision&&<Decision {...decision} {...{api,c,lang}} returnFocus={trigger.current} close={()=>setDecision(null)} done={()=>{setDecision(null);reload();}}/>}</PageLayout>;
}
