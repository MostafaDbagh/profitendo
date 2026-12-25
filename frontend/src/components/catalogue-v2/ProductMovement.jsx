import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown, History, RotateCcw } from 'lucide-react';
import { displayDay, displayTimestamp } from '../../lib/displayDate';
import { formatMoneyAmount, unitPriceFormatter } from '../../lib/currencyFormat';
import { formatQuantity } from '../../lib/quantity';
import { generatedSkuPrefix } from '../../lib/productSku';
import { useResource } from '../business-v2/useBusinessApi';
import { Feedback, LoadingState, Modal, Pager, Select, Table } from '../business-v2/UI';
import DateRangeFields from '../business-v2/DateRangeFields';
import { EmptyState } from '../page-layout/PageResults';
import { focusRing, rowButtonClass } from '../page-layout/tokens';
import { unitLabel } from './units';

const MovementSource = lazy(() => import('./MovementSource'));

const types = [
  'OPENING_BALANCE','PURCHASE','SALE','SALE_RETURN','PURCHASE_RETURN','SALE_CANCEL','PURCHASE_CANCEL',
  'ADJUSTMENT_IN','ADJUSTMENT_OUT','DAMAGE','TRANSFER_OUT','TRANSFER_IN','TRANSFER_RETURN',
  'TRANSFER_LOSS','COUNT','LOYALTY_GIFT','PRODUCT_DELETED',
];

function Quantity({value,unit,c,signed=false}) {
  const number = formatQuantity(value);
  return <span className="tabular-nums"><bdi dir="ltr">{signed && number!=='0' && !number.startsWith('-') ? '+' : ''}{number}</bdi>{' '}
    <span className="text-xs font-medium">{unitLabel(unit,c)}</span></span>;
}

export function NoMovementLocations({ar}) {
  return <p role="status" className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">
    {ar?'لا توجد مواقع متاحة لعرض حركة المادة ومطابقة المخزون.':'No locations are available to review product movements and reconcile stock.'}
  </p>;
}

function InvoiceSummary({label,metrics,returns,cancellations,unit,c,ar}) {
  if (!metrics) return null;
  const documents = metrics.reduce((sum,m)=>sum+m.documents,0);
  return <div className="min-w-0 rounded-xl border border-slate-200 p-3">
    <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm font-semibold">
      {label}
      <span className="text-xs font-medium text-slate-600">{ar?'عدد الفواتير':'Invoices'} · <bdi>{documents}</bdi></span>
    </div>
    <div className="mt-1 flex flex-wrap gap-x-3 text-xl font-bold">
      {(metrics.length ? metrics : [{unit,quantity:'0'}]).map(m=>
        <Quantity key={m.unit} c={c} value={m.quantity} unit={m.unit}/>)}
    </div>
    {[[ar?'مرتجع':'Returned',returns],[ar?'إلغاء':'Cancelled',cancellations]].map(([title,values])=>
      values?.length>0 && <div key={title} className="mt-1 flex flex-wrap gap-x-2 text-xs text-slate-600">
        {title}{values.map(m=><Quantity key={m.unit} c={c} value={m.quantity} unit={m.unit}/>)}
      </div>)}
  </div>;
}

