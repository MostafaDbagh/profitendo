import {useId, useState} from 'react';
import {Check, Lock} from 'lucide-react';
import {currencyFormatter} from '../../lib/currencyFormat';

const productMovement = { ar: 'حركة المادة', en: 'Product movement' };
const copy = {
  ar:{
    locked:'غير متاح في خطة البداية',
    STARTER:{audience:'لصاحب محل أو مشروع صغير يريد تنظيم أعماله.', features:['المبيعات والمشتريات','إدارة المنتجات والمخزون','المصروفات والعملاء والموردون','التقارير الأساسية']},
    GROWTH:{audience:'للمحلات النامية والتجار الذين لديهم فريق عمل.', summary:'جميع مزايا خطة البداية', features:['تحليل الأرباح وهوامش الربح','مقارنة أداء الفروع']},
    PRO:{audience:'للشركات متعددة الفروع.', summary:'جميع مزايا النظام', features:['تقارير مالية موحدة لجميع الفروع','تقارير يومية عبر البريد الإلكتروني','تحليل المنتجات الأعلى والأقل ربحًا','تحليل المصروفات والتكاليف','دعم فني بأولوية عبر فريق المنصة']},
    shops:n=>n===1?'فرع واحد':`حتى ${n} فروع`, seats:n=>n===2?'مستخدمان':`حتى ${n} مستخدمًا`,
    cycle:'دورة الفوترة', options:{MONTH:'شهري', YEAR:'سنوي'},
    MONTH:'شهريًا', YEAR:'سنويًا',
    emailPending:'يتطلب الإرسال اليومي إعداد البريد الإلكتروني.',
  },
  en:{
    locked:'Not included in Starter',
    STARTER:{audience:'For a shop owner or small business organizing daily operations.', features:['Sales and purchasing','Product and inventory management','Expenses, customers and suppliers','Basic reports']},
    GROWTH:{audience:'For growing shops and merchants with a team.', summary:'Everything in Starter', features:['Profit and margin analysis','Branch performance comparison']},
    PRO:{audience:'For businesses with multiple branches.', summary:'All system features', features:['Consolidated financial reports across branches','Daily email reports','Highest- and lowest-profit product analysis','Expense and cost analysis','Priority technical support from the platform team']},
    shops:n=>n===1?'1 branch':`Up to ${n} branches`, seats:n=>`Up to ${n} users`,
    cycle:'Billing cycle', options:{MONTH:'Monthly', YEAR:'Yearly'},
    MONTH:'per month', YEAR:'per year',
    emailPending:'Daily delivery requires email setup.',
  },
};

export function formatPlanPrice(plan) {
  return currencyFormatter('en-US',{style:'currency',currency:plan.currency}).format(plan.priceMinor/100);
}

export function cardRows(plan) {
  const tier=plan.includedFeatures
    ? (plan.includedFeatures.pro?'PRO':plan.includedFeatures.growth?'GROWTH':'STARTER')
    : plan.tier??'STARTER';
  const en=copy.en[tier], ar=copy.ar[tier];
  if (!en) return [];
  const rows=en.features.map((label,i)=>({en:label,ar:ar.features[i]}));
  if(tier==='GROWTH'||tier==='PRO')rows.push(productMovement);
  if (en.summary) rows.unshift({en:en.summary,ar:ar.summary,summary:true});
  return rows;
}

const tierRows=['STARTER','GROWTH','PRO'].flatMap(tier=>cardRows({tier}));

// Older cards may contain copies of the original feature list. Never present
// free text as an entitlement, or repeat a standard feature as a note.
export function cardNotes(plan) {
  return (plan.cardFeatures??[]).filter(note=>!tierRows.some(row=>
    ['en','ar'].every(lang=>row[lang].toLowerCase()===note[lang].trim().toLowerCase())
  ));
}

