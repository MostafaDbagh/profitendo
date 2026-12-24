import {deliveryPeriod} from './period.js';
import {effectivePermissions} from '../businesses/permissions.js';
import {randomUUID} from 'node:crypto';
import type {PrismaClient} from '../generated/prisma/client.js';
import {AuthService} from '../auth/service.js';
import type {AuthSettings} from '../auth/settings.js';
import {encrypt} from '../auth/crypto.js';
import {currencyDigits} from '../sales/money.js';
import {fixed,scaled} from '../operations/decimal.js';
import {billingState,planFeatures} from '../billing/entitlements.js';
import {activeReportPartners,partnerRecipients,reportRecipient} from './delivery-access.js';
import {summaryTotals} from './service.js';
const copy={
 en:{title:'Business report',SALES:'Sales',GROSS_PROFIT:'Gross profit',NET_PROFIT:'Estimated net profit',EXPENSES:'Expenses',RETURNS:'Returns',CASH:'Cash closing',saleCount:'Completed sales',sales:'Sales including tax',customerReturns:'Customer return credits',netSales:'Sales after returns (including tax)',netTax:'Net sales tax',grossProfit:'Gross profit excluding tax',estimatedProfit:'Estimated net profit',expenses:'Recorded expenses',cashVarianceExpense:'Cash over and short included in expenses',estimatedCost:'Net cost of goods sold',damageCost:'Damage cost',transferLossCost:'Transfer-loss cost',inventoryAdjustment:'Changes in stock value',purchaseDiscounts:'Supplier invoice discounts',supplierReturnAdjustment:'Supplier return valuation gain / loss',countAdjustmentValue:'Inventory count gain / loss',closeCount:'Closed days / locations',opening:'Total opening cash',expected:'Total expected cash',counted:'Total counted cash',variance:'Total cash variance',all:'All permitted locations',unavailable:'Unavailable',note:'Gross profit excludes sales tax and deducts the recorded net cost of goods sold. Estimated net profit also includes recorded expenses, damage, transfer losses, changes in stock value from purchases, cost changes and supplier returns and count adjustments. Unrecorded costs are not included.',missing:'Net profit is unavailable because some historical transfer losses have no recorded cost.',asOf:'Activity recorded by',timezone:'Business timezone',range:'Period',app:'The same report is available in the app under Dashboard & reports → Closing reports.'},
 ar:{title:'تقرير النشاط',SALES:'المبيعات',GROSS_PROFIT:'إجمالي الربح',NET_PROFIT:'صافي الربح التقديري',EXPENSES:'المصروفات',RETURNS:'المرتجعات',CASH:'الإغلاق النقدي',saleCount:'المبيعات المكتملة',sales:'المبيعات شاملة الضريبة',customerReturns:'قيمة مرتجعات العملاء',netSales:'المبيعات بعد المرتجعات شاملة الضريبة',netTax:'صافي ضريبة المبيعات',grossProfit:'إجمالي الربح دون الضريبة',estimatedProfit:'صافي الربح التقديري',expenses:'المصروفات المسجلة',cashVarianceExpense:'فروقات الصندوق ضمن المصروفات',estimatedCost:'صافي تكلفة البضاعة المباعة',damageCost:'تكلفة التلف',transferLossCost:'تكلفة فاقد التحويلات',inventoryAdjustment:'التغيّر في قيمة المخزون',purchaseDiscounts:'خصومات فواتير المشتريات',supplierReturnAdjustment:'فرق تقييم مرتجعات الموردين',countAdjustmentValue:'أرباح / خسائر الجرد',closeCount:'أيام / مواقع مغلقة',opening:'إجمالي النقد الافتتاحي',expected:'إجمالي النقد المتوقع',counted:'إجمالي النقد المعدود',variance:'إجمالي فرق النقد',all:'جميع المواقع المسموح بها',unavailable:'غير متاح',note:'إجمالي الربح يستبعد ضريبة المبيعات ويخصم صافي تكلفة البضاعة المسجلة. يشمل صافي الربح التقديري أيضاً المصروفات والتلف وفاقد التحويلات وفروق تقييم المشتريات والمخزون ومرتجعات الموردين وتسويات الجرد المسجلة. لا يشمل التكاليف غير المسجلة.',missing:'صافي الربح غير متاح لوجود فاقد تحويلات تاريخي دون تكلفة مسجلة.',asOf:'الحركات المسجلة حتى',timezone:'المنطقة الزمنية للنشاط',range:'الفترة',app:'التقرير نفسه متاح داخل التطبيق ضمن لوحة المتابعة والتقارير ← تقارير الإغلاق.'}
};
export async function prepareReportBatch(db:PrismaClient,settings:AuthSettings,limit=20){
 const auth=new AuthService(db,settings);let prepared=0,failed=0,cancelled=0;
 for(let i=0;i<limit;i++){
  // Claim with a lease. A crash before preparation commits leaves a retryable job.
  const claim=await db.$transaction(async tx=>{const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM report_deliveries WHERE snapshot='' AND cancelled_at IS NULL AND attempts<8 AND available_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`;if(!rows[0])return null;return tx.reportDelivery.update({where:{id:rows[0].id},data:{attempts:{increment:1},availableAt:new Date(Date.now()+5*60000)}});});
  if(!claim)break;
  try{const result=await auth.transaction(async tx=>{
   const row=await tx.reportDelivery.findUniqueOrThrow({where:{id:claim.id}});if(row.snapshot||row.cancelledAt)return false;
   const recipient=await reportRecipient(tx,row.businessId,row.userId,row.reportTypes,row.locationId),pref=await tx.reportPreference.findUnique({where:{businessId_userId:{businessId:row.businessId,userId:row.userId}}});
   const subscription=await billingState(tx,row.businessId);
   if(!recipient||row.automatic&&!pref?.enabled||!planFeatures(subscription.subscription?.plan.tier,subscription.active).pro){await tx.reportDelivery.update({where:{id:row.id},data:{cancelledAt:new Date()}});cancelled++;return false;}
   const b=recipient.business,lang=row.language==='ar'?'ar':'en',c=copy[lang];
   const period=row.timezone && row.cashTimezone && row.periodStart && row.periodEnd
    ? {timezone:row.timezone,cashTimezone:row.cashTimezone,periodStart:row.periodStart,periodEnd:row.periodEnd}
    : await deliveryPeriod(tx,b,row.reportTypes,row.fromDay,row.toDay,!!row.closeId);
   const {timezone,cashTimezone}=period;
   // Inclusive cutoff to include the immutable close itself; no later activity.
   const cutoff=new Date(row.createdAt.getTime()+1),range={gte:period.periodStart,lt:new Date(Math.min(period.periodEnd.getTime(),cutoff.getTime()))};
   const totals=await summaryTotals(tx,row.businessId,{...range,days:{from:row.fromDay,to:row.toDay}},row.locationId?{locationId:row.locationId}:{},currencyDigits(b.baseCurrency),undefined,cutoff);
   const metrics:Record<string,unknown>={...totals};
   const reportCurrencies=new Set<string>();
   if(row.reportTypes.some(type=>['SALES','RETURNS','GROSS_PROFIT','NET_PROFIT'].includes(type)))
    for(const currency of totals.salesCurrencies)reportCurrencies.add(currency);
   if(row.reportTypes.some(type=>['EXPENSES','NET_PROFIT'].includes(type)))
    for(const currency of totals.expenseCurrencies)reportCurrencies.add(currency);
   if(row.reportTypes.includes('NET_PROFIT')){
    for(const currency of totals.costCurrencies)reportCurrencies.add(currency);
    if(totals.hasTransferLosses)reportCurrencies.add(b.baseCurrency);
   }
   if(row.reportTypes.includes('CASH')){
    const closes=await tx.cashClose.findMany({where:{businessId:row.businessId,...(row.locationId?{locationId:row.locationId}:{}),day:{gte:row.fromDay,lte:row.toDay},createdAt:{lt:cutoff}},take:1001});if(closes.length>1000)throw new Error('REPORT_TOO_LARGE');metrics.closeCount=closes.length;
    for(const close of closes)reportCurrencies.add(close.currency);
    for(const key of ['opening','expected','counted','variance'] as const)metrics[key]=fixed(closes.reduce((sum,close)=>sum+scaled(close[key].toFixed(4)),0n));
   }
   const groups:Record<string,string[]>={SALES:['saleCount','sales','customerReturns','netSales','netTax'],GROSS_PROFIT:['grossProfit','estimatedCost'],NET_PROFIT:['estimatedProfit','damageCost','transferLossCost','supplierReturnAdjustment','inventoryAdjustment','purchaseDiscounts','countAdjustmentValue'],EXPENSES:totals.cashVarianceExpense==='0.0000'||reportCurrencies.size>1?['expenses']:['expenses','cashVarianceExpense'],RETURNS:['customerReturns'],CASH:['closeCount','opening','expected','counted','variance']};
   if(totals.purchaseDiscounts==='0.0000' || !effectivePermissions(recipient.role,recipient.permissionOverrides)['purchasing.view'])
     groups.NET_PROFIT=groups.NET_PROFIT!.filter(key=>key!=='purchaseDiscounts');
   const managed=subscription.subscription?.plan.tier==='PRO';
   const mixed=managed&&reportCurrencies.size>1;
   const currency=managed&&reportCurrencies.size===1?[...reportCurrencies][0]!:b.baseCurrency;
   const money=new Intl.NumberFormat(lang,{style:'currency',currency}),labels=c as Record<string,string>;
   const location=row.locationId?await tx.location.findFirstOrThrow({where:{id:row.locationId,businessId:row.businessId}}):null;
   const sections=row.reportTypes.map(type=>({type,title:type==='CASH' && cashTimezone!==timezone ? labels[type]+' ('+cashTimezone+')' : labels[type],metrics:groups[type]!.map(key=>({key,label:labels[key],value:['saleCount','closeCount'].includes(key)?String(metrics[key]):mixed||metrics[key]===null?c.unavailable:money.format(Number(metrics[key]))}))}));
   const profit=row.reportTypes.some(t=>['GROSS_PROFIT','NET_PROFIT'].includes(t));
   const snapshot={title:c.title,business:b.name,location:location?.name??c.all,from:row.fromDay,to:row.toDay,timezone,...(row.reportTypes.includes('CASH')?{cashTimezone}:{}),asOf:row.createdAt.toISOString(),language:lang,currency,sections,note:mixed?(lang==='ar'?'تتضمن الفترة أكثر من عملة، لذلك لم تُجمع المبالغ.':'The period contains multiple currencies, so amounts are unavailable.'):profit?(totals.unvaluedTransferLosses&&row.reportTypes.includes('NET_PROFIT')?`${c.note} ${c.missing}`:c.note):''};
   const showDay=(day:string)=>lang==='ar'?day.split('-').reverse().join('/'):day;
   const asOf=lang==='ar'
    ?new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:timezone}).format(row.createdAt)
      +'، '+new Intl.DateTimeFormat('ar',{timeStyle:'short',numberingSystem:'latn',timeZone:timezone}).format(row.createdAt)
    :new Intl.DateTimeFormat(lang,{dateStyle:'medium',timeStyle:'short',timeZone:timezone}).format(row.createdAt);
   const text=[`${c.title} — ${b.name}`,snapshot.location,`${c.range}: ${showDay(row.fromDay)} → ${showDay(row.toDay)}`,`${c.timezone}: ${timezone}`,`${c.asOf}: ${asOf}`,...sections.flatMap(s=>['',s.title,...s.metrics.map(m=>`${m.label}: ${m.value}`)]),'',snapshot.note,'',c.app,`${settings.appOrigin}/business-v2?tab=reports`].join('\n');
   const addresses=new Map<string,string|true|null>([[recipient.user.email.toLowerCase(),null]]);
   if(recipient.role==='OWNER'){
    for(const email of row.extraEmails){
     if(pref?.extraEmails.includes(email)&&!addresses.has(email))addresses.set(email,true);
    }
    const saved=partnerRecipients(pref?.partnerRecipients);
    const requested=partnerRecipients(row.partnerRecipients);
    const activeIds=new Set((await activeReportPartners(tx,row.businessId,requested.map(p=>p.partnerId))).map(p=>p.id));
    for(const partner of requested){
     if(activeIds.has(partner.partnerId)&&saved.some(p=>p.partnerId===partner.partnerId&&p.email===partner.email)&&!addresses.has(partner.email)){
      addresses.set(partner.email,partner.partnerId);
     }
    }
   }
   await tx.authMail.createMany({data:[...addresses].map(([email,recipientType])=>{
    const id=randomUUID();
    return {id,reportId:row.id,reportPartnerId:typeof recipientType==='string'?recipientType:null,reportAdditional:recipientType===true,payload:encrypt(settings.key,JSON.stringify({
     to:recipientType?email:recipient.user.email,subject:`${c.title} — ${b.name} — ${row.toDay}`,text,
    }),`mail:${id}`)};
   })});
   await tx.reportDelivery.update({where:{id:row.id},data:{snapshot:encrypt(settings.key,JSON.stringify(snapshot),`report:${row.id}`),failureCode:null}});return true;
  });if(result)prepared++;}
  catch{failed++;await db.reportDelivery.updateMany({where:{id:claim.id,snapshot:''},data:{failureCode:'REPORT_PREPARATION_FAILED',availableAt:new Date(Date.now()+Math.min(60,2**claim.attempts)*60000)}});}
 }
 return {prepared,failed,cancelled};
}