function Summary({data,c,ar,stamp}) {
  const {product,firstStockAt,onHand,reserved,available} = data;
  const hasPriorUnit=[data.items,data.sales,data.purchases,data.customerReturns,data.supplierReturns,
    data.saleCancellations,data.purchaseCancellations].some(rows=>rows?.some(row=>row.unit!==product.unit));
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600">
      {[[ar?'تاريخ إضافة المادة':'Added to products',product.createdAt],
        [ar?'أول دخول للمخزون':'First stock entry',firstStockAt],
        ...(product.deletedAt?[[c('deletedAt'),product.deletedAt]]:[])].map(([title,date])=>
        <span key={title}>{title} · <bdi className="font-medium text-slate-900">{date?stamp(date):'—'}</bdi></span>)}
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <div className="col-span-2 min-w-0 rounded-xl border border-emerald-100 bg-emerald-50 p-3 text-emerald-900 sm:col-span-1">
        <div className="text-sm font-semibold">{ar?'الرصيد الحالي':'Current stock'}</div>
        <div className="mt-1 text-xl font-bold"><Quantity value={onHand} unit={product.unit} c={c}/></div>
        {formatQuantity(reserved)!=='0' && <div className="mt-1 text-xs">
          {c('available')} <bdi>{formatQuantity(available)}</bdi> · {c('reserved')} <bdi>{formatQuantity(reserved)}</bdi>
        </div>}
      </div>
      <InvoiceSummary label={ar?'الكمية المشتراة':'Purchased'} metrics={data.purchases} returns={data.supplierReturns}
        cancellations={data.purchaseCancellations} unit={product.unit} {...{c,ar}}/>
      <InvoiceSummary label={ar?'الكمية المباعة':'Sold'} metrics={data.sales} returns={data.customerReturns}
        cancellations={data.saleCancellations} unit={product.unit} {...{c,ar}}/>
    </div>
    {hasPriorUnit&&<p className="text-xs text-slate-600">
      {ar?'تظهر الحركات بوحداتها المسجّلة والأرصدة بالوحدة الحالية دون تحويل الكميات.':
        'Movements retain their recorded units. Balances use the current unit without converting quantities.'}
    </p>}
  </div>;
}

function Reconciliation({data,c,ar,to}) {
  const {reconciliation:check,product:{unit}}=data;
  const figures=[
    [ar?'الرصيد الافتتاحي':'Opening balance',data.opening_balance,''],
    [ar?'إجمالي الوارد':'Total in',data.total_in,'+'],
    [ar?'إجمالي الصادر':'Total out',data.total_out,'−'],
    [ar?'الرصيد الختامي':'Closing balance',data.closing_balance,'='],
  ];
  return <div className="overflow-hidden rounded-xl border border-slate-200">
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 bg-slate-50 px-3 py-2.5 sm:grid-cols-4">
      {figures.map(([label,value,sign])=><div key={label} className={`relative min-w-0 ${sign?'sm:ps-5':''}`}>
        <dt className="text-xs font-medium text-slate-600">
          {sign&&<span className="absolute start-0 top-1/2 hidden -translate-y-1/2 text-lg font-semibold text-slate-500 sm:block" aria-hidden="true">{sign}</span>}
          {label}
        </dt>
        <dd className="mt-0.5 font-bold"><Quantity {...{value,unit,c}}/></dd>
      </div>)}
    </dl>
    {check.matches ? <div role="status" className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-emerald-800">
      <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0"/>
      {to ? (ar?'الرصيد يطابق المخزون الحالي بعد احتساب الحركات اللاحقة':'Matches current inventory after accounting for later movements')
          : (ar?'الرصيد مطابق للمخزون الحالي':'Matches current inventory')}
    </div> : <div role="alert" className="space-y-1.5 bg-red-50 px-3 py-2 text-sm text-red-900">
      <strong className="flex items-center gap-2">
        <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0"/>
        {ar?'فرق في المخزون يتطلب المطابقة':'Stock discrepancy · Reconciliation required'}
      </strong>
      {check.mismatches.map(m=><div key={m.locationId} className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <bdi className="font-bold">{m.location}</bdi>
        <span>{ar?'رصيد الحركات':'Ledger'} <Quantity value={m.closing_balance} {...{unit,c}}/></span>
        <span>{to?(ar?'المخزون المحسوب لنهاية الفترة':'Reconstructed inventory'):(ar?'رصيد المخزون':'Inventory')} <Quantity value={m.inventory_at_end} {...{unit,c}}/></span>
        <strong>{ar?'الفرق':'Difference'} <Quantity value={m.difference} signed {...{unit,c}}/></strong>
      </div>)}
    </div>}
    {to&&<p className="px-3 pb-2 pt-1 text-xs text-slate-600">
      {ar?'المخزون المحسوب لنهاية الفترة من الرصيد الحالي':'Period-end inventory reconstructed from current stock'} <Quantity value={check.inventory_at_end} {...{unit,c}}/>
      {' · '}{ar?'صافي الحركات اللاحقة':'Net change since then'} <Quantity value={check.net_after_period} signed {...{unit,c}}/>
    </p>}
  </div>;
}

