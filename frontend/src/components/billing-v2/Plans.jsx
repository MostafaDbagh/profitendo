import { displayTimestamp } from '../../lib/displayDate';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import RowActionsMenu from '../page-layout/RowActionsMenu';
import TableStatus from '../page-layout/TableStatus';
import { focusRing, mutedButtonClass } from '../page-layout/tokens';
import { Eye, EyeOff, ListChecks, Pencil, Trash2 } from 'lucide-react';
import { currencyFormatter } from '../../lib/currencyFormat';
import AuditDetails from './AuditDetails';
import { useRef, useState } from 'react';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, Pager, Table, primaryClass } from '../business-v2/UI';
import { billingCopy, planName } from './copy';
import CardEditor from './CardEditor';
import PlanForm from './PlanForm';
import '../page-layout/admin-tables.css';
export default function Plans({api,lang}) {
  const c=key=>billingCopy[lang]?.[key]||billingCopy.en[key]||billingCopy[lang].failed;
  const [page,setPage]=useState(1),[adding,setAdding]=useState(false),[selected,setSelected]=useState(null),[deleting,setDeleting]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [editingCard,setEditingCard]=useState(null);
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
  {resource.data && <>
    <div className="admin-table-container"><Table compact toolbarLayout="compactSearch"
      tableClassName="admin-responsive-table plans-table [&_thead_th]:whitespace-normal"
      headers={['plans','price','trialDays','maxMembers','maxWarehouses','maxShops','status','actions']} c={c} empty={!resource.data.items.length}>
      {resource.data.items.map(plan => {
        const displayName = planName(plan, lang);
        const status = plan.published ? (plan.priceMinor !== null ? 'paidPublished' : 'published') : 'draft';
        const open = (setDialog, anchor) => {
          trigger.current = anchor;
          setError('');
          setNotice('');
          setDialog(plan);
        };
        const items = [{ id: 'edit', label: c('editPlan'), icon: Pencil, onSelect: anchor => open(setAdding, anchor) }];
        if (plan.priceMinor !== null) {
          items.push({id:'features',label:c('editFeatures'),icon:ListChecks,onSelect:anchor=>open(setEditingCard,anchor)});
        }
        if (plan.priceMinor !== null || plan.trialDays > 0) {
          items.push({ id: 'publish', label: actionLabel(plan), icon: plan.published ? EyeOff : Eye,
            onSelect: anchor => open(setSelected, anchor) });
        }
        items.push({ id: 'delete', label: c('deletePlan'), icon: Trash2, destructive: true, onSelect: anchor => open(setDeleting, anchor) });

        return <tr key={plan.id} role="row">
          <td role="cell" className="font-semibold text-slate-800"><bdi>{displayName}</bdi>
            <bdi dir="ltr" className="block break-words text-xs font-normal text-slate-500">{plan.code}</bdi>
          </td>
          <td role="cell" data-mobile-label={c('price')} className="text-slate-600">
            {plan.priceMinor === null ? c('trialOnly') : currencyFormatter(lang,{style:'currency',currency:plan.currency}).format(plan.priceMinor/100)}
            {plan.priceMinor !== null && <span className="block text-xs">{c(plan.interval)}</span>}
          </td>
          {['trialDays','maxMembers','maxWarehouses','maxShops'].map(key => <td key={key} role="cell" data-mobile-label={c(key)} className="text-slate-600">{plan[key]}</td>)}
          <td role="cell" data-mobile-label={c('status')}><TableStatus className="!whitespace-normal" status={plan.published ? 'ACTIVE' : 'DRAFT'}>{c(status)}</TableStatus></td>
          <td role="cell" className="admin-table-actions"><RowActionsMenu label={c('actions')} record={displayName} dir={lang === 'ar' ? 'rtl' : 'ltr'} items={items} /></td>
        </tr>;
      })}
    </Table></div>
    <Pager data={resource.data} setPage={setPage} c={c}/>
  </>}
  {editingCard&&<CardEditor plan={editingCard} {...{api,c,lang}} returnFocus={trigger.current}
    close={()=>setEditingCard(null)} reload={resource.reload}
    done={()=>{setEditingCard(null);setNotice('featuresSaved');resource.reload();}}/>}
  {deleting&&<Modal title={c('deletePlan')} description={c('deletePlanHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setDeleting(null)}>
    <p className="font-semibold">{planName(deleting,lang)}</p><Feedback error={error} c={c}/>
    <div className="flex flex-wrap justify-end gap-2"><button className={mutedButtonClass} disabled={busy} onClick={()=>setDeleting(null)}>{c('cancel')}</button>
    <button className={`${focusRing} min-h-[var(--page-control-height)] rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50`} disabled={busy} onClick={removePlan}>{c('deletePlan')}</button></div>
  </Modal>}
  {adding&&<Modal title={c(adding===true?'addPlan':adding.published?'editPlan':'editDraft')} description={c('termsHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setAdding(false)}><PlanForm plan={adding===true?null:adding} {...{api,c,busy,setBusy}} cancel={()=>setAdding(false)} done={()=>{setAdding(false);setPage(1);resource.reload();setNotice('planSaved');}}/></Modal>}
  {selected&&<Modal title={actionLabel(selected)} description={c(selected.priceMinor!==null?'publishPaidHint':'publishHint')} {...{busy,c,lang}} returnFocus={trigger.current} close={()=>setSelected(null)}><p className="font-semibold">{planName(selected,lang)}</p><Feedback error={error} c={c} retry={error==='REVISION_CONFLICT'?()=>{setSelected(null);resource.reload();}:undefined}/><div className="flex flex-wrap justify-end gap-2"><button data-action="cancel" className={mutedButtonClass} disabled={busy} onClick={()=>setSelected(null)}>{c('cancel')}</button><button className={primaryClass} disabled={busy||error==='REVISION_CONFLICT'} onClick={publish}>{actionLabel(selected)}</button></div></Modal>}
  </PageLayout>;
}
export function BillingAudit({api,lang}) {
  const c=key=>billingCopy[lang]?.[key]||billingCopy.en[key]||billingCopy[lang].failed;
  const [page,setPage]=useState(1),{data,error,reload}=useResource(api,`/billing/audit?page=${page}`);
  return <PageLayout><PageHeader title={c('billingAudit')}/><Feedback error={error} c={c} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}{data&&<><Table tableClassName="min-w-[680px]" headers={['activity','business','plans','details','actor','date']} c={c} empty={!data.items.length}>{data.items.map(r=><tr key={r.id}><td className="px-5 py-3">{c(r.action)}</td><td className="px-5 py-3">{r.businessName||'—'}</td><td className="px-5 py-3 text-slate-600">{(lang==='ar'?r.planNameAr:r.planName)||r.planId}</td><td className="px-5 py-3 text-slate-600 min-w-64"><AuditDetails row={r} {...{c,lang}}/></td><td className="px-5 py-3 text-slate-600">{r.actorName||r.actorId}</td><td className="px-5 py-3 text-slate-600 whitespace-nowrap">{displayTimestamp(r.createdAt, lang==='ar'?'ar':'en')}</td></tr>)}</Table><Pager data={data} setPage={setPage} c={c}/></>}</PageLayout>;
}
