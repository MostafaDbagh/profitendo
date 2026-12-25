import { useEffect, useRef, useState } from 'react';
import { ChevronRight, History, Search } from 'lucide-react';
import { Feedback, LoadingState, Pager, Select, TableSearchForm } from '../business-v2/UI';
import { useLiveSearch, useResource } from '../business-v2/useBusinessApi';
import { PageLayout } from '../page-layout/PageLayout';
import { EmptyState } from '../page-layout/PageResults';
import { focusRing, panelClass } from '../page-layout/tokens';
import { canViewMovements, InventoryDiscrepancies, MovementReport, MovementSku, NoMovementLocations } from './ProductMovement';
import { unitLabel } from './units';

export default function ProductMovementPage({context,api,c,lang,pinLocked,onPinStatus}) {
  const ar=lang==='ar';
  const [product,setProduct]=useState(null);
  const [page,setPage]=useState(1);
  const [state,setState]=useState('all');
  const [search,setSearch]=useState(''), [query,setQuery]=useState('');
  const heading=useRef(null);
  const allowed=canViewMovements(context);
  const locations=context.locationOptions;
  const location=context.activeLocation?.id;
  const ready=allowed&&location&&!locations?.loading&&!locations?.error;
  useLiveSearch(search,query,setQuery,setPage);
  const {data,error,reload}=useResource(api,!ready||product?null:
    `/businesses/${context.business.id}/products/movements/search?state=${state}&page=${page}&search=${encodeURIComponent(query)}`);
  useEffect(()=>{
    if(ready&&product)heading.current?.focus();
  },[product,ready]);
  if(!allowed)return null;
  const title=c('productMovement');
  if(!ready)return <PageLayout title={title}>
    {locations?.error?<Feedback error={locations.error} retry={locations.reload} c={c}/>:
      locations?.loading?<LoadingState>{c('loading')}</LoadingState>:<NoMovementLocations ar={ar}/>}
  </PageLayout>;
  const shared={context,api,c,lang,pinLocked,onPinStatus,initialLocationId:location};
  if(product)return <PageLayout title={title} actions={[{
    id:'change',label:ar?'تغيير المادة':'Change product',icon:Search,onClick:()=>setProduct(null),
  }]}>
    <div className={panelClass+' space-y-4'}>
      <h3 tabIndex={-1} ref={heading} className="flex flex-wrap items-baseline gap-x-3 font-semibold outline-none [overflow-wrap:anywhere]">
        <bdi>{product.name}</bdi><MovementSku className="text-sm font-medium text-slate-600" sku={product.sku}/>
      </h3>
      <MovementReport key={location} {...shared} product={product}/>
    </div>
  </PageLayout>;
  return <PageLayout title={title}>
    <InventoryDiscrepancies key={location} {...shared} onSelect={setProduct}/>
    <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(11rem,auto)]">
      <TableSearchForm id="movement-product-search" label={c('searchProducts')} submitLabel={c('search')}
        placeholder={c('productSearchPlaceholder')} maxLength={160} value={search}
        onChange={e=>setSearch(e.target.value)} onSearch={()=>{setQuery(search.trim());setPage(1);}}/>
      <Select id="movement-product-state" label={ar?'حالة المادة':'Product status'} value={state}
        onChange={e=>{setState(e.target.value);setPage(1);}}>
        <option value="all">{ar?'النشطة وغير النشطة':'Active and inactive'}</option>
        <option value="deleted">{ar?'المحذوفة':'Deleted'}</option>
      </Select>
    </div>
    <Feedback {...{error,c}} retry={reload}/>
    {!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {data&&<div className={panelClass}>
      {!data.items.length&&<EmptyState icon={History}>{ar?'لا توجد مواد مطابقة.':'No matching products.'}</EmptyState>}
      <ul className="divide-y divide-slate-100">
        {data.items.map(row=><li key={row.id}>
          <button type="button" disabled={search.trim()!==query} onClick={()=>setProduct(row)}
            className={`flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-3 text-start hover:bg-slate-50 ${focusRing}`}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <strong className="block font-semibold"><bdi>{row.name}</bdi></strong>
              <span className="block text-xs text-slate-600">
                <MovementSku sku={row.sku}/> · {unitLabel(row.unit,c)}{!row.active&&state==='all'&&' · '+c('inactive')}
              </span>
            </span>
            <span className="text-sm font-semibold text-emerald-700">{ar?'عرض الحركة':'View history'}</span>
            <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-700 rtl:rotate-180"/>
          </button>
        </li>)}
      </ul>
    </div>}
    {data?.total>data?.pageSize&&<Pager {...{data,c,setPage}}/>}
  </PageLayout>;
}