function OpeningRow({data,c,ar,from}) {
  return <tr className="bg-slate-50 text-sm max-md:flex max-md:items-center max-md:justify-between max-md:gap-2 max-md:p-3">
    <th scope="row" colSpan={3} className="text-start font-semibold md:px-4 md:py-3">
      {ar?'رصيد سابق':'Balance brought forward'}
      {from&&<span className="ms-2 inline-block text-xs font-medium text-slate-600">
        {ar?'قبل':'Before'} <bdi>{displayDay(from,ar?'ar':'en')}</bdi>
      </span>}
    </th>
    <td className="text-end font-bold md:px-4 md:py-3">
      <Quantity value={data.opening_balance} unit={data.product.unit} c={c}/>
    </td>
    <td className="max-md:hidden"/>
  </tr>;
}

function MovementRow({row,c,lang,stamp,pinLocked,allLocations,balanceUnit,open}) {
  const ar=lang==='ar';
  const trigger=useRef(null);
  const linked=Boolean(row.sourceId && !pinLocked);
  const original=Boolean(row.invoiceId && !pinLocked);
  const label=(ar?'فتح المستند':'Open document')+' · '+c(row.type)+' · '+(row.reference||row.document_date);
  function activate(event){
    if(event.target.closest('button, a, details') || window.getSelection()?.type==='Range')return;
    open(row, trigger.current);
  }
  const change=formatQuantity(row.change);
  const neutral=change==='0';
  const color=neutral?'text-slate-600':change.startsWith('-')?'text-red-700':'text-emerald-700';
  const amount=!pinLocked && row.amount!=null;
  const details=[
    [ar?'وقت التسجيل':'Posted at',stamp(row.createdAt)],
    allLocations && [c('locationBalance'),<Quantity value={row.balance} unit={balanceUnit} c={c}/>],
    row.pack && [c('packName'),formatQuantity(row.packs)+' × '+row.pack],
    amount && [ar?'سعر الوحدة':'Unit price',unitPriceFormatter(lang,row.currency).format(row.price)],
    row.confirmedBy && [c('approvedBy'),row.confirmedBy],
    row.notes && [c('notes'),row.notes==='Opening stock'?c('OPENING_BALANCE'):row.notes],
  ].filter(Boolean);
  return <tr onClick={linked?activate:undefined}
    className={`max-md:grid max-md:grid-cols-2 max-md:gap-x-2 max-md:gap-y-2 max-md:p-3 ${linked?'cursor-pointer hover:bg-emerald-50/60 focus-within:bg-emerald-50/60':''}`}>
    <td className="min-w-0 max-md:col-span-2 md:px-4 md:py-3">
      {linked ? <button type="button" aria-haspopup="dialog" aria-label={label} ref={trigger}
        className={`inline-flex items-center gap-1 rounded-sm text-start font-semibold text-emerald-700 hover:underline ${focusRing}`}
        onClick={event=>open(row,event.currentTarget)}>
        {c(row.type)}<ArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 rtl:-scale-x-100"/>
      </button> : <strong className="font-semibold">{c(row.type)}</strong>}
      <time dateTime={row.document_date} className="block text-xs text-slate-600"><bdi>{displayDay(row.document_date,lang)}</bdi></time>
      {neutral&&<span className="block text-xs text-slate-600">
        <Quantity value={row.quantity} unit={row.unit} c={c}/> · {row.type==='SALE_RETURN'?c('DAMAGED'):ar?'دون تغيير الرصيد':'No stock change'}
      </span>}
    </td>
    <td className="min-w-0 max-md:col-span-2 md:px-4 md:py-3">
      <bdi>{row.location}</bdi>
      {row.otherLocation && <span className="block text-xs text-slate-600">
        {['TRANSFER_OUT','TRANSFER_LOSS'].includes(row.type)?(ar?'إلى':'To'):(ar?'من':'From')} <bdi>{row.otherLocation}</bdi>
      </span>}
      {row.party&&<bdi className="block text-xs text-slate-600">{row.party}</bdi>}
    </td>
    <td className={`min-w-0 font-semibold md:px-4 md:py-3 md:text-end ${color}`}>
      <span className="block text-xs font-medium text-slate-600 md:hidden">{c('stockChange')}</span>
      <Quantity value={row.change} unit={row.unit} c={c} signed/>
    </td>
    <td className="min-w-0 text-end font-semibold md:px-4 md:py-3">
      <span className="block text-xs font-medium text-slate-600 md:hidden">{c('runningBalance')}</span>
      <Quantity value={row.running_balance} unit={balanceUnit} c={c}/>
    </td>
    <td className="min-w-0 max-md:col-span-2 md:w-1/4 md:px-4 md:py-3">
      <bdi className={`text-xs font-semibold ${linked?'text-emerald-700 underline underline-offset-2':''}`}>{row.reference||'—'}</bdi>
      {original ? <button type="button" aria-haspopup="dialog"
        className={`block rounded-sm py-1 text-start text-xs font-semibold text-emerald-700 hover:underline ${focusRing}`}
        onClick={event=>open({type:row.type.startsWith('SALE_')?'SALE':'PURCHASE',sourceId:row.invoiceId,reference:row.sourceReference},event.currentTarget)}>
        {ar?'الفاتورة الأصلية':'Original invoice'} · <bdi>{row.sourceReference}</bdi>
      </button> : row.sourceReference&&<span className="block text-xs text-slate-600">
        {ar?'الفاتورة الأصلية':'Original invoice'} · <bdi>{row.sourceReference}</bdi>
      </span>}
      {amount&&<div className="text-xs text-slate-700">
        {ar?'إجمالي الصنف':'Line total'} · <bdi>{formatMoneyAmount(row.amount,row.currency,lang,row.digits)}</bdi>
      </div>}
      {details.length>0&&<details>
        <summary className={`w-fit cursor-pointer rounded-sm py-1 text-xs font-semibold text-emerald-700 ${focusRing}`}>
          {ar?'التفاصيل':'Details'}
        </summary>
        <dl className="space-y-1 text-xs">{details.map(([label,value])=>
          <div key={label}><dt className="inline text-slate-500">{label} · </dt><dd className="inline"><bdi>{value}</bdi></dd></div>)}</dl>
      </details>}
    </td>
  </tr>;
}

