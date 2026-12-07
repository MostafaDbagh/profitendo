import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { currencyFormatter } from '../../lib/currencyFormat';
import AuditDetails from './AuditDetails';
import { useRef, useState } from 'react';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, Pager, Table, primaryClass, buttonClass } from '../business-v2/UI';
import { billingCopy, planName } from './copy';
import PlanForm from './PlanForm';
export default function Plans({api,lang}) {
  const c=key=>billingCopy[lang]?.[key]||billingCopy.en[key]||billingCopy[lang].failed;
  const [page,setPage]=useState(1),[adding,setAdding]=useState(false),[selected,setSelected]=useState(null),[deleting,setDeleting]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const trigger=useRef(null),resource=useResource(api,`/billing/plans?page=${page}`);
  const actionLabel=p=>c(p.priceMinor!==null?(p.published?'unpublishPaid':'publishPaid'):(p.published?'unpublish':'publish'));
  async function removePlan(){
    setBusy(true);setError('');
    try{
      await api(`/billing/plans/${deleting.id}`,{method:'DELETE',body:{revision:deleting.revision}});
      setDeleting(null);setNotice('planDeleted');setPage(1);resource.reload();
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function publish() {setBusy(true);setError('');try {await api(`/billing/plans/${selected.id}`,{method:'PATCH',body:{revision:selected.revision,published:!selected.published}});setSelected(null);setNotice('planUpdated');resource.reload();}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <PageLayout><PageHeader title={c('plans')} accessory={<button className={primaryClass} onClick={e=>{trigger.current=e.currentTarget;setAdding(true);setNotice('');}}>{c('addPlan')}</button>}/><p className="text-sm text-slate-500">{c('termsHint')}</p><Feedback error={resource.error} notice={notice} c={c} retry={resource.reload}/>{!resource.data&&!resource.error&&<LoadingState>{c('loading')}</LoadingState>}
  {resource.data&&<><Table tableClassName="min-w-[680px]" headers={['plans','price','trialDays','maxMembers','maxWarehouses','maxShops','status','actions']} c={c} empty={!resource.data.items.length}>{resource.data.items.map(p=><tr key={p.id}><td className="px-5 py-3 font-semibold text-slate-800">{planName(p,lang)}<span dir="ltr" className="block text-xs font-normal text-slate-500">{p.code}</span></td><td className="px-5 py-3 text-slate-600 whitespace-nowrap">{p.priceMinor===null?c('trialOnly'):currencyFormatter(lang,{style:'currency',currency:p.currency}).format(p.priceMinor/100)}{p.priceMinor!==null&&<span className="block text-xs">{c(p.interval)}</span>}</td>{['trialDays','maxMembers','maxWarehouses','maxShops'].map(k=><td key={k} className="px-5 py-3 text-slate-600">{p[k]}</td>)}<td className="px-5 py-3 text-sm text-slate-600">{c(p.published?(p.priceMinor!==null?'paidPublished':'published'):'draft')}</td><td className="px-5 py-3"><button className={`${buttonClass} mb-2`} onClick={e=>{trigger.current=e.currentTarget;setAdding(p);setNotice('');}}>{c('editPlan')}</button><button data-action="delete" className={`${buttonClass} !text-red-700`} onClick={e=>{trigger.current=e.currentTarget;setError('');setNotice('');setDeleting(p);}}>{c('deletePlan')}</button>{((p.priceMinor===null&&p.trialDays>0)||(p.priceMinor!==null))&&<button className={`${buttonClass} whitespace-nowrap`} onClick={e=>{trigger.current=e.currentTarget;setSelected(p);setError('');setNotice('');}}>{actionLabel(p)}</button>}</td></tr>)}</Table><Pager data={resource.data} setPage={setPage} c={c}/></>}
  {deleting&&<Modal title={c('deletePlan')} description={c('deletePlanHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setDeleting(null)}>
    <p className="font-semibold">{planName(deleting,lang)}</p><Feedback error={error} c={c}/>
    <div className="flex flex-wrap gap-2"><button className={buttonClass} disabled={busy} onClick={()=>setDeleting(null)}>{c('cancel')}</button>
    <button className={`${buttonClass} !text-red-700`} disabled={busy} onClick={removePlan}>{c('deletePlan')}</button></div>
  </Modal>}
  {adding&&<Modal title={c(adding===true?'addPlan':adding.published?'editPlan':'editDraft')} description={c('termsHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setAdding(false)}><PlanForm plan={adding===true?null:adding} {...{api,c,busy,setBusy}} cancel={()=>setAdding(false)} done={()=>{setAdding(false);setPage(1);resource.reload();setNotice('planSaved');}}/></Modal>}
  {selected&&<Modal title={actionLabel(selected)} description={c(selected.priceMinor!==null?'publishPaidHint':'publishHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setSelected(null)}><p className="font-semibold">{planName(selected,lang)}</p><Feedback error={error} c={c} retry={error==='REVISION_CONFLICT'?()=>{setSelected(null);resource.reload();}:undefined}/><div className="flex flex-wrap justify-end gap-2"><button data-action="cancel" className={buttonClass} disabled={busy} onClick={()=>setSelected(null)}>{c('cancel')}</button><button className={primaryClass} disabled={busy||error==='REVISION_CONFLICT'} onClick={publish}>{actionLabel(selected)}</button></div></Modal>}
  </PageLayout>;
}
export function BillingAudit({api,lang}) {
  const c=key=>billingCopy[lang]?.[key]||billingCopy.en[key]||billingCopy[lang].failed;
  const [page,setPage]=useState(1),{data,error,reload}=useResource(api,`/billing/audit?page=${page}`);
  return <PageLayout><PageHeader title={c('billingAudit')}/><Feedback error={error} c={c} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}{data&&<><Table tableClassName="min-w-[680px]" headers={['activity','business','plans','details','actor','date']} c={c} empty={!data.items.length}>{data.items.map(r=><tr key={r.id}><td className="px-5 py-3">{c(r.action)}</td><td className="px-5 py-3">{r.businessName||'—'}</td><td className="px-5 py-3 text-slate-600">{(lang==='ar'?r.planNameAr:r.planName)||r.planId}</td><td className="px-5 py-3 text-slate-600 min-w-64"><AuditDetails row={r} {...{c,lang}}/></td><td className="px-5 py-3 text-slate-600">{r.actorName||r.actorId}</td><td className="px-5 py-3 text-slate-600 whitespace-nowrap">{new Date(r.createdAt).toLocaleString(lang==='ar'?'ar':'en')}</td></tr>)}</Table><Pager data={data} setPage={setPage} c={c}/></>}</PageLayout>;
}
