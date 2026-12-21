import { displayDate, displayTimestamp } from '../../lib/displayDate';
import { useEffect, useState } from 'react';
import { formatPlanPrice } from './PlanCatalogue';
import { planName } from './copy';

export function useExpiredUpgrade(upgrade) {
  const deadline = Date.parse(upgrade?.validUntil || upgrade?.endsAt);
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer;
    function schedule() {
      const remaining = deadline - Date.now();
      if (remaining <= 0) refresh(value=>value+1);
      else timer = setTimeout(schedule, Math.min(remaining, 2147483647));
    }
    schedule();
    return () => clearTimeout(timer);
  },[deadline]);
  return !!upgrade && deadline <= Date.now();
}

export default function UpgradeSummary({ plan, upgrade, lang, expired, pending=false }) {
  const periods = upgrade.periods ?? 1;
  const ar = lang === 'ar';
  const money = amount => formatPlanPrice({currency:plan.currency, priceMinor:amount});
  const date = displayDate(upgrade.endsAt, lang,{dateStyle:'medium',timeZone:'UTC'});
  const validUntil = upgrade.validUntil && displayTimestamp(upgrade.validUntil, lang,{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'});
  if (expired && pending) return <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
    {ar ? 'انتهت صلاحية عرض الترقية. لا تدفع هذا المبلغ. إذا دفعت بالفعل، تواصل مع الدعم. وإلا فألغِ الطلب وقدّم طلبًا جديدًا.' :
      'This upgrade quote has expired. Do not pay this amount. If you already paid, contact support. Otherwise, cancel the request and submit a new one.'}
  </p>;
  if (expired) return <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
    {ar ? 'انتهت صلاحية عرض الترقية. لا تدفع هذا المبلغ. أعد تحميل الصفحة وراجع السعر الجديد.' :
      'This upgrade quote has expired. Do not pay this amount. Refresh and review the new price.'}
  </p>;
  return <section aria-live="polite" className="max-w-lg space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-slate-800">
    <h4 className="font-semibold">{ar?'الترقية إلى':'Upgrade to'} {planName(plan,lang)}</h4>
    {periods>1 && <p>{ar?'عدد الفترات المدفوعة مسبقًا':'Prepaid periods'} · <bdi dir="ltr">{periods} × {money(plan.priceMinor)}</bdi></p>}
    <dl className="space-y-2">
      <div className="flex flex-wrap justify-between gap-2">
        <dt>{ar?'سعر الخطة الجديدة':'New plan price'}</dt><dd><bdi dir="ltr">{money(plan.priceMinor*periods)}</bdi></dd>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <dt>{ar?'خصم قيمة الخطة الحالية':'Current plan credit'}</dt><dd><bdi dir="ltr">−{money(upgrade.creditMinor)}</bdi></dd>
      </div>
      <div className="flex flex-wrap justify-between gap-2 border-t border-emerald-200 pt-2 text-base font-bold text-emerald-900">
        <dt>{ar?'المبلغ المطلوب الآن':'Amount due now'}</dt><dd><bdi dir="ltr">{money(upgrade.amountMinor)}</bdi></dd>
      </div>
    </dl>
    {validUntil && <p>{ar?'السعر صالح حتى':'Quote valid until'} {validUntil} (UTC)</p>}
    <p className="text-sm text-slate-600">{ar
      ? `تبدأ الترقية بعد تأكيد الدفع. يبقى تاريخ انتهاء الاشتراك ${date} (UTC). يُحتسب التجديد القادم بالسعر الكامل.`
      : `The upgrade starts after payment confirmation. Your paid period still ends on ${date} (UTC). The next renewal is at full price.`}</p>
  </section>;
}
