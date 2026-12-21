import { dateFormatter } from '../../lib/displayDate';
import {X} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {primaryClass} from './UI';

function TrialStartedNotice({storageKey, ar, endsAt, timezone}) {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(storageKey) === endsAt; }
    catch { return false; }
  });
  if (dismissed) return null;

  function dismiss() {
    setDismissed(true);
    try { localStorage.setItem(storageKey, endsAt); }
    catch { /* The banner remains dismissed while this workspace is open. */ }
  }

  const endDate = dateFormatter(ar ? 'ar' : 'en', {
    dateStyle: 'long', timeZone: timezone,
  }).format(new Date(endsAt));

  return <aside className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-950 sm:p-5">
    <div role="status">
      <h2 className="font-semibold">{ar ? 'بدأت تجربتك المجانية' : 'Your free trial has started'}</h2>
      <p className="mt-2 text-sm">{ar ? `تنتهي التجربة في ${endDate}.` : `Your trial ends on ${endDate}.`}</p>
    </div>
    <button type="button" onClick={dismiss} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-emerald-800 hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">
      <X className="h-4 w-4" aria-hidden="true" />{ar ? 'إخفاء' : 'Hide'}
    </button>
  </aside>;
}

// Keep an open workspace aware of expiry and externally confirmed renewals.
// This is explanatory UI only; the server checks entitlement on every write.
export default function SubscriptionNotice({context, api, lang, section, onSection}) {
  const [access, setAccess] = useState(context.subscriptionAccess);
  const [now, setNow] = useState(Date.now());
  const billing = section === 'billing';
  const wasInBilling = useRef(false);
  useEffect(() => {
    setAccess(context.subscriptionAccess);
  }, [context.subscriptionAccess]);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const updated = await api(`/businesses/${context.business.id}`, {signal:controller.signal});
        if (!controller.signal.aborted) { setAccess(updated.subscriptionAccess); setNow(Date.now()); }
      } catch { /* Preserve the last known state; page requests expose connection errors. */ }
      finally { pending = false; }
    }
    if (billing || wasInBilling.current) refresh();
    wasInBilling.current = billing;
    const interval = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    return () => {controller.abort(); clearInterval(interval); window.removeEventListener('focus', refresh);};
  }, [api, context.business.id, billing]);
  useEffect(() => {
    if (!access?.active || !access.endsAt || new Date(access.endsAt).getTime() <= now) return;
    const remaining = new Date(access.endsAt).getTime() - Date.now();
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(remaining + 25, 2147483647)));
    return () => clearTimeout(timer);
  }, [access, now]);
  const ended = access?.status === 'EXPIRED' || (access?.active && access.endsAt && new Date(access.endsAt).getTime() <= now);
  const ar = lang === 'ar', owner = context.permissions['billing.manage'];
  if (!ended && access?.active && access.status === 'TRIAL' && context.role === 'OWNER') {
    const storageKey = `profitlens:trial-notice:${context.business.id}:${context.membershipId}`;
    return <TrialStartedNotice key={JSON.stringify([storageKey, access.endsAt])}
      {...{storageKey, ar}} endsAt={access.endsAt} timezone={context.business.timezone} />;
  }
  if (!ended && access?.status !== 'REVIEW') return null;
  return <aside data-testid="subscription-notice" aria-live="polite" className="rounded-xl border border-amber-200 bg-amber-50 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center gap-4">
    <div className="flex-1 min-w-0">
      <h2 className="font-semibold text-amber-950">{access.status === 'REVIEW' ? (ar ? 'الدفع قيد المراجعة' : 'Payment under review') : access.paid ? (ar ? 'انتهت فترة اشتراكك' : 'Your subscription period has ended') : (ar ? 'انتهت تجربتك المجانية' : 'Your free trial has ended')}</h2>
      <p className="mt-2 text-sm leading-relaxed text-amber-900">{ar ? 'يمكنك الاستمرار في الوصول إلى لوحة التحكم والاطلاع على بياناتك الحالية. تتطلب العمليات المدفوعة اشتراكاً نشطاً.' : 'You can still access your dashboard and view your existing data. Paid operations require an active subscription.'} {!owner && (ar ? 'تواصل مع مالك النشاط لتجديد الاشتراك.' : 'Contact your business owner to renew.')}</p>
    </div>
    {owner && section !== 'billing' && <button type="button" className={`${primaryClass} shrink-0`} onClick={() => onSection('billing')}>{ar ? 'إدارة الاشتراك' : 'Manage subscription'}</button>}
  </aside>;
}
