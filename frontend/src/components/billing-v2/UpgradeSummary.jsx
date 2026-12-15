import { formatPlanPrice } from './PlanCatalogue';
import { planName } from './copy';

export default function UpgradeSummary({ plan, upgrade, lang, expired }) {
  const ar = lang === 'ar';
  const money = amount => formatPlanPrice({currency:plan.currency, priceMinor:amount});
  const date = new Date(upgrade.endsAt).toLocaleDateString(lang,{dateStyle:'medium',timeZone:'UTC'});
  if (expired) return <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
    {ar ? 'انتهت صلاحية عرض الترقية. لا تدفع هذا المبلغ. أعد تحميل الصفحة وراجع السعر الجديد.' :
      'This upgrade quote has expired. Do not pay this amount. Refresh and review the new price.'}
  </p>;
  return <section aria-live="polite" className="max-w-lg space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-slate-800">
    <h4 className="font-semibold">{ar?'الترقية إلى':'Upgrade to'} {planName(plan,lang)}</h4>
    <dl className="space-y-2">
      <div className="flex flex-wrap justify-between gap-2">
        <dt>{ar?'سعر الخطة الجديدة':'New plan price'}</dt><dd><bdi dir="ltr">{money(plan.priceMinor)}</bdi></dd>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <dt>{ar?'خصم قيمة الخطة الحالية':'Current plan credit'}</dt><dd><bdi dir="ltr">−{money(upgrade.creditMinor)}</bdi></dd>
      </div>
      <div className="flex flex-wrap justify-between gap-2 border-t border-emerald-200 pt-2 text-base font-bold text-emerald-900">
        <dt>{ar?'المبلغ المطلوب الآن':'Amount due now'}</dt><dd><bdi dir="ltr">{money(upgrade.amountMinor)}</bdi></dd>
      </div>
    </dl>
    <p className="text-sm text-slate-600">{ar
      ? `تبدأ الترقية بعد تأكيد الدفع. يبقى تاريخ انتهاء الاشتراك ${date} (UTC). يُحتسب التجديد القادم بالسعر الكامل.`
      : `The upgrade starts after payment confirmation. Your paid period still ends on ${date} (UTC). The next renewal is at full price.`}</p>
  </section>;
}
