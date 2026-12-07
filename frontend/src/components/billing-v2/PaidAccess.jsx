import { createPortal } from 'react-dom';
import { useRef, useState } from 'react';
import { Banknote, Globe, Landmark, Layers, RefreshCw, Wallet } from 'lucide-react';
import { LoadingState } from '../page-layout/PageResults';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';
import { currencyFormatter } from '../../lib/currencyFormat';
import { billingCopy, planName } from './copy';
import { translator } from '../support-v2/copy';

const paymentMethods = [
  ['SHAM_CASH', Wallet],
  ['BANK_TRANSFER', Landmark],
  ['CASH', Banknote],
  ['PAYPAL', Globe],
];

export default function PaidAccess({businessId, api, lang, compact=false, onRefresh, refreshSlot}) {
  const c = translator(lang);
  const path = `/billing/businesses/${businessId}`;
  const state = useResource(api, path);
  const requests = useResource(api, path + '/approvals');
  const [method, setMethod] = useState('SHAM_CASH');
  const [pickedPlan, setPickedPlan] = useState('');
  const paidPlans = (state.data?.plans || []).filter(plan => plan.priceMinor > 0);
  const defaultPlan = paidPlans.find(plan => plan.id === state.data?.subscription?.planId) || (paidPlans.length === 1 ? paidPlans[0] : null);
  const planId = paidPlans.find(plan => plan.id === pickedPlan)?.id || defaultPlan?.id || '';
  const [busy, setBusy] = useState(false);
  const [cancellation, setCancellation] = useState(null);
  const cancelTrigger = useRef(null);
  const [cancelError, setCancelError] = useState('');
  const [failure, setFailure] = useState('');
  const latest = requests.data?.[0];
  const pending = requests.data?.find(row => row.status === 'PENDING');
  const visible = pending || latest;
  const hold = state.data?.accessStatus;
  function refresh() { requests.reload(); state.reload(); onRefresh?.(); }
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setFailure('');
    try {
      await api(path + '/approvals', {method:'POST', body:{method,...(planId && {planId})}});
      refresh();
    } catch (error) { setFailure(error.message); }
    finally { setBusy(false); }
  }
  function openCancellation(event, target) {
    cancelTrigger.current = event.currentTarget;
    setCancelError('');
    setCancellation(target);
  }
  async function confirmCancellation() {
    setBusy(true);
    setCancelError('');
    try {
      await api(path + '/cancel-manual', {method:'POST', body:cancellation});
      setCancellation(null);
      refresh();
    } catch (error) { setCancelError(error.message); }
    finally { setBusy(false); }
  }
  const paidThrough = state.data?.paidUntil && new Date(state.data.paidUntil).toLocaleDateString(lang, {timeZone:'UTC'});
  const cancelLabel = c(cancellation?.kind==='request'?'cancelRequest':'cancelManual');
  const cancelClass = `${buttonClass} !bg-white !border-red-200 !text-red-700 hover:!bg-red-50`;
  const refreshButton = <button className={buttonClass} disabled={busy} onClick={refresh}><RefreshCw size={16} aria-hidden="true"/>{c('refreshStatus')}</button>;
  return <section className={compact ? 'space-y-4 py-6' : 'space-y-4'}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900"><Layers size={22} className="text-orange-600" aria-hidden="true"/>{c('manualRequests')}</h3>
      {refreshSlot ? createPortal(refreshButton, refreshSlot) : refreshButton}
    </div>
    <Feedback error={failure || state.error || requests.error} c={c} retry={refresh}/>
    {(!state.data || !requests.data) && !state.error && !requests.error && <LoadingState>{c('loading')}</LoadingState>}
    {state.data && requests.data && <>
      {hold?.suspendedAt && <p className="font-semibold">{c(hold.subscriptionBlocked?'blocked':'paused')}</p>}
      {visible && <div role="status" className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{visible.plan && <>{planName(visible.plan,lang)} · </>}{c(visible.kind || 'SUBSCRIBE')} · {c(visible.status)}{visible.paymentMethod && <> · {c(visible.paymentMethod)}</>}</p>
        {pending && <button className={cancelClass} disabled={busy} onClick={e=>openCancellation(e,{kind:'request',id:pending.id,revision:pending.revision})}>{c('cancelRequest')}</button>}
        </div>
        {visible.instructions && pending && <div><b>{c('paymentInstructions')}</b><p dir="auto" className="whitespace-pre-wrap break-words">{visible.instructions}</p></div>}
        {visible.reason && <p dir="auto">{visible.reason}</p>}
      </div>}
      {!pending && state.data.manualTermId && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-4 text-sm">
        <p>{c(state.data.status)} · {paidThrough} (UTC)</p>
        {state.data.status==='ACTIVE' && <button className={cancelClass} disabled={busy} onClick={e=>openCancellation(e,{kind:'subscription',id:state.data.manualTermId})}>{c('cancelManual')}</button>}
      </div>}
      {!pending && !hold?.subscriptionBlocked && <form onSubmit={submit} className="space-y-3">
        <fieldset disabled={busy} className="min-w-0 max-w-4xl">
          <legend className="mb-2 font-semibold text-slate-900">{lang==='ar'?'اختر خطة الاشتراك':'Choose a subscription plan'}</legend>
          {paidPlans.length ? <div className="grid gap-3 sm:grid-cols-2">
            {paidPlans.map(plan=><label key={plan.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${planId===plan.id?'border-emerald-600 bg-emerald-50':'border-slate-200 bg-white'}`}>
              <input type="radio" name="subscriptionPlan" required value={plan.id} checked={plan.id===planId} onChange={()=>setPickedPlan(plan.id)} className="mt-1 accent-emerald-700"/>
              <span className="min-w-0 space-y-1">
                <span className="block font-bold text-slate-900">{planName(plan,lang)}</span>
                <span className="block text-sm font-semibold text-emerald-800"><bdi>{currencyFormatter(lang,{style:'currency',currency:plan.currency}).format(plan.priceMinor/100)}</bdi> · {billingCopy[lang][plan.interval]}</span>
                <span className="block text-xs leading-relaxed text-slate-600">{lang==='ar'?`أعضاء الفريق: ${plan.maxMembers} · المستودعات: ${plan.maxWarehouses} · المتاجر: ${plan.maxShops}`:`Team seats: ${plan.maxMembers} · Warehouses: ${plan.maxWarehouses} · Stores: ${plan.maxShops}`}</span>
              </span>
            </label>)}
          </div> : <p className="text-sm text-slate-600">{lang==='ar'?'لا توجد خطط مدفوعة منشورة حالياً. يمكنك إرسال طلب لمعرفة الخطط المتاحة.':'No paid plans are published yet. You can send a request to ask about available plans.'}</p>}
        </fieldset>
        <p className="text-sm text-slate-600">{c('manualHint')}</p>
        <div className="grid max-w-4xl grid-cols-[auto_minmax(0,1fr)] items-end gap-3">
          <button className={`${primaryClass} self-end`} disabled={busy}>{c(busy?'saving':state.data.hasPaidHistory?'requestRenewal':'requestSubscription')}</button>
          <fieldset disabled={busy} className="min-w-0">
            <legend className="sr-only">{c('paymentMethod')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {paymentMethods.map(([key, Icon]) => (
                <label key={key} className="relative min-w-0">
                  <input type="radio" name="paymentMethod" value={key} checked={method===key}
                    onChange={()=>setMethod(key)} className="peer sr-only" />
                  <span className="flex h-full min-h-12 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-semibold text-slate-700 hover:border-slate-400 peer-checked:border-emerald-600 peer-checked:bg-emerald-50 peer-checked:text-emerald-800 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-600 peer-focus-visible:ring-offset-2 peer-disabled:cursor-wait">
                    <Icon size={18} aria-hidden="true" className="shrink-0" />
                    <span>{c(key)}</span>
                    <span aria-hidden="true" className={`ms-auto h-3.5 w-3.5 shrink-0 rounded-full border ${method===key?'border-[4px] border-emerald-700 bg-white':'border-slate-300'}`}/>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </form>}
    </>}
    {cancellation && <Modal title={cancelLabel} description={cancellation.kind==='request'?c('withdrawHint'):lang==='ar'?`سيبقى اشتراكك متاحاً حتى نهاية الفترة المدفوعة في ${paidThrough} (UTC).`:`Your subscription will remain available through the paid period ending ${paidThrough} (UTC).`} {...{c,lang,busy}} close={()=>setCancellation(null)} returnFocus={cancelTrigger.current}>
      <Feedback error={cancelError} c={c}/>
      <div className="flex flex-wrap justify-end gap-2">
        <button className={buttonClass} disabled={busy} onClick={()=>setCancellation(null)}>{c(cancellation.kind==='request'?'keepRequest':'keepPaid')}</button>
        <button className={cancelClass} disabled={busy} onClick={confirmCancellation}>{cancelLabel}</button>
      </div>
    </Modal>}
  </section>;
}
