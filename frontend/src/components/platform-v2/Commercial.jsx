import TableStatus from '../page-layout/TableStatus';
import CopyableCode from '../CopyableCode';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { currencyFormatter } from '../../lib/currencyFormat';
import ActivateSubscription from './ActivateSubscription';
import {useRef,useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {useLiveSearch, useResource} from '../business-v2/useBusinessApi';
import {Feedback,Table,Pager,Select,Modal,TableSearchForm,buttonClass,primaryClass,panelClass} from '../business-v2/UI';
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
 const {data,error,reload}=useResource(api,path);
 function actions(row,choices){
  return <div className="flex flex-wrap gap-2">{choices.map(action=><button key={action} className={buttonClass} disabled={action==='approve' && !!row.suspendedAt} onClick={event=>{
   trigger.current=event.currentTarget;
   if(action==='approve'){
    const current=row.currentPayment;
    setActivation({id:row.businessId,name:row.businessName,requestedPlan:row.plan,approvalId:row.id,approvalRevision:row.revision,requestedPlanId:row.requestedPlanId || row.planId,paymentMethod:row.paymentMethod,
     manualPaymentId:current?.id,currentPlanId:current?.planId,status:current && new Date(current.endsAt)>new Date()?'ACTIVE':'EXPIRED'});
   }else setDecision({row,status:action});
  }}>{c(action)}</button>)}</div>;
 }
 return <PageLayout><PageHeader title={c(kind)}/>{kind==='approvals'?<Select id="approval-filter" label={c('status')} value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}>{['ALL','PENDING','APPROVED','REJECTED','CANCELLED'].map(s=><option key={s} value={s}>{c(s)}</option>)}</Select>:kind==='revenue'?<><p className="text-sm text-slate-500">{c('revenueHint')}</p><div className="max-w-xs"><Field id="revenue-month" label={c('month')} type="month" required value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setPage(1);}}}/></div></>:null}
 <Feedback error={error} c={c} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
 {kind==='revenue'&&data&&<><p className="text-sm text-slate-600">{c(data.configured?data.mode:'notConfigured')}</p><div className="flex flex-wrap gap-4">{data.totals.map(t=><div key={t.currency} className={panelClass}><p className="text-sm text-slate-500">{c('gross')} · {t.currency}</p><p className="text-2xl font-bold tabular">{currencyFormatter(lang,{style:'currency',currency:t.currency}).format(t.amountMinor/100)}</p></div>)}</div></>}
 {(data||subscribers)&&<Table showRows={!!data} searchContent={subscribers?<TableSearchForm id="subscriber-search"
  label={c('search')} submitLabel={c('search')} placeholder={c('searchPlaceholder')} maxLength={100} value={query}
  onChange={e=>setQuery(e.target.value)} onSearch={()=>{setSearch(query);setPage(1);}} />:undefined} tableClassName="min-w-[680px]" headers={kind==='approvals'?['business','plan','status','requestNote','actions']:kind==='revenue'?['business','plan','amount','date','reference']:['business','customer','registeredAt','plan','status',...(trials?['trialPeriod']:[]),'trialRemaining','endsAt','renewalAt','paymentStatus','lastPayment','actions']} c={c} empty={!data?.items.length}>{data?.items.map(row=><tr key={row.id}><td className="px-5 py-3 font-semibold">{row.businessName||row.name}</td>{subscribers&&<td className="px-5 py-3">{row.owners.map(o=><div key={o.id} className="mb-2 last:mb-0 min-w-48">{o.name}<bdi className="block text-xs text-slate-500"><CopyableCode kind="email">{o.email}</CopyableCode></bdi><bdi className="block text-sm mt-1">{o.phone?<CopyableCode kind="phone">{o.phone}</CopyableCode>:c('noPhone')}</bdi>{o.phone&&!o.phoneVerified&&<span className="block text-xs text-slate-500">{c('phoneUnverified')}</span>}{o.disabled&&<span className="block text-xs text-red-700">{c('disabledOwner')}</span>}</div>)}</td>}{subscribers&&<td className="px-5 py-3 whitespace-nowrap">{new Date(row.createdAt).toLocaleDateString(lang)}</td>}<td className="px-5 py-3">{name(row.plan,lang)||(row.kind?c(row.kind):'—')}{row.paymentMethod&&<span className="block text-xs text-slate-600">{c(row.paymentMethod)}</span>}</td>{kind==='revenue'?<><td className="px-5 py-3 whitespace-nowrap">{currencyFormatter(lang,{style:'currency',currency:row.currency}).format(row.amountMinor/100)}</td><td className="px-5 py-3 whitespace-nowrap">{new Date(row.paidAt).toLocaleDateString(lang,{timeZone:'UTC'})}</td><td className="px-5 py-3"><bdi>{row.reference}</bdi></td></>:<><td className="px-5 py-3"><div className="flex flex-col items-start gap-1"><TableStatus status={row.status}>{c(row.status)}</TableStatus>{subscribers&&row.suspendedAt&&<TableStatus status="SUSPENDED">{c(row.subscriptionBlocked?'blocked':'paused')}</TableStatus>}</div></td>{kind==='approvals'?<><td className="px-5 py-3 break-words max-w-xs">{row.reason||row.instructions||'—'}</td><td className="px-5 py-3">{row.status==='PENDING'&&actions(row,['instructions','approve','reject'])}</td></>:<>{trials&&<td className="px-5 py-3 whitespace-nowrap">{[row.trialStartedAt,row.trialEndsAt].map((date,index)=><span className="block" key={index}>{new Date(date).toLocaleDateString(lang,{timeZone:'UTC'})}</span>)}</td>}<td className="px-5 py-3 whitespace-nowrap">{row.trialDaysRemaining!==null?<span className="font-semibold text-emerald-700">{currencyFormatter(lang).format(row.trialDaysRemaining)} {c('daysRemaining')}</span>:row.status==='EXPIRED'&&row.trialEndsAt&&row.paymentStatus==='NO_PAYMENTS'?c('trialFinished'):'—'}{row.trialDaysRemaining!==null&&row.trialEndsAt&&<span className="block text-xs text-slate-500">{new Date(row.trialEndsAt).toLocaleDateString(lang)}</span>}</td><td className="px-5 py-3 whitespace-nowrap">{row.endsAt?new Date(row.endsAt).toLocaleDateString(lang,{timeZone:'UTC'}):'—'}</td><td className="px-5 py-3 whitespace-nowrap">{row.renewalAt?new Date(row.renewalAt).toLocaleDateString(lang,{timeZone:'UTC'}):c('noRenewal')}</td><td className="px-5 py-3"><TableStatus status={row.paymentStatus}>{c(row.paymentStatus)}</TableStatus></td><td className="px-5 py-3 whitespace-nowrap">{row.lastPayment?<>{currencyFormatter(lang,{style:'currency',currency:row.lastPayment.currency}).format(row.lastPayment.amountMinor/100)}<span className="block text-xs text-slate-500">{new Date(row.lastPayment.paidAt).toLocaleDateString(lang,{timeZone:'UTC'})}</span></>:'—'}</td><td className="px-5 py-3">{row.hasProviderCheckout&&!row.activation?<span className="text-xs text-slate-500">{c('providerManaged')}</span>:<button className={buttonClass} disabled={!!row.suspendedAt} onClick={e=>{trigger.current=e.currentTarget;setActivation(row);}}>{c('activateSubscription')}</button>}{actions(row,row.subscriptionBlocked?['resume']:row.suspendedAt?['resume','block']:['pause','block'])}</td></>}</>}</tr>)}</Table>}{data&&<Pager data={data} setPage={setPage} c={c}/>}
 {activation&&<ActivateSubscription row={activation} {...{api,c,lang}} returnFocus={trigger.current} close={()=>setActivation(null)} done={()=>{setActivation(null);reload();}}/>}
 {decision&&<Decision {...decision} {...{api,c,lang}} returnFocus={trigger.current} close={()=>setDecision(null)} done={()=>{setDecision(null);reload();}}/>}</PageLayout>;
}