export function PlanFeatures({plan,plans=[],lang,dark=false,limits=true,availability}) {
  const labels=copy[lang], audience=labels[plan.tier]?.audience;
  const rows=cardRows(plan);
  const included=rows.map(row=>row[lang]);
  const locked=plan.tier==='STARTER'?[...new Set(['GROWTH','PRO']
    .filter(tier=>plans.some(offer=>offer.tier===tier))
    .flatMap(tier=>cardRows({tier}).filter(row=>!row.summary).map(row=>row[lang])))]:[];
  const custom=cardNotes(plan);
  const notes=plan.tier==='PRO' && availability && included.includes(labels.PRO.features[1])
    ? [!availability.email&&labels.emailPending].filter(Boolean) : [];
  return <span className={`block space-y-3 text-sm [overflow-wrap:anywhere] ${dark?'text-slate-300':'text-slate-700'}`}>
    {audience&&<span className="block">{audience}</span>}
    <span className="grid gap-2" role="list">
      {[...included,...(limits?[labels.shops(plan.maxShops),labels.seats(plan.maxMembers)]:[])].map(feature=><span key={feature} role="listitem" className="flex items-start gap-2"><Check aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${dark?'text-emerald-400':'text-emerald-700'}`}/>{feature}</span>)}
    </span>
    {locked.length>0&&<span role="list" aria-label={labels.locked} className={`grid gap-2 border-t pt-3 ${dark?'border-slate-800 text-slate-400':'border-slate-200 text-slate-600'}`}>
      {locked.map(feature=><span key={feature} role="listitem" className="flex items-start gap-2">
        <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0"/>
        <span><span className="sr-only">{labels.locked} — </span>{feature}</span>
      </span>)}
    </span>}
    {custom.length>0&&<span className="block space-y-1 text-sm">
      <span className="block font-semibold">{lang==='ar'?'ملاحظات الخطة':'Plan notes'}</span>
      {custom.map(note=><span className="block" key={note[lang]}>{note[lang]}</span>)}
    </span>}
    {notes.map(note=><span key={note} className={`block text-xs ${dark?'text-slate-300':'text-slate-600'}`}>{note}</span>)}
  </span>;
}

export function BillingCycle({name,lang,intervals,plan,onChange}) {
  const group=useId();
  const labels=copy[lang];
  if(intervals.length<2)return null;
  return <fieldset className="grid grid-cols-2 rounded-full bg-neutral-200 p-1 text-sm font-medium text-neutral-900">
        <legend className="sr-only">{name} · {labels.cycle}</legend>
        {intervals.map(value=><label key={value} className="cursor-pointer">
          <input className="peer sr-only" type="radio" name={group} value={value}
            checked={plan.interval===value} onChange={()=>onChange(value)}/>
          <span className="flex h-7 items-center justify-center rounded-full px-3 transition-colors hover:bg-white/40 peer-checked:bg-white peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-600">
            {labels.options[value]}
          </span>
        </label>)}
      </fieldset>;
}

function PlanCard({tier,plans,lang,dark,availability,heading:Heading,action}) {
  const [selected,setSelected]=useState('MONTH');
  const offers=plans.filter(plan=>plan.tier===tier);
  const plan=offers.find(offer=>offer.interval===selected)??offers[0];
  if(!plan)return null;

  const labels=copy[lang];
  const name=lang==='ar'?plan.nameAr:plan.name;
  const intervals=['MONTH','YEAR'].filter(value=>offers.some(offer=>offer.interval===value));
  return <article data-testid={`subscription-tier-${tier.toLowerCase()}`} className={`flex min-w-0 flex-col gap-4 border ${dark?'rounded-3xl bg-slate-950/60 border-slate-800 p-6 text-slate-100':'rounded-xl bg-white border-slate-200 p-5 text-slate-900'}`}>
    <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
      <Heading className="text-xl font-bold [overflow-wrap:anywhere]">{name}</Heading>
      <BillingCycle {...{name,lang,intervals,plan}} onChange={setSelected}/>
    </div>
    <p className="flex flex-wrap items-baseline gap-2">
      <bdi dir="ltr" className="text-3xl font-bold tabular-nums">{formatPlanPrice(plan)}</bdi>
      <span className={`text-sm ${dark?'text-slate-300':'text-slate-600'}`}>{labels[plan.interval]}</span>
    </p>
    <PlanFeatures {...{plan,plans,lang,dark,availability}}/>
    {action&&<div className="mt-auto pt-2">{action(plan)}</div>}
  </article>;
}

export default function PlanCatalogue({plans,lang,dark=false,availability,heading='h3',action}) {
  return <div className="grid gap-4 md:grid-cols-3 items-stretch">
    {['STARTER','GROWTH','PRO'].map(tier=>
      <PlanCard key={tier} {...{tier,plans,lang,dark,availability,heading,action}}/>
    )}
  </div>;
}
