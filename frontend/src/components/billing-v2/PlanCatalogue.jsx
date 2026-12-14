import {Check} from 'lucide-react';
import {currencyFormatter} from '../../lib/currencyFormat';

const copy = {
  ar:{
    STARTER:['لصاحب محل أو مشروع صغير يريد تنظيم أعماله.', ['المبيعات والمشتريات','إدارة المنتجات والمخزون','المصروفات والعملاء والموردون','التقارير الأساسية']],
    GROWTH:['للمحلات النامية والتجار الذين لديهم فريق عمل.', ['جميع مزايا خطة البداية','تحليل الأرباح وهوامش الربح','مقارنة أداء الفروع']],
    PRO:['للشركات متعددة الفروع.', ['جميع مزايا النظام','تحليلات مالية متقدمة بالذكاء الاصطناعي','توصيات ذكية للأرباح والمبيعات','تقارير مالية موحدة لجميع الفروع','تقارير يومية عبر البريد الإلكتروني','تحليل المنتجات الأعلى والأقل ربحًا','تحليل المصروفات والتكاليف','دعم فني بأولوية عبر فريق المنصة']],
    shops:n=>n===1?'فرع واحد':`حتى ${n} فروع`, seats:n=>n===2?'مستخدمان':`حتى ${n} مستخدمًا`,
    MONTH:'شهريًا', YEAR:'سنويًا', aiPending:'يتطلب الذكاء الاصطناعي تفعيل مزوّد الخدمة.',
    emailPending:'يتطلب الإرسال اليومي إعداد البريد الإلكتروني.',
  },
  en:{
    STARTER:['For a shop owner or small business organizing daily operations.', ['Sales and purchasing','Product and inventory management','Expenses, customers and suppliers','Basic reports']],
    GROWTH:['For growing shops and merchants with a team.', ['Everything in Starter','Profit and margin analysis','Branch performance comparison']],
    PRO:['For businesses with multiple branches.', ['All system features','Advanced AI financial analysis','AI recommendations for profits and sales','Consolidated financial reports across branches','Daily email reports','Highest- and lowest-profit product analysis','Expense and cost analysis','Priority technical support from the platform team']],
    shops:n=>n===1?'1 branch':`Up to ${n} branches`, seats:n=>`Up to ${n} users`,
    MONTH:'per month', YEAR:'per year', aiPending:'AI requires an enabled service provider.',
    emailPending:'Daily delivery requires email setup.',
  },
};

export function formatPlanPrice(plan) {
  return currencyFormatter('en-US',{style:'currency',currency:plan.currency}).format(plan.priceMinor/100);
}

export function PlanFeatures({plan,lang,dark=false,limits=true,availability}) {
  const labels=copy[lang], content=labels[plan.tier];
  if (!content) return null;
  const [audience,features]=content;
  const notes=plan.tier==='PRO' && availability
    ? [!availability.ai&&labels.aiPending,!availability.email&&labels.emailPending].filter(Boolean) : [];
  return <span className={`block space-y-3 text-sm ${dark?'text-slate-300':'text-slate-700'}`}>
    <span className="block">{audience}</span>
    <span className="grid gap-2" role="list">
      {[...features,...(limits?[labels.shops(plan.maxShops),labels.seats(plan.maxMembers)]:[])].map(feature=><span key={feature} role="listitem" className="flex items-start gap-2"><Check aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${dark?'text-emerald-400':'text-emerald-700'}`}/>{feature}</span>)}
    </span>
    {notes.map(note=><span key={note} className={`block text-xs ${dark?'text-slate-300':'text-slate-600'}`}>{note}</span>)}
  </span>;
}

export default function PlanCatalogue({plans,lang,dark=false,availability,heading:Heading='h3',action}) {
  return <div className="grid gap-4 md:grid-cols-3 items-stretch">
    {['STARTER','GROWTH','PRO'].map(tier=>{
      const offers=plans.filter(plan=>plan.tier===tier);
      const plan=offers.find(plan=>plan.interval==='MONTH')??offers[0];
      if(!plan)return null;
      const sharedLimits=offers.every(offer=>offer.maxShops===plan.maxShops&&offer.maxMembers===plan.maxMembers);
      return <article key={tier} data-testid={`subscription-tier-${tier.toLowerCase()}`} className={`flex min-w-0 flex-col gap-4 border ${dark?'rounded-3xl bg-slate-950/60 border-slate-800 p-6 text-slate-100':'rounded-xl bg-white border-slate-200 p-5 text-slate-900'}`}>
        <Heading className="text-xl font-bold">{lang==='ar'?plan.nameAr:plan.name}</Heading>
        <div className="space-y-1">
          {offers.map(offer=><div key={offer.interval}><p className="flex flex-wrap items-baseline gap-2">
            <bdi dir="ltr" className={`font-bold tabular-nums ${offer.interval==='MONTH'?'text-3xl':'text-lg'}`}>{formatPlanPrice(offer)}</bdi>
            <span className={`text-sm ${dark?'text-slate-300':'text-slate-600'}`}>{copy[lang][offer.interval]}</span>
          </p>{!sharedLimits&&<p className="text-sm">{copy[lang].shops(offer.maxShops)} · {copy[lang].seats(offer.maxMembers)}</p>}</div>)}
        </div>
        <PlanFeatures {...{plan,lang,dark,availability}} limits={sharedLimits}/>
        {action&&<div className="mt-auto pt-2">{action(plan)}</div>}
      </article>;
    })}
  </div>;
}
