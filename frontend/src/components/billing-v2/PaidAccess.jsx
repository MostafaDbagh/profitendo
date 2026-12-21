import { dateFormatter, displayDate } from '../../lib/displayDate';
import UpgradeSummary, { useExpiredUpgrade } from './UpgradeSummary';
import { createPortal } from 'react-dom';
import { useId, useMemo, useRef, useState } from 'react';
import { Banknote, Check, Gem, Globe, Landmark, Layers, Rocket, RefreshCw, Sprout, Store, Users, Wallet, Warehouse } from 'lucide-react';
import { LoadingState } from '../page-layout/PageResults';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, Pager, Table, buttonClass, primaryClass } from '../business-v2/UI';
import {BillingCycle,formatPlanPrice,PlanFeatures} from './PlanCatalogue';
import { billingCopy, planName } from './copy';
import { translator } from '../support-v2/copy';

const paymentMethods = [
  ['SHAM_CASH', Wallet],
  ['BANK_TRANSFER', Landmark],
  ['CASH', Banknote],
  ['PAYPAL', Globe],
];

const cancelledTone = 'bg-red-50 text-red-800 ring-1 ring-inset ring-red-200';

const requestTones = {
  PENDING: 'bg-amber-50 text-amber-800',
  APPROVED: 'bg-emerald-50 text-emerald-800',
  CANCELLED: cancelledTone,
  REJECTED: 'bg-red-50 text-red-800',
};

const planGridClass = "grid grid-flow-col auto-cols-[minmax(14rem,1fr)] gap-3 overflow-x-auto p-1 sm:grid-flow-row sm:grid-cols-3";

const planLimits = [
  {key:'maxMembers', icon:Users, en:'Team seats', ar:'أعضاء الفريق'},
  {key:'maxWarehouses', icon:Warehouse, en:'Warehouses', ar:'المستودعات'},
  {key:'maxShops', icon:Store, en:'Stores', ar:'المتاجر'},
];

const planThemes = {
  STARTER: {icon:Sprout, color:'bg-emerald-100 text-emerald-800'},
  GROWTH: {icon:Rocket, color:'bg-sky-100 text-sky-800'},
  PRO: {icon:Gem, color:'bg-violet-100 text-violet-800'},
};

// Only pair unambiguous monthly and annual versions of the same tier.
function planCards(plans,cycles,currentId) {
  return plans.flatMap(plan=>{
    const pair=plan.tier && plans.filter(p=>p.tier===plan.tier && p.currency===plan.currency);
    if(pair?.length!==2 || pair[0].interval===pair[1].interval) {
      return [{key:plan.id,plan,offers:[plan]}];
    }
    if(plan!==pair[0])return [];
    const key=plan.tier+'-'+plan.currency;
    const interval=cycles[key] || pair.find(p=>p.id===currentId)?.interval || pair.find(p=>p.upgrade)?.interval || 'MONTH';
    return [{key,plan:pair.find(p=>p.interval===interval) || plan,offers:pair}];
  });
}

function PlanDetails({plan,plans,lang,availability}) {
  const price = formatPlanPrice(plan);
  return <span className="block w-full min-w-0 text-start">
    <span className="mt-3 block break-words text-lg font-bold text-slate-900">{planName(plan,lang)}</span>
    <span className="mt-1 flex flex-wrap items-baseline gap-2">
      <bdi className="text-2xl font-bold tabular-nums text-emerald-800">{price}</bdi>
      <span className="text-sm text-slate-600">{billingCopy[lang][plan.interval]}</span>
    </span>
    {plan.upgrade && <span className="mt-3 inline-block rounded-full bg-emerald-100 px-3 py-1 text-sm font-semibold text-emerald-900">
      {lang==='ar'?'الترقية مقابل':'Upgrade for'} <bdi dir="ltr">{formatPlanPrice({...plan,priceMinor:plan.upgrade.amountMinor})}</bdi>
    </span>}
    <span className="mt-3 grid gap-2 border-t border-slate-200 pt-3">
      {planLimits.map(({key,icon:Icon,en,ar}) => <span key={key} className="flex items-center gap-2 text-sm text-slate-700">
        <Icon size={16} className="shrink-0 text-slate-500" aria-hidden="true"/>
        <span>{lang==='ar' ? ar : en}</span>
        <bdi className="ms-auto font-semibold tabular-nums text-slate-900">{plan[key]}</bdi>
      </span>)}
    </span>
    {(plan.tier||plan.cardFeatures?.length>0)&&<span className="mt-3 block"><PlanFeatures plan={plan} {...{plans,lang,availability}} limits={false}/></span>}
  </span>;
}

