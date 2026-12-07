import { useState } from 'react';
import { Layers, RefreshCw } from 'lucide-react';
import { LoadingState } from '../page-layout/PageResults';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, Select, buttonClass, primaryClass } from '../business-v2/UI';
import { translator } from '../support-v2/copy';

export default function PaidAccess({businessId, api, lang, compact=false, onRefresh}) {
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
  return <section className={compact ? 'space-y-4 py-6' : 'space-y-4'}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-lg font-bold text-slate-900"><Layers size={22} className="text-orange-600" aria-hidden="true"/>{c('manualRequests')}</h3>
      <button className={buttonClass} disabled={busy} onClick={refresh}><RefreshCw size={16} aria-hidden="true"/>{c('refreshStatus')}</button>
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
        <div className="flex flex-wrap items-end gap-3">
          <Select id="subscription-payment-method" label={c('paymentMethod')} value={method} disabled={busy} onChange={e=>setMethod(e.target.value)}>
            {['SHAM_CASH','BANK_TRANSFER','CASH','PAYPAL'].map(key=><option key={key} value={key}>{c(key)}</option>)}
          </Select>
          <button className={primaryClass} disabled={busy}>{c(busy?'saving':state.data.hasPaidHistory?'requestRenewal':'requestSubscription')}</button>
        </div>
      </form>}
    </>}
  </section>;
}
