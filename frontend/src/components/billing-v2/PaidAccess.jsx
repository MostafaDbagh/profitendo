import { createPortal } from 'react-dom';
import { useState } from 'react';
import { Banknote, Globe, Landmark, Layers, RefreshCw, Wallet } from 'lucide-react';
import { LoadingState } from '../page-layout/PageResults';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, buttonClass, primaryClass } from '../business-v2/UI';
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
  const [busy, setBusy] = useState(false);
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
      await api(path + '/approvals', {method:'POST', body:{method}});
      refresh();
    } catch (error) { setFailure(error.message); }
    finally { setBusy(false); }
  }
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
        <p className="font-semibold">{c(visible.kind || 'SUBSCRIBE')} · {c(visible.status)}{visible.paymentMethod && <> · {c(visible.paymentMethod)}</>}</p>
        {visible.instructions && pending && <div><b>{c('paymentInstructions')}</b><p dir="auto" className="whitespace-pre-wrap break-words">{visible.instructions}</p></div>}
        {visible.reason && <p dir="auto">{visible.reason}</p>}
      </div>}
      {!pending && !hold?.subscriptionBlocked && <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-slate-600">{c('manualHint')}</p>
        <div className="grid max-w-4xl grid-cols-[auto_minmax(0,1fr)] items-end gap-3">
          <button className={`${primaryClass} self-end`} disabled={busy}>{c(busy?'saving':state.data.hasPaidHistory?'requestRenewal':'requestSubscription')}</button>
          <fieldset disabled={busy} className="min-w-0">
            <legend className="mb-2 text-sm font-semibold text-slate-800">{c('paymentMethod')}</legend>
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
  </section>;
}