export function MovementReport({context,api,product,c,lang,pinLocked,onPinStatus,initialLocationId=''}) {
  const ar=lang==='ar';
  const [page,setPage]=useState(1);
  const [source,setSource]=useState(null);
  const changed=useRef(false);
  function open(row,trigger){
    changed.current=false;
    setSource({row,trigger});
  }
  function close(){
    setSource(null);
    if(changed.current)reload();
  }
  const [showFilters,setShowFilters]=useState(false);
  const [filters,setFilters]=useState({locationId:initialLocationId,from:'',to:'',type:''});
  const {locationId,from,to,type}=filters;
  const invalid=Boolean(from&&to&&from>to);
  const query=new URLSearchParams({page});
  for(const [key,value] of Object.entries(filters))if(value)query.set(key==='from'||key==='to'?'date_'+key:key,value);
  const path=`/businesses/${context.business.id}/products/${product.id}/movements?${query}`;
  const {data,error,reload}=useResource(api,invalid?null:path);
  const wasLocked=useRef(pinLocked);
  useEffect(()=>{
    if(pinLocked)setSource(null);
    if(wasLocked.current&&!pinLocked)reload();
    wasLocked.current=pinLocked;
  },[pinLocked,reload]);
  useEffect(()=>{
    // A correction can move the last row on the last page out of the date range.
    if(data&&page>1&&data.total<=(page-1)*data.pageSize){
      setPage(Math.max(1,Math.ceil(data.total/data.pageSize)));
    }
  },[data,page]);
  if(data?.reconciliation.matches===null)return <NoMovementLocations ar={ar}/>;
  const locations=data?.locations??context.locationOptions?.items??[];
  const allLocations=ar?'كل المواقع المتاحة':'All accessible locations';
  const scope=locationId?locations.find(l=>l.id===locationId)?.name:allLocations;
  const stamp=date=>displayTimestamp(date,ar?'ar-AE':'en-GB',{
    timeZone:context.business.reportingTimezone||context.business.timezone,dateStyle:'medium',timeStyle:'short',
  });
  function change(key,value){
    setFilters(old=>({...old,[key]:value}));
    setPage(1);
  }
  return <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <button type="button" className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-start text-sm font-medium sm:hidden ${focusRing}`}
        aria-controls="movement-filters" aria-expanded={showFilters} onClick={()=>setShowFilters(!showFilters)}>
        <span>{ar?'تصفية':'Filters'} · <bdi>{scope}</bdi>
          {type&&<> · {c(type)}</>}
          {from&&<> · {c('dateFrom')} <bdi>{displayDay(from,lang)}</bdi></>}
          {to&&<> · {c('dateTo')} <bdi>{displayDay(to,lang)}</bdi></>}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 ${showFilters?'rotate-180':''}`} aria-hidden="true"/>
      </button>
      <div id="movement-filters" className={`${showFilters?'block':'hidden'} space-y-2 sm:block`}>
      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-4 [&>div]:min-w-0">
        <Select id="product-movement-location" label={ar?'الموقع':'Location'} value={locationId} onChange={e=>change('locationId',e.target.value)}>
          <option value="">{allLocations}</option>
          {locations.map(l=><option value={l.id} key={l.id}>{l.name}{l.archivedAt?(ar?' (مؤرشف)':' (archived)'):''}</option>)}
        </Select>
        <DateRangeFields id="product-movement" {...{from,to,c}} onChange={change}/>
        <Select id="product-movement-type" label={ar?'نوع الحركة في السجل':'History by type'} value={type} onChange={e=>change('type',e.target.value)}>
          <option value="">{ar?'كل الحركات':'All movements'}</option>
          {types.map(k=><option key={k} value={k}>{c(k)}</option>)}
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <p>{ar?'الفترة حسب تاريخ المستند. تصفية نوع الحركة لا تغيّر الأرصدة والإجماليات.':'Dates use the document day. Filtering by type keeps all balances and totals intact.'}</p>
        {(from||to||type||locationId)&&<button type="button" className={rowButtonClass}
          onClick={()=>{setPage(1);setFilters({from:'',to:'',locationId:'',type:''});}}>
          <RotateCcw aria-hidden="true"/>{ar?'مسح الفلاتر':'Clear filters'}
        </button>}
      </div>
      </div>
      <Feedback {...{error,c}} retry={reload}/>
      {!invalid&&!error&&!data&&<LoadingState>{c('loading')}</LoadingState>}
      {data&&<>
        <Summary {...{data,c,ar,stamp}}/>
        <Reconciliation {...{data,c,ar,to}}/>
        {data.total>data.pageSize&&<Pager {...{data,setPage,c}}/>}
        <Table tools={false} c={c} headers={['movement','movementLocation','stockChange','runningBalance','reference']}
          numericHeaders={['stockChange','runningBalance']} tableClassName="max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block">
          {page===1&&<OpeningRow {...{data,c,ar,from}}/>}
          {data.items.map(row=><MovementRow key={row.id} allLocations={!locationId} balanceUnit={data.product.unit} {...{row,c,lang,stamp,pinLocked,open}}/>)}
        </Table>
        {!data.items.length&&<EmptyState className="py-6">
          {from||to||type ? (ar?'لا توجد حركات تطابق الفلاتر.':'No movements match these filters.') :
            (ar?'لم تُسجّل أي حركة لهذه المادة في المواقع المحددة.':'No movements recorded for this product at the selected locations.')}
        </EmptyState>}
      </>}
      {source&&!pinLocked&&<Modal wide {...{c,lang,close}} returnFocus={source.trigger}
        title={<span className="break-words">{c(source.row.type)} · <bdi>{source.row.reference}</bdi></span>}>
        <div className="min-w-0 max-w-full">
          <Suspense fallback={<LoadingState>{c('loading')}</LoadingState>}>
            <MovementSource {...{context,api,c,lang,close,onPinStatus}} row={source.row} onChanged={()=>{changed.current=true;}}/>
          </Suspense>
        </div>
      </Modal>}
    </div>;
}

