import {useEffect, useState} from 'react';
import {PackageOpen, Plus} from 'lucide-react';
import {Feedback, Pager} from '../business-v2/UI';
import {useResource} from '../business-v2/useBusinessApi';
import {unitLabel} from '../catalogue-v2/units';
import {currencyFormatter} from '../../lib/currencyFormat';
import {formatQuantity} from '../../lib/quantity';

export default function SaleCatalog({api,path,text,shop,context,c,lang,add,busy,clear}) {
  const ar = lang === 'ar';
  const [query,setQuery] = useState('');
  const [page,setPage] = useState(1);
  useEffect(()=>{
    const timer=setTimeout(()=>{setQuery(text.trim());setPage(1);},180);
    return ()=>clearTimeout(timer);
  },[text]);
  const {data,error,reload}=useResource(api,query && query===text.trim() ? `${path}/products?locationId=${shop.id}&page=${page}&search=${encodeURIComponent(query)}` : null);
  if(!shop)return null;
  const money=currencyFormatter(lang,{style:'currency',currency:context.business.baseCurrency});
  if(error)return <Feedback {...{c,error}} retry={reload}/>;
  if(!data||query!==text.trim())return <p role="status">{c('loading')}</p>;
  return <>
    {data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map(p=><li key={p.id}>
      <button type="button" disabled={busy||Number(p.available)<=0} onClick={()=>add(p)} className="grid min-h-16 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 py-2.5 text-start hover:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-700 disabled:opacity-60">
        <span className="min-w-0 space-y-1">
          <strong className="block break-words text-sm font-semibold">{p.name}</strong>
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <small title={c('available')} className="break-words text-xs text-slate-600">
              {!ar && <>{unitLabel(p.unit,c)} · {c('available')}: </>}
              <bdi dir="ltr" className="font-semibold tabular-nums">{formatQuantity(p.available)}</bdi>
              {ar && <> {unitLabel(p.unit,c)}</>}
              {Number(p.available)<=0 && (ar?' · نفد المخزون':' · Out of stock')}
            </small>
            <bdi className="break-words text-sm font-semibold tabular-nums">{money.format(p.sellingPrice)}</bdi>
          </span>
        </span>
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-50 text-emerald-700"><Plus aria-hidden="true" className="h-4 w-4"/></span>
      </button></li>)}</ul> : <div className="flex min-h-48 flex-col items-center justify-center gap-4 text-center lg:min-h-80">
      <PackageOpen aria-hidden="true" className="h-16 w-16 text-[#047756]" strokeWidth={1.3}/>
      <strong>{ar?'لا توجد نتائج':'No results'}</strong>
      <button type="button" onClick={clear}>{ar?'مسح البحث':'Clear search'}</button>
    </div>}
    {data.total>data.pageSize&&<Pager {...{data,setPage,c}}/>}
  </>;
}
