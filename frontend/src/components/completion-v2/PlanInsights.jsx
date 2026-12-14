import {useState} from 'react';
import {formatMoneyAmount} from '../../lib/currencyFormat';
import {NUMBER_LOCALES} from '../../lib/locale';
import {printReport} from '../../lib/printReport';
import Disclosure from '../business-v2/Disclosure';
import {buttonClass,Feedback,Table} from '../business-v2/UI';
import {useResource} from '../business-v2/useBusinessApi';
import {LoadingState} from '../page-layout/PageResults';

const copy={
  ar:{title:'الأرباح وأداء الفروع',load:'عرض التحليلات',branch:'الفرع',sales:'صافي المبيعات دون الضريبة',profit:'الربح التقديري',margin:'هامش الربح',expenses:'المصروفات',cost:'تكلفة البضاعة المباعة',damage:'التلف',transferLoss:'فاقد التحويلات',consolidated:'ملخص مالي موحّد',high:'الأعلى ربحًا',low:'الأقل ربحًا',product:'المنتج',grossProfit:'مجمل الربح',ranking:'ترتيب المنتجات حسب مجمل ربح المبيعات قبل المرتجعات.',ai:'إنشاء توصيات للأرباح والمبيعات',aiUnavailable:'يتطلب إنشاء التوصيات تفعيل مزوّد الذكاء الاصطناعي.',AI_UNAVAILABLE:'التوصيات الذكية غير متاحة حاليًا.',PLAN_FEATURE_REQUIRED:'هذه الميزة تتطلب ترقية الاشتراك.',days:'اختر فترة لا تتجاوز 31 يومًا حتى اليوم.',mixed:'تتضمن هذه الفترة عدة عملات.'},
  en:{title:'Profit and branch performance',load:'View analytics',branch:'Branch',sales:'Net sales excluding tax',profit:'Estimated profit',margin:'Profit margin',expenses:'Expenses',cost:'Cost of goods sold',damage:'Damage',transferLoss:'Transfer losses',consolidated:'Consolidated financial summary',high:'Highest profit',low:'Lowest profit',product:'Product',grossProfit:'Gross profit',ranking:'Products ranked by sales gross profit before returns.',ai:'Generate profit and sales recommendations',aiUnavailable:'Generating recommendations requires an enabled AI provider.',AI_UNAVAILABLE:'AI recommendations are currently unavailable.',PLAN_FEATURE_REQUIRED:'This feature requires a subscription upgrade.',days:'Choose up to 31 days ending today or earlier.',mixed:'This period contains multiple currencies.'},
};

export default function PlanInsights({context,api,c,lang,range}) {
  const text=copy[lang],label=key=>key==='REPORT_RANGE'?text.days:text[key]??c(key);
  const [loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[result,setResult]=useState('');
  const path=`/businesses/${context.business.id}/workflows/reports`;
  const days=(Date.parse(range.to)-Date.parse(range.from))/86400000+1;
  const {data,error,reload}=useResource(api,loaded&&days<=31?`${path}/plan-insights?from=${range.from}&to=${range.to}`:null);
  const money=(value,currency)=>value==null?'—':formatMoneyAmount(value,currency,NUMBER_LOCALES[context.business.numberFormat]);
  async function recommend(){
    setBusy(true);setFailure('');setResult('');
    try{setResult((await api(path+'/finance-ai',{method:'POST',body:{...range,lang}})).text);}
    catch(e){setFailure(e.message);}finally{setBusy(false);}
  }
  const metrics=['sales','grossProfit','profit','expenses','cost','damage','transferLoss'];
  return <Disclosure title={text.title}>
    {days>31?<p className="text-sm text-slate-600">{text.days}</p>:!loaded&&<button type="button" className={buttonClass} onClick={()=>setLoaded(true)}>{text.load}</button>}
    <Feedback c={label} error={error||failure} retry={error?reload:undefined}/>
    {loaded&&days<=31&&!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {data&&<>
      <Table tools={false} c={label} headers={['branch','sales','profit','margin']} empty={!data.branches.length}>
        {data.branches.map(row=><tr key={row.id}><td className="p-3">{row.name}</td>
          <td className="p-3"><bdi>{row.mixedCurrencies?text.mixed:money(row.sales,row.currency)}</bdi></td>
          <td className="p-3"><bdi>{money(row.profit,row.currency)}</bdi></td>
          <td className="p-3"><bdi>{row.margin==null?'—':`${row.margin}%`}</bdi></td></tr>)}
      </Table>
      {data.consolidated&&<div className="space-y-3">
        <h3 className="font-semibold">{text.consolidated}</h3>
        {data.consolidated.mixedCurrencies?<p className="text-sm">{text.mixed}</p>:<dl className="grid gap-3 sm:grid-cols-2">
          {metrics.map(metric=><div key={metric} className="rounded-lg bg-slate-50 p-3"><dt className="text-sm text-slate-600">{text[metric]}</dt><dd><bdi>{money(data.consolidated[metric],data.consolidated.currency)}</bdi></dd></div>)}
        </dl>}
        {!data.consolidated.mixedCurrencies&&<button type="button" className={buttonClass} onClick={()=>printReport({
          lang,title:text.consolidated,business:context.business.name,details:[`${range.from} – ${range.to}`],
          headers:[c('reportMetric'),c('column_amount')],rows:metrics.map(metric=>[text[metric],money(data.consolidated[metric],data.consolidated.currency)]),
        })}>{c('exportPdf')}</button>}
        <p className="text-sm text-slate-600">{text.ranking}</p>
        <div className="grid gap-4 lg:grid-cols-2">{['High','Low'].map(kind=>{
          const rows=data.products.filter(row=>row['rank'+kind]<=5).sort((a,b)=>a.currency.localeCompare(b.currency)||a['rank'+kind]-b['rank'+kind]);
          return <div key={kind} className="min-w-0 space-y-2"><h4 className="font-semibold">{text[kind.toLowerCase()]}</h4>
            <Table c={label} tools={false} headers={['product','grossProfit']} empty={!rows.length}>
            {rows.map(row=><tr key={row.id+row.currency}><td className="p-3">{row.name}</td><td className="p-3"><bdi>{money(row.grossProfit,row.currency)}</bdi></td></tr>)}</Table></div>;
        })}</div>
        {context.role==='OWNER'&&(data.aiAvailable
          ?<button type="button" className={buttonClass} disabled={busy||data.consolidated.mixedCurrencies} onClick={recommend}>{busy?c('loading'):text.ai}</button>
          :<p className="text-sm text-slate-600">{text.aiUnavailable}</p>)}
        {result&&<p role="status" className="whitespace-pre-wrap rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900">{result}</p>}
      </div>}
    </>}
  </Disclosure>;
}
