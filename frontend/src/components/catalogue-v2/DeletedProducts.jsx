import ProductMovement from './ProductMovement';
import {useState} from 'react';
import {displayTimestamp} from '../../lib/displayDate';
import {Feedback, LoadingState, Pager, Table, TableSearchForm} from '../business-v2/UI';
import {useLiveSearch, useResource} from '../business-v2/useBusinessApi';
import CopyableCode from '../CopyableCode';
import TableStatus from '../page-layout/TableStatus';
import {EmptyState} from '../page-layout/PageResults';
import {unitLabel} from './units';

export default function DeletedProducts({path, api, c, lang, timezone, context, pinLocked}) {
  const [page,setPage]=useState(1);
  const [search,setSearch]=useState('');
  const [query,setQuery]=useState('');
  useLiveSearch(search,query,setQuery,setPage);
  const {data,error,reload}=useResource(api,`${path}?state=deleted&page=${page}&search=${encodeURIComponent(query)}`);
  const ar=lang==='ar';
  return <>
    <div className="max-w-xl">
      <TableSearchForm id="deleted-product-search" label={ar?'البحث في المنتجات المحذوفة':'Search deleted products'}
        submitLabel={c('search')} placeholder={c('productSearchPlaceholder')} maxLength={160}
        value={search} onChange={e=>setSearch(e.target.value)} onSearch={()=>{setPage(1);setQuery(search.trim());}}/>
    </div>
    <Feedback {...{error,c}} retry={reload}/>
    {!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {data&&!data.items.length&&<EmptyState className="py-8">
      {query?(ar?'لا توجد منتجات محذوفة مطابقة.':'No matching deleted products.'):(ar?'لا توجد منتجات محذوفة.':'No deleted products yet.')}
    </EmptyState>}
    {!!data?.items.length&&<>
      <Table tools={false} compact tableClassName="min-w-[680px]" headers={['productName','deletedAt','category','sku','barcodeColumn','unit','status']} c={c}>
        {data.items.map(product=><tr key={product.id}>
          <td className="min-w-36 font-semibold"><bdi>{product.name}</bdi>
            <ProductMovement {...{context,api,c,lang,product,pinLocked}}/>
          </td>
          <td className="whitespace-nowrap"><bdi>{displayTimestamp(product.deletedAt,lang,{timeZone:timezone,dateStyle:'short',timeStyle:'short'})}</bdi></td>
          <td>{product.category||'—'}</td>
          <td className="whitespace-nowrap"><CopyableCode>{product.sku}</CopyableCode></td>
          <td className="whitespace-nowrap">{product.barcodes.length?product.barcodes.map(code=><div key={code}><CopyableCode kind="barcode">{code}</CopyableCode></div>):'—'}</td>
          <td>{unitLabel(product.unit,c)}</td>
          <td><TableStatus status="DELETED">{ar?'محذوف':'Deleted'}</TableStatus></td>
        </tr>)}
      </Table>
      <Pager {...{data,setPage,c}}/>
    </>}
  </>;
}
