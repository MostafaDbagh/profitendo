import { displayDay } from '../../lib/displayDate';
import {LoadingState} from '../page-layout/PageResults';
import { currencyFormatter } from '../../lib/currencyFormat';
import {useResource} from './useBusinessApi';
import {Feedback,buttonClass,panelClass} from './UI';
import {scale,format} from '../completion-v2/Shared';
export default function MySalesDay({context,api,c,lang,onSection,visibleTabs}){
 const {data,error,reload}=useResource(api,`/businesses/${context.business.id}/sales/my-day`),ar=lang==='ar',t=(en,arabic)=>ar?arabic:en;
 const allowed=key=>!visibleTabs||visibleTabs.includes(key);
 if(!data)return <section className={panelClass}><Feedback {...{c,error}} retry={reload}/>{!error&&<LoadingState>{c('loading')}</LoadingState>}</section>;
 const money=value=>currencyFormatter(lang,{style:'currency',currency:data.currency}).format(value);
 const total=format(data.payments.reduce((sum,p)=>sum+scale(p.amount),0n)),cash=data.payments.find(p=>p.method==='CASH');
 const cards=[[t('Completed sales','المبيعات المكتملة'),data.payments.reduce((sum,p)=>sum+p.count,0)],[t('My sales total','إجمالي مبيعاتي'),money(total)],[t('Cash sales after change','المبيعات النقدية بعد الباقي'),money(cash?.amount??0)],[t('Open drafts','المسودات المفتوحة'),data.draftCount],...(data.pendingReturns===undefined?[]:[[t('Returns awaiting approval','مرتجعات تنتظر الموافقة'),data.pendingReturns],[t('Approved return credits today','قيمة المرتجعات المعتمدة اليوم'),money(data.approvedReturnCredit)]])];
 return <section className="space-y-4" data-testid="my-sales-day"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold">{t('My sales today','مبيعاتي اليوم')}</h3><p className="text-xs text-slate-500"><bdi>{displayDay(data.day, lang)} · {data.timezone}</bdi></p></div><button className={buttonClass} onClick={reload}>{t('Refresh','تحديث')}</button></div><p className="text-sm text-slate-500">{t('Payments you recorded at your assigned shops today. Return credits are shown separately; this is not a cash-drawer closing or a profit report.','الدفعات التي سجلتها اليوم في المتاجر المعيّنة لك. تظهر قيم المرتجعات منفصلة؛ هذا ليس إقفالاً للصندوق أو تقرير أرباح.')}</p><div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{cards.map(([label,value])=><dl key={label} className={panelClass}><dt className="text-sm text-slate-500">{label}</dt><dd className="mt-3 text-2xl font-semibold break-words"><bdi>{value}</bdi></dd></dl>)}</div><div className="flex flex-wrap gap-2">{data.draftCount>0&&allowed('sales')&&<button className={buttonClass} onClick={()=>onSection('sales')}>{t('Review sales and drafts','مراجعة المبيعات والمسودات')}</button>}{data.pendingReturns>0&&allowed('returns')&&<button className={buttonClass} onClick={()=>onSection('returns')}>{t('Review returns','مراجعة المرتجعات')}</button>}</div></section>;
}
