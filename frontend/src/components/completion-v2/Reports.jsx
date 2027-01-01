import { displayTimestamp, displayDay } from '../../lib/displayDate';
import useBusinessDay from '../business-v2/useBusinessDay';
import ProfitBreakdown, {profitRows} from '../business-v2/ProfitBreakdown';
import CashVarianceNote from '../business-v2/CashVarianceNote';
import {PageActions, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import Disclosure from '../business-v2/Disclosure';
import { OwnerPinUnlock } from '../business-v2/OwnerPin';
import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { formatMoneyAmount } from '../../lib/currencyFormat';
import { NUMBER_LOCALES } from '../../lib/locale';
import { printReport } from '../../lib/printReport';
import CopyableCode from '../CopyableCode';
import { formatQuantity } from '@/lib/quantity';
import ClosingReports from './ClosingReports';
import PlanInsights from './PlanInsights';
import { unitLabel } from '../catalogue-v2/units';
import DateRangeFields from '../business-v2/DateRangeFields';
import { useResource } from '../business-v2/useBusinessApi';
import DocumentDetail from '../operations-v2/DocumentDetail';
import { Modal, Feedback, Select, Table, Pager, primaryClass, panelClass } from '../business-v2/UI';
import { LocationChoice, downloadCsv } from './Shared';

const presets = ['today', 'week', 'recent', 'month', 'previousMonth', 'year', 'custom'];
const quantities = ['quantity', 'onHand', 'reserved', 'available', 'minimumStock', 'minimum', 'received', 'returned', 'lost', 'inTransit'];
const totals = ['saleCount','saleSubtotal','salesDiscounts','negotiatedDiscounts','salesTax','sales','customerReturns','netSales','netTax','netSalesExTax','purchases','estimatedCost','grossProfit','expenses','damageCost','transferLossCost','supplierReturnAdjustment','inventoryAdjustment','purchaseDiscounts','countAdjustmentValue','stockProfitImpact','estimatedProfit','zeroStockProducts'];
const countMetrics = ['saleCount','zeroStockProducts'];
const amounts = new Set(['estimatedValue','subtotal','discount','tax','total','credit','amount','paid','refundReceived','outstanding','refundDue','opening','inflow','outflow','expected','counted','variance']);

function presetRange(today, preset) {
  const [year, month, day] = today.split('-').map(Number);
  const date = (m, d) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
  if (preset === 'previousMonth') return { from: date(month - 2, 1), to: date(month - 1, 0) };
  const from = {
    today, week: date(month - 1, day - 6), recent: date(month - 1, day - 29),
    month: date(month - 1, 1), year: date(0, 1),
  }[preset];
  return { from, to: today };
}

function reportValue({ name, value, lang, timezone, invoiceTimezone, c, money, currency }) {
  if (value == null) return '—';
  if (name === 'date' && value) {
    const timestamp = displayTimestamp(value, lang, { timeZone: invoiceTimezone || timezone });
    return invoiceTimezone && invoiceTimezone !== timezone ? `${timestamp} (${invoiceTimezone})` : timestamp;
  }
  if (name === 'unit') return unitLabel(value, c);
  if (name === 'kind' || name === 'method') return c(value);
  if (amounts.has(name)) return money(value, currency);
  return quantities.includes(name) ? formatQuantity(value) : value;
}

export default function Reports({ context, api, c, lang, pinLocked, onPinStatus, initialAction, onSection, visibleTabs=[] }) {
  const { numberFormat } = context.business;
  const money = (value, currency) => formatMoneyAmount(value, currency, NUMBER_LOCALES[numberFormat]);
  const permissions = context.permissions;
  const purchase = permissions['catalogue.cost'] && permissions['purchasing.view'];
  const payments = permissions['payments.view'];
  const features = context.subscriptionAccess?.features;
  const advanced = features?.growth && payments && permissions['catalogue.cost'];
  const primary = [
    'sales', ...(purchase ? ['purchases'] : []), 'stock', 'returns',
    ...(payments ? ['expenses'] : []),
    ...(payments && permissions['catalogue.cost'] && features?.growth!==false ? ['profit'] : []),
    ...(payments && permissions['cash.close'] ? ['cash'] : []),
  ];
  const more = ['summary', ...(payments ? ['payments', 'refunds'] : []), ...(purchase && payments ? ['balances'] : [])];
  const [receipt,setReceipt]=useState(null);
  useEffect(()=>{if(pinLocked)setReceipt(null);},[pinLocked]);
  const [selectedView, setView] = useState(() => ['balances','refunds'].includes(initialAction) ? initialAction : 'sales');
  const view = primary.includes(selectedView) || more.includes(selectedView) ? selectedView : 'sales';
  const timezone=view==='cash'?context.business.timezone:context.business.reportingTimezone||context.business.timezone;
  const today=useBusinessDay(timezone);
  const [preset, setPreset] = useState('recent');
  const [range, setRange] = useState(() => presetRange(today, 'recent'));
  const [draft, setDraft] = useState(range);
  const [location, setLocation] = useState(null), [page, setPage] = useState(1), [low, setLow] = useState(false);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(()=>{
    if(preset==='custom')return;
    const next=presetRange(today,preset);
    setRange(next);setDraft(next);setPage(1);
  },[today,preset]);
  const path = `/businesses/${context.business.id}/workflows/reports?view=${view}&from=${range.from}&to=${range.to}&page=${page}&lowStock=${view === 'stock' && low}${location ? `&locationId=${location.id}` : ''}`;
  const moneyView=['balances','refunds'].includes(view);
  const snapshotView=moneyView||view==='stock';
  const reportTitle=c(`report_${view}`);
  const period=snapshotView?c(view==='stock'?'reportCurrentStock':'reportCurrentBalances'):`${displayDay(range.from, lang)} – ${displayDay(range.to, lang)}`;
  const restricted = pinLocked && ['profit','payments','expenses','cash','balances','refunds'].includes(view);
  const {data, error: loadError, reload} = useResource(api, restricted ? null : path, {refreshKey:pinLocked});
  const safeData = pinLocked && view === 'summary' && data
    ? Object.fromEntries(Object.entries(data).filter(([key])=>!['expenses','cashVarianceExpense','grossProfit','estimatedProfit','stockProfitImpact','estimatedCost','damageCost','transferLossCost','supplierReturnAdjustment','inventoryAdjustment','purchaseDiscounts','countAdjustmentValue'].includes(key)))
    : data;
  const isTotals = view === 'summary' || view === 'profit';
  const showProfit=isTotals&&!restricted&&!pinLocked&&profitRows.every(key=>safeData?.[key]!==undefined);
  const mixedCurrencies=data?.mixedCurrencies||loadError==='REPORT_MIXED_CURRENCY';
  const enabled=Boolean(data&&!mixedCurrencies&&!restricted);
  const column = key => moneyView && key==='outstanding' ? c(view==='balances'?'reportSupplierOutstanding':'reportCustomerOutstanding')
    : moneyView && key==='refundDue' ? c('reportSupplierRefundDue') : c(`column_${key}`,key);
  const detailedHeaders=data?.headers?.filter(key=>key!=='currency')??[];
  const mainHeaders=moneyView?detailedHeaders.filter(key=>['reference','supplier','location','outstanding','refundDue'].includes(key)):detailedHeaders;
  const metricValue=(key,value,currency)=>countMetrics.includes(key)?value:value==null?c('profitUnavailable'):money(value,currency);
  const profitNote=report=>c(report.unvaluedTransferLosses?'profitMissingLossCosts':'profitEstimateHint');

  function renderCell(name,row) {
    if (view==='balances' && name==='reference' && row.documentId && purchase && !pinLocked)
      return <button type="button" aria-haspopup="dialog"
        className="rounded font-semibold text-emerald-800 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-500"
        onClick={event=>setReceipt({id:row.documentId,reference:row.reference,trigger:event.currentTarget})}>
        <bdi dir="ltr">{row.reference}</bdi>
      </button>;
    if (view==='balances' && name==='supplier' && !row.supplier && (Number(row.outstanding)>0 || Number(row.refundDue)>0))
      return <span className="text-amber-800">{lang==='ar'?'رصيد بلا مورد · اربط المورد في المشتريات':'Unassigned balance · Link a supplier in Purchases'}</span>;
    if (name==='sku') return <CopyableCode>{row[name]}</CopyableCode>;
    if (name==='barcodes') return row[name] ? row[name].split(' | ').map(code =>
      <span className="block" key={code}><CopyableCode kind="barcode">{code}</CopyableCode></span>) : '—';
    return <bdi dir={amounts.has(name)?'ltr':undefined}>{reportValue({name,value:row[name],lang,timezone:data.timeBasis||timezone,invoiceTimezone:row.invoiceTimezone,c,money,currency:row.currency??data.currency})}</bdi>;
  }

  function changeView(next) {
    setView(next); setPage(1); setError('');
  }
  function applyRange(next) {
    setRange(next); setPage(1); setError('');
  }
  function changePreset(next) {
    setPreset(next);
    if(next==='custom')setDraft(range);
  }
  function changeDate(field, value) {
    setPreset('custom');
    setDraft(current => ({...current, [field]:value}));
  }
  async function exportRows(format) {
    if (!enabled || busy) return;
    setBusy(true); setError('');
    try {
      const report = await api(`${path}&export=true${format==='pdf'?'&format=rows':''}`);
      if (format==='csv') { downloadCsv(report); return; }
      const metrics = isTotals ? new Map(report.items.map(item=>[item.metric,item])) : null;
      const headers = isTotals ? [c('reportMetric'),c('column_amount')] : report.headers.filter(key=>key!=='currency');
      const rows = isTotals
        ? totals.flatMap(key=>key==='expenses' && Number(metrics.get('cashVarianceExpense')?.amount) ? [key,'cashVarianceExpense'] : [key]).filter(key=>metrics.has(key)).map(key=>[c(`metric_${key}`),metricValue(key,metrics.get(key).amount,report.currency)])
        : report.items.map(row=>headers.map(name=>reportValue({name,value:row[name],lang,timezone:report.timeBasis||timezone,invoiceTimezone:row.invoiceTimezone,c,money,currency:row.currency??report.currency})));
      printReport({lang,title:reportTitle,business:context.business.name,
        details:[`${c('reportPeriod')} ⁦${period}⁩`,location?.name??c('allLocations'),report.timeBasis].filter(Boolean),
        headers:isTotals?headers:headers.map(column),rows,empty:c('noReportRows'),
        note:metrics?.has('estimatedProfit')?profitNote(report):undefined});
    }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  const closeReceipt=()=>setReceipt(null);
  return <PageLayout>
    {receipt && view==='balances' && purchase && !pinLocked &&
      <Modal wide {...{c,lang}} title={<bdi>{receipt.reference}</bdi>} returnFocus={receipt.trigger} close={closeReceipt}>
        <DocumentDetail {...{api,c,lang,context}} id={receipt.id} close={closeReceipt} readOnly/>
      </Modal>}
    <header>
      <h2 className="sr-only">{c('reports')}</h2>
      <h3 className="sr-only">{reportTitle}</h3>
      <div className="flex w-fit max-w-full items-center overflow-x-auto rounded-lg bg-muted p-1 text-muted-foreground" role="group" aria-label={c('reportView')}>
        {primary.map(key => <button key={key} type="button" aria-pressed={view === key}
          className={`min-h-12 shrink-0 whitespace-nowrap rounded-md px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${view === key ? "bg-primary text-primary-foreground shadow-sm" : "hover:text-foreground"}`} onClick={() => changeView(key)}>{c(`report_${key}`)}</button>)}
      </div>
    </header>
    <div className={`${panelClass} flex flex-wrap items-end gap-4`}>
      <div className={`grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] ${snapshotView ? 'grow basis-[38rem]' : 'w-full'}`}>
        {!snapshotView && <Select id="report-period" label={c('reportPeriod')} value={preset}
          onChange={event => changePreset(event.target.value)}>
          {presets.map(key => <option key={key} value={key}>{c(`reportRange_${key}`)}</option>)}
        </Select>}
        <LocationChoice {...{context,api,c,lang}} value={location} onChange={value => { setLocation(value); setPage(1); setError(''); }} all asSelect />
        <Select id="additional-reports" label={c('reportMore')} value={more.includes(view) ? view : ''}
          onChange={event => { if (event.target.value) changeView(event.target.value); }}>
          <option value="">{c('reportChoose')}</option>
          {more.map(key => <option key={key} value={key}>{c(`report_${key}`)}</option>)}
        </Select>
        {view === 'stock' && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={low} onChange={event => {setLow(event.target.checked);setPage(1);setError('');}} />{c('lowStockOnly')}
        </label>}
      </div>
      {!snapshotView && <form className="grid min-w-0 max-w-2xl flex-1 basis-[22rem] grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={event => {
        event.preventDefault(); applyRange(draft);
      }}>
        <DateRangeFields id="report" {...draft} c={c} onChange={changeDate} required />
        <button className={`${primaryClass} col-span-full sm:col-auto`} disabled={!draft.from || !draft.to || draft.from > draft.to}>{c('applyFilters')}</button>
      </form>}
      <div className="flex min-w-0 flex-auto flex-wrap items-center justify-between gap-2 sm:ms-auto sm:flex-none sm:flex-col sm:items-end max-[370px]:[&_svg]:hidden">
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-slate-600">
          {!snapshotView && <bdi>{data?.timeBasis || timezone}</bdi>}
          <bdi dir={snapshotView ? undefined : 'ltr'} className="font-semibold tabular-nums">{period}</bdi>
        </p>
        <PageActions items={[
          {id:'pdf',icon:FileText,label:c('exportPdf'),disabled:!enabled||busy,onClick:()=>exportRows('pdf')},
          {id:'csv',icon:Download,label:c('exportCsv'),disabled:!enabled||busy,onClick:()=>exportRows('csv')},
        ]}/>
      </div>
    </div>
    <Feedback c={c} error={error || (mixedCurrencies?'':loadError)} retry={reload} />
    {mixedCurrencies && <p role="status" className={`${panelClass} text-sm text-slate-700`}>{c('REPORT_MIXED_CURRENCY')}</p>}
    {restricted && <OwnerPinUnlock {...{context,api,c,lang,onPinStatus}} />}
    {!restricted && !data && !loadError && <LoadingState>{c('loading')}</LoadingState>}
    {data && !restricted && (isTotals ? <>
      {safeData.estimatedProfit!==undefined&&features?.pro===false&&<p className="text-sm text-slate-600">{c('profitDetailsPlan')}</p>}
      {showProfit&&<ProfitBreakdown data={safeData} {...{lang,c}} format={value=>money(value,data.currency)}/>}
      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {totals.filter(key => safeData[key] !== undefined && !(showProfit&&profitRows.includes(key))).map(key => <div key={key} className={panelClass}>
          <dt className="text-sm text-slate-500">{c(`metric_${key}`)}</dt>
          <dd className="mt-2 break-words text-xl font-bold"><bdi>
            {metricValue(key,safeData[key],data.currency)}
          </bdi>
          {key === 'expenses' && <CashVarianceNote amount={safeData.cashVarianceExpense} lang={lang} format={value=>money(value,data.currency)} />}
          </dd>
        </div>)}
      </dl>
      {safeData.estimatedProfit !== undefined && <p className="text-sm text-slate-500">{profitNote(data)}</p>}
    </> : <div className={`${panelClass} min-w-0 space-y-4`}>
      {moneyView&&<div className="mb-4 space-y-2"><h3 className="text-lg font-semibold">{lang==='ar'?(view==='balances'?'مبالغ الموردين':'مبالغ يجب إعادتها للعملاء'):(view==='balances'?'Supplier money owed':'Customer refunds to pay')}</h3>{context.permissions['payments.manage']&&visibleTabs.includes('payments')&&(view!=='balances'||context.permissions['purchasing.manage'])&&<button type="button" className={primaryClass} onClick={()=>onSection('payments',view==='refunds'?'refund':'new')}>{view==='refunds'?(lang==='ar'?'تسجيل رد المبلغ':'Record refund'):c('recordPayment')}</button>}</div>}
      <Table compact toolbarLayout="report" exportVisible={false} c={column} headers={mainHeaders} empty={!data.items.length}>
        {data.items.map((row, index) => <tr key={index}>{mainHeaders.map(name => <td key={name} className="whitespace-nowrap p-4">
          {renderCell(name,row)}
        </td>)}</tr>)}
      </Table>
      {moneyView&&<Disclosure title={lang==='ar'?'تفاصيل الفواتير والدفعات':'Invoice and payment details'}><Table tools={false} c={column} headers={detailedHeaders} empty={!data.items.length}>{data.items.map((row,index)=><tr key={index}>{detailedHeaders.map(name=><td key={name} className="whitespace-nowrap p-4">{renderCell(name,row)}</td>)}</tr>)}</Table></Disclosure>}
      <Pager {...{data,setPage,c}} />
    </div>)}
    {!pinLocked && advanced && <PlanInsights key={`${range.from}:${range.to}`} {...{context,api,c,lang,range}}/>}
    {!pinLocked && features?.pro!==false && <ClosingReports {...{context,api,c,lang,range,location}} />}
  </PageLayout>;
}