export default function PaidAccess({businessId, timezone="UTC", api, lang, compact=false, billing, refreshSlot}) {
  const c = translator(lang);
  const path = `/billing/businesses/${businessId}`;
  const ownBilling = useResource(api, billing ? null : path);
  const state = billing || ownBilling;
  const [page, setPage] = useState(1);
  const requestDate = useMemo(() => dateFormatter(lang,{timeZone:timezone,dateStyle:'medium'}),[lang,timezone]);
  const requests = useResource(api, path + '/approvals?page=' + page,{refreshKey:billing?.data,retainOnReload:true});
  const saving = useRef(false);
  const paidPlans = (state.data?.plans || []).filter(plan => plan.priceMinor > 0);
  const [selection, setSelection] = useState(null);
  const [cycles,setCycles] = useState({});
  const current = state.data?.active ? state.data.subscription?.plan : null;
  const cards = planCards(paidPlans,cycles,current?.id);
  const ar = lang==='ar';
  const trial = state.data?.status==='TRIAL';
  const cancelled = state.data?.status==='CANCELLED_PAID';
  const currentLabel = ar ? 'خطتك الحالية' : 'Current plan';
  const currentStatus = trial ? (ar?'التجربة نشطة':'Trial active')
    : cancelled ? (ar?'ملغى · الوصول متاح حتى نهاية الفترة':'Cancelled · access until period end')
    : (ar?'نشطة':'Active');
  const currentTone = cancelled ? cancelledTone : 'bg-emerald-50 text-emerald-800';
  const availability = state.data?.availability;
  const paymentOptionsId = useId();
  const [methodsExpanded, setMethodsExpanded] = useState(true);
  const [draftMethod, setDraftMethod] = useState(null);
  const selectedPlan = selection?.businessId===businessId && cards.find(({plan})=>
    plan.id===selection.id && plan.revision===selection.revision &&
    plan.upgrade?.paymentId===selection.paymentId && plan.upgrade?.amountMinor===selection.amountMinor)?.plan;
  function selectPlan(plan) {
    setFailure('');
    setSelection({businessId,id:plan.id,revision:plan.revision,paymentId:plan.upgrade?.paymentId,amountMinor:plan.upgrade?.amountMinor});
  }
  const [busy, setBusy] = useState(false);
  const [cancellation, setCancellation] = useState(null);
  const cancelTrigger = useRef(null);
  const [cancelError, setCancelError] = useState('');
  const [failure, setFailure] = useState('');
  const pending = requests.data?.pending;
  const upgrade = pending ? pending.upgrade : selectedPlan?.upgrade;
  const expiredUpgrade = useExpiredUpgrade(upgrade);
  const rows = requests.data?.items || [];
  const configured = requests.data?.paymentDetails;
  const preview = !pending && paidPlans.length > 0 && requests.data?.paymentPreview?.[lang];
  const details = preview || configured;
  const availableMethods = paymentMethods.filter(([key]) => details?.[key]);
  const defaultMethod = availableMethods.find(([key]) => configured?.[key])?.[0] || availableMethods[0]?.[0];
  const method = pending ? pending.paymentMethod : details?.[draftMethod] ? draftMethod : defaultMethod;
  const sampleOnly = preview && !configured?.[method];
  const instructions = pending?.instructions || details?.[method];
  const detailsRevision = configured?.revision;
  const hold = state.data?.accessStatus;
  function refresh() { if (!billing) requests.reload(); state.reload(); }
  async function saveRequest(plan, chosenMethod=method) {
    if (saving.current || busy || !configured?.[chosenMethod]) return;
    saving.current = true;
    setBusy(true);
    setFailure('');
    try {
      if (pending) {
        await api(path + '/approvals/' + pending.id + '/method', {method:'PATCH', body:{method:chosenMethod,detailsRevision,revision:pending.revision}});
      } else {
        await api(path + '/approvals', {method:'POST', body:{method:chosenMethod,detailsRevision,...(plan && {planId:plan.id,planRevision:plan.revision}),
          ...(plan?.upgrade && {expectedPaymentId:plan.upgrade.paymentId,expectedAmountMinor:plan.upgrade.amountMinor})}});
        setPage(1);
        setSelection(null);
        setDraftMethod(null);
        setMethodsExpanded(true);
      }
      requests.reload();
    } catch (error) {
      setFailure(error.message);
      if(error.message==='REVISION_CONFLICT' && plan) {
        setSelection(null);
        refresh();
      } else requests.reload();
    } finally {
      saving.current = false;
      setBusy(false);
    }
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
  const paidThrough = state.data?.paidUntil && displayDate(state.data.paidUntil, lang, {timeZone:'UTC'});
  const cancellingPlan = cancellation?.kind==='request'?pending?.plan:state.data?.subscription?.plan;
  const cancelLabel = c(cancellation?.kind==='request'?'cancelRequest':'cancelManual');
  const cancelClass = `${buttonClass} !bg-white !border-red-200 !text-red-700 hover:!bg-red-50`;
  const refreshButton = <button className={buttonClass} disabled={busy} onClick={refresh}><RefreshCw size={16} aria-hidden="true"/>{c('refreshStatus')}</button>;
  return <section className={`space-y-5 sm:space-y-7 ${compact ? 'py-6' : ''}`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900"><Layers size={22} className="text-orange-600" aria-hidden="true"/>{billingCopy[lang].plans}</h3>
      {refreshSlot ? createPortal(refreshButton, refreshSlot) : refreshButton}
    </div>
    <Feedback error={failure || state.error || requests.error} c={c} retry={refresh}/>
    {(!state.data || !requests.data) && !state.error && !requests.error && <LoadingState>{c('loading')}</LoadingState>}
    {state.data && requests.data && <>
      {hold?.suspendedAt && <p className="font-semibold">{c(hold.subscriptionBlocked?'blocked':'paused')}</p>}
      {current && (pending || hold?.subscriptionBlocked || !cards.some(({plan})=>plan.id===current.id)) &&
        <div className={`flex flex-wrap items-center gap-2 rounded-xl px-4 py-3 text-sm ${currentTone}`}>
          <span>{currentLabel}</span>
          <strong>{planName(current,lang)}</strong>
          {!trial && current.interval && <span>· {billingCopy[lang][current.interval]}</span>}
          <span className="inline-flex items-center gap-1 font-semibold">{!cancelled && <Check size={16} aria-hidden="true"/>}{currentStatus}</span>
          {trial && state.data.subscription.trialEndsAt && <span>· {ar?'تنتهي في':'Ends'} <bdi>{requestDate.format(new Date(state.data.subscription.trialEndsAt))}</bdi></span>}
        </div>}
      {pending && <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-4 text-sm font-semibold text-amber-900">
        <span>{lang==='ar'?'طلبك قيد المراجعة':'Your request is under review'}</span>
        {pending.plan && <span>· {planName(pending.plan,lang)} · {billingCopy[lang][pending.plan.interval]}</span>}
        {pending.plan && !upgrade && <bdi dir="ltr">{formatPlanPrice(pending.plan)}</bdi>}
      </div>}
      {!pending && state.data.manualTermId && <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl p-4 text-sm ${state.data.status === 'CANCELLED_PAID' ? cancelledTone : 'bg-slate-50'}`}>
        <p>{c(state.data.status)} · {paidThrough} (UTC)</p>
        {state.data.status==='ACTIVE' && <button className={cancelClass} disabled={busy} onClick={e=>openCancellation(e,{kind:'subscription',id:state.data.manualTermId})}>{c('cancelManual')}</button>}
      </div>}
      {!pending && !hold?.subscriptionBlocked && <div className="space-y-3">
        <fieldset disabled={busy} className="min-w-0 w-full">
          <legend className="mb-2 font-semibold text-slate-900">{lang==='ar'?'اختر خطة الاشتراك':'Choose a subscription plan'}</legend>
          {cards.length ? <div className={planGridClass}>
            {cards.map(({key,plan,offers})=>{
              const {icon:PlanIcon, color} = planThemes[plan.tier] || {icon:Layers, color:'bg-teal-100 text-teal-800'};
              const selected=selectedPlan?.id===plan.id;
              return <article key={key} className={`relative flex min-w-0 flex-col rounded-xl border p-4 ${selected?'border-emerald-600 bg-emerald-50':'border-slate-200 bg-white'} hover:border-emerald-600`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${color}`}>
                    <PlanIcon size={23} aria-hidden="true"/>
                  </span>
                  {offers.length>1 && <div className="relative z-10">
                  <BillingCycle name={planName(plan,lang)} lang={lang} plan={plan} intervals={['MONTH','YEAR']} onChange={value=>{
                    setCycles(prev=>({...prev,[key]:value}));
                    if(selected)selectPlan(offers.find(p=>p.interval===value));
                  }}/>
                  </div>}
                </div>
                <button type="button" aria-pressed={selected} onClick={()=>selectPlan(plan)}
                  className="flex flex-1 flex-col text-start after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-emerald-600">
                  {current?.id===plan.id && <span aria-current="true" className={`mt-3 inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${currentTone}`}>
                    {!cancelled && <Check size={15} aria-hidden="true"/>}{currentLabel} · {currentStatus}
                  </span>}
                  <PlanDetails plans={paidPlans} {...{plan,lang,availability}}/>
                </button>
              </article>;
            })}
          </div> : <p className="text-sm text-slate-600">{lang==='ar'?'لا توجد خطط مدفوعة منشورة حالياً. يمكنك إرسال طلب لمعرفة الخطط المتاحة.':'No paid plans are published yet. You can send a request to ask about available plans.'}</p>}
        </fieldset>
        {!paidPlans.length && <button type="button" className={primaryClass} disabled={busy || !method} onClick={()=>saveRequest(null)}>{lang==='ar'?'طلب تفاصيل الخطط':'Ask about plans'}</button>}
      </div>}
      {upgrade && <UpgradeSummary plan={pending?.plan || selectedPlan} {...{upgrade,lang}} pending={!!pending} expired={expiredUpgrade}/>}
      {!hold?.subscriptionBlocked && !availableMethods.length && !pending?.instructions &&
        <p role="status" className="text-sm text-slate-600">{c('PAYMENT_METHOD_UNAVAILABLE')}</p>}
      {!expiredUpgrade && (pending?.kind || selectedPlan) && !hold?.subscriptionBlocked && (availableMethods.length>0 || pending?.instructions) && <div className="space-y-3">
        {sampleOnly && <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-medium text-amber-900">
            {lang==='ar' ? 'بيانات تجريبية فقط. لا ترسل أي مبلغ. اختر PayPal لتأكيد الاشتراك.' : 'Sample details only. Do not send money. Select PayPal to confirm your subscription.'}
        </p>}
        <div id={paymentOptionsId} hidden={!pending && !methodsExpanded} className="space-y-3">
          {!sampleOnly && <p className="text-sm text-slate-600">{c('manualHint')}</p>}
          <fieldset disabled={busy} className="min-w-0 max-w-4xl">
            <legend className="sr-only">{c('paymentMethod')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {availableMethods.map(([key, Icon]) => (
                <label key={key} className="relative min-w-0">
                  <input type="radio" name="paymentMethod" value={key} checked={method===key}
                    onChange={()=>pending ? saveRequest(null,key) : setDraftMethod(key)} className="peer sr-only" />
                  <span className="flex h-full min-h-12 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm font-semibold text-slate-700 hover:border-slate-400 peer-checked:border-emerald-600 peer-checked:bg-emerald-50 peer-checked:text-emerald-800 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-600 peer-focus-visible:ring-offset-2 peer-disabled:cursor-wait">
                    <Icon size={18} aria-hidden="true" className="shrink-0" />
                    <span>{c(key)}</span>
                    <span aria-hidden="true" className={`ms-auto h-3.5 w-3.5 shrink-0 rounded-full border ${method===key?'border-[4px] border-emerald-700 bg-white':'border-slate-300'}`}/>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div aria-live="polite" className="max-w-4xl rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
            {instructions ? <>
              <p className="font-semibold text-slate-900">{c('paymentInstructions')} · {c(method)}</p>
              <p className="mt-2 select-text whitespace-pre-wrap [overflow-wrap:anywhere] text-slate-700"><bdi>{instructions}</bdi></p>
            </> : <p>{c('PAYMENT_METHOD_UNAVAILABLE')}</p>}
          </div>
        </div>
        {!pending && selectedPlan && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={primaryClass} disabled={busy || !!sampleOnly} onClick={()=>saveRequest(selectedPlan)}>
            <Check size={16} aria-hidden="true"/>{upgrade ? (lang==='ar'?'طلب الترقية':'Request upgrade') : (lang==='ar'?'تأكيد الاشتراك':'Confirm subscription')}
          </button>
          <button type="button" className={`${buttonClass} !bg-white !text-slate-700 hover:!bg-slate-50`}
            aria-controls={paymentOptionsId} aria-expanded={methodsExpanded} onClick={()=>setMethodsExpanded(open=>!open)}>
            {methodsExpanded
              ? (lang==='ar'?'إخفاء طرق الدفع':'Hide payment methods')
              : (lang==='ar'?'إظهار طرق الدفع':'Show payment methods')}
          </button>
        </div>}
      </div>}
      <section aria-labelledby="registration-requests-title" className="min-w-0 space-y-3 border-t border-slate-200 pt-5 sm:pt-7">
        <h3 id="registration-requests-title" className="text-lg font-bold text-slate-900">{c('manualRequests')}</h3>
        {rows.length ? <Table compact tools={false} headers={lang==='ar'?['الخطة','نوع الطلب','تاريخ الطلب','طريقة الدفع','الحالة','الإجراء']:['Plan','Request type','Request date','Payment method','Status','Action']} c={label=>label}>
          {rows.map(row => <tr key={row.id}>
            <td className="font-semibold">{row.plan ? planName(row.plan,lang) : '—'}</td>
            <td>{row.upgrade ? (lang==='ar'?'طلب ترقية':'Upgrade request') : c(row.kind || 'SUBSCRIBE')}</td>
            <td className="whitespace-nowrap">{row.createdAt ? <time dateTime={row.createdAt}>{requestDate.format(new Date(row.createdAt))}</time> : '—'}</td>
            <td>{row.paymentMethod ? c(row.paymentMethod) : '—'}</td>
            <td>
              <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${requestTones[row.status] || 'bg-slate-100 text-slate-700'}`}>{c(row.status)}</span>
              {!expiredUpgrade && row.instructions && row.status==='PENDING' && <p className="mt-2 whitespace-pre-wrap break-words text-sm"><strong>{c('paymentInstructions')}</strong><br/><bdi>{row.instructions}</bdi></p>}
              {row.reason && <p dir="auto" className="mt-1 break-words text-sm">{row.reason}</p>}
            </td>
            <td>{row.status==='PENDING'
              ? <button type="button" className={cancelClass} disabled={busy} onClick={e=>openCancellation(e,{kind:'request',id:row.id,revision:row.revision})}>{c('cancelRequest')}</button>
              : '—'}</td>
          </tr>)}
        </Table> : <p className="text-sm text-slate-500">{lang==='ar'?'لا توجد طلبات اشتراك لعرضها.':'No subscription requests to display.'}</p>}
        {requests.data.total > requests.data.pageSize && <Pager data={requests.data} setPage={setPage} c={c}/>}
      </section>
    </>}
    {cancellation && <Modal title={cancelLabel} description={cancellation.kind==='request'?c('withdrawHint'):lang==='ar'?`سيبقى اشتراكك متاحاً حتى نهاية الفترة المدفوعة في ${paidThrough} (UTC).`:`Your subscription will remain available through the paid period ending ${paidThrough} (UTC).`} {...{c,lang,busy}} close={()=>setCancellation(null)} returnFocus={cancelTrigger.current}>
      {cancellingPlan && <article className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-start"><PlanDetails plans={paidPlans} plan={cancellingPlan} lang={lang}/></article>}
      <Feedback error={cancelError} c={c}/>
      <div className="flex flex-wrap justify-end gap-2 rtl:justify-start">
        <button className={buttonClass} disabled={busy} onClick={()=>setCancellation(null)}>{c(cancellation.kind==='request'?'keepRequest':'keepPaid')}</button>
        <button className={cancelClass} disabled={busy} onClick={confirmCancellation}>{cancelLabel}</button>
      </div>
    </Modal>}
  </section>;
}
