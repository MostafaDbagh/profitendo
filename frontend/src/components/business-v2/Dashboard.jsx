import useBusinessDay from './useBusinessDay';
import ProfitBreakdown, {profitRows} from './ProfitBreakdown';
import CashVarianceNote from './CashVarianceNote';
import PlanCatalogue from '../billing-v2/PlanCatalogue';
import {PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {useState} from 'react';
import Disclosure from './Disclosure';
import {buttonClass,primaryClass} from './UI';
import { currencyFormatter } from '../../lib/currencyFormat';
import SetupProgressCard from './SetupProgressCard';
import DashboardActions from './DashboardActions';
import MySalesDay from './MySalesDay';
import {deferredScreen} from '../DeferredScreen';
import DateRangeFields from './DateRangeFields';
import {useResource} from './useBusinessApi';
import { ChartNoAxesCombined, Info, Percent, Receipt, ShoppingCart } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Feedback } from './UI';

const DashboardCharts = deferredScreen(() => import('./DashboardCharts'));

const metrics = [
  ['sales', 'Sales', 'المبيعات', ShoppingCart],
  ['expenses', 'Expenses', 'المصروفات', Receipt],
  ['estimatedProfit', 'Estimated profit', 'الربح التقديري', ChartNoAxesCombined],
  ['profitMargin', 'Profit margin', 'هامش الربح', Percent],
];

function profitMargin({estimatedProfit,netSales,netTax}) {
  if (estimatedProfit == null) return estimatedProfit;
  const revenue = Number(netSales) - Number(netTax);
  return revenue > 0 ? Number(estimatedProfit) / revenue : null;
}

function Summary({context, api, c, lang, pinLocked}) {
  const ar = lang === 'ar';
  const [period,setPeriod]=useState('today');
  const [customRange,setCustomRange]=useState(null);
  const timezone=context.business.reportingTimezone||context.business.timezone;
  const today=useBusinessDay(timezone);
  const range = period === 'custom' ? customRange : {from:period==='today'?today:today.slice(0,8)+'01',to:today};
  const valid = range.from && range.to && range.from <= range.to;
  const path = `/businesses/${context.business.id}/workflows/reports?view=summary&from=${range.from}&to=${range.to}`;
  const {data,error,reload} = useResource(api,valid ? path : null);
  function changeDate(field,value) {
    setCustomRange({...range,[field]:value});
    setPeriod('custom');
  }
  const format = data && currencyFormatter(lang,{style:'currency',currency:data.currency});
  const percent = currencyFormatter(lang,{style:'percent',maximumFractionDigits:2});
  // Classify the displayed amount at the currency's precision, including -0.0001 USD.
  const roundedZero=data?.estimatedProfit!=null && Math.abs(Number(data.estimatedProfit)) < 0.5 / (10 ** format.fractionDigits);
  const values = data && {...data,...(roundedZero&&{estimatedProfit:'0'})};
  if(values) values.profitMargin=profitMargin(values);

  function formatMetric(key) {
    const value = values[key];
    if (value === null) return c('profitUnavailable');
    if (key === 'profitMargin') return percent.format(value);
    if (key === 'estimatedProfit') {
      if (Number(value) < 0) return ar ? 'خسارة' : 'Loss';
      if (Number(value) === 0) return format.format(0);
    }
    return format.format(value);
  }

  return <section className="space-y-4" aria-label={ar ? 'ملخص نشاطك' : 'Your business at a glance'}>
    <h3 className="font-semibold text-slate-900">{ar ? 'كيف يسير عملك؟' : 'How is business going?'}</h3>
    <div className="flex gap-2" role="group" aria-label={ar?'الفترة':'Period'}>{['today','month'].map(value=><button key={value} type="button" aria-pressed={period===value} className={period===value?primaryClass:buttonClass} onClick={()=>setPeriod(value)}>{value==='today'?(ar?'اليوم':'Today'):(ar?'هذا الشهر':'This month')}</button>)}</div>
    <div className="grid max-w-xl grid-cols-2 gap-3"><DateRangeFields id="dashboard" {...range} c={c} onChange={changeDate} required /></div>
    <Feedback error={error} c={c} retry={reload} />
    {valid && !data && !error && <LoadingState>{c('loading')}</LoadingState>}
    {data?.mixedCurrencies && <p role="status" className="text-sm text-slate-700">{c('REPORT_MIXED_CURRENCY')}</p>}
    {data && !data.mixedCurrencies && <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
      {metrics.filter(([key])=>values[key]!==undefined&&(!pinLocked||key==='sales')).map(([key,en,arabic,Icon])=><div key={key} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 lg:px-3 xl:px-5">
        <dt className="flex items-center gap-2 text-sm font-medium text-slate-600">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700"><Icon className="h-4 w-4" aria-hidden="true" /></span>
          <span className="min-w-0">{ar ? arabic : en}</span>
          {key === 'estimatedProfit' && <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="ms-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-emerald-50 hover:text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-500"
                aria-label={ar ? 'كيف تُحسب الأرباح؟' : 'How is profit calculated?'}>
                <Info className="h-4 w-4" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent dir={ar ? 'rtl' : 'ltr'} sideOffset={8}
              className="w-80 max-w-[calc(100vw-2rem)] border-slate-200 bg-white text-start text-sm leading-relaxed text-slate-700">
              <div className="space-y-2">
                <p className="font-semibold text-slate-900">{ar ? 'كيف يُحسب الربح التقديري؟' : 'How is estimated profit calculated?'}</p>
                <p>{ar
                  ? 'نبدأ بالمبيعات بعد المرتجعات وقبل الضريبة، ثم نطرح تكلفة البضاعة المباعة والمصروفات.'
                  : 'Start with sales after returns, excluding tax. Subtract the cost of goods sold and recorded expenses.'}</p>
                <p>{ar
                  ? 'نأخذ أيضًا في الحسبان فروق الجرد، وتالف المخزون وفاقد التحويل، وفروق تكلفة مرتجعات الموردين.'
                  : 'The estimate also includes stock count adjustments, damage, transfer losses, and supplier return cost differences.'}</p>
                <p className="rounded-lg bg-emerald-50 p-2 text-emerald-900">{ar
                  ? 'مثال: مبيعات ١٠٠ − تكلفة ٦٠ − مصروفات ١٠ = ربح تقديري ٣٠.'
                  : 'Example: 100 in sales − 60 in costs − 10 in expenses = 30 estimated profit.'}</p>
                <p>{ar?'الربح التقديري ليس النقد الموجود في الصندوق. يعتمد على التكاليف والمصروفات التي سجّلتها.':'Estimated profit is not the cash in your drawer. It depends on the costs and expenses you recorded.'}</p>
                <p>{ar?'هامش الربح هو نسبة الربح التقديري إلى صافي المبيعات بعد المرتجعات واستبعاد الضريبة.':'Profit margin is estimated profit as a percentage of sales after returns, excluding tax.'}</p>
                {data.unvaluedTransferLosses > 0 && <p className="text-amber-800">{c('profitMissingLossCosts')}</p>}
              </div>
            </PopoverContent>
          </Popover>}
        </dt>
        <dd className="mt-3 break-words text-xl font-semibold tabular-nums text-slate-900">
          <bdi>{formatMetric(key)}</bdi>
          {key === 'expenses' && <CashVarianceNote amount={values.cashVarianceExpense} lang={lang} format={format.format} />}
        </dd>
      </div>)}
    </dl>}
    {data && !data.mixedCurrencies && !pinLocked && profitRows.every(key=>data[key]!==undefined) &&
      <ProfitBreakdown data={values} {...{lang,c}} format={format.format}/>}
    {!pinLocked&&data?.estimatedProfit!==undefined&&context.subscriptionAccess?.features?.pro===false&&
      <p className="text-sm text-slate-600">{c('profitDetailsPlan')}</p>}
    {data && !data.mixedCurrencies && !pinLocked && <Disclosure mountOnOpen title={ar?'تفاصيل أكثر ورسوم بيانية':'More details and charts'}><DashboardCharts data={values} lang={lang}/></Disclosure>}
  </section>;
}
export default function Dashboard({context,api,c,lang,onSection,visibleTabs,pinLocked}){
 return <PageLayout title={c('dashboard')} data-testid="business-dashboard"
  accessory={<bdi className="break-words rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-800">{context.business.name}</bdi>}>
  <SetupProgressCard {...{context,api,lang,onSection,visibleTabs}}/><DashboardActions permissions={context.permissions} {...{lang,onSection,visibleTabs}}/>{context.permissions['reports.view']?<><Summary key={String(pinLocked)} {...{context,api,c,lang,pinLocked}}/><MoneyNext {...{context,lang,onSection,visibleTabs}}/></>:context.permissions['sales.view']&&<MySalesDay {...{context,api,c,lang,onSection,visibleTabs}}/>}
 {context.role==='OWNER'&&context.permissions['billing.manage']&&<OwnerPlans {...{context,api,lang,onSection}}/>}</PageLayout>;
}

