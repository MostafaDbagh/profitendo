import {PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import BillingSummary from './BillingSummary';
import { Link } from 'react-router-dom';
import PaidAccess from './PaidAccess';
import { useEffect, useRef, useState } from 'react';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, primaryClass, buttonClass, panelClass } from '../business-v2/UI';
import Receipts from './Receipts';
import Cancellation from './Cancellation';
import { billingCopy, planName } from './copy';
export default function Subscription({ context, api, lang }) {
  const c = key => billingCopy[lang]?.[key] || billingCopy.en[key] || billingCopy[lang].failed;
  const path = `/billing/businesses/${context.business.id}`;
  const billing = useResource(api,path,{retainOnReload:true});
  const {data,error,reload} = billing;
  const [selected,setSelected] = useState(null), [busy,setBusy] = useState(false), [failure,setFailure] = useState(''), [notice,setNotice] = useState('');
  const trigger = useRef(null);
  const [refreshSlot, setRefreshSlot] = useState(null);
  const refreshStatus = useRef(reload);
  refreshStatus.current = reload;
  useEffect(() => {
    const refresh = () => { if (!document.hidden) refreshStatus.current(); };
    window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 60000);
    return () => { window.removeEventListener('focus', refresh); clearInterval(timer); };
  }, []);
  async function start() { setBusy(true); setFailure(''); try { await api(`${path}/trial`,{method:'POST',body:{planId:selected.id}}); setSelected(null); setNotice('started'); reload(); } catch(e) { setFailure(e.message); } finally { setBusy(false); } }
  return <PageLayout className="bg-white"><header className="flex items-start justify-between gap-3 pb-4 sm:pb-6 ltr:flex-row-reverse"><h2 className="min-w-0 text-start text-2xl font-bold leading-snug sm:text-4xl">{c('billing')}</h2><div className="shrink-0" ref={setRefreshSlot}/></header><Feedback error={error} notice={notice} c={c} retry={error==='BILLING_MFA_SETUP_REQUIRED'?undefined:reload} />{error==='BILLING_MFA_SETUP_REQUIRED'&&<Link className={primaryClass} to="?tab=security">{c('security')}</Link>}{!data && !error && <LoadingState>{c('loading')}</LoadingState>}{data && <>
    <BillingSummary {...{data,context,c,lang}} />
    {data.status === 'NOT_STARTED' && !data.plans.some(p=>p.trialDays>0&&p.priceMinor===null) && <p className="text-sm text-slate-500">{c('PLAN_UNAVAILABLE')}</p>}
    {data.status === 'NOT_STARTED' && <div className="grid lg:grid-cols-2 gap-4">{data.plans.filter(p=>p.trialDays>0&&p.priceMinor===null).map(p=><div key={p.id} className={`${panelClass} space-y-4`}><h3 className="font-bold">{planName(p,lang)}</h3><dl className="space-y-2 text-sm">{['trialDays','maxMembers','maxWarehouses','maxShops'].map(k=><div key={k} className="flex justify-between gap-4"><dt className="text-slate-500">{c(k)}</dt><dd className="font-semibold">{p[k]}</dd></div>)}</dl><button className={primaryClass} onClick={e=>{trigger.current=e.currentTarget;setFailure('');setSelected(p);}}>{c('startTrial')}</button></div>)}</div>}
    <div className="divide-y divide-gray-200 text-start">
    <PaidAccess key={context.business.id} timezone={context.business.timezone} refreshSlot={refreshSlot} billing={billing} compact businessId={context.business.id} {...{api,lang}}/>

      <Receipts refreshKey={data} compact businessId={context.business.id} timezone={context.business.timezone} {...{api,c,lang}} />
      <Cancellation refreshKey={data} compact businessId={context.business.id} {...{api,c,lang}} />
    </div>
  </>}{selected && <Modal title={c('startTrial')} description={c('trialHint')} {...{c,lang,busy}} returnFocus={trigger.current} close={()=>setSelected(null)}><p className="font-semibold">{planName(selected,lang)} · {selected.trialDays} {c('trialDays')}</p><Feedback error={failure} c={c}/><div className="flex flex-wrap justify-end gap-2 rtl:flex-row-reverse"><button data-action="cancel" className={buttonClass} disabled={busy} onClick={()=>setSelected(null)}>{c('cancel')}</button><button className={primaryClass} disabled={busy} onClick={start}>{c(busy?'saving':'startTrial')}</button></div></Modal>}</PageLayout>;
}