export function canViewMovements(context) {
  const access=context.subscriptionAccess;
  return access?.active && access.features?.growth && context.permissions['catalogue.view'] &&
    context.permissions['locations.view'] && context.permissions['inventory.view'];
}

export function MovementSku({sku,className}) {
  const prefix=generatedSkuPrefix(sku);
  return <bdi dir="ltr" className={className} title={prefix?sku:undefined}>{prefix?`${prefix}…`:sku}</bdi>;
}

export function InventoryDiscrepancies(props) {
  const {api,context,c,lang,initialLocationId}=props;
  const [page,setPage]=useState(1);
  const ar=lang==='ar';
  const {data,error,reload}=useResource(api,canViewMovements(context)
    ? `/businesses/${context.business.id}/products/movements/mismatches?locationId=${initialLocationId}&page=${page}` : null);
  if(error)return <Feedback {...{error,c}} retry={reload}/>;
  if(!data?.total)return null;
  return <section className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
    <h3 role="alert" className="flex items-center gap-2 font-bold">
      <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0"/>
      {ar?'فروقات تتطلّب مطابقة المخزون في هذا الموقع':'Stock discrepancies at this location'} · <bdi>{data.total}</bdi>
    </h3>
    <ul className="divide-y divide-red-100">
      {data.items.map(product=><li key={product.id} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
        <span className="min-w-0 [overflow-wrap:anywhere]"><bdi>{product.name}</bdi> · <MovementSku sku={product.sku}/></span>
        <span className="font-semibold">{ar?'الفرق':'Difference'} <Quantity signed value={product.difference} unit={product.unit} c={c}/></span>
        <ProductMovement {...props} product={product}/>
      </li>)}
    </ul>
    {data.total>data.pageSize&&<Pager {...{data,setPage,c}}/>}
  </section>;
}

export default function ProductMovement(props) {
  const {context,product,c,lang,onSelect}=props;
  const [open,setOpen]=useState(false);
  const trigger=useRef(null);
  if(!canViewMovements(context))return null;
  return <>
    <button type="button" ref={trigger} aria-haspopup={onSelect?undefined:'dialog'} aria-label={`${c('productMovement')} · ${product.name}`}
      className={`flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-md text-xs font-semibold text-emerald-700 hover:underline ${focusRing}`}
      onClick={()=>onSelect?onSelect(product):setOpen(true)}><History aria-hidden="true" className="h-4 w-4"/>{c('productMovement')}</button>
    {open&&<Modal wide title={<span className="break-words">{c('productMovement')} · <bdi>{product.name}</bdi></span>}
      description={<MovementSku sku={product.sku}/>} {...{c,lang}} returnFocus={trigger.current} close={()=>setOpen(false)}>
      <MovementReport {...props}/>
    </Modal>}
  </>;
}