function MoneyNext({context,lang,onSection,visibleTabs}){
 const ar=lang==='ar',p=context.permissions;
 if(!visibleTabs.includes('reports')||!p['payments.view'])return null;
 const links=[
  ...(p['catalogue.cost']&&p['purchasing.view']?[['balances',ar?'ما عليك للموردين وما لهم أن يعيدوه لك':'What you owe suppliers and what they owe you']]:[]),
  ['refunds',ar?'مبالغ يجب إعادتها للعملاء':'Customer refunds to pay'],
 ];
 return links.length>0&&<section className="space-y-3"><h3 className="font-semibold">{ar?'مبالغ تحتاج إلى متابعة':'Money to follow up'}</h3><div className="flex flex-wrap gap-3">{links.map(([view,label])=><button type="button" key={view} className={buttonClass} onClick={()=>onSection('reports',view)}>{label}</button>)}</div></section>;
}

function OwnerPlans({context,api,lang,onSection}){
 const ar=lang==='ar';
 const {data,error,reload}=useResource(api,'/billing/public-plans');
 const current=context.subscriptionAccess?.plan;
 return <section className="space-y-3" aria-labelledby="owner-plans">
   <div className="flex flex-wrap items-center justify-between gap-2">
    <h3 id="owner-plans" className="font-semibold text-slate-900">{ar?'خطط الاشتراك':'Subscription plans'}</h3>
    <button type="button" className={buttonClass} onClick={()=>onSection('billing')}>{ar?'إدارة الاشتراك':'Manage subscription'}</button>
   </div>
   {current&&<p className="text-sm text-slate-600">{ar?'خطة نشاطك الحالية':'Your current plan'} <bdi className="ms-2 font-semibold text-slate-900">{ar?current.nameAr:current.name}</bdi></p>}
   {error&&<button type="button" className={buttonClass} onClick={reload}>{ar?'إعادة تحميل الخطط':'Reload plans'}</button>}
   {data?.plans?.length>0&&<Disclosure title={ar?'مقارنة الأسعار والمزايا':'Compare prices and features'}>
    <PlanCatalogue plans={data.plans} availability={data.availability} lang={lang} heading="h4"/>
   </Disclosure>}
 </section>;
}
